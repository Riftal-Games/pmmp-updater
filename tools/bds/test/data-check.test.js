'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const delta = require('../blocks-delta');
const { leStates } = require('../decode');
const check = require('../data-check');

const state = (name, states) => [['name', 8, name], ['states', 10, states.map(([k, t, v]) => [k, { b: 1, i: 3, s: 8 }[t], v])], ['version', 3, 1]];
const b64 = (states) => leStates(states).toString('base64');
const SCAFFOLD_OLD = [['stability', 'i', 0], ['stability_check', 'b', 0]];
const SCAFFOLD = [['bottom', 'b', 0], ...SCAFFOLD_OLD];

// A palette of scaffolding with `bottom` and a block with no states, the map, the item
// list, and one creative file and one recipe file naming the given scaffolding states.
function fixture({ creative = SCAFFOLD, recipe = SCAFFOLD, map = {} } = {}) {
	const dir = fx.tempDir('bds-data-check');
	const palette = [state('minecraft:dirt', [])];
	for (const bottom of [0, 1]) for (const stability of [0, 1]) palette.push(state('minecraft:scaffolding', [['bottom', 'b', bottom], ['stability', 'i', stability], ['stability_check', 'b', 0]]));
	fs.writeFileSync(path.join(dir, 'canonical_block_states.nbt'), delta.encode(palette));
	fs.writeFileSync(path.join(dir, 'data_driven_blocks.nbt'), Buffer.concat([Buffer.from([10, 0, 9, 12]), Buffer.from('blockPalette'), Buffer.from([10, 0, 0])]));
	const write = (f, v) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(v)); };
	write('block_id_to_item_id_map.json', { 'minecraft:dirt': 'minecraft:dirt', 'minecraft:scaffolding': 'minecraft:scaffolding', ...map });
	write('required_item_list.json', { 'minecraft:dirt': { runtime_id: 3 }, 'minecraft:scaffolding': { runtime_id: -165 }, 'minecraft:stick': { runtime_id: 1 } });
	write('creative/construction.json', [{ group_icon: 'minecraft:dirt', group_name: '', items: ['minecraft:dirt', { block_states: b64(creative), name: 'minecraft:scaffolding' }, 'minecraft:stick'] }]);
	write('recipes/shaped_crafting.json', [{ input: { A: { name: 'minecraft:stick' }, B: { meta: 32767, name: 'minecraft:scaffolding' } }, output: [{ block_states: b64(recipe), count: 6, name: 'minecraft:scaffolding' }] }]);
	return dir;
}

test('block_states reads back the little-endian compound BedrockData stores, and refuses anything else', () => {
	assert.deepEqual(check.readStates(b64(SCAFFOLD)), SCAFFOLD);
	assert.deepEqual(check.readStates(b64([['facing', 's', 'north'], ['open', 'i', -3]])), [['facing', 's', 'north'], ['open', 'i', -3]]);
	assert.deepEqual(check.readStates('CgAAAA=='), []);
	assert.throws(() => check.readStates(Buffer.concat([leStates(SCAFFOLD), Buffer.from([0])]).toString('base64')), /1 bytes after the compound/);
	assert.throws(() => check.readStates(Buffer.from([10, 0, 0, 4, 1, 0, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0]).toString('base64')), /tag type 4/);
	assert.throws(() => check.readStates(Buffer.from([10, 0, 0, 1, 9, 0]).toString('base64')), /truncated/);
});

test('every item state in the palette is a MATCH, property order aside', () => {
	const lines = [];
	assert.equal(check.main(['--data-dir', fixture({ creative: [...SCAFFOLD].reverse() })], (s) => lines.push(s)), 0);
	assert.equal(lines.at(-1), 'MATCH');
	assert.ok(lines[0].endsWith(': 5 states, 2 creative and recipe files'));
});

test('a state the palette no longer has is a MISMATCH, named by file and place', () => {
	const r = check.check(fixture({ creative: SCAFFOLD_OLD, recipe: SCAFFOLD_OLD }));
	assert.equal(r.match, false);
	assert.deepEqual(r.states, [
		'creative/construction.json[0].items[1]: minecraft:scaffolding stability=0,stability_check=0',
		'recipes/shaped_crafting.json[0].output[0]: minecraft:scaffolding stability=0,stability_check=0',
	]);
	assert.equal(check.main(['--data-dir', fixture({ recipe: SCAFFOLD_OLD })], () => {}), 1);
});

test('an item with no block_states for a block with properties is listed apart', () => {
	const dir = fixture();
	const f = path.join(dir, 'creative', 'construction.json');
	const c = JSON.parse(fs.readFileSync(f, 'utf8'));
	c[0].items.push('minecraft:scaffolding');
	fs.writeFileSync(f, JSON.stringify(c));
	const r = check.check(dir);
	assert.deepEqual(r.states, []);
	assert.deepEqual(r.no_states, ['creative/construction.json[0].items[3]: minecraft:scaffolding']);
	assert.equal(r.match, false);
});

test('the map names only palette blocks and listed items', () => {
	const r = check.check(fixture({ map: { 'minecraft:disc_press': 'minecraft:disc_press', 'minecraft:dirt': 'minecraft:grass_path' } }));
	assert.deepEqual(r.map_blocks_not_in_palette, ['minecraft:disc_press']);
	assert.deepEqual(r.map_items_not_in_item_list, ['minecraft:grass_path', 'minecraft:disc_press']);
	assert.deepEqual(r.states, []);
});

test('on this branch, no creative or recipe item names a block state the palette lacks', () => {
	const r = check.check(path.join(__dirname, '..', '..', '..', 'packages', 'bedrock-data'));
	assert.deepEqual(r.states, []);
});
