'use strict';

// The block upgrade schema's BDS output: record.js --upgrade-from runs a 1.26.70 build on the
// level 1.26.60.6's --blocks run saved, and the BDS job's upgrade steps run it after compare
// and then blocks-upgrade.js on the placed.log it writes (pmmp-updater#10,
// issuecomment-7464577876 section 2).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fx = require('../../test-support/fixtures');
const record = require('../record');

const JOB = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.github', 'workflows', 'bds.yml'), 'utf8');
const PREVIEW = ['--channel', 'preview', '--build', '1.26.70.26'];
const bash = { skip: process.platform === 'win32' && 'bash needs a POSIX shell' };

async function dryRun(argv) {
	const cache = path.join(fx.tempDir('bds-upgrade-run'), 'cache');
	const lines = [];
	assert.equal(await record.main([...argv, '--cache', cache, '--dry-run'], (s) => lines.push(s)), 0);
	return { cache, lines };
}

test('--upgrade-from runs only the session, on the old build\'s saved level, read-only, writing to upgrade/<build>', async () => {
	const { cache, lines } = await dryRun([...PREVIEW, '--upgrade-from', '1.26.60.6']);
	assert.equal(lines[1], `would write ${path.join(cache, 'upgrade', '1.26.70.26', 'capture.bin')}`);
	const runs = lines.filter((l) => l.startsWith('would run '));
	assert.equal(runs.length, 1, 'no blocks-run.sh: the level is 1.26.60.6\'s, not a fresh one');
	const args = runs[0].split(' ');
	assert.deepEqual(args.slice(2, 7), ['timeout', '--kill-after=10', String(record.SECONDS + 240), 'docker', 'run']);
	assert.ok(!args.includes('/tool/blocks-run.sh'));
	const mounts = args.filter((_, i) => args[i - 1] === '-v');
	assert.ok(mounts.includes(`${path.join(cache, 'blocks', '1.26.60.6', 'level')}:/level:ro`));
	assert.deepEqual(mounts.filter((m) => !m.endsWith(':ro')), [`${path.join(cache, 'upgrade', '1.26.70.26')}:/out`]);
	assert.deepEqual(args.slice(-2), ['nethernet', 'blocks']);
	assert.equal(args[args.indexOf('--network') + 1], `riftal_smoke_bds_net_${process.pid}`);
});

test('without --upgrade-from or --blocks the session mounts no level and runs no pack', async () => {
	const { lines } = await dryRun(PREVIEW);
	const args = lines.find((l) => l.startsWith('would run ')).split(' ');
	assert.ok(!args.some((a) => a.endsWith(':/level:ro')));
	assert.equal(args.at(-1), 'nethernet');
	assert.equal(record.dockerArgs({ file: 'b.zip' }, '/c', '/o', '1:1').some((a) => a.endsWith(':/level:ro')), false);
	assert.deepEqual(record.dockerArgs({ file: 'b.zip' }, '/c', '/o', '1:1', 'nethernet', '/l').slice(-2), ['nethernet', 'blocks']);
});

test('--upgrade-from takes 1.26.60.6 and a 1.26.70.<n> build only, never beside --blocks', async () => {
	for (const [argv, why] of [
		[[...PREVIEW, '--upgrade-from', '1.26.63.1'], /--upgrade-from runs a 1\.26\.70\.<n> build on 1\.26\.60\.6's saved level, not 1\.26\.70\.26 on 1\.26\.63\.1's/],
		[[...PREVIEW, '--upgrade-from', '../x'], /not 1\.26\.70\.26 on \.\.\/x's/],
		[['--build', '1.26.63.1', '--upgrade-from', '1.26.60.6'], /not 1\.26\.63\.1 on 1\.26\.60\.6's/],
		[[...PREVIEW, '--upgrade-from', '1.26.60.6', '--blocks'], /--blocks and --upgrade-from are two runs/],
		[[...PREVIEW, '--upgrade-from'], /--upgrade-from needs a value/],
	]) await assert.rejects(dryRun(argv), why, argv.join(' '));
});

test('a run with no level saved by the old build stops before anything is fetched', async () => {
	const dir = fx.tempDir('bds-upgrade-level');
	const cache = path.join(dir, 'cache');
	let fetched = 0;
	const stop = async () => { fetched++; throw new Error('fetched'); };
	const run = () => record.main([...PREVIEW, '--upgrade-from', '1.26.60.6', '--cache', cache], () => {}, { fetchAll: stop });
	await assert.rejects(run(), new RegExp(`no level saved by 1\\.26\\.60\\.6's --blocks run at ${path.join(cache, 'blocks', '1.26.60.6', 'level').replace(/[\\.]/g, '\\$&')}`));
	assert.equal(fetched, 0);
	fx.writeTree(path.join(cache, 'blocks', '1.26.60.6', 'level', 'db'), { CURRENT: 'MANIFEST-000001\n' });
	await assert.rejects(run(), /^Error: fetched$/);
	assert.equal(fetched, 1);
});

function step(name) {
	const at = JOB.indexOf(`      - name: ${name}\n`);
	assert.notEqual(at, -1, name);
	return JOB.slice(at, JOB.indexOf('\n\n', at) === -1 ? undefined : JOB.indexOf('\n\n', at));
}

function runStep(name, env) {
	const body = step(name);
	const run = body.slice(body.indexOf('        run: |\n')).split('\n').slice(1).map((l) => l.slice(10)).join('\n');
	const r = spawnSync('bash', ['-c', `set -euo pipefail; node() { printf '%s\n' "$@"; }\n${run}`], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: '/t', ...env } });
	return { status: r.status, stderr: r.stderr, argv: r.stdout.trim() === '' ? [] : r.stdout.trim().split('\n') };
}

