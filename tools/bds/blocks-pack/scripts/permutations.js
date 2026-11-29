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
