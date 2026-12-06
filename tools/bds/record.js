#!/usr/bin/env node
'use strict';

// Records one client session against a Linux BDS. Downloads the build, the pinned Node and
// the locked packages into the cache, then runs run.sh in the pinned ubuntu:24.04
// container, alone on an internal network in isolated gateway mode and with no published
// port: BDS from the read-only cache mount, tracer.js beside it in the same container on
// the chosen transport, the capture written to <cache>/captures/<build>/capture.bin.
//
// Usage: node tools/bds/record.js [--channel release|preview] [--links-file <json> | --build <version>]
//   [--sha256 <hex>] [--cache <dir>] [--docker <command>] [--transport nethernet|raknet] [--blocks | --upgrade-from <build>]
//   [--dry-run]
// --build names a version in place of the one the links offer; --sha256 pins its zip.
// --blocks writes to <cache>/blocks/<build>/ in two runs. blocks-run.sh, on --network none
// with no client, loads blocks-pack into a fresh level and saves every permutation BDS
// resolves. run.sh then loads that level on the isolated network with sequential block
// network IDs, the pack sets each permutation on its own, and the tracer captures the
// block updates BDS sends of them.
// --upgrade-from 1.26.60.6 runs that session alone, of a 1.26.70.<n> build on the level
// 1.26.60.6's --blocks run saved, which BDS upgrades as it loads it, and writes to
// <cache>/upgrade/<build>/ its placed.log and session-level, the level BDS saves as it stops,
// whose NBT blocks-upgrade.js pairs that level's states with.
//
// Run it where docker is local, as inspect.js says.

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const inspect = require('./inspect');
const pkg = require('../lib/packages');
const upgrade = require('./blocks-upgrade');

const SECONDS = 360;
const PROTOCOL_INFO = path.join(pkg.REPO, 'packages', 'bedrock-data', 'protocol_info.json');
// ubuntu:24.04 has no Node, so the container runs this official release on its own loader
// and libraries. The hash is the one nodejs.org publishes in the release's signed
// SHASUMS256.txt.asc; run.sh checks it again before unpacking.
const NODE = {
	file: 'node-v22.23.4-linux-x64.tar.gz',
	url: 'https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.gz',
	sha256: 'b8492284c76a54baf58d61668dd0e41ee0fc98adabf9503d30f05d08f55b4406',
};
const LOCK = require('./package-lock.json');
const LICENCES = ['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'MPL-2.0'];
const NET_PREFIX = 'riftal_smoke_bds_net_';
const ISOLATED = 'com.docker.network.bridge.gateway_mode_ipv4';

// Root CLAUDE.md "The BDS job" admits BDS on the runners only for the 1.26.70 update's
// Stage 3 runs under pmmp-updater#10: the target on either channel, and on release the two
// builds the steward's ruling compares it with (issuecomment-6868986975), 1.26.60.6 for the
// old palette and 1.26.63.1 for item e's control. Any other build there pulls CI off the
// host, so it is refused before anything is fetched, whether named or read from the links.
const STAGE3 = { release: /^1\.26\.(?:70\.\d+|60\.6|63\.1)$/, preview: /^1\.26\.70\.\d+$/ };

function stage3Build(build) {
	const file = `bedrock-server-${build.build}.zip`;
	const ok = STAGE3[build.channel] && STAGE3[build.channel].test(String(build.build)) && build.file === file && String(build.url).endsWith(`/${file}`);
	if (!ok) throw new Error(`BDS ${JSON.stringify(build.build)} on ${build.channel} is not a Stage 3 build of #10: 1.26.70.<n>, or 1.26.60.6 or 1.26.63.1 on release`);
	return build;
}

// The protocol_info.json the tracer reads for `build`, and the file mounted for it. BDS
// refuses a client of another protocol with PlayStatus 1. packages/bedrock-data keeps the
// released version's protocol_info.json until Stage 3 lands the target's data, and preview
// data never merges, while the protocol package's ProtocolInfo.php names the target from
// its constants unit on (docs/versions/1.26.70.md). So a build of the version
// ProtocolInfo.php names announces its protocol number and version, written to a file in
// the cache, and any other build, 1.26.60.6 for the old palette and the 1.26.63.1 control
// among them, mounts protocol_info.json itself. Packet IDs always come from
// protocol_info.json.
function tracerProtocol(build, cacheDir, data, constants = pkg.readProtocolInfo()) {
	const [major, minor, patch, revision] = String(build.build).split('.').map(Number);
	const target = `${major}.${minor}.${patch}`;
	const v = data.version;
	if (constants.version !== target || `${v.major}.${v.minor}.${v.patch}` === target) return { info: data, file: PROTOCOL_INFO };
	const info = { ...data, version: { ...v, major, minor, patch, revision, protocol_version: constants.protocol } };
	return { info, file: path.join(cacheDir, 'proto', build.build, 'protocol_info.json') };
}

const digest = (algo, body) => crypto.createHash(algo).update(body).digest('hex');

// The cached file is checked on every run, and a download is renamed into place only once
// its hash matches, so the container never sees a file that is not the pinned one.
async function pinnedFile(dest, url, algo, want, log, get) {
	if (fs.existsSync(dest)) {
		const got = digest(algo, fs.readFileSync(dest));
		if (got !== want) throw new Error(`cached ${dest} has ${algo} ${got}, expected ${want}`);
		log(`cached ${dest}`);
		return dest;
	}
	log(`downloading ${url}`);
	const res = await get(url, { signal: AbortSignal.timeout(300000) });
	if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
	const body = Buffer.from(await res.arrayBuffer());
	const got = digest(algo, body);
	if (got !== want) throw new Error(`${url}: ${algo} ${got}, expected ${want}`);
	fs.mkdirSync(path.dirname(dest), { recursive: true });
	fs.writeFileSync(`${dest}.part`, body);
	fs.renameSync(`${dest}.part`, dest);
	log(`saved ${dest}, ${algo} ${got}`);
	return dest;
}

function nodeTarball(cacheDir, log, pin = NODE, get = fetch) {
	return pinnedFile(path.join(cacheDir, 'node', pin.file), pin.url, 'sha256', pin.sha256, log, get);
}

// Every way ADR 003 says a locked package may not reach the run.
function lockProblems(lock) {
	const out = lock.lockfileVersion === 3 ? [] : [`lockfileVersion ${lock.lockfileVersion}`];
	for (const [key, e] of Object.entries(lock.packages || {})) {
		if (!key) continue;
		if (!String(e.resolved).startsWith('https://registry.npmjs.org/')) out.push(`${key}: resolved ${e.resolved}`);
		if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(e.integrity)) out.push(`${key}: no sha512 integrity`);
		if (e.hasInstallScript) out.push(`${key}: install script`);
		for (const f of ['os', 'cpu', 'optional']) if (f in e) out.push(`${key}: ${f}`);
		if (!LICENCES.includes(e.license)) out.push(`${key}: licence ${e.license}`);
	}
	return out;
}

