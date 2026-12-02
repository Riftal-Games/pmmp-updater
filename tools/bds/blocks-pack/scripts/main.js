import { BlockPermutation, BlockStates, BlockTypes, CommandPermissionLevel, CustomCommandStatus, StructureSaveMode, system, world } from '@minecraft/server';
import { permutations, position, slot } from './permutations.js';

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
// RIFTAL_PLACED for the block update BDS sends of it. Air is set last, over slot 0, since
// setting it in air changes nothing. One chat line, RIFTAL_DONE or RIFTAL_ERROR, then ends
// the session. Its RIFTAL_ log lines go to bds.log, which run.sh copies to /out/placed.log
// and never prints.
const NAME = 'riftal:blocks';
const LEFTOVER = { x: 16, y: 260, z: -48 };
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
	for (const c of ['gamerule randomtickspeed 0', 'gamerule dofiretick false', 'gamerule domobspawning false', 'gamerule spawnradius 0', 'setworldspawn 8 100 8', `tickingarea add ${LEFTOVER.x} ${LEFTOVER.y} ${LEFTOVER.z} ${LEFTOVER.x + 15} ${LEFTOVER.y} ${LEFTOVER.z} riftal_blocks`]) dim.runCommand(c);
	const loaded = () => {
		try {
			return Boolean(dim.getBlock(LEFTOVER));
		} catch {
			return false;
		}
	};
	for (let t = 0; !loaded(); t++) {
		if (t > 240) throw new Error('the leftover chunk never loaded');
		await system.waitTicks(5);
	}
	leftover.forEach((p, j) => dim.getBlock({ ...LEFTOVER, x: LEFTOVER.x + j }).setPermutation(p));
	dim.runCommand('tickingarea remove riftal_blocks');
	log('SAVED', { structure: perms.length - leftover.length, leftover: leftover.map(key) });
}

async function place(dim, structure) {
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
	const put = (at, [source, p]) => {
		dim.getBlock(at).setPermutation(p);
		log('PLACED', { at, ...source, key: key(p) });
	};
	let n = 0;
	await job((function* () {
		for (const f of from.filter(([, p]) => p.type.id !== 'minecraft:air')) {
			put(slot(n++), f);
			yield;
		}
	})());
	await system.waitTicks(20);
	from.filter(([, p]) => p.type.id === 'minecraft:air').forEach((f) => put(slot(0), f));
	log('PLACED_ALL', { placed: from.length });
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
	const fail = (e) => {
		log('ERROR', `${e}`);
		end('RIFTAL_ERROR');
	};
	if (!structure) save(dim).catch(fail);
	else start = () => place(dim, structure).then(() => end('RIFTAL_DONE'), fail);
});
