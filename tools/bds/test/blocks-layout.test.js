'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const samples = require('../samples');
const delta = require('../blocks-delta');
const layout = require('../blocks-layout');
const cmp = require('../blocks-compare');

const OURS = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'packages', 'bedrock-data', 'canonical_block_states.nbt'));

// Invented blocks laid out by the rule: each block the full product of its properties, the
// first listed varying fastest, and blocks in FNV-1 64 order of their names. The two walls
// share a schema and its order, which is not the alphabetical one. fixture:rep gains
// `locked` and three blocks are new: wall_new and stair_new, and ghost, which BDS keeps none of.
const WALL = [['post', [false, true]], ['n', ['none', 'low', 'tall']], ['e', ['none', 'low', 'tall']]];
const STAIR = [['dir', [0, 1, 2, 3]], ['up', [false, true]]];
const REP = [['facing', ['north', 'south']], ['delay', [0, 1]]];
const tag = (v) => (typeof v === 'boolean' ? [1, Number(v)] : typeof v === 'number' ? [3, v] : [8, v]);
const state = (name, props) => [['name', 8, name], ['states', 10, props.map(([k, v]) => [k, ...tag(v)])], ['version', 3, 1]];
function block(name, props) {
	let combos = [[]];
	for (const [k, vs] of props) combos = vs.flatMap((v) => combos.map((c) => [...c, [k, v]]));
	return combos.map((c) => state(name, c));
}
const lay = (blocks) => Object.keys(blocks).filter((n) => blocks[n]).sort((x, y) => (samples.fnv1(x) < samples.fnv1(y) ? -1 : 1)).flatMap((n) => block(n, blocks[n]));
const OLD = { 'fixture:air': [], 'fixture:lamp': [['lit', [false, true]]], 'fixture:wall_a': WALL, 'fixture:wall_b': WALL, 'fixture:stair_a': STAIR, 'fixture:rep': REP };
const NEW = { ...OLD, 'fixture:rep': [...REP, ['locked', [false, true]]], 'fixture:wall_new': WALL, 'fixture:stair_new': STAIR, 'fixture:ghost': [['lit', [false, true]]] };
const key = delta.key;
const named = (n) => (c) => key(c).startsWith(`${n}[`);

// BDS keeps every unchanged state but the lit lamp; three states of rep, one per varying
// property; wall_new's first state, its other states each with two first updates at their
// IDs; and the one stair_new state that tells its two orders apart.
function scenario({ old = OLD, now = NEW, keep = () => true, firsts = (k, id) => [id, id] } = {}) {
	const [base, palette] = [lay(old), lay(now)];
	const ids = new Map(palette.map((c, id) => [key(c), id]));
	const only = new Set(['fixture:rep[delay=i:0,facing=s:"south",locked=b:0]', 'fixture:rep[delay=i:1,facing=s:"north",locked=b:0]', 'fixture:rep[delay=i:0,facing=s:"north",locked=b:1]',
		'fixture:wall_new[e=s:"none",n=s:"none",post=b:0]', 'fixture:stair_new[dir=i:1,up=b:0]']);
	const sent = palette.filter((c) => {
		const k = key(c);
		const name = k.slice(0, k.indexOf('['));
		return keep(k) && (old[name] && name !== 'fixture:rep' ? k !== 'fixture:lamp[lit=b:1]' : only.has(k));
	}).map((c) => [c, ids.get(key(c))]);
	const kept = new Set(sent.map(([c]) => key(c)));
	const f = new Map(palette.filter((c) => !kept.has(key(c))).map((c) => [key(c), firsts(key(c), ids.get(key(c))).map((id, i) => ({ id, where: `${i},264,0`, how: i ? 'alone' : 'set' }))]));
	const args = { base, newPalette: [...palette].reverse(), changed: delta.changed(base, palette), sent, firsts: f };
	return { base, palette, ids, sent, args, d: layout.derive(args) };
}
const block_ = (d, n) => d.blocks.find((b) => b.name === n);

