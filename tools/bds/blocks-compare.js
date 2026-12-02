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
// A state counts as kept when every layer 0 update at its slot names one ID. At slot 0,
// where the pack sets one block and then air, the last update there is air's and the rest
// the first block's, and fewer than two updates keep neither. An ID two states were sent as
// is evidence for neither, so neither counts as sent. The result is written only on a
// MATCH, beside blocks-report.txt. Without --dump, decode.php runs on the target's
// capture.bin, so run it where docker is local, as inspect.js says.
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
const leveldb = require('./leveldb');
const samples = require('./samples');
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
function packKey(s) {
	const at = s.indexOf('{');
	if (at < 1) fail(`${s} is not a key blocks-pack logs`);
	const states = Object.entries(JSON.parse(s.slice(at))).map(([k, v]) => (typeof v === 'boolean' ? [k, 'b', Number(v)] : [k, typeof v === 'number' ? 'i' : 's', v]));
	return samples.stateKey({ name: s.slice(0, at), states });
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
	const want = new Map(leftover.map((k) => [packKey(k), k]));
	const found = new Map();
	for (const layers of leveldb.subChunks(db).values()) for (const c of new Set(layers[0])) if (want.has(delta.key(c))) found.set(delta.key(c), c);
	const missing = [...want].filter(([k]) => !found.has(k)).map(([, k]) => k);
	if (missing.length) fail(`${dir}'s level holds no ${missing.join(', ')}, which the pack set in it`);
	return { states: [...list, ...found.values()], leftover };
}

// The states BDS kept when placed, each with the ID it sent, as build() takes them.
function sent(dir, dump, now, problems, notKept) {
	const file = path.join(dir, 'placed.log');
	const ls = lines(file);
	const placed = ls.filter(([k]) => k === 'PLACED').map(([, v]) => v);
	const all = ls.filter(([k]) => k === 'PLACED_ALL');
	if (dump.start_game?.hashes !== false) problems.push('the capture has no StartGamePacket with sequential block network IDs');
	for (const [, v] of ls.filter(([k]) => k === 'ERROR')) problems.push(`the pack logged RIFTAL_ERROR ${v ?? ''}`.trim());
	if (all.length !== 1 || all[0][1]?.placed !== placed.length) problems.push(`${file} holds ${placed.length} RIFTAL_PLACED lines, and no RIFTAL_PLACED_ALL counts them`);
	// The pack reads its leftover row with no wait for the chunk and stops at the first air,
	// so a leftover it never placed is named here rather than left to item a.
	for (const k of now.leftover) if (!placed.some((p) => p.level && p.key === k)) problems.push(`${k} is a leftover the pack never placed`);

	const pos = ({ x, y, z }) => `${x},${y},${z}`;
	const [slots, updates] = [new Map(), new Map()];
	const at = (m, k) => m.get(k) || m.set(k, []).get(k);
	for (const p of placed) if (!at(slots, pos(p.at)).includes(p.key)) at(slots, pos(p.at)).push(p.key);
	for (const [x, y, z, id, , layer] of dump.block_updates || []) if (layer === 0) at(updates, pos({ x, y, z })).push(id);
	const claims = [];
	for (const [where, ks] of slots) {
		if (ks.length > 2) fail(`${ks.length} states were placed at ${where}, more than this tool tells apart`);
		const ids = updates.get(where) || [];
		const shares = ks.length === 1 ? [ids] : ids.length < 2 ? [[], []] : [ids.slice(0, -1), ids.slice(-1)];
		ks.forEach((k, i) => {
			const s = shares[i];
			if (s.length && s.every((id) => id === s[0])) claims.push([k, s[0]]);
			else notKept.push(`${k} at ${where}: ${s.length ? `sent as ${[...new Set(s)].join(' and ')}` : 'no update of its own'}`);
		});
	}
	const by = new Map();
	for (const [k, id] of claims) by.set(id, new Set([...(by.get(id) || []), k]));
	const byKey = new Map(now.states.map((c) => [delta.key(c), c]));
	return claims.flatMap(([k, id]) => {
		if (by.get(id).size > 1) notKept.push(`${k}: sent as ${id}, as ${by.get(id).size - 1} other states were`);
		else if (!byKey.has(packKey(k))) problems.push(`${k} was placed and is not in the palette`);
		else return [[byKey.get(packKey(k)), id]];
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
	const [problems, notKept] = [[], []];
	const r = delta.build({ base, oldPalette: old.states, newPalette: now.states, sent: sent(a.new, dump, now, problems, notKept) });
	const e = a.control ? delta.control(r.states, base) : [];
	const match = !problems.length && r.report.match && !e.length;
	fs.rmSync(a.out, { force: true });
	if (match) fs.writeFileSync(a.out, delta.encode(r.states));

	const part = (label, xs, what) => [xs.length ? `${label}: ${what} (${xs.length})` : `${label}: holds`, ...xs.map((s) => `  ${s}`)];
	const text = [
		`BDS ${buildOf(a.new)} against BDS ${OLD}'s palette and ${a.base} (sha256 ${crypto.createHash('sha256').update(ours).digest('hex')}), its capture ${a.dump ? `read from --dump ${a.dump}` : `decoded in ${a.image} (${decoded.image})${decoded.shipped ? ` by packages/bedrock-protocol at main ${decoded.shipped}` : ''}`}`,
		...part('run', problems, 'MISMATCH'),
		...part('not kept, so not sent', notKept, 'listed'),
		delta.render(r.report),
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
