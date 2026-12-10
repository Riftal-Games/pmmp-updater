#!/usr/bin/env node
'use strict';

// Decodes a capture.bin with decode.php, our packages/bedrock-protocol or the package
// --protocol-dir names, in a PHP container with no network, and compares the BedrockData
// files ADR 002 sources from packets with packages/bedrock-data. Each block network ID in
// CreativeContentPacket and CraftingDataPacket becomes one of our states by the rule
// StartGamePacket puts in force: a hash is matched with FNV-1a 32 of each state's
// little-endian NBT, a sequential ID is taken as its index. An ID that names no state of the item's own block, and any other
// difference, is a MISMATCH and exits 1. Run it where docker is local, as inspect.js says.
// With --items-out it compares nothing: it writes required_item_list.json from
// ItemRegistryPacket, byte for byte as BedrockData stores it, to a path outside this
// repository, and prints only counts.
// With --blocks-out it compares nothing either: it writes data_driven_blocks.nbt from
// StartGamePacket's block palette and voxel_shapes.json from VoxelShapesPacket, each byte
// for byte as BedrockData stores it, into a directory outside this repository, and prints
// for each of the five files core sends from these packets only whether ours is the same.
// A client registers a vanilla data-driven block only from StartGamePacket, so a stale
// data_driven_blocks.nbt shifts every block network ID after the first block it lacks.
// Usage: node tools/bds/decode.js (--capture <capture.bin> | --dump <json>) [--image <image>]
//   [--docker <command>] [--data-dir <dir>] [--protocol-dir <dir>] [--save-dump <json>]
//   [--items-out <json> | --blocks-out <dir>]

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');
const samples = require('./samples');
const pkg = require('../lib/packages');

// The image needs only PHP with ext-encoding and the PocketMine-MP phar's libraries. It runs
// by the ID the tag names when the run starts, and the report names both.
const IMAGE = 'local-pocketmine-mp:latest';
const AUTOLOAD = 'phar:///opt/pocketmine/PocketMine-MP.phar/vendor/autoload.php';
const CATEGORIES = { 1: 'construction', 2: 'nature', 3: 'equipment', 4: 'items' };
const PROTOCOL_DIR = path.join(pkg.REPO, 'packages', 'bedrock-protocol');

const leString = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length & 0xff, b.length >> 8]), b]); };
const leTag = (t, k, payload) => Buffer.concat([Buffer.from([t]), leString(k), payload]);
const leInt = (v) => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
const leValue = ([k, t, v]) => (t === 's' ? leTag(8, k, leString(v)) : t === 'b' ? leTag(1, k, Buffer.from([v & 0xff])) : leTag(3, k, leInt(v)));
const leCompound = (k, tags) => Buffer.concat([leTag(10, k, Buffer.concat(tags)), Buffer.from([0])]);
// The block_states form BedrockData stores: the states alone, in our file's order.
const leStates = (states) => leCompound('', states.map(leValue));

const fnv1a32 = (buf) => buf.reduce((h, c) => Math.imul(h ^ c, 0x01000193) >>> 0, 0x811c9dc5);

// What BDS sends with block-network-ids-are-hashes=true, as a signed 32-bit ID: the hash of
// the state's name and its states sorted by name.
const blockHash = (s) => fnv1a32(leCompound('', [leTag(8, 'name', leString(s.name)), leCompound('states', [...s.states].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(leValue))])) | 0;

// A hash two of our states share names neither, and a state of a block other than the
// item's is not the item's, so both stay unresolved. hashes is null when the capture has no
// StartGamePacket, and then no ID becomes a state.
function resolver(hashes, canonical) {
	const byHash = new Map();
	if (hashes) for (const s of canonical) { const h = blockHash(s); byHash.set(h, byHash.has(h) ? null : s); }
	const seen = { CreativeContentPacket: [], CraftingDataPacket: [] };
	const resolve = (id, packet, item) => {
		// 0 is also what an item with no block sends, so it names a block only as state 0 of
		// the item's own block under sequential IDs.
		if (id === 0 && (hashes !== false || !canonical.length || canonical[0].name !== item)) return null;
		const s = (hashes === null ? null : hashes ? byHash.get(id) : canonical[id]) || null;
		seen[packet].push(s && s.name === item ? null : `${id}${s ? ` (${s.name} for ${item})` : ''}`);
		return s && s.name === item ? s : null;
	};
	const rule = hashes === null ? 'not known, since the capture has no StartGamePacket, so none became a state' : hashes ? 'hashes, each matched with FNV-1a 32 of the little-endian NBT {name, states sorted by name} of a state in canonical_block_states.nbt' : 'sequential, each taken as an index in canonical_block_states.nbt, which holds only for a server whose palette is that file';
	return { resolve, seen, rule };
}