test('a changed block BDS kept some states of takes the layout\'s IDs for the rest, by one fitting order or its schema\'s confirmed one, and the result is a MATCH', () => {
	const { base, palette, sent, d } = scenario({ now: { ...NEW, 'fixture:ghost': undefined } });
	assert.deepEqual([d.i, d.iv], [[], []]);
	const rep = block_(d, 'fixture:rep');
	assert.deepEqual([rep.kept, rep.fits, rep.of, rep.branch, rep.order, rep.derived.length], [3, 1, 6, 'one order fits', ['facing', 'delay', 'locked'], 5]);
	const wall = block_(d, 'fixture:wall_new');
	assert.deepEqual([wall.kept, wall.fits, wall.of, wall.branch, wall.order, wall.derived.length], [1, 6, 6, 'its schema\'s order, confirmed by 34 first updates', ['post', 'n', 'e'], 17]);
	const stair = block_(d, 'fixture:stair_new');
	assert.deepEqual([stair.fits, stair.of, stair.branch, stair.derived.length], [1, 2, 'one order fits', 7]);
	assert.equal(d.derived.length, 29);
	const r = delta.build({ base, oldPalette: base, newPalette: [...palette].reverse(), sent, derived: d.derived });
	assert.equal(r.report.match, true, delta.render(r.report));
	assert.deepEqual(r.states.map(key), palette.map(key));
	assert.deepEqual([r.report.kept, r.report.derived, r.report.inherited], [palette.length - 30, 29, 1]);
	assert.match(delta.render(r.report), /^\d+ IDs: \d+ at the ID BDS sent, 29 derived from the layout, 1 in our order$/m);
	const text = layout.render(d);
	assert.match(text, /^i, every kept state at the layout rule's ID: holds\niv, our file laid out by the rule: holds\nderived, by changed block: 29 states$/m);
	assert.match(text, /^ {2}fixture:wall_new: derived 17, 1 of 18 kept, 6 of 6 orders fit, ii decided by its schema's order, confirmed by 34 first updates: post,n,e$/m);
	assert.match(text, new RegExp(`^ {4}derived fixture:wall_new\\[e=s:"tall",n=s:"tall",post=b:1\\] at ${palette.findIndex((c) => key(c) === 'fixture:wall_new[e=s:"tall",n=s:"tall",post=b:1]')}$`, 'm'));
	assert.match(text, /^ {2}fixture:rep: derived 5, 3 of 8 kept, 1 of 6 orders fit, ii decided by one order fits: facing,delay,locked$/m);
	assert.match(text, /^v, control leave-out: not in this run; a derived state stands only with v holding in the 1\.26\.63\.1 control at this tool head$/m);
});

test('iii: a changed block with no kept state is not derived, and stays an item a MISMATCH', () => {
	const { base, palette, sent, d } = scenario();
	assert.deepEqual(block_(d, 'fixture:ghost'), { name: 'fixture:ghost', states: 2, kept: 0, derived: [], why: 'iii, BDS kept none of its states' });
	assert.equal(d.derived.length, 29);
	const r = delta.build({ base, oldPalette: base, newPalette: palette, sent, derived: d.derived });
	assert.deepEqual(r.report.items.a, ['fixture:ghost[lit=b:0]', 'fixture:ghost[lit=b:1]'].map((k) => `${k} was not sent, and its block changed`));
	assert.equal(r.report.match, false);
	assert.match(layout.render(d), /^ {2}fixture:ghost: not derived, 0 of 2 kept; iii, BDS kept none of its states$/m);
});

test('i: one kept state anywhere off the rule\'s ID, or a changed block no order fits, and nothing is derived', () => {
	const lamp = scenario({ now: { ...NEW, 'fixture:ghost': undefined } });
	const moved = lamp.sent.map(([c, id]) => [c, key(c) === 'fixture:lamp[lit=b:0]' ? id + 1 : id]);
	const d = layout.derive({ ...lamp.args, sent: moved });
	assert.deepEqual(d.i, [`fixture:lamp[lit=b:0] was kept at ${lamp.ids.get('fixture:lamp[lit=b:0]') + 1}, and the rule gives it ${lamp.ids.get('fixture:lamp[lit=b:0]')}`]);
	assert.deepEqual([d.derived, block_(d, 'fixture:wall_new').why], [[], 'nothing is derived while i or iv does not hold']);
	assert.match(layout.render(d), /^i, every kept state at the layout rule's ID: BROKEN, so nothing is derived \(1\)$/m);
	const r = delta.build({ base: lamp.base, oldPalette: lamp.base, newPalette: lamp.palette, sent: moved, derived: d.derived });
	assert.equal(r.report.items.a.length, 29);
	const stair = lamp.sent.map(([c, id]) => [c, key(c) === 'fixture:stair_new[dir=i:1,up=b:0]' ? id + 3 : id]);
	const s = layout.derive({ ...lamp.args, sent: stair });
	assert.deepEqual([s.i, s.derived], [['fixture:stair_new: no order puts its kept states at their IDs'], []]);
	const one = lamp.sent.find(([c]) => key(c) === 'fixture:stair_new[dir=i:1,up=b:0]');
	const twice = layout.derive({ ...lamp.args, sent: [...lamp.sent, one] });
	assert.deepEqual([twice.i, block_(twice, 'fixture:stair_new').kept, twice.derived.length], [[], 1, 29]);
	const two = layout.derive({ ...lamp.args, sent: [...lamp.sent, [one[0], one[1] + 1]] });
	assert.deepEqual([two.i, two.derived], [['fixture:stair_new: no order puts its kept states at their IDs'], []]);
	const gone = layout.derive({ ...lamp.args, sent: [...lamp.sent, [state('fixture:none', []), 0]] });
	assert.deepEqual([gone.i, gone.derived], [['fixture:none[] was kept at 0, and the new palette does not hold it'], []]);
});

test('ii: where several orders fit, the schema\'s order must be among them and every first update must confirm it', () => {
	const base = { now: { ...NEW, 'fixture:ghost': undefined } };
	// Walls with one more property: their values still order n and e, and their schema is not wall_new's.
	const TALL = { 'fixture:wall_a': [...WALL, ['x', [0, 1]]], 'fixture:wall_b': [...WALL, ['x', [0, 1]]] };
	const odd = 'fixture:wall_new[e=s:"low",n=s:"tall",post=b:1]';
	const cases = [
		[{ firsts: (k, id) => (k === odd ? [id, id + 1] : [id, id]) }, new RegExp(`^BDS's first update at ${odd.replace(/[[\]]/g, '\\$&')}, 1,264,0 by alone, is \\d+, and its schema's order gives \\d+$`)],
		[{ firsts: (k, id) => (k === odd ? [] : [id]) }, /^BDS sent no first update at .*post=b:1\] to confirm its schema's order$/],
		[{ old: { ...OLD, ...TALL }, now: { ...NEW, ...TALL, 'fixture:ghost': undefined } }, /^no other block of our file has its schema$/],
	];
	for (const [over, why] of cases) {
		const { d } = scenario({ ...base, ...over });
		const wall = block_(d, 'fixture:wall_new');
		assert.deepEqual([d.i, d.iv, wall.fits, wall.derived], [[], [], 6, []]);
		assert.match(wall.why, why);
		assert.equal(d.derived.length, 12);
		assert.match(layout.render(d), /^ {2}fixture:wall_new: not derived, 1 of 18 kept, 6 of 6 orders fit; /m);
	}
});

test('iv: a break in our file\'s layout, an order per schema or a value order, and nothing is derived', () => {
	const cases = [
		[{ 'fixture:wall_b': [WALL[1], WALL[0], WALL[2]] }, /^the blocks of schema .* stand in 2 orders: n,post,e \(fixture:wall_b\), post,n,e \(fixture:wall_a\)$/],
		[{ 'fixture:lamp': [['lit', [true, false]]] }, /^fixture:lamp is not the full product of its values in one property order$/],
		[{ 'fixture:wall_b': [WALL[0], ['n', ['tall', 'low', 'none']], WALL[2]] }, /^our file orders the values of n two ways$/],
	];
	for (const [blocks, line] of cases) {
		const { d } = scenario({ old: { ...OLD, ...blocks }, now: { ...NEW, ...blocks, 'fixture:ghost': undefined } });
		assert.ok(d.iv.some((l) => line.test(l)), d.iv.join('\n'));
		assert.deepEqual(d.derived, []);
		assert.match(layout.render(d), /^iv, our file laid out by the rule: BROKEN, so nothing is derived \(\d\)$/m);
	}
	const s = scenario({ now: { ...NEW, 'fixture:ghost': undefined } });
	const lamp = s.base.filter(named('fixture:lamp'));
	const moved = layout.derive({ ...s.args, base: [...lamp, ...s.base.filter((c) => !named('fixture:lamp')(c))] });
	assert.deepEqual([moved.i, moved.derived], [[], []]);
	assert.match(moved.iv.join(), /out of FNV-1 64 order/);
	const split = layout.derive({ ...s.args, base: [...lamp.slice(0, 1), ...s.base.filter((c) => !named('fixture:lamp')(c)), ...lamp.slice(1)] });
	assert.match(split.iv.join(), /^fixture:lamp is not contiguous, and resumes at \d+/);
	const fresh = scenario({ now: { ...NEW, 'fixture:ghost': undefined, 'fixture:wall_new': [WALL[0], ['n', ['none', 'low', 'tall', 'new']], WALL[2]] } });
	assert.deepEqual([fresh.d.i, fresh.d.iv, block_(fresh.d, 'fixture:wall_new').why], [[], [], 'its n value "new" has no place in our file\'s order of n']);
});

test('v: the control derives every block of our file again and fails on one ii orders differently', () => {
	const base = lay(OLD);
	const run = (sent) => layout.derive({ base, newPalette: base, changed: new Set(), sent, control: true });
	const all = base.map((c, id) => [c, id]);
	const held = run(all.filter(([c]) => !named('fixture:wall_b')(c) || key(c) === 'fixture:wall_b[e=s:"none",n=s:"none",post=b:0]'));
	assert.deepEqual([held.i, held.iv, held.derived, held.fails, held.holds], [[], [], [], false, true]);
	assert.match(layout.render(held), /^v, control leave-out: holds, 5 blocks of more than one state: 4 by one order, 0 by their schema's order, 1 undecided, 0 disagree\n {2}undecided fixture:wall_b: BDS sent no first update at .* to confirm its schema's order$/m);
	const confirmed = layout.derive({ base, newPalette: base, changed: new Set(), sent: all.filter(([c]) => !named('fixture:wall_b')(c) || key(c) === 'fixture:wall_b[e=s:"none",n=s:"none",post=b:0]'), firsts: new Map(all.filter(([c]) => named('fixture:wall_b')(c)).map(([c, id]) => [key(c), [{ id, where: 'x', how: 'set' }]])), control: true });
	assert.match(layout.render(confirmed), /^v, control leave-out: holds, 5 blocks of more than one state: 4 by one order, 1 by their schema's order, 0 undecided, 0 disagree$/m);
	const stair = base.map((c, id) => [c, id]).filter(([c]) => named('fixture:stair_a')(c));
	const start = stair[0][1];
	const swapped = all.map(([c, id]) => (named('fixture:stair_a')(c) ? [c, start + ((id - start) % 4) * 2 + Math.floor((id - start) / 4)] : [c, id]));
	const r = run(swapped);
	assert.equal(r.fails, true);
	assert.equal(r.i.length, 6);
	assert.match(layout.render(r), /^v, control leave-out: MISMATCH, 5 blocks of more than one state: 5 by one order, 0 by their schema's order, 0 undecided, 1 disagree\n {2}disagrees fixture:stair_a: ii gives up,dir by one order fits, and our file differs, ours dir,up$/m);
	const ours = delta.decode(OURS);
	const self = layout.derive({ base: ours, newPalette: ours, changed: new Set(), sent: ours.map((c, id) => [c, id]).filter(([, id]) => id % 5 !== 2), control: true });
	assert.deepEqual([self.i, self.iv, self.fails], [[], [], false]);
	assert.match(layout.render(self), /^v, control leave-out: holds, \d+ blocks of more than one state: \d+ by one order, 0 by their schema's order, 0 undecided, 0 disagree$/m);
});

test('build() places a derived state only in a free ID of a changed block it did not keep, and refuses the rest under b', () => {
	const { base, palette, sent, d } = scenario({ now: { ...NEW, 'fixture:ghost': undefined } });
	const build = (derived) => delta.build({ base, oldPalette: base, newPalette: palette, sent, derived }).report;
	const [first, lamp] = [d.derived[0], palette.find((c) => key(c) === 'fixture:lamp[lit=b:1]')];
	const cases = [
		[[...d.derived, [first[0], first[1] + 1]], new RegExp(`^${key(first[0]).replace(/[[\]]/g, '\\$&')} was derived at ${first[1]} and at ${first[1] + 1}$`)],
		[[...d.derived.slice(1), [first[0], d.derived[1][1]]], /^.* was derived at \d+, which .* holds$/],
		[[...d.derived, [lamp, palette.indexOf(lamp)]], /^fixture:lamp\[lit=b:1\] was derived at \d+, and only an unsent state of a changed block in the new palette takes a derived ID$/],
		[[...d.derived, [sent[0][0], sent[0][1]]], /and only an unsent state of a changed block/],
		[d.derived.map(([c, id], i) => [c, i ? id : palette.length]), /was derived at \d+, and only an unsent state/],
	];
	for (const [derived, line] of cases) {
		const r = build(derived);
		assert.equal(r.match, false);
		assert.ok(r.items.b.some((l) => line.test(l)), r.items.b.join('\n'));
	}
});

test('sent() gathers BDS\'s first update at every slot each state was placed at, kept there or not', () => {
	const dir = fx.tempDir('bds-layout-sent');
	const [a, b] = [state('fixture:lamp', [['lit', false]]), state('fixture:lamp', [['lit', true]])];
	const at = (x) => ({ x, y: 264, z: 0 });
	const placed = [[a, at(2), null], [b, at(4), null], [b, at(6), 'alone']].map(([c, p, how], i) => `[INFO] RIFTAL_PLACED ${JSON.stringify({ at: p, structure: { x: i ? 1 : 0, y: 0, z: 0 }, key: key(c), ...(how ? { how } : {}) })}`);
	fs.writeFileSync(path.join(dir, 'placed.log'), [...placed, '[INFO] RIFTAL_PLACED_ALL {"placed":3}'].join('\n'));
	const now = { at: new Map([['structure 0,0,0', a], ['structure 1,0,0', b]]), row: [], leftover: [] };
	const dump = { start_game: { hashes: false }, block_updates: [[2, 264, 0, 5, 3, 0], [4, 264, 0, 7, 3, 0], [4, 264, 0, 6, 3, 0], [6, 264, 0, 6, 3, 0], [6, 264, 0, 9, 3, 1]] };
	const [problems, notKept, firsts] = [[], [], new Map()];
	const pairs = cmp.sent(dir, dump, now, problems, notKept, new Map(), firsts);
	assert.deepEqual([problems, pairs.map(([c, id]) => [key(c), id])], [[], [['fixture:lamp[lit=b:0]', 5], ['fixture:lamp[lit=b:1]', 6]]]);
	assert.deepEqual(Object.fromEntries(firsts), {
		'fixture:lamp[lit=b:0]': [{ id: 5, where: '2,264,0', how: 'set' }],
		'fixture:lamp[lit=b:1]': [{ id: 7, where: '4,264,0', how: 'set' }, { id: 6, where: '6,264,0', how: 'alone' }],
	});
});

// A record.js --blocks output as blocks-compare.test.js writes one: the template holds every
// state but the last, which is a leftover in the level's row from 16,260,-48.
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
const packKey = (c) => `${c[0][2]}${JSON.stringify(Object.fromEntries(c[1][2].map(([k, t, v]) => [k, t === 1 ? Boolean(v) : v])))}`;
function output(dir, states) {
	const [list, leftover] = [states.slice(0, -1), states.slice(-1)];
	const indices = [...list.keys()];
	const template = [['size', 9, [3, [list.length, 1, 1]]], ['structure', 10, [['block_indices', 9, [9, [[3, indices], [3, indices.map(() => -1)]]]],
		['palette', 10, [['default', 10, [['block_palette', 9, [10, list]]]]]]]]];
	const words = Buffer.alloc(2048);
	words.writeUInt32LE(1 << 16, 0);
	const sub = Buffer.concat([Buffer.from([9, 1, 16, 4 << 1]), words, u32(2), leRoot(state('minecraft:air', [])), leRoot(leftover[0])]);
	const ops = [['structuretemplate_riftal:blocks', leRoot(template)], [Buffer.concat([u32(1), u32(-3), Buffer.from([0x2f, 16])]).toString('latin1'), sub]];
	const batch = Buffer.concat([Buffer.alloc(8, 0), u32(ops.length), ...ops.map(([k, v]) => Buffer.concat([Buffer.from([1]), varint(k.length), Buffer.from(k, 'latin1'), varint(v.length), v]))]);
	return fx.writeTree(dir, {
		'level/db/000003.log': Buffer.concat([u32(0), Buffer.from([batch.length & 0xff, batch.length >> 8, 1]), batch]),
		'blocks.log': `[INFO] RIFTAL_SAVED ${JSON.stringify({ structure: list.length, leftover: leftover.map(packKey) })}\n`,
	});
}

// Every state at its own slot, sent at its ID, except the states of wall_new but its first:
// BDS sends each at its ID and then at another, so none is kept and each first update is its ID.
function compareRun(build, now, { derive } = {}) {
	const root = fx.tempDir('bds-layout-compare');
	const old = lay({ 'fixture:wall_a': WALL, 'fixture:wall_b': WALL, 'fixture:lamp': OLD['fixture:lamp'] });
	const palette = lay(now);
	output(path.join(root, '1.26.60.6'), old);
	const last = palette.length - 1;
	const placed = palette.map((c, j) => `[INFO] RIFTAL_PLACED ${JSON.stringify({ at: { x: 2 * j, y: 264, z: 0 }, ...(j === last ? { level: { x: 16, y: 260, z: -48 } } : { structure: { x: j, y: 0, z: 0 } }), key: packKey(c) })}`);
	fx.writeTree(output(path.join(root, build), palette), { 'placed.log': [...placed, `[INFO] RIFTAL_PLACED_ALL {"placed":${palette.length}}`].join('\n') });
	const unkept = (c) => named('fixture:wall_new')(c) && key(c) !== 'fixture:wall_new[e=s:"none",n=s:"none",post=b:0]';
	const block_updates = palette.flatMap((c, j) => (unkept(c) ? [j, 500] : [j]).map((id) => [2 * j, 264, 0, id, 3, 0]));
	fs.writeFileSync(path.join(root, 'dump.json'), JSON.stringify({ start_game: { hashes: false }, block_updates }));
	fs.writeFileSync(path.join(root, 'ours.nbt'), delta.encode(old));
	const lines = [];
	const was = layout.derive;
	if (derive) layout.derive = (a) => derive(was(a));
	try {
		const code = cmp.main(['--new', path.join(root, build), '--old', path.join(root, '1.26.60.6'), '--base', path.join(root, 'ours.nbt'), '--dump', path.join(root, 'dump.json'), ...(build === '1.26.70.26' ? [] : ['--control'])], (s) => lines.push(s));
		const out = path.join(root, build, 'canonical_block_states.nbt');
		return { code, text: lines.join('\n'), palette, written: fs.existsSync(out) ? fs.readFileSync(out) : null };
	} finally {
		layout.derive = was;
	}
}

test('blocks-compare derives a new block BDS kept one state of from its first updates, and writes the file on a MATCH', () => {
	const { code, text, palette, written } = compareRun('1.26.70.26', { 'fixture:wall_a': WALL, 'fixture:wall_b': WALL, 'fixture:lamp': OLD['fixture:lamp'], 'fixture:wall_new': WALL });
	assert.equal(code, 0, text);
	assert.ok(written.equals(delta.encode(palette)));
	assert.match(text, /^\d+ IDs: \d+ at the ID BDS sent, 17 derived from the layout, 0 in our order$/m);
	assert.match(text, /^a: holds$/m);
	assert.match(text, /^ {2}fixture:wall_new: derived 17, 1 of 18 kept, 6 of 6 orders fit, ii decided by its schema's order, confirmed by 17 first updates: post,n,e$/m);
	assert.match(text, /\nMATCH, written to /);
});

test('blocks-compare\'s control fails when v does, and holds with v holding', () => {
	const ours = { 'fixture:wall_a': WALL, 'fixture:wall_b': WALL, 'fixture:lamp': OLD['fixture:lamp'] };
	const held = compareRun('1.26.63.1', ours);
	assert.equal(held.code, 0, held.text);
	assert.match(held.text, /^v, control leave-out: holds, 3 blocks of more than one state: 3 by one order, 0 by their schema's order, 0 undecided, 0 disagree$/m);
	assert.match(held.text, /^e, control: holds$/m);
	const failed = compareRun('1.26.63.1', ours, { derive: (d) => ({ ...d, fails: true }) });
	assert.equal(failed.code, 1);
	assert.equal(failed.written, null);
	assert.match(failed.text, /^e, control: holds\nMISMATCH, nothing written$/m);
});
