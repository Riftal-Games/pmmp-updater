'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SCRIPT = path.join(__dirname, '..', 'run.sh');
const RUN = fs.readFileSync(SCRIPT, 'utf8');

test('run.sh refuses a node_modules Node would load before the locked packages, before it unpacks any', () => {
	const guard = RUN.indexOf('for d in /tool/node_modules /node_modules; do');
	assert.ok(guard > 0 && guard < RUN.indexOf('tar -xzf'));
	assert.match(RUN.slice(guard, RUN.indexOf('done', guard)), /if \[ -e "\$d" \]; then[\s\S]*exit 1/);
});

test('run.sh sets BDS and the tracer to the transport record.js names, with LAN visibility off and hashed block network IDs but for blocks', () => {
	assert.match(RUN, /^hashes=true\n\[ -z "\$blocks" \] \|\| hashes=false$/m);
	assert.match(RUN, /^transport="transport=\$4"$/m);
	assert.match(RUN, /^for kv in online-mode=false allow-list=false \$\{transport:\+"\$transport"\} enable-lan-visibility=false "block-network-ids-are-hashes=\$hashes" \$\{blocks:\+level-name=riftal_blocks tick-distance=4 content-log-console-output-enabled=true\}; do$/m);
	assert.match(RUN, /tracer\.js --protocol-info \/proto\/protocol_info\.json --out \/out --transport "\$4" \$\{blocks:\+--blocks --deadline 280\}/);
});

test('run.sh writes and checks each key, hashed block network IDs without blocks and sequential with it, and refuses any other fifth argument', { skip: process.platform === 'win32' && 'bash needs a POSIX shell' }, () => {
	const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'run-keys-'));
	const keys = ['online-mode', 'allow-list', 'transport', 'enable-lan-visibility', 'block-network-ids-are-hashes', 'level-name', 'tick-distance', 'content-log-console-output-enabled'];
	const loop = RUN.slice(RUN.indexOf('blocks=${5:-}'), RUN.indexOf('if [ -n "$blocks" ]'));
	const run = (args, without) => {
		fs.writeFileSync(path.join(dir, 'server.properties'), keys.filter((k) => k !== without).map((k) => `${k}=x\n`).join(''));
		const r = spawnSync('bash', ['-c', `set -euo pipefail; set -- b n s nethernet ${args}; ${loop}`], { cwd: dir, encoding: 'utf8' });
		return [r.status, r.stderr.trim(), fs.readFileSync(path.join(dir, 'server.properties'), 'utf8')];
	};
	const [status, , props] = run('blocks');
	assert.equal(status, 0);
	assert.match(props, /^block-network-ids-are-hashes=false\nlevel-name=riftal_blocks\ntick-distance=4\ncontent-log-console-output-enabled=true\n/m);
	assert.match(run('')[2], /^block-network-ids-are-hashes=true\nlevel-name=x\ntick-distance=x\n/m);
	assert.deepEqual(run('false').slice(0, 2), [1, 'run.sh: the fifth argument is blocks or nothing']);
	assert.deepEqual(run('blocks', 'block-network-ids-are-hashes').slice(0, 2), [1, 'server.properties has no block-network-ids-are-hashes key']);
});

// 1.26.63.1's server.properties carries a transport key; 1.26.70.26's has none, nor
// server-portv6 or server-udp-ports, and describes NetherNet signalling alone.
test('run.sh writes the transport key where the file has one, and without one runs NetherNet only', { skip: process.platform === 'win32' && 'bash needs a POSIX shell' }, () => {
	const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'run-transport-'));
	const loop = RUN.slice(RUN.indexOf('blocks=${5:-}'), RUN.indexOf('if [ -n "$blocks" ]'));
	const run = (keys, transport) => {
		fs.writeFileSync(path.join(dir, 'server.properties'), keys.map((k) => `${k}=x\n`).join(''));
		const r = spawnSync('bash', ['-c', `set -euo pipefail; set -- b n s ${transport}; ${loop}`], { cwd: dir, encoding: 'utf8' });
		return [r.status, r.stderr.trim(), fs.readFileSync(path.join(dir, 'server.properties'), 'utf8')];
	};
	const control = ['online-mode', 'allow-list', 'server-portv6', 'server-udp-ports', 'transport', 'enable-lan-visibility', 'block-network-ids-are-hashes'];
	const preview = control.filter((k) => !['server-portv6', 'server-udp-ports', 'transport'].includes(k));
	assert.deepEqual(run(control, 'nethernet'), [0, '', 'online-mode=false\nallow-list=false\nserver-portv6=x\nserver-udp-ports=x\ntransport=nethernet\nenable-lan-visibility=false\nblock-network-ids-are-hashes=true\n']);
	assert.equal(run(control, 'raknet')[2].match(/^transport=.*$/m)[0], 'transport=raknet');
	assert.deepEqual(run(preview, 'nethernet'), [0, '', 'online-mode=false\nallow-list=false\nenable-lan-visibility=false\nblock-network-ids-are-hashes=true\n']);
	assert.deepEqual(run(preview, 'raknet').slice(0, 2), [1, 'server.properties has no transport key, so BDS runs NetherNet only']);
	assert.deepEqual(run(preview.filter((k) => k !== 'online-mode'), 'nethernet').slice(0, 2), [1, 'server.properties has no online-mode key']);
});

