'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const pack = async () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(__dirname, '..', 'blocks-pack', 'scripts', 'permutations.js')).toString('base64')}`);

const block = (id, states = {}) => ({ type: { id }, getAllStates: () => states });
const STONE = block('minecraft:stone');
const POWER = block('minecraft:redstone_block');
const DIRS = ['south', 'west', 'north', 'east'];
// Every repeater state 1.26.70 gives, each direction under both names, as BDS resolves them.
const REPEATERS = ['minecraft:powered_repeater', 'minecraft:unpowered_repeater'].flatMap((id) => DIRS.flatMap((d, direction) => [false, true].map((locked) => block(id, { 'minecraft:cardinal_direction': d, locked, repeater_delay: 0, direction }))));
const KIT = { stone: STONE, power: POWER, locker: (axis) => REPEATERS.find((q) => q.type.id === 'minecraft:powered_repeater' && !q.getAllStates().locked && (axis === 'x' ? /east|west/ : /north|south/).test(q.getAllStates()['minecraft:cardinal_direction'])) };
const key = ({ x, y, z }) => `${x},${y},${z}`;
const near = ({ x, y, z }) => [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].map(([a, b, c]) => ({ x: x + a, y: y + b, z: z + c }));
// The box builds() keeps every offset in, around a cell's block.
const BOX = { x: [-8, 2], y: [-2, 0], z: [-2, 2] };

test('every site and cell lies in a chunk within a tick-distance of 4 above y 264, and nothing of one touches another, a slot or a site', async () => {
	const { slot, site, cell, CELLS } = await pack();
	const slots = new Set(Array.from({ length: 15 * 1792 }, (_, n) => key(slot(n))));
	const sites = Array.from({ length: 15 * 1792 }, (_, n) => site(n));
	assert.equal(new Set(sites.map(key)).size, sites.length);
	assert.ok(sites.every((s) => s.x <= -2 && s.x >= -48 && !slots.has(key(s)) && near(s).every((n) => !slots.has(key(n)))));
	const owner = new Map();
	for (let n = 0; n < CELLS; n++) {
		const c = cell(n);
		for (let x = BOX.x[0]; x <= BOX.x[1]; x++) for (let y = BOX.y[0]; y <= BOX.y[1]; y++) for (let z = BOX.z[0]; z <= BOX.z[1]; z++) {
			const at = { x: c.x + x, y: c.y + y, z: c.z + z };
			assert.ok(!owner.has(key(at)), `${key(at)} is in two cells`);
			owner.set(key(at), n);
		}
	}
	const taken = new Set([...slots, ...sites.map(key)]);
	for (const [k, n] of owner) {
		const [x, y, z] = k.split(',').map(Number);
		assert.ok(y >= 264 && y <= 319 && x >= 0 && x <= 15, k);
		for (const m of [{ x, y, z }, ...near({ x, y, z })]) {
			assert.ok(!taken.has(key(m)), `${k} of cell ${n} touches a slot or a site`);
			assert.ok(!owner.has(key(m)) || owner.get(key(m)) === n, `${k} of cell ${n} touches cell ${owner.get(key(m))}`);
		}
	}
	for (const s of [...sites, ...Array.from({ length: CELLS }, (_, n) => cell(n))]) assert.ok(Math.hypot(Math.floor(s.x / 16), Math.floor(s.z / 16)) < 4 && s.y >= 264 && s.y <= 318);
	assert.throws(() => cell(CELLS), /past the last/);
	assert.throws(() => site(15 * 1792), /past the last chunk/);
});

test('a block whose state is not taken from its neighbours, such as a wall or stairs, is placed alone only', async () => {
	const { builds } = await pack();
	const wall = block('minecraft:calcite_wall', { wall_connection_type_east: 'tall', wall_post_bit: false });
	const stairs = block('minecraft:calcite_stairs', { 'minecraft:corner': 'inner_left', weirdo_direction: 0, upside_down_bit: false });
	for (const p of [wall, stairs, block('fixture:frame', { stability: 8 })]) assert.deepEqual(builds(p, KIT), [{ how: 'alone', supports: [] }]);
});

// Each support's position and what it is, from the block at 0,0,0.
const layout = (supports) => new Map(supports.map(([x, y, z, q]) => [key({ x, y, z }), q]));

test('every support of every construction is in the box, never at the block, and at most one to a position', async () => {
	const { builds } = await pack();
	const all = [...REPEATERS, ...Array.from({ length: 8 }, (_, s) => [false, true].map((bottom) => block('minecraft:scaffolding', { bottom, stability_check: false, stability: s }))).flat()];
	for (const p of all) {
		for (const { supports } of builds(p, KIT).slice(1)) {
			assert.equal(layout(supports).size, supports.length);
			for (const [x, y, z] of supports) {
				assert.ok([x, y, z].some((v) => v !== 0));
				assert.ok(x >= BOX.x[0] && x <= BOX.x[1] && y >= BOX.y[0] && y <= BOX.y[1] && z >= BOX.z[0] && z <= BOX.z[1], `${x},${y},${z}`);
			}
		}
	}
});

