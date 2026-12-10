'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const up = require('../blocks-upgrade');
const leveldb = require('../leveldb');
const pkg = require('../../lib/packages');

// Invented blocks, saved as BDS saves a level. fixture:old_rail is renamed, fixture:frame
// gains `check`, fixture:torch loses `lit`, and one of fixture:heart's states changes while
// another holding all of its properties does not. fixture:void sits in the leftover row.
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const varint = (n) => (n > 0x7f ? Buffer.concat([Buffer.from([(n & 0x7f) | 0x80]), varint(n >> 7)]) : Buffer.from([n]));
const leStr = (s) => { const b = Buffer.from(s); return Buffer.concat([Buffer.from([b.length & 0xff, b.length >> 8]), b]); };
const leValue = (t, v) => {
	if (t === 1) return Buffer.from([v & 0xff]);
	if (t === 3) return u32(v);
	if (t === 8) return leStr(v);
	if (t === 9) return Buffer.concat([Buffer.from([v[0]]), u32(v[1].length), ...v[1].map((x) => leValue(v[0], x))]);
	if (t === 11) return Buffer.concat([u32(v.length), ...v.map(u32)]);
	return Buffer.concat([...v.map(([k, tt, x]) => Buffer.concat([Buffer.from([tt]), leStr(k), leValue(tt, x)])), Buffer.from([0])]);
};
const leRoot = (c) => Buffer.concat([Buffer.from([10]), leStr(''), leValue(10, c)]);
const VERSION = 0x01153c21;
const block = (name, states = {}, version = VERSION) => ({
	c: [['name', 8, name], ['states', 10, Object.entries(states).map(([k, v]) => (typeof v === 'boolean' ? [k, 1, Number(v)] : [k, typeof v === 'number' ? 3 : 8, v]))], ['version', 3, version]],
	key: `${name}${JSON.stringify(states)}`,
});
const OLD = [block('fixture:frame', { stability: 0 }, 1), block('fixture:frame', { stability: 1 }, 1), block('fixture:old_rail', {}, 1),
	block('fixture:heart', { active: true }, 1), block('fixture:heart', { active: true, awake: false }, 1), block('fixture:torch', { facing: 'up', lit: true }, 1)];
const unknown = block('minecraft:unknown');
const UPGRADED = [block('fixture:frame', { stability: 0, check: false }), block('fixture:frame', { stability: 1, check: false }), block('fixture:rail'),
	block('fixture:heart', { active: false }), block('fixture:heart', { active: true, awake: false }), block('fixture:torch', { facing: 'up' })];
const NEW = [...UPGRADED, block('fixture:frame', { stability: 0, check: true }, 2), block('fixture:heart', { active: true }), unknown];

// One log file of one write batch in dir/folder/db: each template, by name, 2 by 1 by 4 and
// empty past its list, and the leftover row's sub-chunk with leftover at its first block and
// air after it in each row of rows, by z offset from the leftover row.
const LISTS = (ix) => [9, [[3, ix], [3, ix.map(() => -1)]]];
function level(dir, list, leftover, layers = LISTS, { name = 'riftal:blocks', rows = [0], folder = 'level', also = [] } = {}) {
	const template = (l) => {
		const indices = [...l.map((s, i) => (s ? i : -1)), -1, -1];
		return leRoot([['size', 9, [3, [2, 1, 4]]], ['structure', 10, [['block_indices', 9, layers(indices)],
			['palette', 10, [['default', 10, [['block_palette', 9, [10, l.map((s) => (s || block('minecraft:air')).c)]]]]]]]]]);
	};
	const words = Buffer.alloc(512);
	for (const dz of rows) words.writeUInt32LE(words.readUInt32LE(4 * (dz >> 1)) | (1 << (((dz & 1) << 4) | 4)), 4 * (dz >> 1));
	const sub = Buffer.concat([Buffer.from([9, 1, 16, 1 << 1]), words, u32(2), leRoot(block('minecraft:air').c), leRoot(leftover.c)]);
	const ops = [[`structuretemplate_${name}`, template(list)], ...also.map(([n, l]) => [`structuretemplate_${n}`, template(l)]), [Buffer.concat([u32(1), u32(-3), Buffer.from([0x2f, 16])]).toString('latin1'), sub]];
	const batch = Buffer.concat([Buffer.alloc(8, 0), u32(ops.length), ...ops.map(([k, v]) => Buffer.concat([Buffer.from([1]), varint(k.length), Buffer.from(k, 'latin1'), varint(v.length), v]))]);
	return fx.writeTree(dir, { [`${folder}/db/000003.log`]: Buffer.concat([u32(0), Buffer.from([batch.length & 0xff, batch.length >> 8, 1]), batch]) });
}

