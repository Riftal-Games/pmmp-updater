#!/usr/bin/env node
'use strict';

// Stage 3's comparison for canonical_block_states.nbt, under the steward's ruling on #10,
// issuecomment-6868986975 section 1. It reads two `record.js --blocks` outputs,
// <cache>/blocks/<build>/, and our file. A build's state set is the structure palette
// blocks-pack saved, plus each leftover the pack set in the level instead, as the saved
// level holds it. The target's sent IDs come from the block updates in its capture.
// blocks-delta.build() places the states and checks items a to d and f. With --control the
// target is BDS 1.26.63.1, and item e holds only if the result is our file entry for entry.
//
// A state the pack read back as another is never kept, whatever BDS sent at its slot. A
// state may be placed at several slots, set at one and, in blocks-pack's second pass, placed
// from a structure at others; it is kept at each slot that keeps it, and build() refuses it
// under item b if two of them were sent as two IDs. A block the pack set around a slot to
// support it is a RIFTAL_SUPPORT line, never a RIFTAL_PLACED one, so no update at its
// position is read, and a support at any slot is a run MISMATCH.
// A state counts as kept when every layer 0 update at its slot names one ID. At slot 0,
// where the pack sets one block and then air, the last update there is air's and the rest
// the first block's, and fewer than two updates keep neither. An ID two states were sent as
// is evidence for neither, so neither counts as sent. The result is written only on a
// MATCH, beside blocks-report.txt. Without --dump, decode.php runs on the target's
// capture.bin, so run it where docker is local, as inspect.js says.
//
// On a 1.26.70 target, a changed block's states BDS did not keep may take the IDs the
// layout rule gives them, by blocks-layout.derive() under the steward's ruling on #10,
// issuecomment-7465303526. sent() collects BDS's first update at every slot of every pass
// for ii's test. With --control the run derives nothing and fails on any block v's
// leave-out decides differently from our file.
//
// The control's capture is protocol 2225 and decodes with the 2225 package we ship, read
// from a pinned main commit, under the steward's ruling on #78, issuecomment-7331072244:
// this repository's own package may lay out the version in progress, and hard rule 2 gives
// a package one layout only.
//
// Usage: node tools/bds/blocks-compare.js --new <dir> --old <dir> [--control] [--base <nbt>]
//   [--out <nbt>] [--dump <json>] [--image <image>] [--docker <command>]

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const util = require('util');
const { spawnSync } = require('child_process');
const decode = require('./decode');
const delta = require('./blocks-delta');
const layout = require('./blocks-layout');
const leveldb = require('./leveldb');
const samples = require('./samples');
const upgrade = require('./blocks-upgrade');
const pkg = require('../lib/packages');

const BASE = path.join(pkg.REPO, 'packages', 'bedrock-data', 'canonical_block_states.nbt');
const STRUCTURE = 'riftal:blocks';
// The builds the ruling names: our file's own, the control's, and the target's.
const [OLD, CONTROL, TARGET] = ['1.26.60.6', '1.26.63.1', /^1\.26\.70\.\d+$/];

// A main commit whose packages/bedrock-protocol is protocol 2225, the layout 1.26.63.1 sends.
const SHIPPED = { sha: 'b52e3f95f92e478c87b04a03c2ce5bcabb5d2c62', protocol: 2225 };

const fail = (m) => { throw new Error(`blocks-compare: ${m}`); };
const buildOf = (dir) => path.basename(path.resolve(dir));

// SHIPPED's packages/bedrock-protocol, written under into by git archive, so nothing in the
// checkout changes. The job's checkout is shallow, so a pin it lacks is fetched from origin.
function exportShipped(into, run) {
	const ok = (r) => !r.error && r.status === 0;
	const git = (...args) => run('git', ['-C', pkg.REPO, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 });
	if (!ok(git('cat-file', '-e', `${SHIPPED.sha}^{commit}`)) && !ok(git('fetch', '--no-tags', '--depth=1', 'origin', SHIPPED.sha))) fail(`main commit ${SHIPPED.sha} is not in this clone and origin did not give it, so the control has no 2225 package to decode with`);
	const tar = path.join(into, 'bedrock-protocol.tar');
	if (!ok(git('archive', '--format=tar', '-o', tar, SHIPPED.sha, 'packages/bedrock-protocol'))) fail(`git archive of packages/bedrock-protocol at ${SHIPPED.sha} failed`);
	if (!ok(run('tar', ['-xf', path.basename(tar)], { cwd: into, stdio: 'ignore', timeout: 120000 }))) fail(`${tar} did not unpack`);
	const dir = path.join(into, 'packages', 'bedrock-protocol');
	const { protocol } = pkg.readProtocolInfo(path.join(dir, 'src'));
	if (protocol !== SHIPPED.protocol) fail(`packages/bedrock-protocol at ${SHIPPED.sha} is protocol ${protocol}, not ${SHIPPED.protocol}`);
	return dir;
}

