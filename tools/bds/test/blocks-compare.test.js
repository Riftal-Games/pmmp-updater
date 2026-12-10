'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const delta = require('../blocks-delta');
const decode = require('../decode');
const cmp = require('../blocks-compare');
const pkg = require('../../lib/packages');

// Invented blocks, written as BDS would save and send them. fixture:frame gains `check`, and
// fixture:void is a leftover the pack sets in the level, since no structure holds it.
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const leStr = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length & 0xff, b.length >> 8]), b]); };
const leValue = (t, v) => {
	if (t === 1) return Buffer.from([v & 0xff]);
	if (t === 3) return u32(v);
	if (t === 8) return leStr(v);
	if (t === 9) return Buffer.concat([Buffer.from([v[0]]), u32(v[1].length), ...v[1].map((x) => leValue(v[0], x))]);
	return Buffer.concat([...v.map(([k, tt, x]) => Buffer.concat([Buffer.from([tt]), leStr(k), leValue(tt, x)])), Buffer.from([0])]);
};
const leRoot = (c) => Buffer.concat([Buffer.from([10]), leStr(''), leValue(10, c)]);
const varint = (n) => (n > 0x7f ? Buffer.concat([Buffer.from([(n & 0x7f) | 0x80]), varint(n >> 7)]) : Buffer.from([n]));

const state = (name, states = {}, version = 1) => ({
	c: [['name', 8, name], ['states', 10, Object.entries(states).map(([k, v]) => (typeof v === 'boolean' ? [k, 1, Number(v)] : [k, typeof v === 'number' ? 3 : 8, v]))], ['version', 3, version]],
	key: `${name}${JSON.stringify(states)}`,
});
const OLD = [state('fixture:air'), state('fixture:lamp', { lit: false }), state('fixture:lamp', { lit: true }), state('fixture:frame', { stability: 0 }), state('fixture:frame', { stability: 1 }), state('fixture:void')];
const NEW = [
	state('fixture:air', {}, 2), state('fixture:lamp', { lit: false }, 2), state('fixture:lamp', { lit: true }, 2),
	...[0, 1].flatMap((s) => [false, true].map((check) => state('fixture:frame', { stability: s, check }, 2))), state('fixture:void', {}, 2),
];

// One log file of one write batch: the template, a row of n blocks with palette entry i at
// structure i,0,0, and the leftover row's sub-chunk, 4 bits a block, holding each leftover
// from 16,260,-48 along x, then air.
const LEFTOVER = { x: 16, y: 260, z: -48 };
function level(dir, states) {
	const [list, leftover] = [states.slice(0, -1), states.slice(-1)];
	const indices = [...list.keys()];
	const template = [['size', 9, [3, [list.length, 1, 1]]], ['structure', 10, [['block_indices', 9, [9, [[3, indices], [3, indices.map(() => -1)]]]],
		['palette', 10, [['default', 10, [['block_palette', 9, [10, list.map((s) => s.c)]]]]]]]]];
	const words = Buffer.alloc(2048);
	leftover.forEach((_, j) => words.writeUInt32LE((j + 1) << 16, 128 * j));
	const sub = Buffer.concat([Buffer.from([9, 1, 16, 4 << 1]), words, u32(1 + leftover.length), leRoot(state('minecraft:air').c), ...leftover.map((s) => leRoot(s.c))]);
	const ops = [['structuretemplate_riftal:blocks', leRoot(template)], [Buffer.concat([u32(1), u32(-3), Buffer.from([0x2f, 16])]).toString('latin1'), sub]];
	const batch = Buffer.concat([Buffer.alloc(8, 0), u32(ops.length), ...ops.map(([k, v]) => Buffer.concat([Buffer.from([1]), varint(k.length), Buffer.from(k, 'latin1'), varint(v.length), v]))]);
	const saved = { structure: list.length, leftover: leftover.map((s) => s.saved || s.key) };
	return fx.writeTree(dir, {
		'level/db/000003.log': Buffer.concat([u32(0), Buffer.from([batch.length & 0xff, batch.length >> 8, 1]), batch]),
		'blocks.log': `[2026-12-01 10:00:00:000 INFO] [Scripting] RIFTAL_SAVED ${JSON.stringify(saved)}\n`,
	});
}

