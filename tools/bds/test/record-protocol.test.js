'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('../../test-support/fixtures');
const inspect = require('../inspect');
const record = require('../record');
const pkg = require('../../lib/packages');

const DATA = { version: { major: 1, minor: 26, patch: 60, revision: 6, beta: false, protocol_version: 2225 }, packets: { LoginPacket: 1, PlayStatusPacket: 2 } };
const TARGET = { protocol: 2259, version: '1.26.70' };
const build = (v, channel = 'release') => inspect.namedBuild(v, channel);
const mount = (args) => args.filter((_, i) => args[i - 1] === '-v').find((m) => m.endsWith(':/proto/protocol_info.json:ro'));

test('a build of the version ProtocolInfo.php names announces its protocol and version, with protocol_info.json\'s packet IDs', () => {
	const before = JSON.stringify(DATA);
	const { info, file } = record.tracerProtocol(build('1.26.70.26', 'preview'), '/cache/bds', DATA, TARGET);
	assert.deepEqual(info.version, { major: 1, minor: 26, patch: 70, revision: 26, beta: false, protocol_version: 2259 });
	assert.equal(info.packets, DATA.packets);
	assert.equal(file, path.join('/cache/bds', 'proto', '1.26.70.26', 'protocol_info.json'));
	assert.equal(JSON.stringify(DATA), before, 'protocol_info.json as read is left as it is');
});

test('the old palette, the control and any build ProtocolInfo.php does not name mount protocol_info.json unchanged', () => {
	for (const [v, constants] of [['1.26.60.6', TARGET], ['1.26.63.1', TARGET], ['1.26.70.26', { protocol: 2225, version: '1.26.60' }]]) {
		const { info, file } = record.tracerProtocol(build(v), '/cache/bds', DATA, constants);
		assert.equal(info, DATA, v);
		assert.equal(file, record.PROTOCOL_INFO, v);
	}
	const landed = { ...DATA, version: { ...DATA.version, patch: 70, revision: 26, protocol_version: 2259 } };
	assert.equal(record.tracerProtocol(build('1.26.70.30'), '/cache/bds', landed, TARGET).info, landed, 'once Stage 3 lands, protocol_info.json is used as it is');
});

test('the session mounts the chosen file at the path tracer.js reads', () => {
	assert.equal(mount(record.dockerArgs({ file: 'b.zip' }, '/c', '/o', '1:1')), `${record.PROTOCOL_INFO}:/proto/protocol_info.json:ro`);
	assert.equal(mount(record.dockerArgs({ file: 'b.zip' }, '/c', '/o', '1:1', 'nethernet', true, '/c/proto/9/protocol_info.json')), '/c/proto/9/protocol_info.json:/proto/protocol_info.json:ro');
});

test('on this branch, 1.26.60.6 and 1.26.63.1 trace with protocol_info.json, and 1.26.70.<n> with ProtocolInfo.php', async () => {
	const dir = fx.tempDir('bds-record-protocol');
	const data = JSON.parse(fs.readFileSync(record.PROTOCOL_INFO, 'utf8'));
	const constants = pkg.readProtocolInfo();
	const said = async (argv) => {
		const lines = [];
		assert.equal(await record.main([...argv, '--cache', path.join(dir, 'c'), '--dry-run'], (s) => lines.push(s)), 0);
		return lines;
	};
	const v = data.version;
	for (const b of ['1.26.60.6', '1.26.63.1']) {
		const lines = await said(['--build', b, '--blocks']);
		assert.equal(lines.at(-1), `tracer announces protocol ${v.protocol_version}, version ${v.major}.${v.minor}.${v.patch}, from packages/bedrock-data/protocol_info.json`, b);
		assert.ok(lines.at(-2).includes(` -v ${record.PROTOCOL_INFO}:/proto/protocol_info.json:ro `), b);
	}
	const file = path.join(dir, 'c', 'proto', '1.26.70.26', 'protocol_info.json');
	const preview = await said(['--build', '1.26.70.26', '--channel', 'preview', '--blocks']);
	assert.equal(constants.version, '1.26.70', 'ProtocolInfo.php names the Stage 3 target');
	assert.equal(preview.at(-1), `tracer announces protocol ${constants.protocol}, version ${constants.version}, from packages/bedrock-protocol's ProtocolInfo.php, written to ${file}`);
	assert.ok(preview.at(-2).includes(` -v ${file}:/proto/protocol_info.json:ro `));
	assert.ok(!fs.existsSync(file), 'a dry run writes nothing');
});

test('the announced file is written to the cache once the inputs are fetched, before any docker call', async () => {
	const dir = fx.tempDir('bds-record-protocol');
	const constants = pkg.readProtocolInfo();
	const file = path.join(dir, 'c', 'proto', '1.26.70.26', 'protocol_info.json');
	const lines = [];
	let fetchedFirst;
	const fetchAll = async () => { fetchedFirst = !fs.existsSync(file); };
	const argv = ['--build', '1.26.70.26', '--channel', 'preview', '--cache', path.join(dir, 'c'), '--docker', path.join(dir, 'no-docker-here')];
	await assert.rejects(record.main(argv, (s) => lines.push(s), { seconds: 1, fetchAll }));
	assert.equal(fetchedFirst, true);
	const info = JSON.parse(fs.readFileSync(file, 'utf8'));
	const data = JSON.parse(fs.readFileSync(record.PROTOCOL_INFO, 'utf8'));
	assert.equal(info.version.protocol_version, constants.protocol);
	assert.equal(`${info.version.major}.${info.version.minor}.${info.version.patch}`, constants.version);
	assert.deepEqual(info.packets, data.packets);
	assert.ok(lines.includes(`tracer announces protocol ${constants.protocol}, version ${constants.version}, from packages/bedrock-protocol's ProtocolInfo.php, written to ${file}`));
});

test('the tracer logs in with the announced protocol and game version', () => {
	const tracer = require('../tracer');
	const { info } = record.tracerProtocol(build('1.26.70.26', 'preview'), '/cache/bds', DATA, TARGET);
	const p = tracer.loginPacket(info.packets, info, tracer.makeKeys(), 19132);
	assert.equal(p.readUInt32BE(1), 2259);
	const request = p.subarray(tracer.readVarint(p, 5)[1]);
	const data = request.subarray(8 + request.readUInt32LE(0)).toString();
	assert.equal(JSON.parse(Buffer.from(data.split('.')[1], 'base64url')).GameVersion, '1.26.70');
});
