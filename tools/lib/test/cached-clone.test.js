'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const fx = require('../../test-support/fixtures');

const FS_CALLS = ['existsSync', 'mkdirSync', 'readdirSync', 'renameSync', 'rmSync', 'rmdirSync', 'writeFileSync'];

// A second process with its own fake git. It prints the folder checkout gave it.
const OTHER_PROCESS = `
	const fs = require('fs');
	const path = require('path');
	const [module, tag] = process.argv.slice(1);
	process.stdout.write(require(module).checkout(tag, (args) => {
		if (args[0] !== 'clone') return;
		fs.mkdirSync(args[args.length - 1], { recursive: true });
		fs.writeFileSync(path.join(args[args.length - 1], 'FromOtherProcess.json'), '{}');
	}));
`;

// Runs checkout and lets the second process start and finish just before file system call
// number `step`. Returns false once checkout makes fewer calls than that.
function interleave(t, module, tag, root, step) {
	const { checkout } = require(module);
	let calls = 0;
	let other = null;
	const mocks = FS_CALLS.map((name) => {
		const real = fs[name];
		return t.mock.method(fs, name, (...args) => {
			if (++calls === step) {
				const dir = execFileSync(process.execPath, ['-e', OTHER_PROCESS, module, tag], { encoding: 'utf8' });
				other = { dir, files: fs.readdirSync(dir).sort() };
			}
			return real(...args);
		});
	});
	let dir;
	try {
		dir = checkout(tag, (args) => {
			if (args[0] === 'clone') fx.writeTree(args[args.length - 1], { 'FromThisProcess.json': '{}' });
		});
	} finally {
		for (const m of mocks) m.mock.restore();
	}
	if (!other) return false;
	assert.ok(other.files.includes('.checkout-complete'), `step ${step}`);
	assert.deepEqual(fs.existsSync(other.dir) && fs.readdirSync(other.dir).sort(), other.files, `step ${step}: the other process's copy changed`);
	assert.equal(dir, other.dir, `step ${step}: both processes use one copy`);
	assert.deepEqual(fs.readdirSync(root).filter((f) => f.includes('.partial-')), [], `step ${step}`);
	return true;
}

for (const [module, folder, tag] of [['../mojang-docs', 'mojang-docs', 'v1.26.60'], ['../../bds/samples', 'bedrock-samples', 'v1.26.60.5']]) {
	for (const leftover of [false, true]) {
		test(`${folder}: a copy another process finishes at any moment is kept and used, ${leftover ? 'beside a leftover' : 'from an empty cache'}`, (t) => {
			const before = process.env.PMMP_UPDATER_CACHE;
			t.after(() => {
				if (before === undefined) delete process.env.PMMP_UPDATER_CACHE;
				else process.env.PMMP_UPDATER_CACHE = before;
			});
			let step = 0;
			let ran;
			do {
				step++;
				process.env.PMMP_UPDATER_CACHE = fx.tempDir('cached-clone');
				const root = path.join(process.env.PMMP_UPDATER_CACHE, folder);
				if (leftover) fx.writeTree(root, { [`${tag}/Leftover.json`]: '{}' });
				ran = interleave(t, require.resolve(module), tag, root, step);
			} while (ran);
			assert.ok(step > 5, `only ${step - 1} moments were tried`);
		});
	}
}