// The session's placed.log logs each read by its Script API key, pack, which is the NBT
// state's own unless a test gives another, and its level holds the NBT BDS saved of each,
// reads, in riftal:upgraded and the leftover row's copy, beside the old riftal:blocks.
const placed = (source, at, key) => `[INFO] RIFTAL_PLACED ${JSON.stringify({ at: { x: 0, y: 264, z: 0 }, [source]: at, key })}`;
function setup(reads = UPGRADED, extra = [], { pack = reads.map((s) => s && s.key), voidKey = 'fixture:void{}', rows = [0, 2], old = OLD, now = NEW } = {}) {
	const root = fx.tempDir('bds-upgrade');
	level(path.join(root, '1.26.60.6'), old, block('fixture:void', {}, 1));
	level(path.join(root, '1.26.70.22'), now, block('fixture:void'));
	const session = path.join(root, 'session');
	level(session, reads, block('fixture:void'), LISTS, { name: 'riftal:upgraded', rows, folder: 'session-level', also: [['riftal:blocks', old]] });
	const lines = pack.map((k, i) => k && placed('structure', { x: Math.floor(i / 4), y: 0, z: i % 4 }, k)).filter(Boolean);
	fx.writeTree(session, { 'placed.log': [...lines, placed('level', { x: 16, y: 260, z: -48 }, voidKey), ...extra].join('\n') });
	return { args: ['--old', path.join(root, '1.26.60.6'), '--new', path.join(root, '1.26.70.22'), '--session', session], out: path.join(session, 'block-upgrade-schema.json') };
}
const go = (args, said = []) => ({ code: up.main(args, (s) => said.push(s)), text: said.join('\n') });

test('every old state read as BDS upgraded it gives renames, added and removed properties and whole remaps, which give back each pair', () => {
	const { args, out } = setup();
	const r = go(args);
	assert.equal(r.code, 0, r.text);
	assert.match(r.text, /7 of 7 states paired, version 1\.21\.60\.33\nrun: holds\n/);
	assert.match(r.text, /fixture:heart: 2 states remapped whole\n {2}fixture:old_rail: renamed to fixture:rail\n {2}fixture:torch: removed lit\nMATCH/);
	const heartOld = { active: { byte: 1 }, awake: { byte: 0 } };
	assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), {
		maxVersionMajor: 1, maxVersionMinor: 21, maxVersionPatch: 60, maxVersionRevision: 33,
		renamedIds: { 'fixture:old_rail': 'fixture:rail' },
		addedProperties: { 'fixture:frame': { check: { byte: 0 } } },
		removedProperties: { 'fixture:torch': ['lit'] },
		remappedStates: { 'fixture:heart': [{ oldState: heartOld, newName: 'fixture:heart', newState: heartOld },
			{ oldState: { active: { byte: 1 } }, newName: 'fixture:heart', newState: { active: { byte: 0 } } }] },
	});
	assert.equal(fs.readFileSync(path.join(path.dirname(out), 'block-upgrade-report.txt'), 'utf8'), `${r.text}\n`);
});

test('a state not read, read as unknown or as a state the new palette lacks, or a logged error, is a MISMATCH and nothing is written', () => {
	const cases = [
		[[...UPGRADED.slice(0, 5), null], /fixture:torch\[facing=s:"up",lit=b:1\] at structure 1,0,1 was not read, so BDS is not shown to upgrade it/],
		[UPGRADED.map((s) => (s.key === 'fixture:rail{}' ? unknown : s)), /fixture:old_rail\[\] at structure 0,0,2 was read as minecraft:unknown\[\], which the new build's palette does not hold as a block/],
		[UPGRADED.map((s) => (s.key === 'fixture:rail{}' ? block('fixture:rail', { x: 1 }) : s)), /was read as fixture:rail\[x=i:1\], which/],
		[[...UPGRADED, unknown], /structure 1,0,2 was read, and the old level holds nothing there/],
	];
	for (const [reads, want] of cases) {
		const { args, out } = setup(reads);
		const r = go(args);
		assert.equal(r.code, 1, r.text);
		assert.match(r.text, want);
		assert.match(r.text, /MISMATCH, nothing written$/);
		assert.equal(fs.existsSync(out), false);
	}
	const r = go(setup(UPGRADED, ['[ERROR] RIFTAL_ERROR "no chunk"']).args);
	assert.match(r.text, /the session logged RIFTAL_ERROR "no chunk"\n[\s\S]*MISMATCH, nothing written$/);
});

// The Script API names a state with properties BDS does not save, such as a wall's
// wall_block_type or a door's int direction, and can name none where BDS saves some, as it
// did disc_press on 1.26.70.26. Only BDS's own NBT pairs (pmmp-updater#10,
// issuecomment-7466354090).
const ALIASED = ['fixture:frame{"stability":0,"check":false,"wall_block_type":"sandstone"}', 'fixture:frame{"stability":1,"check":false,"wall_block_type":"sandstone"}',
	'fixture:rail{"rail_data_bit":false}', 'fixture:heart{"active":false,"direction":0}', 'fixture:heart{"active":true,"awake":false,"direction":0}', 'fixture:torch{}'];

test('a session whose Script API keys carry properties BDS does not save, or lack ones it does, pairs by the NBT BDS saved', () => {
	const { args, out } = setup(UPGRADED, [], { pack: ALIASED, voidKey: 'fixture:void{"structure_void_type":"void"}' });
	const r = go(args);
	assert.equal(r.code, 0, r.text);
	assert.match(r.text, /7 of 7 states paired, version 1\.21\.60\.33\nrun: holds\n/);
	assert.doesNotMatch(r.text, /wall_block_type|direction|structure_void_type|rail_data_bit/);
	assert.match(r.text, /fixture:old_rail: renamed to fixture:rail\n {2}fixture:torch: removed lit\nMATCH/);
	assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).addedProperties, { 'fixture:frame': { check: { byte: 0 } } });
});