// The control's capture decoded with SHIPPED's package, and a target's with ours. In the job
// the export goes under RUNNER_TEMP, beside the capture, where the same docker daemon mounts
// it, and no outcome of the decode leaves it behind.
function decodeTarget(a, run) {
	if (!a.control) return decode.decodeCapture(path.join(a.new, 'capture.bin'), a.image, a.docker, run);
	const into = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'riftal-shipped-protocol-'));
	try {
		// mkdtemp makes it 0700, and the image's PHP may run as another user.
		fs.chmodSync(into, 0o755);
		return { ...decode.decodeCapture(path.join(a.new, 'capture.bin'), a.image, a.docker, run, exportShipped(into, run)), shipped: SHIPPED.sha };
	} finally {
		fs.rmSync(into, { recursive: true, force: true });
	}
}

function parseArgs(args) {
	const options = { new: {}, old: {}, base: { default: BASE }, out: {}, dump: {}, image: { default: decode.IMAGE }, docker: { default: 'docker' } };
	for (const o of Object.values(options)) o.type = 'string';
	const { values: v } = util.parseArgs({ args, strict: true, options: { ...options, control: { type: 'boolean', default: false } } });
	if (!v.new || !v.old) fail('give --new and --old, each a record.js --blocks output directory');
	if (buildOf(v.old) !== OLD) fail(`--old is ${buildOf(v.old)}, not ${OLD}, the build our file was made from`);
	if (v.control ? buildOf(v.new) !== CONTROL : !TARGET.test(buildOf(v.new))) fail(`--new is ${buildOf(v.new)}, not ${v.control ? CONTROL : '1.26.70.<n>'}`);
	const out = path.resolve(v.out || path.join(v.new, 'canonical_block_states.nbt'));
	// Preview data never merges, and a result reaches packages/ only by a version run's own
	// commit, so the tool never writes or removes a file in this repository.
	const rel = path.relative(pkg.REPO, out);
	if (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) fail(`--out ${out} is inside this repository`);
	return { ...v, out };
}

// blocks-pack names a permutation by its type ID and getAllStates() as JSON, where a byte
// state is a bool.
function packName(s) {
	const at = s.indexOf('{');
	return at < 1 ? fail(`${s} is not a key blocks-pack logs`) : s.slice(0, at);
}

function packKey(s) {
	const name = packName(s);
	const states = Object.entries(JSON.parse(s.slice(name.length))).map(([k, v]) => (typeof v === 'boolean' ? [k, 'b', Number(v)] : [k, typeof v === 'number' ? 'i' : 's', v]));
	return samples.stateKey({ name, states });
}

// Each RIFTAL_ line of a log the BDS runs wrote, as its kind and its JSON or null.
function lines(file) {
	return fs.readFileSync(file, 'utf8').split('\n').flatMap((l) => {
		const m = /RIFTAL_([A-Z_]+)(?: (.+))?$/.exec(l.trimEnd());
		if (!m) return [];
		try {
			return [[m[1], m[2] === undefined ? null : JSON.parse(m[2])]];
		} catch {
			return fail(`${file} has a RIFTAL_${m[1]} line that is not JSON`);
		}
	});
}

