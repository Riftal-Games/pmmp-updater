#!/usr/bin/env node
'use strict';

// The block upgrade schema of a version run, under the steward's ruling on #10,
// issuecomment-6868986975 section 1. Its BDS output is a blocks session (run.sh with blocks)
// of the new build on the level the old build's blocks-run.sh saved: BDS upgrades that level
// as it loads it, blocks-pack copies what it reads at each position of riftal:blocks into
// riftal:upgraded and its leftover row into COPY, and BDS saves those in its own NBT, the
// form both palettes are in. The pack's Script API keys are never compared with NBT: the API
// also gives properties BDS does not save, and can lack ones it does. Each position pairs the
// old level's state with the new build's saved one. A position not saved, a position the
// pack logged two ways, a state saved two ways, or one saved as a state the new build's own
// palette lacks, or as minecraft:unknown, is a MISMATCH, as is a schema that does not give
// back every pair. The one exception is a block the new build lacks entirely: BDS has no
// state to upgrade it to and saves its compound back as it found it, so a name the new
// palette holds no state of, every position of which was read back unchanged, is kept as
// saved, unpaired and with no schema entry (#10, issuecomment-7467013072). The paired and
// kept states must account for every old one. maxVersion is the new palette's highest
// version. The schema is written only on a MATCH, beside block-upgrade-report.txt.
//
// Usage: node tools/bds/blocks-upgrade.js --old <dir> --new <dir> --session <dir> [--out <json>]
//   --old and --new are record.js --blocks outputs; --session holds the session's placed.log
//   and session-level, the level run.sh saved.

const fs = require('fs');
const path = require('path');
const util = require('util');
const leveldb = require('./leveldb');
const samples = require('./samples');
const pkg = require('../lib/packages');

const [STRUCTURE, UPGRADED] = ['riftal:blocks', 'riftal:upgraded'];
// blocks-pack's LEFTOVER, the first block of its row, and COPY, where it copies that row.
const LEFTOVER = { x: 16, y: 260, z: -48 };
const COPY = { ...LEFTOVER, z: LEFTOVER.z + 2 };
const [OLD, NEW] = ['1.26.60.6', /^1\.26\.70\.\d+$/];
const [AIR, UNKNOWN] = ['minecraft:air', 'minecraft:unknown'];
const TYPES = { 1: 'b', 3: 'i', 8: 's' };
const TAGS = { b: 'byte', i: 'int', s: 'string' };

const fail = (m) => { throw new Error(`blocks-upgrade: ${m}`); };
const buildOf = (dir) => path.basename(path.resolve(dir));
const key = samples.stateKey;
const pos = (where, { x, y, z }) => `${where} ${x},${y},${z}`;
const byName = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);
const field = (c, k) => c.find((x) => x[0] === k)?.[2] ?? fail(`a state has no ${k}`);

function parseArgs(args) {
	const s = { type: 'string' };
	const { values: v } = util.parseArgs({ args, strict: true, options: { old: s, new: s, session: s, out: s } });
	if (!v.old || !v.new || !v.session) fail('give --old, --new and --session');
	if (buildOf(v.old) !== OLD) fail(`--old is ${buildOf(v.old)}, not ${OLD}, the build our file was made from`);
	if (!NEW.test(buildOf(v.new))) fail(`--new is ${buildOf(v.new)}, not 1.26.70.<n>`);
	const out = path.resolve(v.out || path.join(v.session, 'block-upgrade-schema.json'));
	// A schema reaches packages/ only by a version run's own commit, and preview data never
	// merges, so the tool never writes in this repository.
	const rel = path.relative(pkg.REPO, out);
	if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) fail(`--out ${out} is inside this repository`);
	return { ...v, out };
}

const state = (c) => {
	const name = field(c, 'name');
	return { name, states: field(c, 'states').map(([k, t, v]) => [k, TYPES[t] || fail(`${name} state ${k} has tag type ${t}`), v]) };
};

