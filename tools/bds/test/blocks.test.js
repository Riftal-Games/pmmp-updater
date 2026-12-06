'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fx = require('../../test-support/fixtures');
const record = require('../record');
const tracer = require('../tracer');
const up = require('../blocks-upgrade');

const PACK = path.join(__dirname, '..', 'blocks-pack');
const RUN = fs.readFileSync(path.join(__dirname, '..', 'blocks-run.sh'), 'utf8');
const MAIN = fs.readFileSync(path.join(PACK, 'scripts', 'main.js'), 'utf8');
const pack = async () => import(`data:text/javascript;base64,${fs.readFileSync(path.join(PACK, 'scripts', 'permutations.js')).toString('base64')}`);

// Invented blocks only. fixture:heart gives `awake` only while `active` is left to it, and
// fixture:board keeps a `facing` past the listed 0 to 1 up to 3.
const VALUES = { active: [false, true], heart: ['dormant'], facing: [0, 1] };
const API = {
	values: (n) => VALUES[n],
	resolve: (id, want = {}) => {
		if (id === 'fixture:board') {
			if (want.facing > 3) throw new Error('out of range');
			return { getAllStates: () => ({ facing: 0, ...want }) };
		}
		if (want.heart && want.heart !== 'dormant') throw new Error('not listed');
		return { getAllStates: () => ({ active: false, heart: 'active' in want ? 'dormant' : 'awake', ...want }) };
	},
};

test('the pack asks for each state or leaves it to BDS, and walks an int state past its listed values', async () => {
	const { permutations } = await pack();
	const heart = [...permutations('fixture:heart', API)].map((p) => p && p.getAllStates());
	assert.ok(heart.some((s) => s.heart === 'awake') && heart.some((s) => s.heart === 'dormant' && s.active));
	assert.deepEqual([...permutations('fixture:board', API)].map((p) => p.getAllStates().facing), [0, 0, 1, 2, 3]);
	assert.throws(() => [...permutations('fixture:board', { ...API, values: () => [] })], /no values/);
});

test('each slot is its own, two blocks from any other on some axis, above y 264 in chunks within a tick-distance of 4', async () => {
	const { slot, position } = await pack();
	const all = Array.from({ length: 15 * 1792 }, (_, n) => slot(n));
	assert.equal(new Set(all.map((s) => `${s.x},${s.y},${s.z}`)).size, all.length);
	assert.ok(all.every((s) => [s.x, s.y, s.z].every((v) => v % 2 === 0) && s.y >= 264 && s.y <= 318));
	assert.ok(all.every((s) => Math.hypot(Math.floor(s.x / 16), Math.floor(s.z / 16)) < 4 && Math.floor(s.x / 16) > 0));
	assert.throws(() => slot(15 * 1792), /past the last chunk/);
	assert.deepEqual([position(0), position(4097)], [{ x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 0 }]);
});

test('the pack is its own, on an exact @minecraft/server version, and imports only its permutations', () => {
	const m = JSON.parse(fs.readFileSync(path.join(PACK, 'manifest.json'), 'utf8'));
	const other = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'script-pack', 'manifest.json'), 'utf8'));
	assert.equal(new Set([m.header.uuid, m.modules[0].uuid, other.header.uuid, other.modules[0].uuid]).size, 4);
	assert.match(m.dependencies[0].version, /^\d+\.\d+\.\d+$/);
	assert.deepEqual([...MAIN.matchAll(/from '([^']+)'/g)].map((x) => x[1]), ['@minecraft/server', './permutations.js']);
});