// The form BedrockData stores an item in, by the rules of pmmp-core's tools/generate-bedrock-data-from-packets.php.
function itemJson(s, resolve) {
	if (!s) return null;
	const o = { name: s.name };
	const meta = s.meta === 32767 ? 0 : s.meta;
	if (s.count !== 1) o.count = s.count;
	const state = resolve(s.block, s.name);
	if (state && state.states.length) o.block_states = leStates(state.states).toString('base64');
	if (meta !== 0) o.meta = meta;
	if (s.nbt) o.nbt = s.nbt;
	if (s.can_place_on.length) o.can_place_on = s.can_place_on;
	if (s.can_destroy.length) o.can_destroy = s.can_destroy;
	return Object.keys(o).length === 1 ? s.name : o;
}

// What the generator reads for an ingredient besides the packet: our palette with
// block_state_meta_map.json, and block_id_to_item_id_map.json to tell a block item. A name
// with one meta in the palette gives that state for any meta, as BlockStateDictionary does.
function metaLookup(canonical, metaMap, blockToItem) {
	const byName = new Map();
	canonical.forEach((s, i) => byName.set(s.name, (byName.get(s.name) || new Map()).set(metaMap[i], i)));
	const blockItems = new Set(Object.values(blockToItem));
	return (name, meta) => {
		const m = blockItems.has(name) && byName.get(name);
		const id = !m ? undefined : m.size === 1 ? m.values().next().value : m.get(meta);
		return id === undefined ? null : canonical[id];
	};
}

// An ingredient in the generator's form. A meta suffix on the ID that disagrees with the
// meta stops the generator, so it is kept as a field ours never has.
function ingredientJson(x, lookup) {
	if (!x) return null;
	const o = {};
	if ('id' in x) {
		const m = /^([^:]+:[^:]+):(\d+)$/.exec(x.id);
		o.name = m ? m[1] : x.id;
		if (m && Number(m[2]) !== x.meta) o.meta_suffix = m[2];
		const state = x.meta === 32767 ? null : lookup(o.name, x.meta);
		if (state && state.states.length) o.block_states = leStates(state.states).toString('base64');
		else if (!state && x.meta !== 0) o.meta = x.meta;
	} else if ('tag' in x) o.tag = x.tag;
	else [o.molang_expression, o.molang_version] = [x.molang_expression, x.molang_version];
	if (x.count !== 1) o.count = x.count;
	return o;
}