// blocks-pack names a permutation by its type ID and getAllStates() as JSON, where a byte
// state is a bool.
function packState(s) {
	const at = s.indexOf('{');
	if (at < 1) fail(`${s} is not a key blocks-pack logs`);
	const states = Object.entries(JSON.parse(s.slice(at))).map(([k, v]) => (typeof v === 'boolean' ? [k, 'b', Number(v)] : [k, typeof v === 'number' ? 'i' : 's', v]));
	return { name: s.slice(0, at), states };
}

// Layer 0 of a template's block_indices, one palette index a block. A level BDS saved holds
// a list of int arrays, one a layer, and a .mcstructure file a list of int lists.
function layer0(root, name) {
	const v = leveldb.get(root, 'structure', 'block_indices');
	const [t, layers] = Array.isArray(v) ? v : [];
	if (!Array.isArray(layers)) fail(`${name}'s block_indices is not a list`);
	const first = layers[0];
	if (t === 11 && Array.isArray(first)) return first;
	if (t === 9 && first?.[0] === 3) return first[1];
	const entry = first === undefined ? 'with no first entry' : `its first entry ${Array.isArray(first) ? `${first.length} long` : `a ${typeof first}`}`;
	return fail(`${name}'s block_indices is a list of tag type ${t}, ${layers.length} long, ${entry}, not a list of int arrays or int lists`);
}

// A saved level as position to compound: each block of the template name by its index, x
// then y then z with z fastest, and the row at row up to its first air, each by its place in
// the leftover row.
function level(db, name = STRUCTURE, row = LEFTOVER) {
	const keys = [...db.keys()].filter((k) => k.startsWith('structuretemplate_') && k.endsWith(name));
	if (keys.length !== 1) fail(`the level holds ${keys.length} templates named ${name}, not one`);
	const root = leveldb.nbt(db.get(keys[0]), 0)[0];
	const [, [, sy, sz]] = leveldb.get(root, 'size');
	const [, list] = leveldb.get(root, 'structure', 'palette', 'default', 'block_palette');
	const indices = layer0(root, name);
	const out = new Map();
	indices.forEach((n, i) => {
		if (n >= list.length) fail(`block ${i} of ${name} names palette entry ${n} of ${list.length}`);
		if (n >= 0) out.set(pos('structure', { x: Math.floor(i / (sy * sz)), y: Math.floor(i / sz) % sy, z: i % sz }), list[n]);
	});
	const { x, y, z } = row;
	const [blocks] = leveldb.subChunks(db).get(`${x >> 4},${y >> 4},${z >> 4}`) || [];
	for (let j = 0; blocks && j < 16 - (x & 15); j++) {
		const c = blocks[(((x + j) & 15) << 8) | ((z & 15) << 4) | (y & 15)];
		if (field(c, 'name') === AIR) break;
		out.set(pos('level', { ...LEFTOVER, x: LEFTOVER.x + j }), c);
	}
	return out;
}

// What the new build saved at each position, from the session's level, and the session's
// errors: each RIFTAL_ERROR, and a position the pack logged as read as two keys.
function session(dir) {
	const [keys, errors] = [new Map(), []];
	for (const l of fs.readFileSync(path.join(dir, 'placed.log'), 'utf8').split('\n')) {
		if (l.includes('RIFTAL_ERROR')) errors.push(`the session logged ${l.slice(l.indexOf('RIFTAL_ERROR')).trimEnd()}`);
		const m = /RIFTAL_PLACED (\{.*\})\s*$/.exec(l);
		if (!m) continue;
		const p = JSON.parse(m[1]);
		const where = p.structure ? pos('structure', p.structure) : p.level ? pos('level', p.level) : fail(`a RIFTAL_PLACED line names no source: ${m[1]}`);
		const k = key(packState(p.key));
		if (keys.has(where) && keys.get(where) !== k) errors.push(`${where} was logged as ${keys.get(where)} and as ${k}`);
		keys.set(where, k);
	}
	const db = path.join(dir, 'session-level', 'db');
	if (!fs.existsSync(db)) fail(`no level saved by the session at ${db}`);
	const read = new Map([...level(leveldb.read(db), UPGRADED, COPY)].map(([where, c]) => [where, state(c)]));
	return { read, errors };
}

