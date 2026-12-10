'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const dec = require('../decode');

const REPO = path.join(__dirname, '..', '..', '..');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Invented network NBT: the root compound {blockPalette: [{name}]} for each list of names.
const str = (s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]);
const palette = (names) => Buffer.concat([Buffer.from([10, 0, 9]), str('blockPalette'), Buffer.from([10, names.length * 2]), ...names.map((n) => Buffer.concat([Buffer.from([8]), str('name'), str(n), Buffer.from([10]), str('states'), Buffer.from([0, 0])])), Buffer.from([0])]);
const SENT = palette(['fixture:slab', 'fixture:brick_wall']);
const STALE = palette(['fixture:slab']);
const SHAPES = { nameMap: { 'fixture:box': 1 }, shapes: [{ cells: { storage: [1, 0], xSize: 2, ySize: 1, zSize: 1 }, x: [0, 0.5, 1], y: [0, 1], z: [0.0625, 1] }] };
const SHAPES_JSON = '{\n  "nameMap": {\n    "fixture:box": 1\n  },\n  "shapes": [\n    {\n      "cells": {\n        "storage": [\n          1,\n          0\n        ],\n        "xSize": 2,\n        "ySize": 1,\n        "zSize": 1\n      },\n      "x": [\n        0.0,\n        0.5,\n        1.0\n      ],\n      "y": [\n        0.0,\n        1.0\n      ],\n      "z": [\n        0.0625,\n        1.0\n      ]\n    }\n  ]\n}';
const BIOMES = { 'fixture:plains': { id: 1, rain: true } };

const dump = (extra = {}) => ({
	protocol: 99, version: '1.2.3', records: 5, unknown: [],
	start_game: { hashes: false, experiments: [], education: false, data_driven_blocks: sha(SENT), data_driven_blocks_nbt: SENT.toString('base64') },
	biomes: BIOMES, actors: sha('b'), jigsaw: sha('c'), voxel_shapes: { custom: 0, ...SHAPES }, ...extra,
});
const dataDir = (ddb) => fx.writeTree(fx.tempDir('bds-blocks-data'), { 'data_driven_blocks.nbt': ddb, 'voxel_shapes.json': SHAPES_JSON, 'biome_definitions.json': BIOMES, 'entity_identifiers.nbt': 'b', 'jigsaw_structures_data.nbt': 'x' });
const run = (d, out, dir) => {
	const f = path.join(fx.tempDir('bds-blocks-dump'), 'd.json');
	fs.writeFileSync(f, JSON.stringify(d));
	const lines = [];
	const code = dec.main(['--dump', f, '--blocks-out', out, '--data-dir', dir], (s) => lines.push(s));
	return { code, text: lines.join('\n') };
};

test('voxel_shapes.json is written as BedrockData stores it, and the committed file round-trips byte for byte', () => {
	assert.equal(dec.voxelShapesJson(SHAPES), SHAPES_JSON);
	const raw = fs.readFileSync(path.join(REPO, 'packages', 'bedrock-data', 'voxel_shapes.json'), 'utf8');
	assert.equal(dec.voxelShapesJson(JSON.parse(raw)), raw);
});

test('a coordinate that is not a sixteenth stops the file', () => {
	assert.throws(() => dec.voxelShapesJson({ nameMap: {}, shapes: [{ ...SHAPES.shapes[0], y: [0.1] }] }), /^Error: voxel shape coordinate 0\.1 is not a sixteenth$/);
});

test('--blocks-out writes the block palette byte for byte and the shapes, and names a stale data_driven_blocks.nbt', () => {
	const out = path.join(fx.tempDir('bds-blocks-out'), 'sub');
	const r = run(dump(), out, dataDir(STALE));
	assert.equal(r.code, 0);
	assert.deepEqual(fs.readFileSync(path.join(out, 'data_driven_blocks.nbt')), SENT);
	assert.equal(fs.readFileSync(path.join(out, 'voxel_shapes.json'), 'utf8'), SHAPES_JSON);
	assert.deepEqual(fs.readdirSync(out).sort(), ['data_driven_blocks.nbt', 'voxel_shapes.json']);
	assert.match(r.text, /\n {2}data_driven_blocks\.nbt: differs from ours\n {2}voxel_shapes\.json: same as ours\n {2}biome_definitions\.json: same as ours\n {2}entity_identifiers\.nbt: same as ours\n {2}jigsaw_structures_data\.nbt: differs from ours$/);
});

test('the palette the capture sent reads as the same as ours', () => {
	const r = run(dump(), fx.tempDir('bds-blocks-out'), dataDir(SENT));
	assert.match(r.text, /\n {2}data_driven_blocks\.nbt: same as ours\n/);
});

test('palette bytes that do not match their sha256, or a capture without either packet, stop the run', () => {
	const out = fx.tempDir('bds-blocks-out');
	const bad = dump();
	bad.start_game = { ...bad.start_game, data_driven_blocks_nbt: STALE.toString('base64') };
	assert.throws(() => run(bad, out, dataDir(SENT)), /block palette bytes do not match their sha256/);
	assert.throws(() => run(dump({ start_game: undefined }), out, dataDir(SENT)), /StartGamePacket is not in the capture/);
	assert.throws(() => run(dump({ voxel_shapes: undefined }), out, dataDir(SENT)), /VoxelShapesPacket is not in the capture/);
});

test('--blocks-out refuses a path in this repository, and --items-out beside it', () => {
	assert.throws(() => dec.parseArgs(['--dump', 'd.json', '--blocks-out', path.join(REPO, 'packages')]), /--blocks-out .* is inside this repository/);
	assert.throws(() => dec.parseArgs(['--dump', 'd.json', '--blocks-out', fx.tempDir('x'), '--items-out', fx.tempDir('y')]), /at most one of --items-out and --blocks-out/);
});