test('a position the session logged but whose NBT BDS did not save, in riftal:upgraded or the leftover row\'s copy, is a MISMATCH, as is a position logged as two keys', () => {
	const cases = [
		[setup([...UPGRADED.slice(0, 2), null, ...UPGRADED.slice(3)], [], { pack: ALIASED }), /fixture:old_rail\[\] at structure 0,0,2 was not read, so BDS is not shown to upgrade it/],
		[setup(UPGRADED, [], { rows: [0] }), /fixture:void\[\] at level 16,260,-48 was not read, so BDS is not shown to upgrade it/],
		[setup(UPGRADED, [placed('structure', { x: 0, y: 0, z: 0 }, 'fixture:frame{"stability":9}')]), /structure 0,0,0 was logged as fixture:frame\[check=b:0,stability=i:0\] and as fixture:frame\[stability=i:9\]/],
	];
	for (const [{ args, out }, want] of cases) {
		const r = go(args);
		assert.equal(r.code, 1, r.text);
		assert.match(r.text, want);
		assert.match(r.text, /MISMATCH, nothing written$/);
		assert.equal(fs.existsSync(out), false);
	}
});

// fixture:press stands for disc_press on 1.26.70.26: a block the new build lacks entirely,
// whose compound BDS saves back as it found it (pmmp-updater#10, issuecomment-7467013072).
const PRESS = [block('fixture:press', { facing: 'north' }, 1), block('fixture:press', { facing: 'south' }, 1)];
const PRESSED = [...OLD, ...PRESS];

test('a block the new palette holds no state of, read back unchanged at every position, is kept as saved, counted and given no schema entry', () => {
	const { args, out } = setup([...UPGRADED, ...PRESS], [], { old: PRESSED });
	const r = go(args);
	assert.equal(r.code, 0, r.text);
	assert.match(r.text, /7 of 9 states paired, 2 kept as saved, version 1\.21\.60\.33\nrun: holds\nkept as saved, blocks the new build lacks \(1\):\n {2}fixture:press: 2 states\nby block \(4\):\n/);
	assert.match(r.text, /fixture:old_rail: renamed to fixture:rail\n {2}fixture:torch: removed lit\nMATCH/);
	const schema = JSON.parse(fs.readFileSync(out, 'utf8'));
	assert.doesNotMatch(JSON.stringify(schema), /fixture:press/);
	const without = setup();
	assert.equal(go(without.args).code, 0);
	assert.deepEqual(schema, JSON.parse(fs.readFileSync(without.out, 'utf8')));
});