const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
// PHP's json_encode with no flags, which escapes slashes and every non-ASCII character.
const phpJson = (v) => JSON.stringify(v).replace(/\//g, '\\/').replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const byBytes = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// The generator's order within a file: each entry's json_encode with its keys sorted, plus a
// letter counting its duplicates, compared byte by byte.
function sortRecipes(entries) {
	const seen = new Map();
	return entries.map(sortKeys).map((e) => { const k = phpJson(e); seen.set(k, (seen.get(k) || 0) + 1); return [k + String.fromCharCode(96 + seen.get(k)), e]; }).sort(([a], [b]) => byBytes(a, b)).map(([, e]) => e);
}

// Each recipes/ file the generator would write from the packet, by its rules.
function recipes(c, item, ing) {
	const out = {};
	const add = (type, e) => (out[`recipes/${type}.json`] ||= []).push(e);
	const unlock = (r) => (r.unlocking && r.unlocking.length ? { unlockingIngredients: r.unlocking.map(ing) } : {});
	const shaped = (r) => {
		const keys = new Map();
		const input = {};
		const shape = r.input.map((row) => row.map((x) => {
			if (!x) return ' ';
			const j = ing(x);
			const h = JSON.stringify(j);
			if (!keys.has(h)) input[keys.set(h, String.fromCharCode(65 + keys.size)).get(h)] = j;
			return keys.get(h);
		}).join(''));
		return { block: r.block, input, output: r.output.map(item), priority: r.priority, shape, ...unlock(r) };
	};
	for (const t of ['shaped_crafting', 'shaped_chemistry']) for (const r of c[t]) add(r.symmetric ? t : `${t}_asymmetric`, shaped(r));
	for (const t of ['shapeless_crafting', 'shapeless_shulker_box', 'shapeless_chemistry']) for (const r of c[t]) add(t, { block: r.block, input: r.input.map(ing), output: r.output.map(item), priority: r.priority, ...unlock(r) });
	for (const r of c.special_hardcoded) add('special_hardcoded', r);
	const smithing = (r) => ({ addition: ing(r.addition), block: r.block, input: ing(r.input), template: ing(r.template) });
	for (const r of c.smithing) add('smithing', { ...smithing(r), output: item(r.output) });
	for (const r of c.smithing_trim) add('smithing_trim', smithing(r));
	for (const r of c.potion_type) add('potion_type', { ingredient: ing(r.ingredient), input: ing(r.input), output: item(r.output) });
	for (const r of c.potion_container_change) add('potion_container_change', { ingredient: ing(r.ingredient), input_item_name: r.input, output_item_name: r.output });
	return Object.fromEntries(Object.entries(out).map(([f, es]) => [f, sortRecipes(es)]));
}

// For explanation only, never a MATCH: the entries each side has that the other lacks.
function unmatched(got, ours) {
	const left = new Map();
	for (const k of ours.map((x) => phpJson(sortKeys(x)))) left.set(k, (left.get(k) || 0) + 1);
	const extra = got.map((x) => phpJson(sortKeys(x))).filter((k) => !(left.get(k) > 0 && left.set(k, left.get(k) - 1)));
	const missing = [...left].filter(([, n]) => n > 0);
	return `entries: capture ${got.length}, ours ${ours.length}; ${extra.length} only in the capture, ${missing.reduce((n, [, c]) => n + c, 0)} only in ours${extra.length ? `, first ${extra[0].slice(0, 120)}` : ''}${missing.length ? `; first of ours ${missing[0][0].slice(0, 120)}` : ''}`;
}

// required_item_list.json from ItemRegistryPacket's entries: keyed by name in byte order, as
// PHP's ksort leaves it, with component_nbt only where the entry has one. A name sent twice
// would lose an entry, so it stops the derivation.
function itemList(items) {
	const names = items.map((e) => e.name);
	const twice = names.find((n, i) => names.indexOf(n) !== i);
	if (twice !== undefined) throw new Error(`ItemRegistryPacket names ${twice} twice`);
	return Object.fromEntries([...items].sort((a, b) => byBytes(a.name, b.name)).map((e) => [e.name, { runtime_id: e.runtime_id, component_based: e.component_based, version: e.version, ...(e.component_nbt ? { component_nbt: e.component_nbt } : {}) }]));
}

// PHP's json_encode with JSON_PRETTY_PRINT, the form BedrockData's JSON files take, and a
// final newline.
const phpPrettyJson = (v) => `${JSON.stringify(v, null, 4).replace(/\//g, '\\/').replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}\n`;

// Each file's packet and the value derived from the dump: JSON, or a sha256 for an NBT file.
function derive(d, blocks, ours = { recipes: [], lookup: () => null }) {
	const rows = {
		'required_item_list.json': ['ItemRegistryPacket', d.items && itemList(d.items)],
		'data_driven_blocks.nbt': ['StartGamePacket', d.start_game && d.start_game.data_driven_blocks],
		'biome_definitions.json': ['BiomeDefinitionListPacket', d.biomes],
		'entity_identifiers.nbt': ['AvailableActorIdentifiersPacket', d.actors],
		'jigsaw_structures_data.nbt': ['JigsawStructureDataPacket', d.jigsaw],
		'voxel_shapes.json': ['VoxelShapesPacket', d.voxel_shapes && { nameMap: d.voxel_shapes.nameMap, shapes: d.voxel_shapes.shapes }],
	};
	for (const c of Object.values(CATEGORIES)) rows[`creative/${c}.json`] = ['CreativeContentPacket', d.creative && []];
	const item = (s) => itemJson(s, (id, name) => blocks.resolve(id, 'CreativeContentPacket', name));
	if (d.creative) d.creative.groups.forEach((g, i) => (rows[`creative/${CATEGORIES[g.category] || `category ${g.category}`}.json`] ||= ['CreativeContentPacket', []])[1].push({ group_icon: item(g.icon), group_name: g.name, items: d.creative.items.filter((x) => x.group === i).map((x) => item(x.item)) }));
	// A recipe file only one side has is a MISMATCH: absent from ours, or empty in the capture.
	const got = d.crafting && recipes(d.crafting, (s) => itemJson(s, (id, name) => blocks.resolve(id, 'CraftingDataPacket', name)), (x) => ingredientJson(x, ours.lookup));
	for (const f of [...new Set([...ours.recipes, ...Object.keys(got || {})])].sort()) rows[f] = ['CraftingDataPacket', got && (got[f] || [])];
	return rows;
}

const show = (v) => (v === undefined ? 'absent' : JSON.stringify(v).slice(0, 80));
function diff(a, b, at, out) {
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		if (Array.isArray(a) && a.length !== b.length) out.push(`${at}: length capture ${a.length}, ours ${b.length}`);
		for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) diff(a[k], b[k], `${at}${Array.isArray(a) ? `[${k}]` : `.${k}`}`, out);
	} else if (a !== b) out.push(`${at}: capture ${show(a)}, ours ${show(b)}`);
	return out;
}

