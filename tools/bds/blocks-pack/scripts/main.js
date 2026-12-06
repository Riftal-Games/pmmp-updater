import { BlockPermutation, BlockStates, BlockTypes, CommandPermissionLevel, CustomCommandStatus, StructureSaveMode, system, world } from '@minecraft/server';
import { builds, cell, locker, permutations, position, site, slot } from './permutations.js';

// In a fresh level, run by blocks-run.sh with no client, it saves every distinct
// permutation BDS resolves into the structure riftal:blocks, whose palette is then BDS's own
// NBT for each. One a structure cannot hold, such as structure_void, is set in the level at
// LEFTOVER instead, so a saved sub-chunk holds it.
// In that level again, run by run.sh beside the tracer, it waits for the tracer to run the
// command START, which the tracer does only once every sub-chunk it asked for is answered
// and it has sent SetLocalPlayerAsInitialized. BDS 1.26.60.6 fires playerSpawn before then,
// and a block set before the client holds its sub-chunk reaches it in the chunk, not as a
// block update. BDS runs a custom command's callback when the command executes
// (@minecraft/server 2.1.0, CustomCommandRegistry.registerCommand), here from the tracer's
// CommandRequestPacket; permission level Any with cheatsRequired false lets the tracer run
// it whatever its permission level and the level's cheats setting. It then sets each
// permutation on its own at slot(n), in chunks the client holds, logging each as
// RIFTAL_PLACED for the block update BDS sends of it. BDS recomputes a set block's state
// from its neighbours, support and ticks, so each it then reads back as another state is
// placed again in a second pass, by placing a one-block structure that holds it: once alone
// at site(n), and, for a block that takes its state from its neighbours, once in each cell
// builds() gives it, after the supports there, each support logged as RIFTAL_SUPPORT and
// never as RIFTAL_PLACED. Air is set last, over slot 0, since setting it in air changes
// nothing. One chat line, RIFTAL_DONE or RIFTAL_ERROR, then ends the session. Its RIFTAL_
// log lines go to bds.log, which run.sh copies to /out/placed.log, printing of them only a
// failed session's error names and unloaded chunks.
// Before it sets any block, it copies each state it read into the structure UPGRADED and
// the leftover row into COPY, for blocks-upgrade.js: run.sh's stop saves the level, and
// BDS writes its own NBT of each, which a Script API key does not give.
const NAME = 'riftal:blocks';
const UPGRADED = 'riftal:upgraded';
const LEFTOVER = { x: 16, y: 260, z: -48 };
const COPY = { ...LEFTOVER, z: LEFTOVER.z + 2 };
const TICKING = 'riftal_blocks';
// The chunks place() reads or sets a block in: the leftover row's, 1,-3, and every slot's,
// x 1 to 3 by z -2 to 2, as one rectangle of chunks, then those of every site and cell.
const CHUNKS = { x: [1, 3], z: [-3, 2] };
const AGAIN = { x: [-3, 0], z: [-2, 2] };
const ONE = 'riftal:one';
// tools/bds/tracer.js's START.
const START = 'riftal:start';
const api = { resolve: (id, states) => BlockPermutation.resolve(id, states), values: (name) => BlockStates.get(name).validValues };
const key = (p) => `${p.type.id}${JSON.stringify(p.getAllStates())}`;
const log = (kind, v) => console.log(`RIFTAL_${kind} ${JSON.stringify(v)}`);
const job = (gen) => new Promise((resolve, reject) => system.runJob((function* () {
	try {
		yield* gen;
		resolve();
	} catch (e) {
		reject(e);
	}
})()));
const loaded = (dim, at) => {
	try {
		return Boolean(dim.getBlock(at));
	} catch {
		return false;
	}
};
// Polls every 5 ticks, at most 240 times, until a block at each of ats reads, then throws
// with why(at) for the first that does not.
async function loads(dim, ats, why) {
	for (let t = 0, at; (at = ats.find((a) => !loaded(dim, a))); t++) {
		if (t >= 240) throw new Error(why(at));
		await system.waitTicks(5);
	}
}