// Each tarball is cached under the hex of its sha512, the name run.sh checks it by. None
// is required or unpacked here, so the dependency never runs on the host.
async function npmTarballs(cacheDir, log, lock = LOCK, get = fetch) {
	const bad = lockProblems(lock);
	if (bad.length) throw new Error(`package-lock.json: ${bad.join('; ')}`);
	for (const [key, e] of Object.entries(lock.packages)) {
		if (!key) continue;
		const hex = Buffer.from(e.integrity.slice(7), 'base64').toString('hex');
		await pinnedFile(path.join(cacheDir, 'npm', `${hex}.tgz`), e.resolved, 'sha512', hex, log, get);
	}
}

// With blocks, the session is one for blocks-pack on a saved level: true for the one in
// outDir, or the directory of another.
function dockerArgs(build, cacheDir, outDir, user, transport = 'nethernet', blocks = false, protocolInfo = PROTOCOL_INFO) {
	const level = blocks === true ? path.join(outDir, 'level') : blocks;
	return [
		'run', '--rm', '--init', '--name', `riftal_smoke_bds_record_${process.pid}`,
		'--network', `${NET_PREFIX}${process.pid}`, '-m', '2g', '--cpus', '2', '--user', user, '-e', 'HOME=/tmp',
		'-v', `${cacheDir}:/bds:ro`,
		'-v', `${path.join(cacheDir, 'node')}:/node:ro`,
		'-v', `${path.join(cacheDir, 'npm')}:/npm:ro`,
		'-v', `${__dirname}:/tool:ro`,
		'-v', `${protocolInfo}:/proto/protocol_info.json:ro`,
		'-v', `${outDir}:/out`,
		...(level ? ['-v', `${level}:/level:ro`] : []),
		inspect.IMAGE, 'bash', '/tool/run.sh', build.file, NODE.file, NODE.sha256, transport, ...(level ? ['blocks'] : []),
	];
}