const [REFUSE, OLD, NEW, COMPARE, SESSION, SCHEMA, REMOVE] = ['Refuse upgrade without compare', "Record BDS 1.26.60.6's blocks", "Record the build's blocks", 'Compare the two blocks runs', "Record the build on 1.26.60.6's level", 'Derive and check the block upgrade schema', 'Remove BDS and its output'];

test('the upgrade input is a boolean, false unless asked for, refused without compare, and run after compare whatever it gave', () => {
	assert.match(JOB, /\n {6}upgrade:\n {8}description: [^\n]+\n {8}type: boolean\n {8}default: false\n/);
	assert.match(step(REFUSE), /\n {8}if: inputs\.upgrade && !inputs\.compare\n {8}run: \|\n {10}echo "[^"\n]+" >&2\n {10}exit 2$/);
	assert.match(step(OLD), /\n {8}if: inputs\.compare\n {8}id: old\n/);
	assert.match(step(NEW), /\n {8}if: inputs\.compare\n {8}id: new\n/);
	assert.match(step(SESSION), /\n {8}id: upgrade\n {8}if: inputs\.upgrade && !cancelled\(\) && steps\.old\.outcome == 'success' && steps\.new\.outcome == 'success'\n/);
	assert.match(step(SCHEMA), /\n {8}if: steps\.upgrade\.outcome == 'success' && !cancelled\(\)\n/);
	const order = [REFUSE, OLD, NEW, COMPARE, SESSION, SCHEMA, REMOVE].map((n) => JOB.indexOf(`      - name: ${n}\n`));
	assert.deepEqual([...order].sort((a, b) => a - b), order);
	assert.match(step(REMOVE), /\n {8}if: always\(\)\n {8}run: rm -rf "\$RUNNER_TEMP\/bds"\n?$/);
});

test('the refusal step exits 2 and names compare', bash, () => {
	const r = runStep(REFUSE, {});
	assert.equal(r.status, 2);
	assert.match(r.stderr, /upgrade needs compare/);
});

test('with upgrade, the old palette step refuses any build but 1.26.70.<n> before record.js runs', bash, () => {
	const old = ['tools/bds/record.js', '--build', '1.26.60.6', '--channel', 'release', '--cache', '/t/bds', '--blocks'];
	const refused = runStep(OLD, { BUILD: '1.26.63.1', OLD_SHA256: '', UPGRADE: 'true' });
	assert.equal(refused.status, 2);
	assert.deepEqual(refused.argv, []);
	assert.match(refused.stderr, /upgrade needs a 1\.26\.70\.<n> build/);
	for (const [build, upgrade] of [['1.26.70.26', 'true'], ['1.26.63.1', 'false'], ['1.26.63.1', '']]) {
		const r = runStep(OLD, { BUILD: build, OLD_SHA256: '', UPGRADE: upgrade });
		assert.equal(r.status, 0, `${build} ${upgrade}`);
		assert.deepEqual(r.argv, old);
	}
});

test('the upgrade steps run record.js --upgrade-from 1.26.60.6, then blocks-upgrade.js on the two blocks runs and the session', bash, () => {
	const plain = ['tools/bds/record.js', '--build', '1.26.70.26', '--channel', 'preview', '--cache', '/t/bds', '--upgrade-from', '1.26.60.6'];
	const env = { BUILD: '1.26.70.26', CHANNEL: 'preview' };
	assert.deepEqual(runStep(SESSION, { ...env, SHA256: '' }).argv, plain);
	assert.deepEqual(runStep(SESSION, { ...env, SHA256: 'f'.repeat(64) }).argv, [...plain, '--sha256', 'f'.repeat(64)]);
	assert.deepEqual(runStep(SCHEMA, { BUILD: '1.26.70.26' }).argv, ['tools/bds/blocks-upgrade.js', '--old', '/t/bds/blocks/1.26.60.6', '--new', '/t/bds/blocks/1.26.70.26', '--session', '/t/bds/upgrade/1.26.70.26']);
});