async function save(dim) {
	const all = new Map();
	await job((function* () {
		for (const t of BlockTypes.getAll()) {
			for (const p of permutations(t.id, api)) {
				if (p && !all.has(key(p))) all.set(key(p), p);
				yield;
			}
		}
	})());
	const perms = [...all.values()];
	const structure = world.structureManager.createEmpty(NAME, { x: 64, y: Math.ceil(perms.length / 4096), z: 64 }, StructureSaveMode.World);
	const leftover = [];
	await job((function* () {
		for (let i = 0; i < perms.length; i++) {
			try {
				structure.setBlockPermutation(position(i), perms[i]);
			} catch {
				leftover.push(perms[i]);
			}
			yield;
		}
	})());
	structure.saveToWorld();
	if (leftover.length > 16) throw new Error(`${leftover.length} permutations fit no structure, more than one chunk row holds`);
	for (const c of ['gamerule randomtickspeed 0', 'gamerule dofiretick false', 'gamerule domobspawning false', 'gamerule spawnradius 0', 'setworldspawn 8 100 8', `tickingarea add ${LEFTOVER.x} ${LEFTOVER.y} ${LEFTOVER.z} ${LEFTOVER.x + 15} ${LEFTOVER.y} ${LEFTOVER.z} ${TICKING}`]) dim.runCommand(c);
	await loads(dim, [LEFTOVER], () => 'the leftover chunk never loaded');
	leftover.forEach((p, j) => dim.getBlock({ ...LEFTOVER, x: LEFTOVER.x + j }).setPermutation(p));
	dim.runCommand(`tickingarea remove ${TICKING}`);
	log('SAVED', { structure: perms.length - leftover.length, leftover: leftover.map(key) });
}

// The client holding a chunk does not make BDS load it for scripts, so place() keeps every
// chunk it touches ticking and waits for each to load before it reads or sets a block.
async function ticking(dim, { x: [x0, x1], z: [z0, z1] }, name) {
	dim.runCommand(`tickingarea add ${16 * x0} ${LEFTOVER.y} ${16 * z0} ${16 * x1 + 15} ${LEFTOVER.y} ${16 * z1 + 15} ${name}`);
	const chunks = [];
	for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) chunks.push({ x: 16 * cx, y: LEFTOVER.y, z: 16 * cz });
	await loads(dim, chunks, (at) => `chunk ${at.x >> 4},${at.z >> 4} never loaded`);
}

// Reads back each [at, [source, p]] once 20 ticks have passed, logs RIFTAL_CHANGED for each
// BDS holds in a state other than p, and returns those.
async function readBack(dim, placed) {
	await system.waitTicks(20);
	const changed = [];
	await job((function* () {
		for (const [at, f] of placed) {
			const held = key(dim.getBlock(at).permutation);
			if (held !== key(f[1])) {
				log('CHANGED', { at, key: key(f[1]), held });
				changed.push(f);
			}
			yield;
		}
	})());
	return changed;
}

// The second pass, over the states the first did not hold, in a ticking area of its own.
// Every support is set and has 20 ticks to settle before any state is placed, so a state's
// own updates are the only ones at its site. Returns how many it placed.
async function again(dim, redo, perms) {
	if (!redo.length) return 0;
	await ticking(dim, AGAIN, `${TICKING}_again`);
	const kit = { locker: locker(perms) };
	for (const [k, id] of [['stone', 'minecraft:stone'], ['power', 'minecraft:redstone_block']]) {
		let p;
		Object.defineProperty(kit, k, { get: () => (p ??= api.resolve(id)) });
	}
	const plan = [];
	let [s, c] = [0, 0];
	for (const f of redo) for (const { how, supports } of builds(f[1], kit)) plan.push({ f, how, supports, at: supports.length ? cell(c++) : site(s++) });
	await job((function* () {
		for (const { at, supports } of plan) {
			for (const [dx, dy, dz, q] of supports) {
				const to = { x: at.x + dx, y: at.y + dy, z: at.z + dz };
				dim.getBlock(to).setPermutation(q);
				log('SUPPORT', { at: to, key: key(q) });
				yield;
			}
		}
	})());
	await system.waitTicks(20);
	const one = world.structureManager.createEmpty(ONE, { x: 1, y: 1, z: 1 }, StructureSaveMode.Memory);
	const placed = [];
	await job((function* () {
		for (const { f, how, at } of plan) {
			// A structure holds no structure_void, which the first pass set in the level.
			try {
				one.setBlockPermutation({ x: 0, y: 0, z: 0 }, f[1]);
			} catch {
				yield;
				continue;
			}
			world.structureManager.place(one, dim, at, { includeEntities: false });
			log('PLACED', { at, ...f[0], key: key(f[1]), how });
			placed.push([at, f]);
			yield;
		}
	})());
	await readBack(dim, placed);
	world.structureManager.delete(one);
	dim.runCommand(`tickingarea remove ${TICKING}_again`);
	return placed.length;
}

