#!/usr/bin/env node
'use strict';

// The data coverage gate of a version run. Every data file in packages/bedrock-data must
// either differ from the previous version or carry recorded evidence that it is unchanged,
// such as BDS output byte-identical to it. A file nobody regenerated looks exactly like a
// file that did not change, so a file that is only left alone fails (#111).
//
// The previous version is the base ref, origin/main in CI. The evidence is the version's
// record, docs/versions/<version>.data.json, read at the head ref:
//
//   { "version": "1.26.80",
//     "unchanged": { "voxel_shapes.json": { "source": "...", "run": "...", "sha256": "..." } } }
//
// `source` names what produced the file again, `run` names the run that did, and `sha256`
// is the hash of that output, which must be the hash of the file at the head. An entry for
// a file that changed, or for a name that is no data file, is refused too, so the record
// says only what is true.
//
// With --ci the mode comes from the GitHub Actions event. A pull request from
// bedrock-<version> into main is the release, and the gate is enforced. A pull request
// into bedrock-<version> lands one unit of the run, usually before the data is
// regenerated, so the gate only reports. Anything else is skipped.
//
// Usage: node tools/data-coverage/coverage.js (--version <v> [--report] | --ci)
//   [--base <ref>] [--head <ref>] [--repo <dir>]

const crypto = require('crypto');
const { execFileSync } = require('child_process');
const pkg = require('../lib/packages');

const DATA_DIR = 'packages/bedrock-data';
// The package's own files, and enums.py, the hand-written script that scrapes enums/ from
// Mojang's docs. None of them is data a version run produces.
const NOT_DATA = new Set(['.gitattributes', '.minify_json.php', 'LICENSE', 'README.md', 'composer.json', 'enums.py']);
const VERSION = /^\d+(?:\.\d+)+$/;
const VERSION_BRANCH = /^bedrock-(\d+(?:\.\d+)+)$/;
const SHA256 = /^[0-9a-f]{64}$/;
const FIELDS = ['source', 'run', 'sha256'];

const recordPath = (version) => `docs/versions/${version}.data.json`;
const isData = (name) => !NOT_DATA.has(name);