// The pack's run has no client, so #3's run rule puts it on no network at all.
function packArgs(build, cacheDir, outDir, user) {
	return [
		'run', '--rm', '--init', '--name', `riftal_smoke_bds_blocks_${process.pid}`,
		'--network', 'none', '-m', '2g', '--cpus', '2', '--user', user, '-e', 'HOME=/tmp',
		'-v', `${cacheDir}:/bds:ro`,
		'-v', `${path.join(cacheDir, 'node')}:/node:ro`,
		'-v', `${__dirname}:/tool:ro`,
		'-v', `${outDir}:/out`,
		inspect.IMAGE, 'bash', '/tool/blocks-run.sh', build.file, NODE.file, NODE.sha256,
	];
}

const networkCreateArgs = (name) => ['network', 'create', '--internal', '-o', `${ISOLATED}=isolated`, name];

function networkProblems(n) {
	const out = [];
	if (n.Internal !== true) out.push(`Internal ${n.Internal}`);
	if (n.EnableIPv6 !== false) out.push(`EnableIPv6 ${n.EnableIPv6}`);
	if ((n.Options || {})[ISOLATED] !== 'isolated') out.push(`${ISOLATED} ${(n.Options || {})[ISOLATED]}`);
	const gateways = ((n.IPAM || {}).Config || []).map((c) => c.Gateway).filter(Boolean);
	if (gateways.length) out.push(`IPAM Gateway ${gateways.join(',')}`);
	return out;
}

function docker(cmd, args) {
	const r = spawnSync(cmd, args, { encoding: 'utf8' });
	if (r.error) throw r.error;
	return r;
}

// Held for the network's whole life, so a signal at any point still reaches the removal
// below. The run is spawned, not spawnSync'd, so a signal is handled while it runs.
function trapSignals() {
	const trap = { signals: [], child: null };
	const stop = (s) => {
		trap.signals.push(s);
		if (trap.child) trap.child.kill('SIGTERM');
	};
	const names = ['SIGINT', 'SIGTERM', 'SIGHUP'];
	names.forEach((s) => process.on(s, stop));
	trap.release = () => names.forEach((s) => process.off(s, stop));
	return trap;
}

function timed(args, trap) {
	if (trap.signals.length) return Promise.resolve(1);
	return new Promise((resolve, reject) => {
		trap.child = spawn('timeout', args, { stdio: 'inherit' });
		trap.child.on('error', reject);
		trap.child.on('exit', (code) => resolve(code === null ? 1 : code));
	});
}

// The container is removed by name before the network on every path, because a forced
// timeout can kill the docker CLI while the container runs on, and a network with an
// endpoint attached cannot be removed. A stray from another run is never removed here.
async function onIsolatedNetwork(cmd, name, container, log, start) {
	const ls = docker(cmd, ['network', 'ls', '--filter', `name=${NET_PREFIX}`, '--format', '{{.Name}}']);
	const strays = ls.stdout.split('\n').filter((n) => n.startsWith(NET_PREFIX));
	for (const n of strays) log(`stranded network ${n}, left in place`);
	if (ls.status !== 0 || strays.includes(name)) {
		log(`bds record: cannot claim network ${name}`);
		return 1;
	}
	try {
		const made = docker(cmd, networkCreateArgs(name));
		if (made.status !== 0) throw new Error(`network create refused: ${made.stderr.trim()}`);
		const n = JSON.parse(docker(cmd, ['network', 'inspect', name]).stdout)[0] || {};
		const bad = networkProblems(n);
		if (bad.length) throw new Error(`network ${name} is not isolated: ${bad.join('; ')}`);
		log(`network ${name} ${JSON.stringify({ Internal: n.Internal, EnableIPv6: n.EnableIPv6, Options: n.Options, IPAM: n.IPAM && n.IPAM.Config })}`);
		return await start();
	} catch (e) {
		log(`bds record: ${e.message}`);
		return 1;
	} finally {
		docker(cmd, ['rm', '-f', container]);
		const rm = docker(cmd, ['network', 'rm', name]);
		if (rm.status !== 0) log(`network ${name} not removed: ${rm.stderr.trim()}`);
	}
}

async function fetchInputs(build, cacheDir, log) {
	await inspect.download(stage3Build(build), cacheDir, log);
	await nodeTarball(cacheDir, log);
	await npmTarballs(cacheDir, log);
}