// For explanation only, never a MATCH: whether the capture's creative items are ours with
// some left out, in our order.
function leftOut(got, ours) {
	const key = (x) => (typeof x === 'string' ? x : JSON.stringify(Object.fromEntries(Object.entries(x).sort())));
	const [a, b] = [got, ours].map((gs) => gs.flatMap((g) => g.items.map(key)));
	let j = 0;
	const extra = a.filter((x) => { const k = b.indexOf(x, j); if (k < 0) return true; j = k + 1; return false; });
	return `items: capture ${a.length}, ours ${b.length}; ${a.length - extra.length} are ours in our order, ${b.length - a.length + extra.length} of ours are not among them, ${extra.length} are not ours in that order${extra.length ? `, first ${extra[0].slice(0, 80)}` : ''}`;
}

function compare(d, dataDir) {
	const canonical = samples.readStateList(fs.readFileSync(path.join(dataDir, 'canonical_block_states.nbt')));
	const blocks = resolver(d.start_game ? d.start_game.hashes : null, canonical);
	const json = (f) => JSON.parse(fs.readFileSync(path.join(dataDir, f), 'utf8'));
	const ours = { recipes: fs.readdirSync(path.join(dataDir, 'recipes')).filter((f) => f.endsWith('.json')).map((f) => `recipes/${f}`), lookup: metaLookup(canonical, json('block_state_meta_map.json'), json('block_id_to_item_id_map.json')) };
	const rows = Object.entries(derive(d, blocks, ours)).map(([file, [packet, got]]) => {
		const p = path.join(dataDir, file);
		if (got === undefined || got === null) return { file, packet, diffs: [`${packet} is not in the capture`] };
		if (!fs.existsSync(p)) return { file, packet, diffs: ['not in packages/bedrock-data'] };
		const ours = file.endsWith('.nbt') ? crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') : JSON.parse(fs.readFileSync(p, 'utf8'));
		if (typeof ours === 'string') return { file, packet, diffs: got === ours ? [] : [`sha256 capture ${got}, ours ${ours}`] };
		return { file, packet, diffs: diff(got, ours, '', []), note: file.startsWith('creative/') ? leftOut(got, ours) : file.startsWith('recipes/') ? unmatched(got, ours) : null };
	});
	if (!d.start_game) rows.push({ file: 'block network IDs', packet: 'StartGamePacket', diffs: ['no StartGamePacket, so no rule for them is known'] });
	if (!d.crafting) rows.push({ file: 'block network IDs', packet: 'CraftingDataPacket', diffs: ['CraftingDataPacket is not in the capture, so its block network IDs are not accounted for'] });
	if (d.unknown.length) rows.push({ file: 'capture', packet: 'any', diffs: [`packet IDs packages/bedrock-protocol does not know: ${d.unknown.join(', ')}`] });
	const unresolved = Object.values(blocks.seen).flat().filter((x) => x !== null);
	return { match: !unresolved.length && rows.every((r) => !r.diffs.length), rows, blocks: { ...blocks, unresolved } };
}