function git(repo, args, encoding = 'utf8') {
	return execFileSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: repo, encoding, maxBuffer: 1024 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

// `git ls-tree -r -z`: one "<mode> <type> <object>\t<path>" per NUL-terminated entry.
function parseLsTree(text) {
	const out = new Map();
	for (const entry of text.split('\0')) {
		if (!entry) continue;
		const tab = entry.indexOf('\t');
		const [, type, object] = entry.slice(0, tab).split(' ');
		if (type === 'blob') out.set(entry.slice(tab + 1), object);
	}
	return out;
}

// Each data file at a ref, by its path inside the package, with its blob id.
function dataBlobs(repo, ref) {
	const out = new Map();
	for (const [p, blob] of parseLsTree(git(repo, ['ls-tree', '-r', '-z', ref, '--', `${DATA_DIR}/`]))) {
		const name = p.slice(DATA_DIR.length + 1);
		if (isData(name)) out.set(name, blob);
	}
	return out;
}

// A record that is missing gives no evidence. One that is malformed gives none either,
// and says why.
function parseRecord(text, version, file) {
	let record;
	try {
		record = JSON.parse(text);
	} catch (e) {
		return { record: null, problems: [`${file}: not JSON, ${e.message}`] };
	}
	const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
	if (!isObject(record)) return { record: null, problems: [`${file}: not a JSON object`] };
	const problems = [];
	if (record.version !== version) problems.push(`${file}: names version ${JSON.stringify(record.version)}, not ${version}`);
	if (!isObject(record.unchanged)) problems.push(`${file}: has no "unchanged" object`);
	return { record: problems.length ? null : record, problems };
}

function readRecord(repo, ref, version) {
	const file = recordPath(version);
	if (!git(repo, ['ls-tree', '--name-only', ref, '--', file]).trim()) return { record: null, problems: [], file, found: false };
	return { ...parseRecord(git(repo, ['show', `${ref}:${file}`]), version, file), file, found: true };
}

function entryProblems(e, actual) {
	if (e === null || typeof e !== 'object' || Array.isArray(e)) return ['its evidence is not an object'];
	const out = [];
	for (const k of FIELDS) if (typeof e[k] !== 'string' || !e[k].trim()) out.push(`its evidence has no ${k}`);
	if (typeof e.sha256 === 'string' && e.sha256.trim()) {
		if (!SHA256.test(e.sha256)) out.push('its evidence sha256 is not 64 lowercase hex digits');
		else if (e.sha256 !== actual) out.push(`its evidence sha256 ${e.sha256} is not the file's, ${actual}`);
	}
	return out;
}

// base and head map each data file to its blob id. sha256Of gives the hash of a file at
// the head, asked only for a file that has an entry in the record.
function evaluate({ base, head, record, sha256Of }) {
	const unchanged = (record && record.unchanged) || {};
	const [changed, evidenced, problems] = [[], [], []];
	if (!head.size) problems.push(`${DATA_DIR}: no data file at the head, so there is nothing to judge`);
	for (const name of [...head.keys()].sort()) {
		if (base.get(name) !== head.get(name)) {
			changed.push(name);
			continue;
		}
		if (!Object.hasOwn(unchanged, name)) {
			problems.push(`${name}: the same as the previous version, with no evidence that it was regenerated`);
			continue;
		}
		const bad = entryProblems(unchanged[name], sha256Of(name));
		if (bad.length) problems.push(...bad.map((b) => `${name}: ${b}`));
		else evidenced.push(name);
	}
	for (const name of Object.keys(unchanged).sort()) {
		if (!head.has(name)) problems.push(`${name}: evidence recorded for a name that is no data file at the head`);
		else if (changed.includes(name)) problems.push(`${name}: evidence recorded, but the file changed, and evidence is for an unchanged file only`);
	}
	const removed = [...base.keys()].filter((n) => !head.has(n)).sort();
	return { changed, removed, evidenced, problems };
}

function ciMode(env) {
	const [event, headRef, baseRef] = [env.GITHUB_EVENT_NAME || '', env.GITHUB_HEAD_REF || '', env.GITHUB_BASE_REF || ''];
	if (event !== 'pull_request') return { mode: 'skip', why: `a ${event || 'run with no'} event, not a pull request of a version run` };
	const head = VERSION_BRANCH.exec(headRef);
	const base = VERSION_BRANCH.exec(baseRef);
	if (head && baseRef === 'main') return { mode: 'enforce', version: head[1], why: `the release pull request, ${headRef} into main` };
	if (base) return { mode: 'report', version: base[1], why: `a unit landing on ${baseRef} before its release` };
	return { mode: 'skip', why: `a pull request from ${headRef} into ${baseRef}, not a version run` };
}

function parseArgs(argv) {
	const a = { base: 'origin/main', head: 'HEAD', repo: pkg.REPO, ci: false, report: false, version: null };
	for (let i = 0; i < argv.length; i++) {
		const k = argv[i];
		if (k === '--ci') a.ci = true;
		else if (k === '--report') a.report = true;
		else if (['--version', '--base', '--head', '--repo'].includes(k)) {
			const v = argv[++i];
			if (v === undefined || v.startsWith('--')) throw new Error(`${k} needs a value`);
			a[k.slice(2)] = v;
		} else throw new Error(`unknown argument ${k}`);
	}
	if (a.ci === (a.version !== null)) throw new Error('give either --version <v> or --ci');
	if (a.ci && a.report) throw new Error('--ci takes its mode from the event, so --report does not go with it');
	if (a.version !== null && !VERSION.test(a.version)) throw new Error(`not a Bedrock version: ${a.version}`);
	return a;
}

function render({ version, base, head, mode, file, found, result, problems }) {
	const list = (xs) => (xs.length ? xs.join(', ') : 'none');
	const verdict = !problems.length ? 'PASS' : mode === 'enforce' ? `FAIL, ${problems.length} problem(s)` : `${problems.length} problem(s), reported only, since this run does not enforce the gate`;
	return [
		`Data coverage of ${DATA_DIR} for ${version}: ${head} against ${base}, ${mode}`,
		`record: ${file}${found ? '' : ', not present'}`,
		`changed or added (${result.changed.length}): ${list(result.changed)}`,
		`removed (${result.removed.length}): ${list(result.removed)}`,
		`unchanged, with evidence (${result.evidenced.length}): ${list(result.evidenced)}`,
		`problems (${problems.length}):`,
		...problems.map((p) => `  ${p}`),
		`Data coverage: ${verdict}.`,
	].join('\n');
}

function main(argv, env = process.env, log = (s) => process.stdout.write(`${s}\n`)) {
	const a = parseArgs(argv);
	let [mode, version] = [a.report ? 'report' : 'enforce', a.version];
	if (a.ci) {
		const m = ciMode(env);
		log(`Data coverage mode: ${m.mode}, ${m.why}.`);
		if (m.mode === 'skip') {
			log('Data coverage: skipped.');
			return 0;
		}
		[mode, version] = [m.mode, m.version];
	}
	const [base, head] = [dataBlobs(a.repo, a.base), dataBlobs(a.repo, a.head)];
	const { record, problems: recordProblems, file, found } = readRecord(a.repo, a.head, version);
	const sha256Of = (name) => crypto.createHash('sha256').update(git(a.repo, ['cat-file', 'blob', head.get(name)], 'buffer')).digest('hex');
	const result = evaluate({ base, head, record, sha256Of });
	const problems = [...recordProblems, ...result.problems];
	log(render({ version, base: a.base, head: a.head, mode, file, found, result, problems }));
	return problems.length && mode === 'enforce' ? 1 : 0;
}

if (require.main === module) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		process.stderr.write(`data coverage: ${e.message}\n`);
		process.exitCode = 2;
	}
}

module.exports = { DATA_DIR, NOT_DATA, recordPath, isData, parseLsTree, dataBlobs, parseRecord, readRecord, entryProblems, evaluate, ciMode, parseArgs, main };
