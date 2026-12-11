#!/usr/bin/env node
'use strict';

// Checks that a built pmmp-core image carries this checkout's packages/bedrock-data, file
// for file, by reading the vendored copy out of the image's phar. pmmp-core's submodule
// is marked `update = none`, so an image built from a tree whose deps/pmmp-updater was
// never checked out at the recorded commit carries older data under a newer commit's tag.
// A client then resolves the server's block network IDs against block definitions the
// server never sent, and no boot or ping notices (#110).
//
// The phar build minifies JSON, so a JSON file matches when its parsed value does, object
// key order aside. Every other file matches byte for byte.
//
// Usage: node tools/image-data/check.js --image <tag> [--engine docker|wslc] [--packages <dir>]

const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const util = require('util');
const pkg = require('../lib/packages');

const PACKAGE = path.join(pkg.REPO, 'packages', 'bedrock-data');
const PHAR = '/opt/pocketmine/PocketMine-MP.phar';
const VENDOR = 'vendor/axolotl-pm/bedrock-data/';
const ENGINES = { docker: 'docker', wslc: 'C:\\Program Files\\WSL\\wslc.exe' };
// The data files core reads. composer.json is rewritten by the build and carries no data,
// and the phar build drops or rewrites the package's dotfiles, docs and scripts.
const isData = (n) => /\.(nbt|bin|json)$/.test(n) && n !== 'composer.json' && !n.split('/').some((p) => p.startsWith('.'));

const fail = (m) => { throw new Error(`image-data: ${m}`); };
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function sorted(v) {
	if (Array.isArray(v)) return v.map(sorted);
	if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
	return v;
}

function same(name, a, b) {
	if (!name.endsWith('.json')) return a.equals(b);
	try {
		return JSON.stringify(sorted(JSON.parse(a.toString('utf8')))) === JSON.stringify(sorted(JSON.parse(b.toString('utf8'))));
	} catch {
		return false;
	}
}

// Each data file under dir, by its path relative to dir with forward slashes.
function readPackage(dir) {
	const out = new Map();
	const walk = (d) => {
		for (const e of fs.readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) walk(p);
			else {
				const rel = path.relative(dir, p).split(path.sep).join('/');
				if (isData(rel)) out.set(rel, fs.readFileSync(p));
			}
		}
	};
	walk(dir);
	return out;
}

// What the image's phar holds under VENDOR, read by the image's own PHP.
function readImage(image, engine, run = execFileSync) {
	const php = `$p = new Phar(${JSON.stringify(PHAR)}); $o = []; foreach (new RecursiveIteratorIterator($p) as $f) { $n = $f->getPathname(); $i = strpos($n, ${JSON.stringify(VENDOR)}); if ($i !== false) $o[substr($n, $i + ${VENDOR.length})] = base64_encode(file_get_contents($n)); } echo json_encode($o);`;
	const text = run(engine, ['run', '--rm', '-m', '2g', '--cpus', '2', '--entrypoint', 'php', image, '-r', php], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60 * 1000 });
	const files = JSON.parse(text.slice(text.indexOf('{')));
	return new Map(Object.entries(files).filter(([n]) => isData(n)).map(([n, b]) => [n, Buffer.from(b, 'base64')]));
}

function compare(ours, theirs) {
	const rows = [];
	for (const [n, b] of [...ours].sort(([x], [y]) => (x < y ? -1 : 1))) {
		if (!theirs.has(n)) rows.push({ name: n, state: 'missing from the image' });
		else if (!same(n, b, theirs.get(n))) rows.push({ name: n, state: 'differs', ours: sha(b), image: sha(theirs.get(n)) });
	}
	for (const n of [...theirs.keys()].sort()) if (!ours.has(n)) rows.push({ name: n, state: 'only in the image' });
	return { match: rows.length === 0, checked: ours.size, rows };
}

function render(r) {
	return [
		...r.rows.map((x) => `  ${x.name}: ${x.state}${x.ours ? ` (ours ${x.ours}, image ${x.image})` : ''}`),
		r.match ? `MATCH, ${r.checked} files` : `MISMATCH, ${r.rows.length} of ${r.checked} files`,
	].join('\n');
}

function main(argv, log = (s) => process.stdout.write(`${s}\n`), run = execFileSync) {
	const { values: v } = util.parseArgs({ args: argv, strict: true, options: { image: { type: 'string' }, engine: { type: 'string', default: 'docker' }, packages: { type: 'string', default: PACKAGE } } });
	if (!v.image) fail('give --image, a built pmmp-core image');
	if (!ENGINES[v.engine]) fail(`--engine is ${v.engine}, not ${Object.keys(ENGINES).join(' or ')}`);
	const r = compare(readPackage(v.packages), readImage(v.image, ENGINES[v.engine], run));
	log(`${v.image} against ${v.packages}`);
	log(render(r));
	return r.match ? 0 : 1;
}

if (require.main === module) {
	try {
		process.exitCode = main(process.argv.slice(2));
	} catch (e) {
		process.stderr.write(`${e.message}\n`);
		process.exitCode = 2;
	}
}

module.exports = { PACKAGE, VENDOR, readPackage, readImage, compare, render, main };
