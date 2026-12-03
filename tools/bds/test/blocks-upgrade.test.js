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

// One log file of one write batch: riftal:blocks 2 by 1 by 4, its last two blocks empty, and
// the leftover row's sub-chunk with fixture:void at its first block and air after it.
function level(dir, list, leftover, layers = (ix) => [9, [[3, ix], [3, ix.map(() => -1)]]]) {
	const indices = [...list.keys(), -1, -1];
	const template = [['size', 9, [3, [2, 1, 4]]], ['structure', 10, [['block_indices', 9, layers(indices)],
		['palette', 10, [['default', 10, [['block_palette', 9, [10, list.map((s) => s.c)]]]]]]]]];
	const words = Buffer.concat([Buffer.from([1 << 4]), Buffer.alloc(511)]);
	const sub = Buffer.concat([Buffer.from([9, 1, 16, 1 << 1]), words, u32(2), leRoot(block('minecraft:air').c), leRoot(leftover.c)]);
	const ops = [['structuretemplate_riftal:blocks', leRoot(template)], [Buffer.concat([u32(1), u32(-3), Buffer.from([0x2f, 16])]).toString('latin1'), sub]];
	const batch = Buffer.concat([Buffer.alloc(8, 0), u32(ops.length), ...ops.map(([k, v]) => Buffer.concat([Buffer.from([1]), varint(k.length), Buffer.from(k, 'latin1'), varint(v.length), v]))]);
	return fx.writeTree(dir, { 'level/db/000003.log': Buffer.concat([u32(0), Buffer.from([batch.length & 0xff, batch.length >> 8, 1]), batch]) });
}

const placed = (source, at, s) => `[INFO] RIFTAL_PLACED ${JSON.stringify({ at: { x: 0, y: 264, z: 0 }, [source]: at, key: s.key })}`;
function setup(reads = UPGRADED, extra = []) {
	const root = fx.tempDir('bds-upgrade');
	level(path.join(root, '1.26.60.6'), OLD, block('fixture:void', {}, 1));
	level(path.join(root, '1.26.70.22'), NEW, block('fixture:void'));
	const lines = reads.map((s, i) => s && placed('structure', { x: Math.floor(i / 4), y: 0, z: i % 4 }, s)).filter(Boolean);
	fx.writeTree(path.join(root, 'session'), { 'placed.log': [...lines, placed('level', { x: 16, y: 260, z: -48 }, block('fixture:void')), ...extra].join('\n') });
	return { args: ['--old', path.join(root, '1.26.60.6'), '--new', path.join(root, '1.26.70.22'), '--session', path.join(root, 'session')], out: path.join(root, 'session', 'block-upgrade-schema.json') };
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

// A list of int arrays is the one shape that fails the int-list reading with
// "indices.forEach is not a function", as run 46805073137 did on a level BDS saved.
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
