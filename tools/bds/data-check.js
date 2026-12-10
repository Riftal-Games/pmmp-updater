#!/usr/bin/env node
'use strict';

// Checks that packages/bedrock-data agrees with its own block palette, as pmmp-core reads
// it. A creative item or recipe item of a block item names its block state by
// block_states, which core takes as the state it is (CraftingManagerFromDataHelper's
// deserializeItemStackFromFields), so each must be a state in canonical_block_states.nbt.
// A block item is an item block_id_to_item_id_map.json names, and that map must name only
// blocks in the palette and items in required_item_list.json. An item with no block_states
// is listed apart, since core then takes the block's state with no properties, which a
// block with properties does not have. Any difference exits 1.
//
// Usage: node tools/bds/data-check.js [--data-dir <dir>]

const fs = require('fs');
const path = require('path');
const samples = require('./samples');
const pkg = require('../lib/packages');

// The little-endian compound BedrockData stores as block_states: string lengths are
// uint16, ints are int32.
function readStates(base64) {
	const buf = Buffer.from(base64, 'base64');
	let o = 0;
	const fail = (m) => { throw new Error(`block_states ${base64}: ${m}`); };
	const need = (n) => (o + n <= buf.length ? o : fail(`truncated at byte ${o}`));
	const string = () => { need(2); const n = buf.readUInt16LE(o); o += 2; need(n); o += n; return buf.toString('utf8', o - n, o); };
	need(1);
	if (buf[o++] !== 10) fail('root is not a compound');
	string();
	const out = [];
	for (;;) {
		need(1);
		const t = buf[o++];
		if (t === 0) break;
		const k = string();
		if (t === 1) { need(1); out.push([k, 'b', buf.readInt8(o)]); o += 1; }
		else if (t === 3) { need(4); out.push([k, 'i', buf.readInt32LE(o)]); o += 4; }
		else if (t === 8) out.push([k, 's', string()]);
		else fail(`tag type ${t} is not a block state value`);
	}
	if (o !== buf.length) fail(`${buf.length - o} bytes after the compound`);
	return out;
}

const stateKey = (name, states) => `${name}${JSON.stringify([...states].sort((a, b) => (a[0] < b[0] ? -1 : 1)))}`;

// Every item in a creative group or a recipe: an object with a name, or a bare name where
// an item stands alone. A tag or a wildcard meta names no single item.
function* items(v, where, alone = false) {
	if (typeof v === 'string') { if (alone) yield { item: { name: v }, where }; return; }
	if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) yield* items(v[i], `${where}[${i}]`, alone); return; }
	if (!v || typeof v !== 'object') return;
	if (typeof v.name === 'string' && v.tag === undefined && v.meta !== 32767) yield { item: v, where };
	for (const [k, x] of Object.entries(v)) if (k !== 'name' && x && typeof x === 'object') yield* items(x, `${where}.${k}`, k === 'items' || k === 'group_icon' || k === 'output');
	if (typeof v.group_icon === 'string') yield { item: { name: v.group_icon }, where: `${where}.group_icon` };
}

function check(dataDir) {
	const read = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
	const palette = samples.readStateList(fs.readFileSync(path.join(dataDir, 'canonical_block_states.nbt')));
	const known = new Set(palette.map((s) => stateKey(s.name, s.states)));
	const names = new Set(palette.map((s) => s.name));
	const map = read('block_id_to_item_id_map.json');
	const itemList = read('required_item_list.json');
	const blockOf = new Map(Object.entries(map).map(([b, i]) => [i, b]));
	const r = {
		states: [],
		no_states: [],
		map_blocks_not_in_palette: Object.keys(map).filter((b) => !names.has(b)),
		map_items_not_in_item_list: Object.values(map).filter((i) => !(i in itemList)),
	};
	const files = ['creative', 'recipes'].flatMap((d) => fs.readdirSync(path.join(dataDir, d)).filter((f) => f.endsWith('.json')).sort().map((f) => `${d}/${f}`));
	for (const f of files) {
		for (const { item, where } of items(read(f), f, f.startsWith('creative/'))) {
			const block = blockOf.get(item.name);
			if (block === undefined) continue;
			const states = item.block_states === undefined ? [] : readStates(item.block_states);
			if (known.has(stateKey(block, states))) continue;
			if (item.block_states === undefined) r.no_states.push(`${where}: ${block}`);
			else r.states.push(`${where}: ${block} ${states.map(([k, , v]) => `${k}=${v}`).join(',')}`);
		}
	}
	return { match: Object.values(r).every((x) => x.length === 0), ...r, files: files.length, palette: palette.length };
}

function main(argv, log = (s) => process.stdout.write(`${s}\n`)) {
	let dataDir = path.join(pkg.REPO, 'packages', 'bedrock-data');
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--data-dir' && argv[i + 1] !== undefined) dataDir = argv[++i];
		else throw new Error(`unknown argument ${argv[i]}`);
	}
	const r = check(dataDir);
	const list = (xs) => `(${xs.length})${xs.length ? ` ${xs.slice(0, 20).join('; ')}${xs.length > 20 ? ` and ${xs.length - 20} more` : ''}` : ''}`;
	log(`${dataDir}: ${r.palette} states, ${r.files} creative and recipe files`);
	log(`  item block states not in the palette: ${list(r.states)}`);
	log(`  items with no block_states whose block has properties: ${list(r.no_states)}`);
	log(`  map blocks not in the palette: ${list(r.map_blocks_not_in_palette)}`);
	log(`  map items not in required_item_list.json: ${list(r.map_items_not_in_item_list)}`);
	log(r.match ? 'MATCH' : 'MISMATCH');
	return r.match ? 0 : 1;
}

if (require.main === module) {
	try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write(`bds data-check: ${e.message}\n`); process.exitCode = 2; }
}

module.exports = { readStates, stateKey, items, check, main };
