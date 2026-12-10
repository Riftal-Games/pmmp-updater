// Every combination of a block's states, each one either asked for or left to BDS, is
// resolved, and yields what BDS made of it, or null if refused. Leaving one out matters:
// BDS gives creaking_heart's `awake` only while `active` is not asked for. BlockStates
// lists one set of values per state for every block that uses it, so an int state's
// values are also walked up from 0 for each block alone while BDS keeps the value asked
// for, which reaches values the list lacks, such as a chalkboard's direction above 3. The
// caller keeps each distinct permutation once.
const WALK = 1024;

function ints(id, name, listed, api) {
	const out = new Set(listed);
	for (let v = 0; v < WALK; v++) {
		let kept;
		try {
			kept = api.resolve(id, { [name]: v }).getAllStates()[name] === v;
		} catch {
			kept = false;
		}
		if (!kept) break;
		out.add(v);
	}
	return [...out].sort((a, b) => a - b);
}

export function* permutations(id, api) {
	const names = Object.keys(api.resolve(id).getAllStates());
	const lists = names.map((n) => {
		const listed = Array.from(api.values(n));
		if (!listed.length) throw new Error(`${id} has a state with no values`);
		return [undefined, ...(typeof listed[0] === 'number' ? ints(id, n, listed, api) : listed)];
	});
	const at = names.map(() => 0);
	for (;;) {
		try {
			yield api.resolve(id, Object.fromEntries(names.map((n, i) => [n, lists[i][at[i]]]).filter(([, v]) => v !== undefined)));
		} catch {
			yield null;
		}
		let i = 0;
		while (i < at.length && ++at[i] === lists[i].length) at[i++] = 0;
		if (i === at.length) return;
	}
}

// A position in a structure 64 wide and deep for the i-th permutation.
export const position = (i) => ({ x: i % 64, y: Math.floor(i / 4096), z: Math.floor(i / 64) % 64 });

// The n-th block set on its own: two blocks from the next on every axis, at y 264 to 318,
// over any terrain, in chunk x 1 to 3 and z -2 to 2. With the spawn in chunk 0, 0 those
// lie inside a tick-distance of 4, since the Script API reads no block in a chunk that
// does not tick.
export function slot(n) {
	const [c, r] = [Math.floor(n / 1792), n % 1792];
	if (c >= 15) throw new Error(`slot ${n} is past the last chunk`);
	return { x: 16 * (1 + (c % 3)) + 2 * (r % 8), y: 264 + 2 * Math.floor(r / 64), z: 16 * (Math.floor(c / 3) - 2) + 2 * (Math.floor(r / 8) % 8) };
}

// The second pass places in chunks x -3 to 0 and z -2 to 2, apart from every slot.
// site(n) is slot(n) moved to chunk x -3 to -1, for a block placed with nothing around it.
export const site = (n) => ({ ...slot(n), x: slot(n).x - 64 });

// cell(n) is the n-th place a block is built into, at x 8 in chunk x 0, with room for every
// offset builds() gives, x -8 to 2, y -2 to 0 and z -2 to 2, and one block of air between
// any two cells and between a cell and any site.
export const CELLS = 13 * 14;
export function cell(n) {
	if (n >= CELLS) throw new Error(`cell ${n} is past the last`);
	return { x: 8, y: 266 + 4 * Math.floor(n / 13), z: -30 + 6 * (n % 13) };
}

const AXES = { north: 'z', south: 'z', east: 'x', west: 'x' };
// The axis a repeater points along. BDS before 1.26.70 gives only `direction`, 0 south,
// 1 west, 2 north and 3 east.
export function axisOf(s) {
	if (s['minecraft:cardinal_direction'] in AXES) return AXES[s['minecraft:cardinal_direction']];
	return Number.isInteger(s.direction) ? (s.direction % 2 ? 'x' : 'z') : undefined;
}
const along = (axis, d) => (axis === 'x' ? [d, 0, 0] : [0, 0, d]);

// A repeater stands on stone. A powered one has a redstone block at both ends, so its back
// is powered whichever end that is. A locked one has a powered repeater at each side, both
// with the same `direction`, and a redstone block beyond each: whichever way that direction
// points, one of the two faces the repeater with power at its back, and locks it.
function repeater(p, s, axis, kit) {
	const out = [[0, -1, 0, kit.stone]];
	if (p.type.id === 'minecraft:powered_repeater') for (const d of [-1, 1]) out.push([...along(axis, d), kit.power]);
	const side = axis === 'x' ? 'z' : 'x';
	const locker = s.locked === true ? kit.locker(side) : undefined;
	if (locker) {
		for (const d of [-1, 1]) {
			const [x, , z] = along(side, d);
			out.push([x, -1, z, kit.stone], [...along(side, 2 * d), kit.power], [x, 0, z, locker]);
		}
	}
	return out;
}

// Scaffolding at stability n: hanging, n blocks out from a column on stone, so it holds
// nothing below; stacked, on top of the end of such a row one block lower, so it holds
// scaffolding below. Each row is set from the column out, so each block takes its stability
// from the one before.
function scaffolding(p, n, stacked, stone) {
	const y = stacked ? -1 : 0;
	const out = [[-n, y - 1, 0, stone]];
	for (let k = n; k >= (stacked ? 0 : 1); k--) out.push([-k, y, 0, p]);
	return out;
}

// The ways the second pass places a state BDS did not hold: always alone at a site, and for
// a block whose state BDS takes from its neighbours, built into a cell, each support given
// as [dx, dy, dz, permutation] from the block. kit holds stone, a redstone block and
// locker(axis), a powered unlocked repeater pointing along axis.
export function builds(p, kit) {
	const s = p.getAllStates();
	const out = [{ how: 'alone', supports: [] }];
	if ('repeater_delay' in s && axisOf(s)) out.push({ how: 'repeater', supports: repeater(p, s, axisOf(s), kit) });
	if (Number.isInteger(s.stability) && s.stability >= 0 && s.stability <= 7) {
		for (const how of ['hanging', 'stacked']) out.push({ how, supports: scaffolding(p, s.stability, how === 'stacked', kit.stone) });
	}
	return out;
}

// The first powered, unlocked repeater in perms pointing along axis.
export const locker = (perms) => (axis) => perms.find((q) => q.type.id === 'minecraft:powered_repeater' && q.getAllStates().locked !== true && axisOf(q.getAllStates()) === axis);
