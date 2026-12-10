'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const yml = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.github', 'workflows', 'bds.yml'), 'utf8');
const steps = yml.split(/\n(?=      - name: )/);
const step = (name) => steps.find((s) => s.startsWith(`      - name: ${name}\n`)) || '';

test('the release block data prints only on a release 1.26.70.<n> upgrade run that matched, before the output is removed', () => {
	const print = step('Print the release block data');
	assert.ok(print, 'step present');
	assert.match(print, /if: success\(\) && inputs\.upgrade && inputs\.channel == 'release' && startsWith\(inputs\.build, '1\.26\.70\.'\)\n/);
	assert.ok(steps.indexOf(print) > steps.indexOf(step('Derive and check the block upgrade schema')));
	assert.ok(steps.indexOf(print) < steps.indexOf(step('Remove BDS and its output')));
});

test('it prints exactly the derived block states and the upgrade schema, through env, never an input in the script', () => {
	const print = step('Print the release block data');
	const run = print.slice(print.indexOf('run: |'));
	assert.doesNotMatch(run, /\$\{\{/);
	const files = [...run.matchAll(/"\$RUNNER_TEMP\/bds\/([^"]+)"/g)].map((m) => m[1]);
	assert.deepStrictEqual(files, ['blocks/$BUILD/canonical_block_states.nbt', 'upgrade/$BUILD/block-upgrade-schema.json']);
	assert.match(run, /gzip -9n < "\$f" \| base64 -w 76/);
	assert.doesNotMatch(yml, /upload-artifact|actions\/cache/);
});