function render(r, header, d) {
	const lines = [header];
	if (d.start_game) lines.push(`StartGamePacket: experiments ${JSON.stringify(d.start_game.experiments)}, education features ${d.start_game.education}`);
	lines.push(`block network IDs: ${r.blocks.rule}`);
	const sent = { CreativeContentPacket: d.creative, CraftingDataPacket: d.crafting };
	for (const [p, ids] of Object.entries(r.blocks.seen)) {
		const bad = ids.filter((x) => x !== null);
		lines.push(!sent[p] ? `  ${p}: not in the capture` : `  ${p}: ${ids.length} IDs, ${ids.length - bad.length} became states of the item's own block, ${bad.length} did not${bad.length ? `: ${[...new Set(bad)].slice(0, 20).join(', ')}` : ''}`);
	}
	for (const x of r.rows) lines.push(`${x.diffs.length ? 'MISMATCH' : 'MATCH'} ${x.file} (${x.packet})${x.diffs.length ? `: ${x.diffs.length} differences` : ''}`, ...x.diffs.slice(0, 8).map((s) => `    ${s}`), ...(x.diffs.length && x.note ? [`  ${x.note}`] : []));
	return [...lines, r.match ? 'MATCH' : 'MISMATCH'].join('\n');
}

// The image's php.ini sets display_errors=1, which the CLI prints to stdout, where the JSON
// goes. So PHP's errors go to stderr, once, and a throwable's frames name no argument value.
const PHP_INI = ['display_errors=stderr', 'log_errors=0', 'zend.exception_ignore_args=1'];

function dockerArgs(capture, image, protocolDir = PROTOCOL_DIR) {
	return [
		'run', '--rm', '--init', '--name', `riftal_smoke_bds_decode_${process.pid}`, '--network', 'none', '-m', '1g', '--cpus', '1', '--entrypoint', 'php',
		'-v', `${path.resolve(protocolDir)}:/protocol:ro`, '-v', `${path.join(__dirname, 'decode.php')}:/tool/decode.php:ro`, '-v', `${path.resolve(capture)}:/capture.bin:ro`,
		image, '-d', 'memory_limit=1G', ...PHP_INI.flatMap((s) => ['-d', s]), '/tool/decode.php', AUTOLOAD, '/protocol', '/capture.bin',
	];
}

