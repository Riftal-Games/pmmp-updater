'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const delta = require('../blocks-delta');
const check = require('../data-check');

const DATA = path.join(__dirname, '..', '..', '..', 'packages', 'bedrock-data');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

// Facts derived from BDS 1.26.70.3's StartGamePacket, bds.yml runs 48598383487 and
// 48598392330, for the canonical_block_states.nbt of the same build. A client registers a
// vanilla data-driven block only from that packet, so a palette with a block the packet
// left out shifts every block network ID after it, and the client draws the wrong blocks.
const RECORD = {
	bds: '1.26.70.3',
	palette_sha256: '51dd86845922794a3973aeed9b84a88be596b048255757dd9f880112aac9c9d6',
	count: 125,
	sorted_names_sha256: '31749595c7ee17d62a177e2377aae1fc2e7e6ed978ae8018b8e303ff1951695d',
	new_since_1_26_60: [
		'calcite_double_slab', 'calcite_pillar', 'calcite_slab', 'calcite_stairs', 'calcite_wall',
		'chiseled_packed_ice', 'chiseled_soulshale',
		'packed_ice_brick_double_slab', 'packed_ice_brick_slab', 'packed_ice_brick_stairs', 'packed_ice_brick_wall', 'packed_ice_bricks',
		'polished_calcite', 'polished_calcite_brick_double_slab', 'polished_calcite_brick_slab', 'polished_calcite_brick_stairs',
		'polished_calcite_brick_wall', 'polished_calcite_bricks', 'polished_calcite_double_slab', 'polished_calcite_slab',
		'polished_calcite_stairs', 'polished_calcite_wall',
		'snow_brick_double_slab', 'snow_brick_slab', 'snow_brick_stairs', 'snow_brick_wall', 'snow_bricks',
	].map((n) => `minecraft:${n}`),
};

// Invented network NBT: {blockPalette: [{name, states: {}}]}, lengths as one-byte varints.
const str = (s) => Buffer.concat([Buffer.from([Buffer.byteLength(s)]), Buffer.from(s)]);
const ddb = (names) => Buffer.concat([Buffer.from([10, 0, 9]), str('blockPalette'), Buffer.from([10, names.length * 2]), ...names.map((n) => Buffer.concat([Buffer.from([8]), str('name'), str(n), Buffer.from([10]), str('states'), Buffer.from([1]), str('b'), Buffer.from([1, 0, 0])])), Buffer.from([0])]);

test('the names of a data-driven block palette read back, and anything else is refused', () => {
	assert.deepEqual(check.readDataDrivenNames(ddb(['fixture:a', 'fixture:b'])), ['fixture:a', 'fixture:b']);
	assert.throws(() => check.readDataDrivenNames(Buffer.concat([ddb([]), Buffer.from([0])])), /1 bytes after the root/);
	assert.throws(() => check.readDataDrivenNames(ddb(['fixture:a']).subarray(0, 20)), /truncated/);
	assert.throws(() => check.readDataDrivenNames(Buffer.from([10, 0, 0])), /no blockPalette list/);
});

test('data-check names a data-driven block the palette lacks', () => {
	const dir = fx.tempDir('bds-data-driven');
	fs.writeFileSync(path.join(dir, 'canonical_block_states.nbt'), delta.encode([[['name', 8, 'fixture:a'], ['states', 10, []], ['version', 3, 1]]]));
	fs.writeFileSync(path.join(dir, 'data_driven_blocks.nbt'), ddb(['fixture:a', 'fixture:gone']));
	fs.writeFileSync(path.join(dir, 'block_id_to_item_id_map.json'), '{}');
	fs.writeFileSync(path.join(dir, 'required_item_list.json'), '{}');
	for (const d of ['creative', 'recipes']) fs.mkdirSync(path.join(dir, d));
	const lines = [];
	assert.equal(check.main(['--data-dir', dir], (s) => lines.push(s)), 1);
	assert.ok(lines.includes('  data-driven blocks not in the palette: (1) fixture:gone'));
});

test(`canonical_block_states.nbt is the palette data_driven_blocks.nbt was recorded for, BDS ${RECORD.bds}`, () => {
	assert.equal(sha(fs.readFileSync(path.join(DATA, 'canonical_block_states.nbt'))), RECORD.palette_sha256, 'the palette moved: record data_driven_blocks.nbt from the same BDS build and update RECORD');
});

test(`data_driven_blocks.nbt holds BDS ${RECORD.bds}'s data-driven blocks, each in the palette`, () => {
	const names = check.readDataDrivenNames(fs.readFileSync(path.join(DATA, 'data_driven_blocks.nbt')));
	assert.deepEqual(RECORD.new_since_1_26_60.filter((n) => !names.includes(n)), []);
	assert.equal(names.length, RECORD.count);
	assert.equal(sha([...names].sort().join('\n')), RECORD.sorted_names_sha256);
	assert.deepEqual(check.check(DATA).data_driven_not_in_palette, []);
});