// Every state but air at its own slot, air last over slot 0, each sent as its index. The
// first block at slot 0 is sent twice, and the lit lamp turns into the unlit one, so it is
// not kept.
// Each PLACED line names where the pack read its block, and logs `placed` in place of the
// key where a state gives one, as the Script API may report states its compound lacks.
const at = (n) => ({ x: 2 * n, y: 264, z: 0 });
function target(dir, states, { ids = states.map((_, i) => i), drop = [], updates = (u) => u } = {}) {
	const placed = [...states.slice(1).map((s, i) => [s, at(i)]), [states[0], at(0)]].filter(([s]) => !drop.includes(s));
	const from = (s) => (s === states[states.length - 1] ? { level: LEFTOVER } : { structure: { x: states.indexOf(s), y: 0, z: 0 } });
	const log = placed.map(([s, p]) => `[INFO] RIFTAL_PLACED ${JSON.stringify({ at: p, ...from(s), key: s.placed || s.key })}`);
	const sends = { 1: [ids[1], ids[1]], 2: [ids[2], 1] };
	const list = placed.flatMap(([s, p]) => (sends[states.indexOf(s)] || [ids[states.indexOf(s)]]).map((id) => [p.x, p.y, p.z, id, 3, 0]));
	fx.writeTree(level(dir, states), { 'placed.log': [...log, `[INFO] RIFTAL_PLACED_ALL {"placed":${placed.length}}`, 'RIFTAL_DONE'].join('\n') });
	return { start_game: { hashes: false }, block_updates: [[2, 264, 0, 99, 3, 1], ...updates(list)] };
}

function setup(build = '1.26.70.22', states = NEW, over = {}) {
	const root = fx.tempDir('bds-compare');
	const dump = target(path.join(root, build), states, over);
	level(path.join(root, '1.26.60.6'), OLD);
	fs.writeFileSync(path.join(root, 'ours.nbt'), delta.encode(OLD.map((s) => s.c)));
	fs.writeFileSync(path.join(root, 'dump.json'), JSON.stringify(over.dump ? over.dump(dump) : dump));
	const args = ['--new', path.join(root, build), '--old', path.join(root, '1.26.60.6'), '--base', path.join(root, 'ours.nbt')];
	return { root, args, out: path.join(root, build, 'canonical_block_states.nbt'), dump };
}
const go = (args, run) => {
	const lines = [];
	const code = cmp.main(args, (s) => lines.push(s), run);
	return { code, text: lines.join('\n') };
};

test('the target build gives each kept state its sent ID and the rest our order, and writes the file and its report', () => {
	const { root, args, out, dump } = setup();
	const calls = [];
	const run = (cmd, a) => { calls.push([cmd, ...a]); return { status: 0, stdout: a[0] === 'image' ? 'sha256:feed\n' : JSON.stringify(dump) }; };
	const { code, text } = go(args, run);
	assert.equal(code, 0, text);
	assert.deepEqual(calls.map((c) => c.slice(0, 3)), [['docker', 'image', 'inspect'], ['timeout', '--kill-after=10', '300'], ['docker', 'rm', '-f']]);
	assert.ok(calls[1].some((x) => x.endsWith(`${path.join(root, '1.26.70.22', 'capture.bin')}:/capture.bin:ro`)));
	assert.ok(calls[1].includes(`${decode.PROTOCOL_DIR}:/protocol:ro`));
	assert.ok(fs.readFileSync(out).equals(delta.encode(NEW.map((s) => s.c))));
	assert.equal(`${text}\n`, fs.readFileSync(path.join(root, '1.26.70.22', 'blocks-report.txt'), 'utf8'));
	assert.match(text.split('\n')[0], /^BDS 1\.26\.70\.22 against .*, its capture decoded in local-pocketmine-mp:latest \(sha256:feed\)$/);
	assert.match(text, /^run: holds$/m);
	assert.match(text, /^not kept, so not sent: listed \(1\)\n {2}fixture:lamp\{"lit":true\} at 2,264,0: sent as 2 and 1$/m);
	assert.match(text, /^ {4}inherited fixture:lamp\[lit=b:1\] at 2$/m);
	assert.match(text, /^ {4}added fixture:frame\[check=b:1,stability=i:1\], sent 6$/m);
	assert.match(text, /^ {4}removed fixture:frame\[stability=i:0\], ours 3$/m);
	assert.match(text, /\nMATCH, written to .*canonical_block_states\.nbt$/);
});