// The way a repeater points, as one unit step, read either way round: sign 1 takes the
// direction's name as where it outputs, -1 as where its input is.
const UNIT = { south: [0, 0, 1], north: [0, 0, -1], east: [1, 0, 0], west: [-1, 0, 0] };
const out = (q, sign) => UNIT[q.getAllStates()['minecraft:cardinal_direction']].map((v) => sign * v);

test('a locked repeater is locked by exactly one powered repeater with power at its back, whichever way BDS reads a direction', async () => {
	const { builds } = await pack();
	for (const p of REPEATERS) {
		const s = p.getAllStates();
		const [, repeater] = builds(p, KIT);
		assert.equal(repeater.how, 'repeater');
		const at = layout(repeater.supports);
		assert.equal(at.get('0,-1,0'), STONE);
		const own = UNIT[s['minecraft:cardinal_direction']];
		const ends = [1, -1].map((d) => at.get(key({ x: d * own[0], y: 0, z: d * own[2] })));
		assert.deepEqual(ends, p.type.id === 'minecraft:powered_repeater' ? [POWER, POWER] : [undefined, undefined]);
		const lockers = repeater.supports.filter(([, , , q]) => q.type.id === 'minecraft:powered_repeater');
		assert.equal(lockers.length, s.locked ? 2 : 0);
		if (!s.locked) continue;
		for (const sign of [1, -1]) {
			const into = lockers.filter(([x, y, z, q]) => { const o = out(q, sign); return x + o[0] === 0 && y === 0 && z + o[2] === 0; });
			assert.equal(into.length, 1, `${JSON.stringify(s)} read with sign ${sign}`);
			const [[x, , z, q]] = into;
			const o = out(q, sign);
			assert.equal(at.get(key({ x: x - o[0], y: 0, z: z - o[2] })), POWER);
			assert.equal(at.get(key({ x, y: -1, z })), STONE);
			assert.equal(Math.abs(o[0]) + Math.abs(own[0]), 1);
		}
	}
});

test('a repeater from before 1.26.70, with only its direction, points along the axis that direction gives', async () => {
	const { builds, axisOf } = await pack();
	assert.deepEqual([0, 1, 2, 3].map((direction) => axisOf({ direction })), ['z', 'x', 'z', 'x']);
	const [, r] = builds(block('minecraft:powered_repeater', { direction: 1, repeater_delay: 2 }), KIT);
	assert.deepEqual([...layout(r.supports).keys()].sort(), ['-1,0,0', '0,-1,0', '1,0,0']);
	assert.equal(axisOf({}), undefined);
	assert.equal(builds(block('fixture:odd', { repeater_delay: 0 }), KIT).length, 1);
});

// Scaffolding's stability as Java Edition gives it: that of the scaffolding below, 0 on
// anything else solid, otherwise one more than the least beside it, at most 7; bottom when
// above 0 with no scaffolding below.
function stability(grid, at, seen = new Set()) {
	const below = grid.get(key({ ...at, y: at.y - 1 }));
	if (below === 'scaffolding') return stability(grid, { ...at, y: at.y - 1 }, seen);
	if (below === 'solid') return 0;
	seen.add(key(at));
	const beside = near(at).filter((n) => n.y === at.y && grid.get(key(n)) === 'scaffolding' && !seen.has(key(n)));
	return Math.min(7, ...beside.map((n) => stability(grid, n, new Set(seen)) + 1));
}

test('each scaffolding construction gives the block the stability it holds, hanging with nothing below and stacked on scaffolding', async () => {
	const { builds } = await pack();
	for (let s = 0; s <= 7; s++) {
		const p = block('minecraft:scaffolding', { bottom: false, stability_check: true, stability: s });
		const made = builds(p, KIT);
		assert.deepEqual(made.map(({ how }) => how), ['alone', 'hanging', 'stacked']);
		for (const { how, supports } of made.slice(1)) {
			const grid = new Map([['0,0,0', 'scaffolding'], ...supports.map(([x, y, z, q]) => [key({ x, y, z }), q === STONE ? 'solid' : 'scaffolding'])]);
			assert.ok(supports.every(([, , , q]) => q === STONE || q === p));
			assert.equal(stability(grid, { x: 0, y: 0, z: 0 }), s, `${how} at ${s}`);
			assert.equal(grid.get('0,-1,0') === 'scaffolding', how === 'stacked');
			assert.equal(grid.get('0,-1,0') === 'solid', how === 'hanging' && s === 0);
		}
	}
});

test('the locker is a powered, unlocked repeater along the axis asked for, or none', async () => {
	const { locker } = await pack();
	const find = locker(REPEATERS);
	for (const axis of ['x', 'z']) {
		const q = find(axis).getAllStates();
		assert.equal(find(axis).type.id, 'minecraft:powered_repeater');
		assert.equal(q.locked, false);
		assert.match(q['minecraft:cardinal_direction'], axis === 'x' ? /east|west/ : /north|south/);
	}
	assert.equal(locker(REPEATERS.filter((q) => q.getAllStates().locked))('x'), undefined);
});
