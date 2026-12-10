'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const cov = require('../coverage');
const fx = require('../../test-support/fixtures');

const COVERAGE = path.join(__dirname, '..', 'coverage.js');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const blobs = (o) => new Map(Object.entries(o));
const evidence = (content, extra = {}) => ({ source: 'BDS 9.9.9.1 dump, byte-identical', run: 'fixture run 1', sha256: sha(content), ...extra });

// Contents at the head, so sha256Of gives what the real tool would hash.
function judge(base, head, contents, record) {
	return cov.evaluate({ base: blobs(base), head: blobs(head), record, sha256Of: (n) => sha(contents[n]) });
}

test('every data file changed passes, and a removed one is listed', () => {
	const r = judge({ 'a.json': '1', 'recipes/b.json': '2', 'gone.json': '3' }, { 'a.json': '10', 'recipes/b.json': '20', 'new.nbt': '30' }, {}, null);
	assert.deepEqual(r, { changed: ['a.json', 'new.nbt', 'recipes/b.json'], removed: ['gone.json'], evidenced: [], problems: [] });
});

test('a data file left untouched with no evidence fails, by name', () => {
	const r = judge({ 'a.json': '1', 'voxel_shapes.json': '2' }, { 'a.json': '10', 'voxel_shapes.json': '2' }, {}, null);
	assert.deepEqual(r.problems, ['voxel_shapes.json: the same as the previous version, with no evidence that it was regenerated']);
	const r2 = judge({ 'v.json': '2' }, { 'v.json': '2' }, {}, { version: '9.9.9', unchanged: {} });
	assert.equal(r2.problems.length, 1);
});

test('an untouched file with evidence whose sha256 is the file\'s passes', () => {
	const r = judge({ 'a.json': '1', 'v.json': 'same' }, { 'a.json': '10', 'v.json': 'same' }, { 'v.json': 'same' }, { version: '9.9.9', unchanged: { 'v.json': evidence('same') } });
	assert.deepEqual(r.problems, []);
	assert.deepEqual(r.evidenced, ['v.json']);
});

test('evidence that misses a field, or names another hash, fails', () => {
	const run = (e) => judge({ 'v.json': 'same' }, { 'v.json': 'same' }, { 'v.json': 'same' }, { version: '9.9.9', unchanged: { 'v.json': e } }).problems;
	assert.deepEqual(run(evidence('same', { run: '' })), ['v.json: its evidence has no run']);
	assert.deepEqual(run(evidence('same', { source: undefined })), ['v.json: its evidence has no source']);
	assert.deepEqual(run(evidence('other')), [`v.json: its evidence sha256 ${sha('other')} is not the file's, ${sha('same')}`]);
	assert.deepEqual(run(evidence('same', { sha256: sha('same').toUpperCase() })), ['v.json: its evidence sha256 is not 64 lowercase hex digits']);
	assert.deepEqual(run('identical'), ['v.json: its evidence is not an object']);
});

test('evidence for a file that changed, or for no data file, fails', () => {
	const r = judge({ 'a.json': '1' }, { 'a.json': '10' }, { 'a.json': '10' }, { version: '9.9.9', unchanged: { 'a.json': evidence('10'), 'README.md': evidence('x') } });
	assert.deepEqual(r.problems, [
		'README.md: evidence recorded for a name that is no data file at the head',
		'a.json: evidence recorded, but the file changed, and evidence is for an unchanged file only',
	]);
});

test('no data file at the head never passes', () => {
	assert.equal(judge({}, {}, {}, null).problems.length, 1);
});

test('the package\'s own files are not data, and anything else is', () => {
	for (const n of ['README.md', 'LICENSE', 'composer.json', '.gitattributes', '.minify_json.php', 'enums.py']) assert.ok(!cov.isData(n), n);
	for (const n of ['banner_patterns.json', 'enums/ParticleType.json', 'r12_to_current_block_map.bin', 'unknown.dat']) assert.ok(cov.isData(n), n);
});

test('a malformed record gives no evidence and says why', () => {
	const f = cov.recordPath('9.9.9');
	assert.equal(f, 'docs/versions/9.9.9.data.json');
	assert.match(cov.parseRecord('{', '9.9.9', f).problems[0], /^docs\/versions\/9\.9\.9\.data\.json: not JSON/);
	assert.deepEqual(cov.parseRecord('[]', '9.9.9', f), { record: null, problems: [`${f}: not a JSON object`] });
	assert.deepEqual(cov.parseRecord('{"version":"9.9.8","unchanged":{}}', '9.9.9', f).problems, [`${f}: names version "9.9.8", not 9.9.9`]);
	assert.deepEqual(cov.parseRecord('{"version":"9.9.9"}', '9.9.9', f), { record: null, problems: [`${f}: has no "unchanged" object`] });
});

test('in CI the release pull request is enforced, a unit into a version branch is reported, anything else skipped', () => {
	const pr = (head, base) => cov.ciMode({ GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_REF: head, GITHUB_BASE_REF: base });
	assert.deepEqual([pr('bedrock-1.26.80', 'main').mode, pr('bedrock-1.26.80', 'main').version], ['enforce', '1.26.80']);
	assert.deepEqual([pr('updater/120-x', 'bedrock-1.27.0').mode, pr('updater/120-x', 'bedrock-1.27.0').version], ['report', '1.27.0']);
	assert.equal(pr('updater/111-data-coverage-gate', 'main').mode, 'skip');
	assert.equal(pr('updater/10-release', 'main').mode, 'skip');
	assert.equal(pr('bedrock-1.26.80-fix', 'main').mode, 'skip');
	assert.equal(cov.ciMode({ GITHUB_EVENT_NAME: 'push', GITHUB_REF_NAME: 'main' }).mode, 'skip');
	assert.equal(cov.ciMode({}).mode, 'skip');
});