async function main(argv, log = (s) => process.stdout.write(`${s}\n`), { seconds = SECONDS, fetchAll = fetchInputs } = {}) {
	const own = { transport: 'nethernet', blocks: false };
	const rest = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--blocks') own.blocks = true;
		else if (!['--transport', '--build', '--sha256', '--upgrade-from'].includes(argv[i])) rest.push(argv[i]);
		else if (argv[i + 1] === undefined || argv[i + 1].startsWith('--')) throw new Error(`${argv[i]} needs a value`);
		else own[argv[i].slice(2)] = argv[++i];
	}
	if (!['nethernet', 'raknet'].includes(own.transport)) throw new Error('--transport must be nethernet or raknet');
	if ('sha256' in own && !/^[0-9a-f]{64}$/.test(own.sha256)) throw new Error('--sha256 must be 64 lowercase hex digits');
	const a = inspect.parseArgs(rest);
	if (own.build && a.links_file) throw new Error('--build and --links-file name the build twice');
	const build = stage3Build(own.build ? inspect.namedBuild(own.build, a.channel) : inspect.selectBuild(await inspect.readLinks(a), a.channel));
	if (own.sha256) build.sha256 = own.sha256;
	const from = own['upgrade-from'];
	if (from !== undefined && own.blocks) throw new Error('--blocks and --upgrade-from are two runs, so give one');
	if (from !== undefined && (from !== upgrade.OLD || !upgrade.NEW.test(build.build))) throw new Error(`--upgrade-from runs a 1.26.70.<n> build on ${upgrade.OLD}'s saved level, not ${build.build} on ${from}'s`);
	const out = path.join(a.cache, own.blocks ? 'blocks' : from ? 'upgrade' : 'captures', build.build);
	const level = own.blocks ? path.join(out, 'level') : from ? path.join(a.cache, 'blocks', from, 'level') : null;
	const me = os.userInfo();
	const user = `${me.uid}:${me.gid}`;
	const data = JSON.parse(fs.readFileSync(PROTOCOL_INFO, 'utf8'));
	const proto = tracerProtocol(build, a.cache, data);
	const v = proto.info.version;
	const announce = `tracer announces protocol ${v.protocol_version}, version ${v.major}.${v.minor}.${v.patch}, from ${proto.info === data ? 'packages/bedrock-data/protocol_info.json' : `packages/bedrock-protocol's ProtocolInfo.php, written to ${proto.file}`}`;
	const run = dockerArgs(build, a.cache, out, user, own.transport, level, proto.file);
	const [container, net] = ['--name', '--network'].map((k) => run[run.indexOf(k) + 1]);
	// While the pack places every permutation, run.sh gives the tracer 300 s, not 120.
	// blocks-run.sh waits up to 300 s for the pack and 60 s for BDS to stop.
	const args = ['--kill-after=10', String(level ? seconds + 240 : seconds), a.docker, ...run];
	const pack = own.blocks ? ['--kill-after=10', String(seconds + 120), a.docker, ...packArgs(build, a.cache, out, user)] : null;
	log(`BDS Linux ${build.channel} ${build.build}: ${build.url}`);
	if (a.dry_run) {
		log(`would write ${path.join(out, 'capture.bin')}`);
		if (pack) log(`would run timeout ${pack.join(' ')}`);
		log(`would run timeout ${args.join(' ')}`);
		log(announce);
		return 0;
	}
	if (from && !fs.existsSync(path.join(level, 'db'))) throw new Error(`no level saved by ${from}'s --blocks run at ${level}`);
	await fetchAll(build, a.cache, log);
	if (proto.info !== data) {
		fs.mkdirSync(path.dirname(proto.file), { recursive: true });
		fs.writeFileSync(proto.file, `${JSON.stringify(proto.info, null, 4)}\n`);
	}
	log(announce);
	const capture = path.join(out, 'capture.bin');
	// A capture, level or placed.log left by an earlier run would otherwise be reported as
	// this run's.
	if (level) fs.rmSync(out, { recursive: true, force: true });
	fs.mkdirSync(out, { recursive: true });
	fs.rmSync(capture, { force: true });
	const trap = trapSignals();
	let status = 0;
	try {
		if (pack) {
			status = await timed(pack, trap);
			// A forced timeout can kill the docker CLI while the container runs on.
			docker(a.docker, ['rm', '-f', pack[pack.indexOf('--name') + 1]]);
			if (status !== 0) log(`bds record: blocks-run.sh exited ${status}, so no session`);
		}
		if (status === 0) status = await onIsolatedNetwork(a.docker, net, container, log, () => timed(args, trap));
	} finally {
		trap.release();
	}
	log(`exit ${status}, ${fs.existsSync(capture) ? `capture ${capture}` : 'no capture'}`);
	if (trap.signals.length) process.kill(process.pid, trap.signals[0]);
	return status;
}

if (require.main === module) {
	main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
		process.stderr.write(`bds record: ${e.message}\n`);
		process.exitCode = 1;
	});
}

module.exports = { SECONDS, NODE, PROTOCOL_INFO, stage3Build, tracerProtocol, pinnedFile, nodeTarball, lockProblems, npmTarballs, dockerArgs, packArgs, trapSignals, timed, fetchInputs, main };