// COPY lies in the leftover row's chunk, which CHUNKS keeps ticking, and in no slot's.
async function copy(dim, size, from) {
	const to = world.structureManager.createEmpty(UPGRADED, size, StructureSaveMode.World);
	await job((function* () {
		for (const [source, p] of from) {
			if (source.structure) to.setBlockPermutation(source.structure, p);
			else dim.getBlock({ ...COPY, x: source.level.x }).setPermutation(p);
			yield;
		}
	})());
	to.saveToWorld();
}

async function place(dim, structure) {
	await ticking(dim, CHUNKS, TICKING);
	const from = [];
	await job((function* () {
		const s = structure.size;
		for (let i = 0; i < s.x * s.y * s.z; i++) {
			const p = structure.getBlockPermutation(position(i));
			if (p) from.push([{ structure: position(i) }, p]);
			yield;
		}
	})());
	for (let x = LEFTOVER.x, p; (p = dim.getBlock({ ...LEFTOVER, x }).permutation).type.id !== 'minecraft:air'; x++) from.push([{ level: { ...LEFTOVER, x } }, p]);
	await copy(dim, structure.size, from);
	const put = (at, [source, p]) => {
		dim.getBlock(at).setPermutation(p);
		log('PLACED', { at, ...source, key: key(p) });
	};
	const blocks = from.filter(([, p]) => p.type.id !== 'minecraft:air');
	await job((function* () {
		for (const [n, f] of blocks.entries()) {
			put(slot(n), f);
			yield;
		}
	})());
	// BDS stores a growing plant set at age 0 at a random age, and sends that state's ID, so
	// each slot is read back and RIFTAL_CHANGED names a state BDS holds otherwise.
	const redo = await readBack(dim, blocks.map((f, n) => [slot(n), f]));
	const more = await again(dim, redo, from.map(([, p]) => p));
	from.filter(([, p]) => p.type.id === 'minecraft:air').forEach((f) => put(slot(0), f));
	log('PLACED_ALL', { placed: from.length + more });
	dim.runCommand(`tickingarea remove ${TICKING}`);
}

// The pack's start, set once the level holds the saved structure. Only the first START
// takes it; any other, or one before then, fails.
let start = null;
system.beforeEvents.startup.subscribe(({ customCommandRegistry }) => {
	customCommandRegistry.registerCommand({ name: START, description: 'Starts blocks-pack setting its blocks', permissionLevel: CommandPermissionLevel.Any, cheatsRequired: false }, () => {
		const go = start;
		start = null;
		if (!go) return { status: CustomCommandStatus.Failure };
		// The callback only queues the start, so nothing changes the level while BDS is
		// still running the command.
		system.run(go);
		return { status: CustomCommandStatus.Success };
	});
});

world.afterEvents.worldLoad.subscribe(() => {
	const dim = world.getDimension('overworld');
	const structure = world.structureManager.get(NAME);
	// The tracer fails a session on any chat line naming RIFTAL_ but one RIFTAL_DONE, so the
	// pack sends exactly one, its last.
	let said = false;
	const end = (kind) => {
		if (said) return;
		said = true;
		world.sendMessage(kind);
	};
	// run.sh prints the name alone, so a failed session is readable from the job log while
	// the message, which can name BDS's blocks, stays in placed.log.
	const fail = (e) => {
		log('ERROR', { name: e?.name ?? typeof e, message: `${e}` });
		end('RIFTAL_ERROR');
	};
	if (!structure) save(dim).catch(fail);
	else start = () => place(dim, structure).then(() => end('RIFTAL_DONE'), fail);
});