// A build's states: its structure palette, then the leftover row as the level stores it,
// with `at`, each position blocks-pack reads, and `row`, the row's positions. A leftover is
// its cell in the row, matched to the SAVED line by name only, since BDS stores some blocks
// without a state the Script API reports, such as structure_void's structure_void_type.
function palette(dir) {
	const file = path.join(dir, 'blocks.log');
	const saved = lines(file).filter(([k]) => k === 'SAVED');
	if (saved.length !== 1) fail(`${file} holds ${saved.length} RIFTAL_SAVED lines, not one`);
	const [{ structure, leftover }] = saved.map(([, v]) => v);
	const db = leveldb.read(path.join(dir, 'level', 'db'));
	const keys = [...db.keys()].filter((k) => k.startsWith('structuretemplate_') && k.endsWith(STRUCTURE));
	if (keys.length !== 1) fail(`${dir}'s level holds ${keys.length} templates named ${STRUCTURE}, not one`);
	const [, list] = leveldb.get(leveldb.nbt(db.get(keys[0]), 0)[0], 'structure', 'palette', 'default', 'block_palette');
	if (list.length !== structure) fail(`${dir}'s structure palette holds ${list.length} states, and the pack saved ${structure}`);
	const at = upgrade.level(db);
	const row = [...at].filter(([where]) => where.startsWith('level '));
	if (row.length !== leftover.length) fail(`${dir}'s leftover row holds ${row.length} blocks, and the pack set ${leftover.length}`);
	row.forEach(([where, c], j) => {
		if (leveldb.get(c, 'name') !== packName(leftover[j])) fail(`${dir}'s level holds ${leveldb.get(c, 'name')} at ${where}, where the pack set ${leftover[j]}`);
	});
	return { states: [...list, ...row.map(([, c]) => c)], leftover, at, row: row.map(([where]) => where) };
}

// The states BDS kept when placed, each with the ID it sent, as build() takes them. kept
// counts them by how the pack placed them, set if it names no way. firsts gathers, by state,
// the first update at each slot the state was placed at, kept there or not.
function sent(dir, dump, now, problems, notKept, kept = new Map(), firsts = new Map()) {
	const file = path.join(dir, 'placed.log');
	const ls = lines(file);
	const placed = ls.filter(([k]) => k === 'PLACED').map(([, v]) => v);
	const all = ls.filter(([k]) => k === 'PLACED_ALL');
	if (dump.start_game?.hashes !== false) problems.push('the capture has no StartGamePacket with sequential block network IDs');
	for (const [, v] of ls.filter(([k]) => k === 'ERROR')) problems.push(`the pack logged RIFTAL_ERROR ${(v && typeof v === 'object' ? v.message : v) ?? ''}`.trim());
	if (all.length !== 1 || all[0][1]?.placed !== placed.length) problems.push(`${file} holds ${placed.length} RIFTAL_PLACED lines, and no RIFTAL_PLACED_ALL counts them`);
	// Each PLACED line names the position the pack read its block from, and the state is the
	// level's compound there. The pack's key is kept for messages only.
	const source = (p) => (p.structure ? upgrade.pos('structure', p.structure) : p.level ? upgrade.pos('level', p.level) : 'no source');
	// The pack stops its leftover row at the first air, so a leftover it never placed is named
	// here rather than left to item a.
	now.row.forEach((where, j) => {
		if (!placed.some((p) => source(p) === where)) problems.push(`${now.leftover[j]} is a leftover the pack never placed`);
	});

	const pos = ({ x, y, z }) => `${x},${y},${z}`;
	const [slots, updates] = [new Map(), new Map()];
	const at = (m, k) => m.get(k) || m.set(k, []).get(k);
	for (const p of placed) if (!at(slots, pos(p.at)).some(([k]) => k === p.key)) at(slots, pos(p.at)).push([p.key, source(p), p.how]);
	const supports = new Set(ls.filter(([k]) => k === 'SUPPORT').map(([, v]) => pos(v.at)));
	for (const where of slots.keys()) if (supports.has(where)) problems.push(`${where} is a slot the pack also set a support at`);
	for (const [x, y, z, id, , layer] of dump.block_updates || []) if (layer === 0) at(updates, pos({ x, y, z })).push(id);
	const held = new Map(ls.filter(([k]) => k === 'CHANGED').map(([, v]) => [`${pos(v.at)} ${v.key}`, v.held]));
	const claims = [];
	for (const [where, ks] of slots) {
		if (ks.length > 2) fail(`${ks.length} states were placed at ${where}, more than this tool tells apart`);
		const ids = updates.get(where) || [];
		const shares = ks.length === 1 ? [ids] : ids.length < 2 ? [[], []] : [ids.slice(0, -1), ids.slice(-1)];
		ks.forEach(([k, from, how], i) => {
			const s = shares[i];
			const named = `${k} at ${where}${how ? ` by ${how}` : ''}`;
			if (now.at.has(from)) at(firsts, delta.key(now.at.get(from))).push({ id: s[0], where, how: how || 'set' });
			if (!(s.length && s.every((id) => id === s[0]))) notKept.push(`${named}: ${s.length ? `sent as ${[...new Set(s)].join(' and ')}` : 'no update of its own'}`);
			else if (held.has(`${where} ${k}`)) notKept.push(`${named}: BDS held ${held.get(`${where} ${k}`)} there`);
			else if (!now.at.has(from)) problems.push(`${k} was placed from ${from}, where the level holds no block`);
			else claims.push([k, now.at.get(from), s[0], how || 'set']);
		});
	}
	const by = new Map();
	for (const [, c, id] of claims) by.set(id, new Set([...(by.get(id) || []), delta.key(c)]));
	return claims.flatMap(([k, c, id, how]) => {
		if (by.get(id).size === 1) {
			kept.set(how, (kept.get(how) || 0) + 1);
			return [[c, id]];
		}
		notKept.push(`${k}: sent as ${id}, as ${by.get(id).size - 1} other states were`);
		return [];
	});
}