test('a capture decode.php stops on is refused with PHP\'s reason, and nothing is written', () => {
	const { args, out } = setup();
	fs.writeFileSync(out, 'stale');
	const stderr = 'Fatal error: Uncaught RuntimeException: StartGamePacket decodes 10 of its 12 bytes in /tool/decode.php:99\nStack trace:\n#0 {main}\n';
	const run = (cmd, a) => (a[0] === 'image' ? { status: 0, stdout: 'sha256:feed\n' } : { status: 255, stdout: '', stderr });
	assert.throws(() => go(args, run), /^Error: decode\.php exited 255:\n {2}Fatal error: Uncaught RuntimeException: StartGamePacket decodes 10 of its 12 bytes in \/tool\/decode\.php:99\n {2}#0 \{main\}$/);
	assert.equal(fs.readFileSync(out, 'utf8'), 'stale');
});

test('two states sent as one ID count as not sent, and a changed block left unsent is a MISMATCH that writes nothing', () => {
	const { args, out } = setup('1.26.70.22', NEW, { ids: NEW.map((_, i) => (i === 4 ? 3 : i)) });
	fs.writeFileSync(out, 'stale');
	const { code, text } = go([...args, '--dump', path.join(path.dirname(out), '..', 'dump.json')]);
	assert.equal(code, 1);
	assert.equal(fs.existsSync(out), false);
	assert.match(text, /^ {2}fixture:frame\{"stability":0,"check":true\}: sent as 3, as 1 other states were$/m);
	assert.match(text, /^ {2}fixture:frame\[check=b:0,stability=i:0\] was not sent, and its block changed$/m);
	assert.match(text, /\nMISMATCH, nothing written$/);
});

test('one update at slot 0 keeps neither state set there', () => {
	const { root, args } = setup('1.26.70.22', NEW, { updates: (u) => u.filter(([x, , , id]) => x !== 0 || id !== 1) });
	const { code, text } = go([...args, '--dump', path.join(root, 'dump.json')]);
	assert.equal(code, 0, text);
	assert.ok(text.split('\n')[0].endsWith(`, its capture read from --dump ${path.join(root, 'dump.json')}`), text);
	assert.match(text, /^ {2}fixture:lamp\{"lit":false\} at 0,264,0: no update of its own\n {2}fixture:air\{\} at 0,264,0: no update of its own$/m);
});

test('a leftover never placed, a hashed capture, an error line or a short count is a run MISMATCH', () => {
	const cases = [
		[{ drop: [NEW[7]] }, /^ {2}fixture:void\{\} is a leftover the pack never placed$/m],
		[{ dump: (d) => ({ ...d, start_game: { hashes: true } }) }, /^ {2}the capture has no StartGamePacket with sequential block network IDs$/m],
	];
	for (const [over, line] of cases) {
		const { root, args } = setup('1.26.70.22', NEW, over);
		const { code, text } = go([...args, '--dump', path.join(root, 'dump.json')]);
		assert.equal(code, 1);
		assert.match(text, /^run: MISMATCH \(\d\)$/m);
		assert.match(text, line);
	}
	const { root, args } = setup();
	const placed = path.join(root, '1.26.70.22', 'placed.log');
	fs.writeFileSync(placed, `${fs.readFileSync(placed, 'utf8').replace('"placed":8', '"placed":3')}\n[INFO] RIFTAL_ERROR "boom"\n[INFO] RIFTAL_ERROR {"name":"Error","message":"Error: chunk 1,-3 never loaded"}`);
	const { code, text } = go([...args, '--dump', path.join(root, 'dump.json')]);
	assert.equal(code, 1);
	assert.match(text, /^ {2}the pack logged RIFTAL_ERROR boom\n {2}the pack logged RIFTAL_ERROR Error: chunk 1,-3 never loaded$/m);
	assert.match(text, /^ {2}.*placed\.log holds 8 RIFTAL_PLACED lines, and no RIFTAL_PLACED_ALL counts them$/m);
});

test('three states placed at one slot are refused', () => {
	const { root, args } = setup();
	const placed = path.join(root, '1.26.70.22', 'placed.log');
	fs.writeFileSync(placed, fs.readFileSync(placed, 'utf8').replace('"at":{"x":2,', '"at":{"x":0,'));
	assert.throws(() => go([...args, '--dump', path.join(root, 'dump.json')]), /3 states were placed at 0,264,0, more than this tool tells apart/);
});

test('a palette is refused when the SAVED line, the template or a leftover does not account for it', () => {
	const cases = [
		['blocks.log', () => '', /blocks\.log holds 0 RIFTAL_SAVED lines, not one$/],
		['blocks.log', (t) => t + t, /blocks\.log holds 2 RIFTAL_SAVED lines, not one$/],
		['blocks.log', (t) => t.replace('RIFTAL_SAVED {', 'RIFTAL_SAVED {{'), /blocks\.log has a RIFTAL_SAVED line that is not JSON$/],
		['blocks.log', (t) => t.replace('"structure":5', '"structure":4'), /structure palette holds 5 states, and the pack saved 4$/],
		['blocks.log', (t) => t.replace('fixture:void{}', 'fixture:gone{}'), /level holds fixture:void at level 16,260,-48, where the pack set fixture:gone\{\}$/],
		['blocks.log', (t) => t.replace('"leftover":["fixture:void{}"]', '"leftover":["fixture:void{}","fixture:void{}"]'), /leftover row holds 1 blocks, and the pack set 2$/],
		['level/db/000003.log', (t) => t.replace('riftal:blocks', 'riftal:blockz'), /level holds 0 templates named riftal:blocks, not one$/],
	];
	for (const [file, edit, refusal] of cases) {
		const dir = level(fx.tempDir('bds-compare-palette'), OLD);
		assert.equal(cmp.palette(dir).states.length, OLD.length);
		const f = path.join(dir, file);
		fs.writeFileSync(f, edit(fs.readFileSync(f, 'latin1')), 'latin1');
		assert.throws(() => cmp.palette(dir), refusal);
	}
});

// BDS stores structure_void without the structure_void_type the Script API reports, so the
// pack's keys for a block can carry a state its compound lacks.
test('a leftover and a placed block pair with the level\'s compound by position, whatever states the pack\'s key gives them', () => {
	const extra = (s, k) => ({ ...s, saved: k, placed: k });
	const states = NEW.map((s) => (s.key === 'fixture:void{}' ? extra(s, 'fixture:void{"void_type":"void"}') : s.key === 'fixture:lamp{"lit":false}' ? extra(s, 'fixture:lamp{"lit":false,"api_only":"x"}') : s));
	const { root, args, out } = setup('1.26.70.22', states);
	const { code, text } = go([...args, '--dump', path.join(root, 'dump.json')]);
	assert.equal(code, 0, text);
	assert.match(text, /^run: holds$/m);
	assert.ok(fs.readFileSync(out).equals(delta.encode(NEW.map((s) => s.c))));
	const placed = path.join(root, '1.26.70.22', 'placed.log');
	fs.writeFileSync(placed, fs.readFileSync(placed, 'utf8').replace('"structure":{"x":3,"y":0,"z":0}', '"structure":{"x":9,"y":0,"z":0}'));
	const r = go([...args, '--dump', path.join(root, 'dump.json')]);
	assert.equal(r.code, 1);
	assert.match(r.text, /^ {2}fixture:frame\{"stability":0,"check":false\} was placed from structure 9,0,0, where the level holds no block$/m);
});

test('the control on 1.26.63.1 gives our file back entry for entry, and names each entry it does not', () => {
	const { root, args, out } = setup('1.26.63.1', OLD);
	const { code, text } = go([...args, '--control', '--dump', path.join(root, 'dump.json')]);
	assert.equal(code, 0, text);
	assert.match(text, /^e, control: holds$/m);
	assert.ok(fs.readFileSync(out).equals(fs.readFileSync(path.join(root, 'ours.nbt'))));
	const swapped = setup('1.26.63.1', OLD, { ids: [1, 0, 2, 3, 4, 5] });
	const r = go([...swapped.args, '--control', '--dump', path.join(swapped.root, 'dump.json')]);
	assert.equal(r.code, 1);
	assert.match(r.text, /^e, control: MISMATCH, not our file entry for entry \(2\)\n {2}0: got fixture:lamp\[lit=b:0\] v1, ours fixture:air\[\] v1$/m);
	// Run 47029855173's shape: BDS holds frame 1 where frame 0 was set and sends frame 1's ID
	// there alone, and frame 1, set where nothing holds it up, breaks and reads back as air.
	const grown = setup('1.26.63.1', OLD, { ids: [0, 1, 2, 4, 4, 5], updates: (u) => [...u, [6, 264, 0, 0, 3, 0]] });
	fs.appendFileSync(path.join(grown.root, '1.26.63.1', 'placed.log'), [[2, 3, 4], [3, 4, 0]].map(([n, k, h]) => `\n[INFO] RIFTAL_CHANGED ${JSON.stringify({ at: at(n), key: OLD[k].key, held: OLD[h].key })}`).join(''));
	const g = go([...grown.args, '--control', '--dump', path.join(grown.root, 'dump.json')]);
	assert.equal(g.code, 0, g.text);
	assert.match(g.text, /^ {2}fixture:frame\{"stability":0\} at 4,264,0: BDS held fixture:frame\{"stability":1\} there\n {2}fixture:frame\{"stability":1\} at 6,264,0: sent as 4 and 0$/m);
	assert.doesNotMatch(g.text, /at 6,264,0: BDS held/);
	// Every state in our order with a to d holding, but each at another version.
	const bumped = setup('1.26.63.1', OLD.map((s) => ({ ...s, c: s.c.map(([k, t, v]) => [k, t, k === 'version' ? 2 : v]) })));
	const v = go([...bumped.args, '--control', '--dump', path.join(bumped.root, 'dump.json')]);
	assert.equal(v.code, 1);
	assert.match(v.text, /^MATCH$/m);
	assert.match(v.text, /^e, control: MISMATCH, not our file entry for entry \(6\)$/m);
});

// git and tar as the control's export meets them: cat-file finds the pin or fetch gets it,
// and tar unpacks a package whose ProtocolInfo.php names protocol. RUNNER_TEMP is a fresh
// directory for the call, so what the export leaves behind is all that is in it.
function control(dump, { has = true, fetched = true, protocol = 2225, decodeStatus = 0 } = {}) {
	const calls = [];
	const run = (cmd, a, opts = {}) => {
		calls.push([cmd, ...a]);
		if (cmd === 'git') return { status: { 'cat-file': has ? 0 : 128, fetch: fetched ? 0 : 128 }[a[2]] ?? 0, stdout: '', stderr: '' };
		if (cmd === 'tar') {
			fx.writeTree(opts.cwd, { 'packages/bedrock-protocol/src/ProtocolInfo.php': `<?php\n\tpublic const CURRENT_PROTOCOL = ${protocol};\n` });
			return { status: 0 };
		}
		if (a[0] === 'image') return { status: 0, stdout: 'sha256:feed\n' };
		if (cmd === 'timeout') return decodeStatus ? { status: decodeStatus, stdout: '', stderr: '' } : { status: 0, stdout: JSON.stringify(dump) };
		return { status: 0 };
	};
	const temp = fx.tempDir('bds-runner-temp');
	const before = process.env.RUNNER_TEMP;
	process.env.RUNNER_TEMP = temp;
	return { calls, run, temp, restore: () => (before === undefined ? delete process.env.RUNNER_TEMP : (process.env.RUNNER_TEMP = before)) };
}

test('the control decodes with packages/bedrock-protocol exported from the pinned main commit under RUNNER_TEMP, removes it, and names the commit beside the image', () => {
	const { args, dump } = setup('1.26.63.1', OLD);
	const c = control(dump);
	try {
		const { code, text } = go([...args, '--control'], c.run);
		assert.equal(code, 0, text);
		assert.match(cmp.SHIPPED.sha, /^[0-9a-f]{40}$/);
		assert.deepEqual(c.calls.map((x) => x.slice(0, 4)), [['git', '-C', pkg.REPO, 'cat-file'], ['git', '-C', pkg.REPO, 'archive'], ['tar', '-xf', 'bedrock-protocol.tar'], ['docker', 'image', 'inspect', '--format'], ['timeout', '--kill-after=10', '300', 'docker'], ['docker', 'rm', '-f', c.calls[5][3]]]);
		assert.deepEqual(c.calls[0].slice(4), ['-e', `${cmp.SHIPPED.sha}^{commit}`]);
		assert.deepEqual(c.calls[1].slice(4), ['--format=tar', '-o', c.calls[1][6], cmp.SHIPPED.sha, 'packages/bedrock-protocol']);
		assert.ok(c.calls[1][6].startsWith(c.temp + path.sep));
		const mount = c.calls[4].find((x) => x.endsWith(':/protocol:ro'));
		assert.ok(mount.startsWith(c.temp + path.sep) && mount.endsWith(`${path.join('packages', 'bedrock-protocol')}:/protocol:ro`), mount);
		assert.deepEqual(fs.readdirSync(c.temp), []);
		assert.match(text.split('\n')[0], new RegExp(`, its capture decoded in local-pocketmine-mp:latest \\(sha256:feed\\) by packages/bedrock-protocol at main ${cmp.SHIPPED.sha}$`));
		assert.match(text, /\nMATCH, written to /);
	} finally {
		c.restore();
	}
});

test('a pin the clone lacks is fetched from origin, and the control refuses one origin does not give, a package not 2225 or a failed decode, removing the export each time', () => {
	const { args, dump } = setup('1.26.63.1', OLD);
	const cases = [
		[{ has: false }, null],
		[{ has: false, fetched: false }, /^Error: blocks-compare: main commit [0-9a-f]{40} is not in this clone and origin did not give it, so the control has no 2225 package to decode with$/],
		[{ protocol: 2226 }, /^Error: blocks-compare: packages\/bedrock-protocol at [0-9a-f]{40} is protocol 2226, not 2225$/],
		[{ decodeStatus: 255 }, /^Error: decode\.php exited 255/],
	];
	for (const [over, refusal] of cases) {
		const c = control(dump, over);
		try {
			if (refusal) assert.throws(() => go([...args, '--control'], c.run), refusal);
			else assert.equal(go([...args, '--control'], c.run).code, 0);
			assert.deepEqual(fs.readdirSync(c.temp), []);
			if (over.has === false) assert.deepEqual(c.calls[1], ['git', '-C', pkg.REPO, 'fetch', '--no-tags', '--depth=1', 'origin', cmp.SHIPPED.sha]);
			if (over.fetched === false || over.protocol) assert.ok(!c.calls.some(([cmd]) => cmd === 'timeout'));
			assert.ok(!c.calls.some(([cmd, , , verb]) => cmd === 'git' && ['checkout', 'switch', 'worktree', 'reset'].includes(verb)));
		} finally {
			c.restore();
		}
	}
});

test('the builds are the ruling\'s, and nothing is written into this repository', () => {
	const { root, args } = setup();
	const repo = path.join(__dirname, '..', '..', '..');
	assert.throws(() => cmp.parseArgs(['--new', path.join(root, '1.26.70.22')]), /give --new and --old/);
	assert.throws(() => cmp.parseArgs([...args, '--control']), /--new is 1\.26\.70\.22, not 1\.26\.63\.1/);
	assert.throws(() => cmp.parseArgs(['--new', path.join(root, '1.26.63.1'), '--old', path.join(root, '1.26.60.6')]), /not 1\.26\.70\.<n>/);
	assert.throws(() => cmp.parseArgs(['--new', path.join(root, '1.26.70.22'), '--old', path.join(root, '1.26.61.1')]), /--old is 1\.26\.61\.1, not 1\.26\.60\.6/);
	assert.throws(() => cmp.parseArgs([...args, '--out', path.join(repo, 'packages', 'x.nbt')]), /is inside this repository/);
	assert.throws(() => cmp.parseArgs([...args, '--out', path.join(repo, '..x', 'y.nbt')]), /is inside this repository/);
	assert.equal(cmp.parseArgs([...args, '--out', path.join(repo, '..', 'y.nbt')]).out, path.resolve(repo, '..', 'y.nbt'));
	assert.throws(() => cmp.packKey('fixture:air'), /not a key blocks-pack logs/);
	assert.equal(cmp.packKey('fixture:x{"up":true,"n":2,"f":"a"}'), 'fixture:x[f=s:"a",n=i:2,up=b:1]');
});

// blocks-pack's second pass, on the fixture whose lit lamp BDS did not keep at its slot: it
// places the lamp from the structure again alone at -48,264,-32, and a frame in a cell whose
// support at 8,265,-30 BDS sends as other IDs.
function again(over = {}) {
	const s = setup();
	const placed = path.join(s.root, '1.26.70.22', 'placed.log');
	const at = over.at || { x: -48, y: 264, z: -32 };
	const extra = [
		`[INFO] RIFTAL_SUPPORT ${JSON.stringify({ at: over.support || { x: 8, y: 265, z: -30 }, key: 'minecraft:stone{}' })}`,
		`[INFO] RIFTAL_PLACED ${JSON.stringify({ at, structure: { x: 2, y: 0, z: 0 }, key: NEW[2].key, how: 'alone' })}`,
		`[INFO] RIFTAL_PLACED ${JSON.stringify({ at: { x: 8, y: 266, z: -30 }, structure: { x: 4, y: 0, z: 0 }, key: NEW[4].key, how: 'hanging' })}`,
	];
	fs.writeFileSync(placed, fs.readFileSync(placed, 'utf8').replace('[INFO] RIFTAL_PLACED_ALL {"placed":8}', `${extra.join('\n')}\n[INFO] RIFTAL_PLACED_ALL {"placed":10}`));
	const dump = { ...s.dump, block_updates: [...s.dump.block_updates, [at.x, at.y, at.z, 2, 3, 0], ...(over.twice ? [[at.x, at.y, at.z, 5, 3, 0]] : []), [8, 265, -30, 3, 3, 0], [8, 265, -30, 6, 3, 0], [8, 266, -30, 4, 3, 0], [8, 266, -30, 4, 3, 0]] };
	fs.writeFileSync(path.join(s.root, 'dump.json'), JSON.stringify(dump));
	return go([...s.args, '--dump', path.join(s.root, 'dump.json')]);
}

test('a state BDS kept only where the second pass placed it is kept there at its sent ID, and no update at a support is read', () => {
	const { code, text } = again();
	assert.equal(code, 0, text);
	assert.match(text, /^run: holds$/m);
	assert.match(text, /^ {2}fixture:lamp\{"lit":true\} at 2,264,0: sent as 2 and 1$/m);
	assert.match(text, /^kept at a slot, by how the pack placed it: set 7, alone 1, hanging 1$/m);
	assert.match(text, /^8 IDs: 8 at the ID BDS sent, 0 in our order$/m);
	assert.doesNotMatch(text, /8,265,-30/);
});

test('a second-pass placement sent as two IDs is not kept and is named with how it was placed, and a support at a slot is a run MISMATCH', () => {
	const twice = again({ twice: true });
	assert.equal(twice.code, 0, twice.text);
	assert.match(twice.text, /^ {2}fixture:lamp\{"lit":true\} at -48,264,-32 by alone: sent as 2 and 5$/m);
	assert.match(twice.text, /^kept at a slot, by how the pack placed it: set 7, hanging 1$/m);
	const clash = again({ support: { x: -48, y: 264, z: -32 } });
	assert.equal(clash.code, 1);
	assert.match(clash.text, /^run: MISMATCH \(1\)\n {2}-48,264,-32 is a slot the pack also set a support at$/m);
});