const tag = ([, t, v]) => ({ [TAGS[t]]: v });
const props = (states) => (states.length ? Object.fromEntries([...states].sort(byName).map((s) => [s[0], tag(s)])) : null);
const canon = (name, states) => `${name}${JSON.stringify(Object.entries(states || {}).sort(byName))}`;

// pmmp's BlockStateUpgrader on one state, for the parts derive() writes: a remapped state
// whose oldState it holds wins, otherwise properties are added, removed and the name
// renamed, each keyed by the old name.
function apply(schema, s) {
	const own = props(s.states) || {};
	const same = (k, v) => JSON.stringify(own[k]) === JSON.stringify(v);
	for (const r of schema.remappedStates?.[s.name] || []) {
		if (Object.entries(r.oldState || {}).every(([k, v]) => same(k, v))) return canon(r.newName, r.newState);
	}
	const states = { ...own };
	for (const [k, v] of Object.entries(schema.addedProperties?.[s.name] || {})) if (!Object.hasOwn(states, k)) states[k] = v;
	for (const k of schema.removedProperties?.[s.name] || []) delete states[k];
	return canon(schema.renamedIds?.[s.name] ?? s.name, states);
}

// Per old block with any state BDS changed: a rename to its one new name, the properties
// every new state gains and those every new state lost, if those give every pair. Otherwise
// each of its states is remapped whole, those with more properties first, so a state's own
// entry is the first whose oldState it holds.
function derive(pairs, version) {
	const out = { renamedIds: {}, addedProperties: {}, removedProperties: {}, remappedStates: {}, how: {} };
	const blocks = new Map();
	for (const p of pairs) (blocks.get(p.old.name) || blocks.set(p.old.name, []).get(p.old.name)).push(p);
	for (const [name, ps] of [...blocks].sort(byName)) {
		if (ps.every((p) => key(p.old) === key(p.now))) continue;
		const names = new Set(ps.map((p) => p.now.name));
		const keys = (side) => new Set(ps.flatMap((p) => p[side].states.map(([k]) => k)));
		const [was, now] = [keys('old'), keys('now')];
		const t = { renamedIds: {}, addedProperties: {}, removedProperties: {} };
		if (names.size === 1 && !names.has(name)) t.renamedIds[name] = [...names][0];
		const added = [...now].filter((k) => !was.has(k)).map((k) => ps.map((p) => p.now.states.find((s) => s[0] === k)).find(Boolean));
		if (added.length) t.addedProperties[name] = props(added);
		const removed = [...was].filter((k) => !now.has(k)).sort();
		if (removed.length) t.removedProperties[name] = removed;
		if (ps.every((p) => apply(t, p.old) === canon(p.now.name, props(p.now.states)))) {
			for (const k of Object.keys(t)) Object.assign(out[k], t[k]);
			out.how[name] = [t.renamedIds[name] && `renamed to ${t.renamedIds[name]}`, added.length && `added ${Object.keys(t.addedProperties[name]).join(', ')}`, removed.length && `removed ${removed.join(', ')}`].filter(Boolean).join('; ');
		} else {
			out.remappedStates[name] = [...ps].sort((a, b) => b.old.states.length - a.old.states.length).map((p) => ({ oldState: props(p.old.states), newName: p.now.name, newState: props(p.now.states) }));
			out.how[name] = `${ps.length} states remapped whole`;
		}
	}
	const schema = { maxVersionMajor: version >>> 24, maxVersionMinor: (version >> 16) & 0xff, maxVersionPatch: (version >> 8) & 0xff, maxVersionRevision: version & 0xff };
	for (const k of ['renamedIds', 'addedProperties', 'removedProperties', 'remappedStates']) if (Object.keys(out[k]).length) schema[k] = out[k];
	return { schema, how: out.how };
}