function main(argv, log = (s) => process.stdout.write(`${s}\n`), run = spawnSync) {
	const a = parseArgs(argv);
	const decoded = a.dump ? { text: fs.readFileSync(a.dump, 'utf8') } : decodeTarget(a, run);
	const dump = JSON.parse(decoded.text);
	const ours = fs.readFileSync(a.base);
	const base = delta.decode(ours);
	const [old, now] = [palette(a.old), palette(a.new)];
	const [problems, notKept, kept, firsts] = [[], [], new Map(), new Map()];
	const pairs = sent(a.new, dump, now, problems, notKept, kept, firsts);
	const changed = delta.changed(old.states, now.states);
	const d = layout.derive({ base, newPalette: now.states, changed, sent: pairs, firsts, control: a.control });
	const r = delta.build({ base, oldPalette: old.states, newPalette: now.states, sent: pairs, derived: d.derived });
	const e = a.control ? delta.control(r.states, base) : [];
	const match = !problems.length && r.report.match && !e.length && !d.fails;
	fs.rmSync(a.out, { force: true });
	if (match) fs.writeFileSync(a.out, delta.encode(r.states));

	const part = (label, xs, what) => [xs.length ? `${label}: ${what} (${xs.length})` : `${label}: holds`, ...xs.map((s) => `  ${s}`)];
	const text = [
		`BDS ${buildOf(a.new)} against BDS ${OLD}'s palette and ${a.base} (sha256 ${crypto.createHash('sha256').update(ours).digest('hex')}), its capture ${a.dump ? `read from --dump ${a.dump}` : `decoded in ${a.image} (${decoded.image})${decoded.shipped ? ` by packages/bedrock-protocol at main ${decoded.shipped}` : ''}`}`,
		...part('run', problems, 'MISMATCH'),
		...part('not kept, so not sent', notKept, 'listed'),
		`kept at a slot, by how the pack placed it: ${[...kept].map(([how, n]) => `${how} ${n}`).join(', ') || 'none'}`,
		delta.render(r.report),
		layout.render(d),
		...(a.control ? part('e, control', e, 'MISMATCH, not our file entry for entry') : []),
		match ? `MATCH, written to ${a.out}` : 'MISMATCH, nothing written',
	].join('\n');
	fs.writeFileSync(path.join(path.dirname(a.out), 'blocks-report.txt'), `${text}\n`);
	log(text);
	return match ? 0 : 1;
}

if (require.main === module) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		process.stderr.write(`bds blocks-compare: ${e.message}\n`);
		process.exitCode = 2;
	}
}

module.exports = { SHIPPED, parseArgs, packKey, lines, palette, sent, exportShipped, main };