// The lines of decode.php's stderr that say why it stopped: PHP's own error lines, at most
// 4, then at most 8 frames of a throwable's trace, each printable ASCII and at most 240
// characters. Any other line could carry the capture's bytes, so none reaches the log.
function phpErrors(stderr) {
	const lines = String(stderr || '').split('\n').map((l) => l.replace(/[^\x20-\x7e]/g, '?').trimEnd().slice(0, 240));
	const errors = lines.filter((l) => /^(?:PHP )?(?:Fatal error|Recoverable fatal error|Parse error|Warning|Notice|Deprecated): /.test(l));
	return [...errors.slice(-4), ...lines.filter((l) => /^#\d+ /.test(l)).slice(0, 8)];
}

function parseArgs(args) {
	const { values: v } = util.parseArgs({ args, strict: true, options: { capture: { type: 'string' }, dump: { type: 'string' }, image: { type: 'string', default: IMAGE }, docker: { type: 'string', default: 'docker' }, 'data-dir': { type: 'string', default: path.join(pkg.REPO, 'packages', 'bedrock-data') }, 'protocol-dir': { type: 'string', default: PROTOCOL_DIR }, 'save-dump': { type: 'string' }, 'items-out': { type: 'string' }, 'blocks-out': { type: 'string' } } });
	if (!v.capture === !v.dump) throw new Error('give exactly one of --capture and --dump');
	if (v['items-out'] && v['blocks-out']) throw new Error('give at most one of --items-out and --blocks-out');
	// A result reaches packages/ only by a version run's own commit, so the tool never writes
	// a file in this repository.
	for (const k of ['items-out', 'blocks-out']) {
		if (!v[k]) continue;
		v[k] = path.resolve(v[k]);
		const rel = path.relative(pkg.REPO, v[k]);
		if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) throw new Error(`--${k} ${v[k]} is inside this repository`);
	}
	return v;
}

// BedrockData's voxel_shapes.json: two-space indents, no final newline, and each coordinate
// a float, so a whole one keeps its ".0". Coordinates are sixteenths, which a float32 holds
// exactly; any other value would print differently in PHP, so it stops the file.
function voxelShapesJson(v) {
	const fail = (m) => { throw new Error(m); };
	const F = (n) => (Number.isFinite(n) && Number.isInteger(n * 16) ? { __float: n } : fail(`voxel shape coordinate ${n} is not a sixteenth`));
	const shapes = v.shapes.map((s) => ({ cells: { storage: s.cells.storage, xSize: s.cells.xSize, ySize: s.cells.ySize, zSize: s.cells.zSize }, x: s.x.map(F), y: s.y.map(F), z: s.z.map(F) }));
	return JSON.stringify({ nameMap: v.nameMap, shapes }, null, 2).replace(/\{\s*"__float": (-?[0-9.e+-]+)\s*\}/g, (_, n) => (Number.isInteger(Number(n)) ? `${n}.0` : n));
}

const BLOCK_FILES = ['data_driven_blocks.nbt', 'voxel_shapes.json', 'biome_definitions.json', 'entity_identifiers.nbt', 'jigsaw_structures_data.nbt'];

// Writes the two files and says, per file core sends from these packets, whether ours is the
// same as the capture's; the other three are only checked, never written. A file the
// capture lacks, or ours lacks, differs.
function writeBlocks(d, out, dataDir) {
	if (!d.start_game || typeof d.start_game.data_driven_blocks_nbt !== 'string') throw new Error('StartGamePacket is not in the capture');
	if (!d.voxel_shapes) throw new Error('VoxelShapesPacket is not in the capture');
	const nbt = Buffer.from(d.start_game.data_driven_blocks_nbt, 'base64');
	if (crypto.createHash('sha256').update(nbt).digest('hex') !== d.start_game.data_driven_blocks) throw new Error('StartGamePacket block palette bytes do not match their sha256');
	const shapes = voxelShapesJson(d.voxel_shapes);
	fs.mkdirSync(out, { recursive: true });
	fs.writeFileSync(path.join(out, 'data_driven_blocks.nbt'), nbt);
	fs.writeFileSync(path.join(out, 'voxel_shapes.json'), shapes);
	const got = { 'data_driven_blocks.nbt': d.start_game.data_driven_blocks, 'entity_identifiers.nbt': d.actors, 'jigsaw_structures_data.nbt': d.jigsaw, 'biome_definitions.json': d.biomes };
	const same = (f) => {
		const p = path.join(dataDir, f);
		if (!fs.existsSync(p)) return false;
		if (f === 'voxel_shapes.json') return fs.readFileSync(p, 'utf8') === shapes;
		if (f.endsWith('.nbt')) return got[f] === crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
		return got[f] !== undefined && diff(got[f], JSON.parse(fs.readFileSync(p, 'utf8')), '', []).length === 0;
	};
	return [
		`StartGamePacket: ${Buffer.byteLength(d.start_game.data_driven_blocks_nbt, 'base64')} bytes of block palette; VoxelShapesPacket: ${d.voxel_shapes.shapes.length} shapes, ${d.voxel_shapes.custom} custom; written to ${out}`,
		...BLOCK_FILES.map((f) => `  ${f}: ${same(f) ? 'same as ours' : 'differs from ours'}`),
	].join('\n');
}

// Writes required_item_list.json from the dump's ItemRegistryPacket and says how its names
// differ from data-dir's in counts only.
function writeItems(d, out, dataDir) {
	if (!d.items) throw new Error('ItemRegistryPacket is not in the capture');
	const list = itemList(d.items);
	fs.mkdirSync(path.dirname(out), { recursive: true });
	fs.writeFileSync(out, phpPrettyJson(list));
	const oursFile = path.join(dataDir, 'required_item_list.json');
	const ours = fs.existsSync(oursFile) ? Object.keys(JSON.parse(fs.readFileSync(oursFile, 'utf8'))) : [];
	const got = Object.keys(list);
	return `required_item_list.json: ${got.length} items from ItemRegistryPacket, ${got.filter((n) => !ours.includes(n)).length} not in ours, ${ours.filter((n) => !(n in list)).length} of our ${ours.length} not among them, written to ${out}`;
}

// decode.php's JSON for a capture, and the ID of the image it ran in.
function decodeCapture(capture, tag, docker, run = spawnSync, protocolDir = PROTOCOL_DIR) {
	const id = run(docker, ['image', 'inspect', '--format', '{{.Id}}', tag], { encoding: 'utf8' });
	if (id.error || id.status !== 0 || !id.stdout.trim()) throw id.error || new Error(`no image ${tag}`);
	const args = dockerArgs(capture, id.stdout.trim(), protocolDir);
	const r = run('timeout', ['--kill-after=10', '300', docker, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'] });
	// A forced timeout can kill the docker CLI while the container runs on.
	run(docker, ['rm', '-f', args[args.indexOf('--name') + 1]], { stdio: 'ignore' });
	if (r.error) throw r.error;
	if (r.status !== 0) {
		const why = phpErrors(r.stderr);
		throw new Error(`decode.php exited ${r.status}${why.length ? `:\n  ${why.join('\n  ')}` : ', with no PHP error line on its stderr'}`);
	}
	return { image: id.stdout.trim(), text: r.stdout };
}

function main(argv, log = (s) => process.stdout.write(`${s}\n`), run = spawnSync) {
	const a = parseArgs(argv);
	let text = a.dump && fs.readFileSync(a.dump, 'utf8');
	let image = '';
	if (a.capture) {
		({ image, text } = decodeCapture(a.capture, a.image, a.docker, run, a['protocol-dir']));
		if (a['save-dump']) fs.writeFileSync(a['save-dump'], text);
	}
	const d = JSON.parse(text);
	const by = a['protocol-dir'] === PROTOCOL_DIR ? 'packages/bedrock-protocol' : `the package at ${a['protocol-dir']}`;
	const header = `${a.capture || a.dump}: ${d.records} records, decoded by ${by} ${d.version} (protocol ${d.protocol})${a.capture ? ` in ${a.image} (${image})` : ''}`;
	if (a['items-out']) {
		log(header);
		log(writeItems(d, a['items-out'], a['data-dir']));
		return 0;
	}
	if (a['blocks-out']) {
		log(header);
		log(writeBlocks(d, a['blocks-out'], a['data-dir']));
		return 0;
	}
	const r = compare(d, a['data-dir']);
	const v = JSON.parse(fs.readFileSync(path.join(a['data-dir'], 'protocol_info.json'), 'utf8')).version;
	log(render(r, `${header}, against packages/bedrock-data ${v.major}.${v.minor}.${v.patch}.${v.revision} (protocol ${v.protocol_version})`, d));
	return r.match ? 0 : 1;
}

if (require.main === module) {
	try { process.exitCode = main(process.argv.slice(2)); } catch (e) { process.stderr.write(`bds decode: ${e.message}\n`); process.exitCode = 2; }
}

module.exports = { IMAGE, AUTOLOAD, PROTOCOL_DIR, leStates, fnv1a32, blockHash, resolver, itemJson, metaLookup, ingredientJson, phpJson, phpPrettyJson, itemList, writeItems, voxelShapesJson, writeBlocks, sortRecipes, recipes, unmatched, derive, diff, leftOut, compare, dockerArgs, phpErrors, decodeCapture, parseArgs, main };
