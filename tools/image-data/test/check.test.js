'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const check = require('../check');

const IMAGE = 'local-pocketmine-mp:fixture';

// A package dir holding files, and a fake engine whose image holds phar, as readImage's
// PHP prints it.
function setup(files, phar) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'riftal-image-data-'));
	for (const [n, b] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true });
		fs.writeFileSync(path.join(dir, n), b);
	}
	const calls = [];
	const run = (cmd, args) => {
		calls.push([cmd, ...args]);
		return `noise before\n${JSON.stringify(Object.fromEntries(Object.entries(phar).map(([n, b]) => [n, Buffer.from(b).toString('base64')])))}`;
	};
	return { dir, run, calls, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const PACKAGE = {
	'canonical_block_states.nbt': Buffer.from([10, 0, 1, 2, 3]),
	'data_driven_blocks.nbt': Buffer.from('1.26.70 definitions, 125 blocks'),
	'creative/nature.json': '{\n    "b": [1, 2],\n    "a": {"y": 1, "x": 2}\n}\n',
	'composer.json': '{"name": "axolotl-pm/bedrock-data"}',
	'enums.py': 'print(1)\n',
	'.gitattributes': '* text=auto\n',
};

function run(phar) {
	const t = setup(PACKAGE, phar);
	const out = [];
	try {
		const code = check.main(['--image', IMAGE, '--engine', 'wslc', '--packages', t.dir], (s) => out.push(s), t.run);
		return { code, text: out.join('\n'), calls: t.calls };
	} finally {
		t.done();
	}
}

test('an image built from a stale submodule checkout is a MISMATCH naming the file', () => {
	const r = run({
		'canonical_block_states.nbt': PACKAGE['canonical_block_states.nbt'],
		'data_driven_blocks.nbt': Buffer.from('1.26.60 definitions, 98 blocks'),
		'creative/nature.json': '{"a":{"x":2,"y":1},"b":[1,2]}',
	});
	assert.strictEqual(r.code, 1);
	assert.match(r.text, /data_driven_blocks\.nbt: differs/);
	assert.match(r.text, /MISMATCH, 1 of 3 files/);
	assert.doesNotMatch(r.text, /canonical_block_states|nature/);
});

test('minified JSON with keys in another order, and non-data files, still MATCH', () => {
	const r = run({
		'canonical_block_states.nbt': PACKAGE['canonical_block_states.nbt'],
		'data_driven_blocks.nbt': PACKAGE['data_driven_blocks.nbt'],
		'creative/nature.json': '{"b":[1,2],"a":{"x":2,"y":1}}',
		'composer.json': '{"name":"axolotl-pm\\/bedrock-data","require":{}}',
		'enums.py': 'stripped',
	});
	assert.strictEqual(r.code, 0);
	assert.match(r.text, /MATCH, 3 files/);
	const [cmd, ...args] = r.calls[0];
	assert.strictEqual(cmd, 'C:\\Program Files\\WSL\\wslc.exe');
	assert.deepStrictEqual(args.slice(0, 8), ['run', '--rm', '-m', '2g', '--cpus', '2', '--entrypoint', 'php']);
	assert.strictEqual(args[8], IMAGE);
});

test('an array in another order is a difference, not key order', () => {
	const r = run({
		'canonical_block_states.nbt': PACKAGE['canonical_block_states.nbt'],
		'data_driven_blocks.nbt': PACKAGE['data_driven_blocks.nbt'],
		'creative/nature.json': '{"b":[2,1],"a":{"x":2,"y":1}}',
	});
	assert.strictEqual(r.code, 1);
	assert.match(r.text, /creative\/nature\.json: differs/);
});

test('a file the image lacks, or holds alone, is named', () => {
	const r = run({
		'canonical_block_states.nbt': PACKAGE['canonical_block_states.nbt'],
		'creative/nature.json': PACKAGE['creative/nature.json'],
		'voxel_shapes.json': '{}',
	});
	assert.strictEqual(r.code, 1);
	assert.match(r.text, /data_driven_blocks\.nbt: missing from the image/);
	assert.match(r.text, /voxel_shapes\.json: only in the image/);
});

test('refuses an unknown engine and a missing image', () => {
	assert.throws(() => check.main(['--image', IMAGE, '--engine', 'podman'], () => {}, () => ''), /--engine is podman/);
	assert.throws(() => check.main([], () => {}, () => ''), /give --image/);
});