test('the pack sends its one chat line only through end, which sends at most once', () => {
	assert.equal(MAIN.match(/sendMessage\(/g).length, 1);
	const end = MAIN.slice(MAIN.indexOf('const end = (kind) => {'), MAIN.indexOf('};', MAIN.indexOf('const end = (kind) => {')));
	assert.match(end, /if \(said\) return;\n\t\tsaid = true;\n\t\tworld\.sendMessage\(kind\);/);
	assert.deepEqual([...MAIN.matchAll(/end\('(RIFTAL_[A-Z]+)'\)/g)].map((x) => x[1]).sort(), ['RIFTAL_DONE', 'RIFTAL_ERROR']);
});

// main.js against a stand-in for @minecraft/server: a level holding a saved structure of
// one fixture block, with the events, queued runs and command registry the test drives.
// getBlock reads nothing at a position `unloaded` holds, and `trail` lists in order each
// command the pack runs, each read that found no block and each block it sets or places
// from a structure, which a later read finds as hold gives it. created lists each structure
// the pack creates, with what it sets in it and whether it saved it, and blocks holds the
// level's blocks by position, which a test may fill before the start.
let runs = 0;
async function packRun(source, unloaded = () => false, hold = (p) => p, block = undefined) {
	const [placed, said, queued, events, commands, logged, trail, created] = [[], [], [], {}, [], [], [], []];
	const air = { type: { id: 'minecraft:air' }, getAllStates: () => ({}) };
	const stone = { type: { id: 'fixture:stone' }, getAllStates: () => ({}) };
	const [n, blocks] = [++runs, new Map()];
	const getBlock = (at) => {
		if (unloaded(at)) {
			trail.push(`unloaded ${at.x},${at.y},${at.z}`);
			return undefined;
		}
		return { permutation: blocks.get(JSON.stringify(at)) ?? air, setPermutation: (p) => { trail.push(`set ${p.type.id}`); placed.push([at, p.type.id]); blocks.set(JSON.stringify(at), hold(p)); } };
	};
	globalThis[`riftalPack${n}`] = {
		console: { log: (s) => logged.push(s) },
		CommandPermissionLevel: { Any: 0, GameDirectors: 1, Admin: 2, Host: 3, Owner: 4 },
		CustomCommandStatus: { Success: 0, Failure: 1 },
		system: {
			beforeEvents: { startup: { subscribe: (fn) => { events.startup = fn; } } },
			runJob: (gen) => { for (const _ of gen); },
			waitTicks: async () => {},
			run: (fn) => queued.push(fn),
		},
		world: {
			afterEvents: new Proxy({}, { get: (_, name) => ({ subscribe: (fn) => { events[name] = fn; } }) }),
			getDimension: () => ({ getBlock, runCommand: (c) => trail.push(`command ${c}`) }),
			structureManager: {
				get: () => ({ size: { x: 1, y: 1, z: 1 }, getBlockPermutation: () => block ?? stone }),
				createEmpty: (name, size, mode) => {
					const one = { name, size, mode, set: [], saved: false, setBlockPermutation: (at, p) => { one.p = p; one.set.push([at, p.type.id]); }, saveToWorld: () => { one.saved = true; } };
					created.push(one);
					return one;
				},
				place: (one, _, at) => { trail.push(`place ${one.p.type.id}`); placed.push([at, one.p.type.id]); blocks.set(JSON.stringify(at), hold(one.p)); },
				delete: () => true,
			},
			sendMessage: (m) => said.push(m),
		},
	};
	const url = (s) => `data:text/javascript;base64,${Buffer.from(s).toString('base64')}`;
	const server = url(`const f = globalThis.riftalPack${n}; export const { CommandPermissionLevel, CustomCommandStatus, system, world } = f; export const [BlockPermutation, BlockStates, BlockTypes, StructureSaveMode] = [{ resolve: (id) => ({ type: { id }, getAllStates: () => ({}) }) }, {}, {}, { Memory: 'Memory', World: 'World' }];`);
	const perms = url(fs.readFileSync(path.join(PACK, 'scripts', 'permutations.js'), 'utf8'));
	const main = source.replace("from '@minecraft/server'", `from '${server}'`).replace("from './permutations.js'", `from '${perms}'`);
	await import(url(`const console = globalThis.riftalPack${n}.console;\n${main}`));
	events.startup({ customCommandRegistry: { registerCommand: (def, fn) => commands.push([def, fn]) } });
	const settle = async () => {
		while (queued.length) queued.shift()();
		for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
	};
	return { placed, said, events, commands, logged, trail, settle, created, blocks };
}

// A run of the pack on a level holding block, started by the tracer's START once it has loaded.
async function startedWith(block, hold) {
	const p = await packRun(MAIN, undefined, hold, block);
	p.events.worldLoad();
	p.commands[0][1]({});
	await p.settle();
	return p;
}

// What the pack has set and said once the client has spawned, then after each of two
// starts, the command BDS runs for the tracer's CommandRequestPacket.
async function packStart(source) {
	const p = await packRun(source);
	const early = p.commands.map(([, fn]) => fn({}));
	p.events.worldLoad();
	if (p.events.playerSpawn) p.events.playerSpawn({ player: {}, initialSpawn: true });
	await p.settle();
	const spawned = { placed: p.placed.length, said: [...p.said] };
	const results = p.commands.map(([, fn]) => [fn({}), fn({})]);
	await p.settle();
	return { commands: p.commands.map(([def]) => def), early, spawned, results, placed: p.placed.map(([, id]) => id), said: p.said };
}

test('the pack sets nothing when the client spawns, and starts on the first run of the tracer\'s START command only', async () => {
	const r = await packStart(MAIN);
	assert.deepEqual(r.commands.map(({ name, permissionLevel, cheatsRequired }) => ({ name, permissionLevel, cheatsRequired })), [{ name: tracer.START, permissionLevel: 0, cheatsRequired: false }]);
	assert.deepEqual(r.early, [{ status: 1 }]);
	assert.deepEqual(r.spawned, { placed: 0, said: [] });
	assert.deepEqual(r.results, [[{ status: 0 }, { status: 1 }]]);
	assert.deepEqual([r.placed, r.said], [['fixture:stone'], ['RIFTAL_DONE']]);
	assert.equal(MAIN.match(/^const START = '([^']+)';$/m)[1], tracer.START);
});

test('the same check fails the pack\'s start on playerSpawn', async () => {
	const old = MAIN.replace("\telse start = () => place(dim, structure).then(() => end('RIFTAL_DONE'), fail);\n", "\telse world.afterEvents.playerSpawn.subscribe(({ initialSpawn }) => initialSpawn && place(dim, structure).then(() => end('RIFTAL_DONE'), fail));\n");
	assert.notEqual(old, MAIN);
	assert.deepEqual((await packStart(old)).spawned, { placed: 1, said: ['RIFTAL_DONE'] });
});

test('the pack keeps every chunk it touches ticking, sets nothing until each has loaded, and names a chunk that never loads', async () => {
	const started = async (unloaded) => {
		const p = await packRun(MAIN, unloaded);
		p.events.worldLoad();
		p.commands[0][1]({});
		await p.settle();
		return p;
	};
	const add = 'command tickingarea add 16 260 -48 63 260 47 riftal_blocks';
	let polls = 0;
	const late = await started((at) => at.x === 32 && at.y === 260 && at.z === -16 && polls++ < 3);
	assert.deepEqual([late.trail, late.said], [[add, ...Array(3).fill('unloaded 32,260,-16'), 'set fixture:stone', 'command tickingarea remove riftal_blocks'], ['RIFTAL_DONE']]);
	const never = await started((at) => at.x === 48 && at.y === 260 && at.z === 32);
	assert.deepEqual([never.trail[0], never.trail.slice(1).every((s) => s === 'unloaded 48,260,32'), never.trail.length, never.placed, never.said], [add, true, 242, [], ['RIFTAL_ERROR']]);
	assert.deepEqual(never.logged, ['RIFTAL_ERROR {"name":"Error","message":"Error: chunk 3,2 never loaded"}']);
});

test('once every block is set, the pack names each that BDS holds in a state other than the one set, and places it again alone', async () => {
	const aged = { type: { id: 'fixture:stone' }, getAllStates: () => ({ age: 7 }) };
	const line = (at) => `RIFTAL_CHANGED {"at":${JSON.stringify(at)},"key":"fixture:stone{}","held":"fixture:stone{\\"age\\":7}"}`;
	for (const [hold, changed] of [[undefined, []], [() => aged, [line({ x: 16, y: 264, z: -32 }), line({ x: -48, y: 264, z: -32 })]]]) {
		const p = await packRun(MAIN, undefined, hold);
		p.events.worldLoad();
		p.commands[0][1]({});
		await p.settle();
		assert.deepEqual([p.logged.filter((s) => s.startsWith('RIFTAL_CHANGED')), p.said], [changed, ['RIFTAL_DONE']]);
	}
});

// fixture:scaffold takes its stability from its neighbours, as builds() reads it, and falls
// wherever it is set.
test('a state BDS did not hold is placed from a structure alone and in each cell built for it, every support logged as one and set before any of them', async () => {
	const scaffold = { type: { id: 'fixture:scaffold' }, getAllStates: () => ({ stability: 2 }) };
	const fell = { type: { id: 'fixture:fallen' }, getAllStates: () => ({}) };
	const p = await startedWith(scaffold, () => fell);
	const lines = p.logged.map((l) => [l.slice(0, l.indexOf(' ')), JSON.parse(l.slice(l.indexOf(' ') + 1))]);
	const of = (kind) => lines.filter(([k]) => k === `RIFTAL_${kind}`).map(([, v]) => v);
	const support = of('SUPPORT');
	assert.deepEqual(support.map(({ at: { x, y, z }, key }) => `${x},${y},${z} ${key}`), [
		'6,265,-30 minecraft:stone{}', '6,266,-30 fixture:scaffold{"stability":2}', '7,266,-30 fixture:scaffold{"stability":2}',
		'6,264,-24 minecraft:stone{}', '6,265,-24 fixture:scaffold{"stability":2}', '7,265,-24 fixture:scaffold{"stability":2}', '8,265,-24 fixture:scaffold{"stability":2}',
	]);
	const placed = of('PLACED');
	assert.deepEqual(placed.slice(1).map(({ at, structure, how }) => [at, structure, how]), [
		[{ x: -48, y: 264, z: -32 }, { x: 0, y: 0, z: 0 }, 'alone'],
		[{ x: 8, y: 266, z: -30 }, { x: 0, y: 0, z: 0 }, 'hanging'],
		[{ x: 8, y: 266, z: -24 }, { x: 0, y: 0, z: 0 }, 'stacked'],
	]);
	const kinds = lines.map(([k]) => k);
	assert.ok(kinds.lastIndexOf('RIFTAL_SUPPORT') < kinds.indexOf('RIFTAL_PLACED', kinds.indexOf('RIFTAL_PLACED') + 1));
	assert.ok(!support.some((s) => placed.some((q) => JSON.stringify(q.at) === JSON.stringify(s.at))));
	assert.deepEqual(of('PLACED_ALL'), [{ placed: 4 }]);
	assert.equal(of('CHANGED').length, 4);
	assert.deepEqual(p.trail.filter((t) => t.startsWith('command') || t.startsWith('place')), [
		'command tickingarea add 16 260 -48 63 260 47 riftal_blocks',
		'command tickingarea add -48 260 -32 15 260 47 riftal_blocks_again',
		'place fixture:scaffold', 'place fixture:scaffold', 'place fixture:scaffold',
		'command tickingarea remove riftal_blocks_again',
		'command tickingarea remove riftal_blocks',
	]);
	assert.deepEqual(p.said, ['RIFTAL_DONE']);
});

// blocks-upgrade.js pairs the old level with BDS's own NBT of what the session read, never
// with a Script API key (pmmp-updater#10, issuecomment-7466354090).
test('before it sets any block, the pack copies each state it read into a saved riftal:upgraded and the leftover row into COPY, where blocks-upgrade.js reads them', async () => {
	const p = await packRun(MAIN);
	p.blocks.set(JSON.stringify({ x: 16, y: 260, z: -48 }), { type: { id: 'fixture:void' }, getAllStates: () => ({}) });
	p.events.worldLoad();
	p.commands[0][1]({});
	await p.settle();
	const copies = p.created.filter((s) => s.name === up.UPGRADED);
	assert.deepEqual(copies.map(({ size, mode, set, saved }) => ({ size, mode, set, saved })), [{ size: { x: 1, y: 1, z: 1 }, mode: 'World', set: [[{ x: 0, y: 0, z: 0 }, 'fixture:stone']], saved: true }]);
	assert.deepEqual(p.placed[0], [up.COPY, 'fixture:void']);
	assert.deepEqual(up.COPY, { x: 16, y: 260, z: -46 });
	assert.deepEqual(p.said, ['RIFTAL_DONE']);
});

test('the pack\'s @minecraft/server is 2.1.0, the first stable version with CustomCommandRegistry', () => {
	const m = JSON.parse(fs.readFileSync(path.join(PACK, 'manifest.json'), 'utf8'));
	assert.deepEqual(m.dependencies, [{ module_name: '@minecraft/server', version: '2.1.0' }]);
});

test('the pack\'s run has no network, no port, limits, a smoke name and read-only inputs', () => {
	const args = record.packArgs({ file: 'bedrock-server-9.8.7.6.zip' }, '/cache/bds', '/cache/bds/blocks/9.8.7.6', '1000:1000');
	assert.match(args[args.indexOf('--name') + 1], /^riftal_smoke_bds_blocks_\d+$/);
	assert.match(args.join(' '), /^run --rm --init .* --network none -m 2g --cpus 2 --user 1000:1000 /);
	assert.ok(!args.some((x) => /^(-p|--publish)(=|$)/.test(x)) && args.filter((x) => /^--net/.test(x)).length === 1);
	assert.deepEqual(args.filter((_, i) => args[i - 1] === '-v' && !args[i].endsWith(':ro')), ['/cache/bds/blocks/9.8.7.6:/out']);
	assert.deepEqual(args.slice(args.indexOf('bash') + 1), ['/tool/blocks-run.sh', 'bedrock-server-9.8.7.6.zip', record.NODE.file, record.NODE.sha256]);
});

test('the session with blocks loads the saved level read-only on the isolated network and tells run.sh blocks', () => {
	const args = record.dockerArgs({ file: 'b.zip' }, '/c', '/c/blocks/9', '1:1', 'nethernet', true);
	assert.equal(args[args.indexOf('--network') + 1], `riftal_smoke_bds_net_${process.pid}`);
	const mounts = args.filter((_, i) => args[i - 1] === '-v');
	assert.deepEqual(mounts.filter((m) => !m.endsWith(':ro')), ['/c/blocks/9:/out']);
	assert.ok(mounts.some((m) => /^[/\\]c[/\\]blocks[/\\]9[/\\]level:\/level:ro$/.test(m)));
	assert.deepEqual(args.slice(-2), ['nethernet', 'blocks']);
	assert.ok(!record.dockerArgs({ file: 'b.zip' }, '/c', '/o', '1:1').some((x) => x === 'blocks' || x.includes('/level')));
});

test('--blocks runs the pack with no network before the session, and refuses a build that is not Stage 3 first', async () => {
	const dir = fx.tempDir('bds-blocks-dry');
	const dry = [];
	assert.equal(await record.main(['--build', '1.26.70.24', '--channel', 'preview', '--cache', path.join(dir, 'c'), '--blocks', '--dry-run'], (s) => dry.push(s)), 0);
	assert.equal(dry[1], `would write ${path.join(dir, 'c', 'blocks', '1.26.70.24', 'capture.bin')}`);
	assert.match(dry[2], new RegExp(`^would run timeout --kill-after=10 ${record.SECONDS + 120} docker run .* --network none .* /tool/blocks-run\\.sh `));
	assert.match(dry[3], new RegExp(`^would run timeout --kill-after=10 ${record.SECONDS + 240} docker run .* --network riftal_smoke_bds_net_\\d+ .* /tool/run\\.sh .* nethernet blocks$`));
	let fetched = false;
	await assert.rejects(record.main(['--build', '1.21.0.1', '--cache', path.join(dir, 'c'), '--blocks'], () => {}, { fetchAll: async () => { fetched = true; } }), /not a Stage 3 build/);
	assert.equal(fetched, false);
});

test('blocks-run.sh prints none of bds.log but its line count, its version and its errors, and writes the pack\'s lines to /out', () => {
	const reads = RUN.split('\n').filter((l) => l.includes('bds.log') && !/^\s*#/.test(l)).map((l) => l.trim());
	assert.deepEqual(reads, [
		'echo "== bds.log: $(wc -l <bds.log) lines, its version and errors only" >&2',
		"grep -aE 'Version: |ERROR\\]' bds.log >&2 || true",
		'LD_LIBRARY_PATH=. ./bedrock_server <console >bds.log 2>&1 &',
		`timeout 300 bash -c 'until grep -qE "RIFTAL_(SAVED|ERROR)" bds.log; do kill -0 "$1" 2>/dev/null || exit 1; sleep 1; done' _ "$pid" || status=$?`,
		'grep -q RIFTAL_SAVED bds.log && ! grep -q RIFTAL_ERROR bds.log || status=1',
		"grep -a 'RIFTAL_' bds.log >/out/blocks.log || true",
	]);
	assert.equal(RUN.match(/^\s*bds_log$/gm).length, 1);
});

test('blocks-run.sh starts no BDS with any interface but lo, and stops BDS by its own stop command before it copies the level', () => {
	const lo = RUN.indexOf('if [ "$(ls /sys/class/net)" != lo ]; then');
	assert.ok(lo > 0 && lo < RUN.indexOf('tar -xzf') && /exit 1\nfi/.test(RUN.slice(lo, RUN.indexOf('fi', lo) + 2)));
	assert.ok(RUN.indexOf('echo stop >&3') > RUN.indexOf('grep -q RIFTAL_SAVED bds.log'));
	assert.ok(RUN.indexOf('cp -r worlds/riftal_blocks /out/level') > RUN.indexOf('echo stop >&3'));
});

test('blocks-run.sh fails on a pack that reported RIFTAL_ERROR, or never RIFTAL_SAVED', { skip: process.platform === 'win32' && 'bash needs a POSIX shell' }, () => {
	const line = RUN.split('\n').find((l) => l.startsWith('grep -q RIFTAL_SAVED bds.log'));
	const dir = fx.tempDir('blocks-run');
	const status = (log) => {
		fx.writeTree(dir, { 'bds.log': log });
		return spawnSync('bash', ['-c', `set -euo pipefail; cd "$1"; status=0; ${line}; echo $status`, '_', dir], { encoding: 'utf8' }).stdout.trim();
	};
	assert.deepEqual(['x RIFTAL_SAVED {}\n', 'x RIFTAL_SAVED {}\nx RIFTAL_ERROR "e"\n', 'x RIFTAL_ERROR "e"\n', 'nothing\n'].map(status), ['0', '1', '1', '1']);
	assert.equal(spawnSync('bash', ['-n', path.join(__dirname, '..', 'blocks-run.sh')]).status, 0);
});
