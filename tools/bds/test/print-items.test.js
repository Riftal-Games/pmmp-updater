'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const yml = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.github', 'workflows', 'bds.yml'), 'utf8');
const steps = yml.split(/\n(?=      - name: )/);
const step = (name) => steps.find((s) => s.startsWith(`      - name: ${name}\n`)) || '';

test('the item list prints only on a release 1.26.70.<n> session that recorded, with neither compare nor blocks, before the output is removed', () => {
	const print = step('Print the release item list');
	assert.ok(print, 'step present');
	assert.match(print, /\n {8}if: success\(\) && !inputs\.compare && !inputs\.blocks && inputs\.channel == 'release' && startsWith\(inputs\.build, '1\.26\.70\.'\)\n/);
	assert.ok(steps.indexOf(print) > steps.indexOf(step('Record a session against BDS')));
	assert.ok(steps.indexOf(print) < steps.indexOf(step('Remove BDS and its output')));
});

test('it decodes that session\'s capture and prints exactly the one file it writes under RUNNER_TEMP, through env, never an input in the script', () => {
	const print = step('Print the release item list');
	const run = print.slice(print.indexOf('run: |'));
	assert.doesNotMatch(run, /\$\{\{/);
	assert.match(run, /\n {10}f="\$RUNNER_TEMP\/bds\/items\/\$BUILD\/required_item_list\.json"\n/);
	assert.match(run, /\n {10}node tools\/bds\/decode\.js --capture "\$RUNNER_TEMP\/bds\/captures\/\$BUILD\/capture\.bin" --items-out "\$f"\n/);
	assert.match(run, /\n {10}test -s "\$f" \|\| exit 2\n/);
	assert.match(run, /gzip -9n < "\$f" \| base64 -w 76\n/);
	assert.equal([...run.matchAll(/RIFTAL_FILE_BEGIN|gzip|cat |head |tail /g)].length, 2);
	assert.doesNotMatch(yml, /upload-artifact|actions\/cache/);
});