test('arguments name one mode and a real version', () => {
	assert.throws(() => cov.parseArgs([]), /either --version <v> or --ci/);
	assert.throws(() => cov.parseArgs(['--ci', '--version', '1.26.80']), /either --version <v> or --ci/);
	assert.throws(() => cov.parseArgs(['--ci', '--report']), /does not go with it/);
	assert.throws(() => cov.parseArgs(['--version', 'latest']), /not a Bedrock version/);
	assert.throws(() => cov.parseArgs(['--version']), /needs a value/);
	assert.throws(() => cov.parseArgs(['--version', '1.26.80', '--x']), /unknown argument --x/);
});

// A real repository: main holds the previous version, bedrock-9.9.9 the run.
function repo() {
	const dir = fx.tempDir('data-coverage');
	const g = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
	g('init', '-q', '-b', 'main');
	fx.writeTree(dir, { 'packages/bedrock-data/README.md': 'readme', 'packages/bedrock-data/a.json': 'a1', 'packages/bedrock-data/recipes/b.json': 'b1', 'packages/bedrock-data/v.nbt': 'v1' });
	g('add', '-A');
	g('commit', '-qm', 'previous version');
	g('checkout', '-q', '-b', 'bedrock-9.9.9');
	fx.writeTree(dir, { 'packages/bedrock-data/a.json': 'a2', 'packages/bedrock-data/recipes/b.json': 'b2' });
	g('commit', '-qam', 'regenerate a and b');
	return { dir, g };
}

const cli = (dir, args, env = {}) => spawnSync(process.execPath, [COVERAGE, '--repo', dir, '--base', 'main', '--head', 'bedrock-9.9.9', ...args], { encoding: 'utf8', env: { ...process.env, ...env } });

test('the command fails a run that left a data file untouched, and passes once the record shows it unchanged', () => {
	const { dir, g } = repo();
	let r = cli(dir, ['--version', '9.9.9']);
	assert.equal(r.status, 1, r.stdout + r.stderr);
	assert.match(r.stdout, /v\.nbt: the same as the previous version, with no evidence/);
	assert.match(r.stdout, /record: docs\/versions\/9\.9\.9\.data\.json, not present/);
	assert.match(r.stdout, /Data coverage: FAIL, 1 problem\(s\)\./);
	assert.doesNotMatch(r.stdout, /README/);

	assert.equal(cli(dir, ['--version', '9.9.9', '--report']).status, 0);

	fx.writeTree(dir, { 'docs/versions/9.9.9.data.json': { version: '9.9.9', unchanged: { 'v.nbt': evidence('v2') } } });
	g('add', '-A');
	g('commit', '-qm', 'wrong evidence');
	r = cli(dir, ['--version', '9.9.9']);
	assert.equal(r.status, 1, r.stdout);
	assert.match(r.stdout, /v\.nbt: its evidence sha256 \S+ is not the file's, /);

	fx.writeTree(dir, { 'docs/versions/9.9.9.data.json': { version: '9.9.9', unchanged: { 'v.nbt': evidence('v1') } } });
	g('commit', '-qam', 'evidence');
	r = cli(dir, ['--version', '9.9.9']);
	assert.equal(r.status, 0, r.stdout + r.stderr);
	assert.match(r.stdout, /unchanged, with evidence \(1\): v\.nbt/);
	assert.match(r.stdout, /Data coverage: PASS\./);
});

test('in CI the gate fails the release pull request and leaves a unit pull request and any other green', () => {
	const { dir } = repo();
	const release = cli(dir, ['--ci'], { GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_REF: 'bedrock-9.9.9', GITHUB_BASE_REF: 'main' });
	assert.equal(release.status, 1, release.stdout + release.stderr);
	assert.match(release.stdout, /mode: enforce, the release pull request, bedrock-9\.9\.9 into main/);
	const unit = cli(dir, ['--ci'], { GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_REF: 'updater/1-unit', GITHUB_BASE_REF: 'bedrock-9.9.9' });
	assert.equal(unit.status, 0, unit.stdout + unit.stderr);
	assert.match(unit.stdout, /1 problem\(s\), reported only/);
	const other = cli(dir, ['--ci'], { GITHUB_EVENT_NAME: 'pull_request', GITHUB_HEAD_REF: 'updater/2-x', GITHUB_BASE_REF: 'main' });
	assert.equal(other.status, 0, other.stdout + other.stderr);
	assert.match(other.stdout, /Data coverage: skipped\./);
});

test('a ref that does not exist is an error, never a pass', () => {
	const { dir } = repo();
	const r = spawnSync(process.execPath, [COVERAGE, '--repo', dir, '--base', 'nowhere', '--head', 'bedrock-9.9.9', '--version', '9.9.9'], { encoding: 'utf8' });
	assert.equal(r.status, 2, r.stdout + r.stderr);
});
