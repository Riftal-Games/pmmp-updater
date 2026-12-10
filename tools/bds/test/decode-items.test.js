'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const dec = require('../decode');

const REPO = path.join(__dirname, '..', '..', '..');
const OURS = path.join(REPO, 'packages', 'bedrock-data', 'required_item_list.json');

// Invented items, out of byte order, one with component NBT holding a slash.
const ITEMS = [
	{ name: 'fixture:lamp', runtime_id: -1, component_based: false, version: 2, component_nbt: null },
	{ name: 'fixture:Dust', runtime_id: 5, component_based: true, version: 1, component_nbt: 'A/B=' },
	{ name: 'fixture:dye', runtime_id: 6, component_based: true, version: 1, component_nbt: null },
];
const WANT = [
	'{',
	'    "fixture:Dust": {',
	'        "runtime_id": 5,',
	'        "component_based": true,',
	'        "version": 1,',
	'        "component_nbt": "A\\/B="',
	'    },',
	'    "fixture:dye": {',
	'        "runtime_id": 6,',
	'        "component_based": true,',
	'        "version": 1',
	'    },',
	'    "fixture:lamp": {',
	'        "runtime_id": -1,',
	'        "component_based": false,',
	'        "version": 2',
	'    }',
	'}',
	'',
].join('\n');

const dumpFile = (items) => path.join(fx.writeTree(fx.tempDir('bds-items'), { 'd.json': { protocol: 99, version: '1.2.3', records: 3, unknown: [], ...(items ? { items } : {}) } }), 'd.json');
const dataDir = () => fx.writeTree(fx.tempDir('bds-items-data'), { 'required_item_list.json': { 'fixture:lamp': { runtime_id: -1 }, 'fixture:gone': { runtime_id: 9 } } });

test('the item list is keyed in byte order, keeps component_nbt only where sent, and is written as PHP pretty-prints it', () => {
	assert.equal(dec.phpPrettyJson(dec.itemList(ITEMS)), WANT);
	assert.equal(dec.phpPrettyJson({ a: '\u00e9' }), '{\n    "a": "\\u00e9"\n}\n');
});

test('the committed required_item_list.json is that form byte for byte, whatever order the packet sends', () => {
	const raw = fs.readFileSync(OURS, 'utf8');
	const entries = Object.entries(JSON.parse(raw)).map(([name, e]) => ({ name, ...e, component_nbt: e.component_nbt ?? null })).reverse();
	assert.equal(dec.phpPrettyJson(dec.itemList(entries)), raw);
});

test('a name the packet sends twice stops the list', () => {
	assert.throws(() => dec.itemList([...ITEMS, ITEMS[0]]), /^Error: ItemRegistryPacket names fixture:lamp twice$/);
});

test('--items-out writes the file, compares nothing, prints only counts and exits 0', () => {
	const out = path.join(fx.tempDir('bds-items-out'), 'sub', 'required_item_list.json');
	const lines = [];
	assert.equal(dec.main(['--dump', dumpFile(ITEMS), '--data-dir', dataDir(), '--items-out', out], (s) => lines.push(s)), 0);
	assert.equal(fs.readFileSync(out, 'utf8'), WANT);
	assert.equal(lines.length, 2);
	assert.match(lines[0], /: 3 records, decoded by packages\/bedrock-protocol 1\.2\.3 \(protocol 99\)$/);
	assert.equal(lines[1], `required_item_list.json: 3 items from ItemRegistryPacket, 2 not in ours, 1 of our 2 not among them, written to ${out}`);
});

test('--items-out refuses a capture with no ItemRegistryPacket, and a path inside this repository', () => {
	const out = path.join(fx.tempDir('bds-items-out'), 'required_item_list.json');
	assert.throws(() => dec.main(['--dump', dumpFile(null), '--data-dir', dataDir(), '--items-out', out], () => {}), /^Error: ItemRegistryPacket is not in the capture$/);
	assert.ok(!fs.existsSync(out));
	assert.throws(() => dec.parseArgs(['--dump', 'd.json', '--items-out', OURS]), /is inside this repository$/);
	assert.throws(() => dec.parseArgs(['--dump', 'd.json', '--items-out', path.join(REPO, 'x.json')]), /is inside this repository$/);
});