function check(old, read, palette) {
	const [pairs, problems, kept] = [new Map(), [], new Map()];
	const have = new Set([...palette.values()].map((c) => key(state(c))));
	const names = new Set([...palette.values()].map((c) => state(c).name));
	const states = [...old].map(([where, c]) => [where, state(c)]);
	const lacked = new Map();
	for (const [where, s] of states) {
		if (names.has(s.name) || s.name === UNKNOWN) continue;
		const now = read.get(where);
		lacked.set(s.name, (lacked.get(s.name) ?? true) && Boolean(now) && key(now) === key(s));
	}
	for (const [where, s] of states) {
		const now = read.get(where);
		if (lacked.get(s.name)) (kept.get(s.name) || kept.set(s.name, new Set()).get(s.name)).add(key(s));
		else if (!now) problems.push(`${key(s)} at ${where} was not read, so BDS is not shown to upgrade it`);
		else if (pairs.has(key(s)) && key(pairs.get(key(s)).now) !== key(now)) problems.push(`${key(s)} was read as ${key(pairs.get(key(s)).now)} and as ${key(now)}`);
		else if (!have.has(key(now)) || (now.name === UNKNOWN && s.name !== UNKNOWN)) problems.push(`${key(s)} at ${where} was read as ${key(now)}, which the new build's palette does not hold as a block`);
		else pairs.set(key(s), { old: s, now });
	}
	for (const where of read.keys()) if (!old.has(where)) problems.push(`${where} was read, and the old level holds nothing there`);
	const total = new Set(states.map(([, s]) => key(s))).size;
	const saved = [...kept].sort(byName).map(([n, ks]) => [n, ks.size]);
	const left = total - pairs.size - saved.reduce((n, [, k]) => n + k, 0);
	if (left) problems.push(`${left} of ${total} old states are neither paired nor kept as saved`);
	return { pairs: [...pairs.values()], problems, kept: saved, total };
}

function main(argv, log = (s) => process.stdout.write(`${s}\n`)) {
	const a = parseArgs(argv);
	const [old, palette] = [a.old, a.new].map((d) => level(leveldb.read(path.join(d, 'level', 'db'))));
	const { read, errors } = session(a.session);
	const { pairs, problems, kept, total } = check(old, read, palette);
	const version = [...palette.values()].reduce((m, c) => Math.max(m, field(c, 'version')), 0);
	const { schema, how } = derive(pairs, version);
	for (const p of pairs) if (apply(schema, p.old) !== canon(p.now.name, props(p.now.states))) problems.push(`${key(p.old)} upgrades by the schema to ${apply(schema, p.old)}, and BDS read ${key(p.now)}`);
	const match = !errors.length && !problems.length;
	fs.rmSync(a.out, { force: true });
	if (match) fs.writeFileSync(a.out, `${JSON.stringify(schema, null, 4)}\n`);
	const failed = [...errors, ...problems];
	const saved = kept.reduce((n, [, k]) => n + k, 0);
	const text = [
		`BDS ${buildOf(a.new)} upgrading BDS ${OLD}'s level, read in ${path.resolve(a.session)}: ${pairs.length} of ${total} states paired${saved ? `, ${saved} kept as saved` : ''}, version ${schema.maxVersionMajor}.${schema.maxVersionMinor}.${schema.maxVersionPatch}.${schema.maxVersionRevision}`,
		failed.length ? `run: MISMATCH (${failed.length})` : 'run: holds',
		...failed.map((s) => `  ${s}`),
		...(kept.length ? [`kept as saved, blocks the new build lacks (${kept.length}):`, ...kept.map(([n, k]) => `  ${n}: ${k} ${k === 1 ? 'state' : 'states'}`)] : []),
		`by block (${Object.keys(how).length}):`,
		...Object.entries(how).map(([n, h]) => `  ${n}: ${h}`),
		match ? `MATCH, written to ${a.out}` : 'MISMATCH, nothing written',
	].join('\n');
	fs.writeFileSync(path.join(path.dirname(a.out), 'block-upgrade-report.txt'), `${text}\n`);
	log(text);
	return match ? 0 : 1;
}

if (require.main === module) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		process.stderr.write(`bds blocks-upgrade: ${e.message}\n`);
		process.exitCode = 2;
	}
}

module.exports = { OLD, NEW, UPGRADED, COPY, pos, parseArgs, packState, level, session, apply, derive, check, main };