test('a block the new palette lacks, read changed at one position or not read at one, a block it holds read as a state it lacks, and minecraft:unknown it lacks, are each a MISMATCH', () => {
	const press = (states) => block('fixture:press', states, 1);
	const cases = [
		[setup([...UPGRADED, press({ facing: 'north', powered: true }), PRESS[1]], [], { old: PRESSED }), /fixture:press\[facing=s:"north"\] at structure 1,0,2 was read as fixture:press\[facing=s:"north",powered=b:1\], which/],
		[setup([...UPGRADED, block('fixture:rail'), PRESS[1]], [], { old: PRESSED }), /fixture:press\[facing=s:"south"\] at structure 1,0,3 was read as fixture:press\[facing=s:"south"\], which/],
		[setup([...UPGRADED, null, PRESS[1]], [], { old: PRESSED }), /fixture:press\[facing=s:"north"\] at structure 1,0,2 was not read, so BDS is not shown to upgrade it/],
		[setup([...UPGRADED.slice(0, 5), OLD[5]]), /fixture:torch\[facing=s:"up",lit=b:1\] at structure 1,0,1 was read as fixture:torch\[facing=s:"up",lit=b:1\], which the new build's palette does not hold as a block/],
		[setup([...UPGRADED, unknown], [], { old: [...OLD, unknown], now: NEW.filter((s) => s !== unknown) }), /minecraft:unknown\[\] at structure 1,0,2 was read as minecraft:unknown\[\], which/],
	];
	for (const [{ args, out }, want] of cases) {
		const r = go(args);
		assert.equal(r.code, 1, r.text);
		assert.match(r.text, want);
		assert.match(r.text, /old states are neither paired nor kept as saved/);
		assert.doesNotMatch(r.text, /kept as saved, blocks the new build lacks|states paired, \d+ kept/);
		assert.match(r.text, /MISMATCH, nothing written$/);
		assert.equal(fs.existsSync(out), false);
	}
});

test('a session with no saved level is refused, whatever its placed.log holds', () => {
	const { args } = setup();
	fs.rmSync(path.join(args[args.indexOf('--session') + 1], 'session-level'), { recursive: true });
	assert.throws(() => up.main(args, () => {}), /no level saved by the session at .*session-level/);
});

test('blocks-upgrade.js reads the structure and row blocks-pack copies into', () => {
	const main = fs.readFileSync(path.join(__dirname, '..', 'blocks-pack', 'scripts', 'main.js'), 'utf8');
	assert.equal(main.match(/^const UPGRADED = '([^']+)';$/m)[1], up.UPGRADED);
	assert.match(main, /^const COPY = \{ \.\.\.LEFTOVER, z: LEFTOVER\.z \+ 2 \};$/m);
	assert.deepEqual(up.COPY, { x: 16, y: 260, z: -46 });
});

test('as pmmp\'s upgrader applies it, a remapped state matches its own entry before a shorter one it holds, and an added property keeps a value already set', () => {
	const s = (name, states) => ({ name, states });
	const lit = s('fixture:x', [['p', 'b', 1]]);
	assert.equal(up.apply({ addedProperties: { 'fixture:x': { p: { byte: 0 } } } }, lit), up.apply({}, lit));
	const pairs = [{ old: s('fixture:heart', [['active', 'b', 1]]), now: s('fixture:heart', [['active', 'b', 0]]) },
		{ old: s('fixture:heart', [['active', 'b', 1], ['awake', 'b', 0]]), now: s('fixture:heart', [['active', 'b', 1], ['awake', 'b', 0]]) }];
	const { schema } = up.derive(pairs, VERSION);
	for (const p of pairs) assert.equal(up.apply(schema, p.old), up.apply({}, p.now));
	schema.remappedStates['fixture:heart'].reverse();
	assert.notEqual(up.apply(schema, pairs[1].old), up.apply({}, pairs[1].now));
});

test('block_indices as a list of int arrays or of int lists gives the same blocks, and any other shape is named', () => {
	const root = fx.tempDir('bds-upgrade-indices');
	const read = (name, layers) => up.level(leveldb.read(path.join(level(path.join(root, name), OLD, block('fixture:void', {}, 1), layers), 'level', 'db')));
	const lists = read('lists');
	assert.equal(lists.size, OLD.length + 1);
	assert.deepEqual(read('arrays', (ix) => [11, [ix, ix.map(() => -1)]]), lists);
	assert.throws(() => read('ints', (ix) => [3, ix]), /block_indices is a list of tag type 3, 8 long, its first entry a number, not/);
	assert.throws(() => read('empty', () => [0, []]), /block_indices is a list of tag type 0, 0 long, with no first entry, not/);
});

test('parseArgs takes only the old build, a 1.26.70 build and an --out outside this repository', () => {
	const dirs = (o, n) => ['--old', path.join('x', o), '--new', path.join('x', n), '--session', 's'];
	assert.throws(() => up.parseArgs(dirs('1.26.63.1', '1.26.70.22')), /--old is 1\.26\.63\.1, not 1\.26\.60\.6/);
	assert.throws(() => up.parseArgs(dirs('1.26.60.6', '1.26.63.1')), /--new is 1\.26\.63\.1, not 1\.26\.70\.<n>/);
	assert.throws(() => up.parseArgs([...dirs('1.26.60.6', '1.26.70.22'), '--out', path.join(pkg.REPO, 'packages', 'x.json')]), /inside this repository/);
	assert.throws(() => up.parseArgs(['--old', 'x']), /give --old, --new and --session/);
	assert.throws(() => up.packState('nobrace'), /not a key blocks-pack logs/);
});