test('run.sh, after Server started, dumps each socket with its peer, then stops BDS and exits 1 before the session on IPv6, an outside connect or an outside name', { skip: process.platform === 'win32' && 'bash needs a POSIX shell' }, () => {
	const p3 = (stub) => spawnSync('bash', ['-c', `set -euo pipefail; ${RUN.slice(RUN.indexOf('sockets() {'), RUN.indexOf('LD_LIBRARY_PATH'))}kill() { echo "kill $*"; }; grep() { [ "$*" = "-qx 1 /proc/sys/net/ipv6/conf/eth0/disable_ipv6" ]; }; timeout() { false; }; ${stub}\n${RUN.slice(RUN.indexOf('sockets "after Server started"'), RUN.indexOf('status=0'))}echo session`], { encoding: 'utf8' });
	assert.match(p3('').stderr, /^== sockets after Server started\n(\/proc\/net\/(tcp|udp)6? [0-9A-F]+:[0-9A-F]{4} [0-9A-F]+:[0-9A-F]{4} [0-9A-F]{2}\n)+== eth0 disable_ipv6=1\n== a TCP connect to 1\.1\.1\.1:443 failed\n== example\.com resolves to no address\n$/);
	assert.deepEqual(['', 'grep() { false; }', 'timeout() { [ "$*" = "5 bash -c : >/dev/tcp/1.1.1.1/443" ]; }', 'timeout() { [ "$*" = "10 getent ahosts example.com" ]; }'].map((s) => [p3(s).status, p3(s).stdout]), [[0, 'session\n'], [1, 'kill %1\n'], [1, 'kill %1\n'], [1, 'kill %1\n']]);
});

test('run.sh names the pack\'s errors only when a blocks session fails, once placed.log is written', () => {
	const lines = RUN.split('\n');
	const at = lines.indexOf('[ -z "$blocks" ] || [ "$status" = 0 ] || pack_errors /out/placed.log');
	assert.ok(at > 0 && lines[at - 1].endsWith('>/out/placed.log || status=1') && lines[at + 1] === 'bds_log');
	assert.equal(RUN.match(/^[^#\n]*pack_errors /gm).length, 1);
});

test('pack_errors prints of the first three RIFTAL_ERROR lines only the error\'s name and the chunk never loaded', { skip: process.platform === 'win32' && 'bash needs a POSIX shell' }, () => {
	const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'run-pack-errors-'));
	const err = (v) => `[2026-12-01 10:00:00:000 INFO] [Scripting] RIFTAL_ERROR ${JSON.stringify(v)}`;
	fs.writeFileSync(path.join(dir, 'placed.log'), [
		'[INFO] RIFTAL_PLACED {"at":{"x":16,"y":264,"z":-32},"key":"fixture:secret{}"}',
		err({ name: 'Error', message: 'Error: chunk 3,-2 never loaded' }),
		err({ name: 'LocationInUnloadedChunkError', message: 'fixture:secret at 16,264,-32 "name":"Fake"' }),
		err({ name: 'bad name; rm', message: 'fixture:secret' }),
		err({ name: 'Error', message: 'chunk 9,9 never loaded' }),
		'RIFTAL_ERROR',
	].join('\n'));
	const fn = RUN.slice(RUN.indexOf('pack_errors() {'), RUN.indexOf('\n}\n', RUN.indexOf('pack_errors() {')) + 2);
	const r = spawnSync('bash', ['-c', `set -euo pipefail; ${fn}\npack_errors "$1"; pack_errors "$1/none"; echo ok`, '_', path.join(dir, 'placed.log')], { encoding: 'utf8' });
	assert.equal(r.stdout, 'ok\n');
	assert.equal(r.stderr.replace(/^grep: .*\n/m, ''), [
		"== the pack's errors, their names and chunks only",
		'"name":"Error"',
		'chunk 3,-2 never loaded',
		'"name":"LocationInUnloadedChunkError"',
		"== the pack's errors, their names and chunks only",
		'',
	].join('\n'));
});

// blocks-upgrade.js reads the NBT BDS saves of the session's level (pmmp-updater#10,
// issuecomment-7466354090), which only BDS's own stop writes whole.
test('with blocks, run.sh gives BDS a console fifo, stops BDS by its stop command after the session and copies the saved level to /out/session-level, apart from /out/level', () => {
	const lines = RUN.split('\n');
	const setup = RUN.indexOf('if [ -n "$blocks" ]; then\n\tmkdir -p');
	assert.equal(RUN.lastIndexOf('\nconsole=/dev/null\n', setup) + 19, setup);
	assert.match(RUN.slice(setup, RUN.indexOf('\nfi\n', setup)), /\n\tmkfifo console\n\tconsole=console$/);
	const launch = lines.indexOf('LD_LIBRARY_PATH=. ./bedrock_server <"$console" >bds.log 2>&1 &');
	assert.deepEqual(lines.slice(launch + 1, launch + 3), ['bds=$!', '[ -z "$blocks" ] || exec 3>console']);
	const stop = RUN.indexOf('\techo stop >&3 || status=1');
	assert.ok(stop > RUN.indexOf('sockets "after the session"'));
	assert.ok(stop < RUN.indexOf(`timeout 60 bash -c 'while kill -0 "$1" 2>/dev/null; do sleep 1; done' _ "$bds" || status=1`));
	assert.ok(RUN.indexOf('\tcp -r worlds/riftal_blocks /out/session-level || status=1') > RUN.indexOf('_ "$bds" || status=1'));
	assert.ok(RUN.indexOf('/out/session-level') < RUN.indexOf(">/out/placed.log"));
	assert.equal(RUN.match(/^[^#\n]*\/out\/level/gm), null);
});

test('run.sh parses', { skip: process.platform === 'win32' && 'bash -n needs a POSIX shell' }, () => {
	assert.equal(spawnSync('bash', ['-n', SCRIPT]).status, 0);
});
