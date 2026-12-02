'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const t = require('../tracer');

// A made-up protocol, so nothing here depends on a real version's numbers.
const INFO = { version: { major: 9, minor: 8, patch: 7, protocol_version: 4321 }, packets: { LoginPacket: 1, StartGamePacket: 11 } };
const KEY = crypto.createHash('sha256').update('synthetic').digest();
const part = (jwt, i) => JSON.parse(Buffer.from(jwt.split('.')[i], 'base64url'));
const verifies = (jwt) => crypto.verify('sha384', Buffer.from(jwt.slice(0, jwt.lastIndexOf('.'))), { dsaEncoding: 'ieee-p1363',
	key: crypto.createPublicKey({ key: Buffer.from(part(jwt, 0).x5u, 'base64'), format: 'der', type: 'spki' }) }, Buffer.from(jwt.split('.')[2], 'base64url'));

test('varints round-trip and a truncated or overlong one fails', () => {
	for (const n of [0, 1, 127, 128, 300, 2 ** 31, 2 ** 32 - 1]) assert.deepEqual(t.readVarint(t.varint(n), 0), [n, t.varint(n).length]);
	assert.throws(() => t.readVarint(Buffer.from([0x80]), 0), /past the end/);
	assert.throws(() => t.readVarint(Buffer.alloc(6, 0xff), 0), /longer than 5/);
});

test('a batch survives compression and encryption in order, and a flipped byte fails its checksum', () => {
	const [client, server] = [0, 1].map(() => ({ compressed: true, cipher: new t.Cipher(KEY) }));
	const packets = [Buffer.concat([t.varint(11), Buffer.from('start')]), Buffer.concat([t.varint(0x1a2), Buffer.from('x')])];
	for (let i = 0; i < 2; i++) assert.deepEqual(t.decodeBatch(t.encodeBatch(packets, client), server), [{ id: 11, packet: packets[0] }, { id: 0x1a2, packet: packets[1] }]);
	const bad = t.encodeBatch(packets, client);
	bad[3] ^= 1;
	assert.throws(() => t.decodeBatch(bad, server), /checksum/);
	assert.throws(() => t.decodeBatch(Buffer.from([0x01, 0]), { compressed: true }), /neither zlib nor none/);
	assert.throws(() => t.decodeBatch(Buffer.from([5, 1]), {}), /past the end of its batch/);
	assert.deepEqual(t.encodeBatch([Buffer.from([0xfe])], {}), Buffer.from([1, 0xfe]));
});

test('the session key is the shared secret salted, and a handshake signed by another key fails', () => {
	const [client, server] = [t.makeKeys(), t.makeKeys()];
	const salt = crypto.randomBytes(16);
	const token = t.jwt({ salt: salt.toString('base64') }, server);
	const secret = crypto.diffieHellman({ privateKey: server.privateKey, publicKey: client.publicKey });
	assert.deepEqual(t.sessionKey(token, client.privateKey), crypto.createHash('sha256').update(salt).update(secret).digest());
	const forged = token.split('.').slice(0, 2).concat(t.jwt({}, t.makeKeys()).split('.')[2]).join('.');
	assert.throws(() => t.sessionKey(forged, client.privateKey), /does not verify/);
});

test('the login carries the protocol from protocol_info and a token and client data signed by the key they name', () => {
	const keys = t.makeKeys();
	const p = t.loginPacket(INFO.packets, INFO, keys, 19132);
	assert.deepEqual([p[0], p.readUInt32BE(1)], [1, 4321]);
	const [length, at] = t.readVarint(p, 5);
	assert.equal(at + length, p.length);
	const request = p.subarray(at);
	const authLength = request.readUInt32LE(0);
	const auth = JSON.parse(request.subarray(4, 4 + authLength));
	const data = request.subarray(8 + authLength).toString();
	assert.equal(request.readUInt32LE(4 + authLength), data.length);
	assert.equal(auth.AuthenticationType, 2);
	assert.ok(verifies(auth.Token) && verifies(data));
	assert.deepEqual([part(auth.Token, 1).cpk, part(auth.Token, 1).aud], [keys.der, 'api://auth-minecraft-services/multiplayer']);
	assert.equal(part(data, 1).GameVersion, '9.8.7');
	assert.equal(part(data, 1).DeviceOS, 15);
});

// A server stood in for over a fake transport answers each step of the join, then sends
// the WANTED packets, encrypted only where the transport says Bedrock's cipher runs.
for (const bedrockCipher of [false, true]) {
	test(`with bedrockCipher ${bedrockCipher} the handshake reply is ${bedrockCipher ? 'encrypted' : 'plain'} and the session is recorded`, async () => {
		const ids = Object.fromEntries([['LoginPacket', 1], ['ServerToClientHandshakePacket', 3], ['ClientToServerHandshakePacket', 4], ['NetworkSettingsPacket', 143], ['RequestNetworkSettingsPacket', 193], ...t.WANTED.map((n, i) => [n, 300 + i])]);
		const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tracer-'));
		fs.writeFileSync(path.join(out, 'info.json'), JSON.stringify({ version: INFO.version, packets: ids }));
		const server = t.makeKeys();
		const state = { compressed: true, cipher: null };
		const [sent, replies] = [[], []];
		let deliver = null;
		const reply = (packets, s) => setImmediate(() => deliver(t.encodeBatch(packets, s)));
		const send = (batch) => {
			sent.push(batch);
			if (sent.length === 1) return reply([t.varint(143)], {});
			if (sent.length > 2) {
				replies.push(...t.decodeBatch(batch, state).map((r) => r.id));
				return reply(t.WANTED.map((n) => t.varint(ids[n])), state);
			}
			const p = t.decodeBatch(batch, state)[0].packet;
			const [length, at] = t.readVarint(p, 5);
			const request = p.subarray(at, at + length);
			const cpk = part(JSON.parse(request.subarray(4, 4 + request.readUInt32LE(0))).Token, 1).cpk;
			const salt = crypto.randomBytes(16);
			const secret = crypto.diffieHellman({ privateKey: server.privateKey, publicKey: crypto.createPublicKey({ key: Buffer.from(cpk, 'base64'), format: 'der', type: 'spki' }) });
			if (bedrockCipher) state.cipher = new t.Cipher(crypto.createHash('sha256').update(salt).update(secret).digest());
			const token = t.jwt({ salt: salt.toString('base64') }, server);
			reply([Buffer.concat([t.varint(3), t.varint(token.length), Buffer.from(token)])], { compressed: true });
		};
		const link = { bedrockCipher, send, close() {}, open: async (onMessage) => { deliver = onMessage; } };
		const code = await t.trace({ protocol_info: path.join(out, 'info.json'), out, port: 19132, deadline: 10 }, () => {}, link);
		const capture = fs.readFileSync(path.join(out, 'capture.bin'));
		const recorded = [];
		for (let i = 0; i < capture.length; i += 6 + capture.readUInt32BE(i + 2)) recorded.push(capture.readUInt16BE(i));
		assert.deepEqual([code, replies, recorded], [0, [4], [143, 3, ...t.WANTED.map((n) => ids[n])]]);
	});
}

const str = (v) => Buffer.concat([t.varint(Buffer.byteLength(v)), Buffer.from(v)]);
const int64 = (n) => {
	const b = Buffer.alloc(8);
	b.writeBigInt64LE(n);
	return b;
};
// The UUID of a CommandRequestPacket of ID 77, after its command and origin type.
const requestUuid = (p) => {
	let at = 1;
	for (let i = 0; i < 2; i++) {
		const [length, start] = t.readVarint(p, at);
		at = start + length;
	}
	return p.subarray(at, at + 16);
};
// A CommandOutputPacket of ID 79 as packages/bedrock-protocol's CommandOutputPacket writes
// it, with no messages and no data.
const commandOutput = (uuid, count) => {
	const n = Buffer.alloc(4);
	n.writeUInt32LE(count);
	return Buffer.concat([t.varint(79), str('player'), uuid, str(''), int64(-3n), str('alloutput'), n, Buffer.from([0, 0])]);
};

// A server stood in for with --blocks: StartGamePacket of unique ID -3 and runtime ID 7,
// then chunk -2, 2, whose sub-chunk request is answered with `entries` entries. With
// `late`, VoxelShapesPacket comes only once the client has been quiet for longer than
// QUIET, here 50 ms. The pack's RIFTAL_DONE answers the start command, CommandRequestPacket
// 77. `answer` replaces the reply to a packet ID with [ID, bytes] pairs, and each `later`
// entry [request ID, ms, ID, bytes] sends one more packet ms after that request. Each
// `output` entry [count, own] answers the start command with a CommandOutputPacket of that
// success count, naming the command's UUID if `own`, another if not. `timeline` holds the
// IDs the client sent and, as `<ID`, each `later` packet once sent.
async function blocksSession(entries, deadline, late = false, { answer = {}, later = [], output = [] } = {}) {
	const ids = Object.fromEntries([['LoginPacket', 1], ['PlayStatusPacket', 2], ['ServerToClientHandshakePacket', 3], ['ClientToServerHandshakePacket', 4], ['TextPacket', 9], ['LevelChunkPacket', 58], ['RequestChunkRadiusPacket', 69], ['SetLocalPlayerAsInitializedPacket', 113], ['CommandRequestPacket', 77], ['CommandOutputPacket', 79], ['NetworkSettingsPacket', 143], ['SubChunkPacket', 174], ['SubChunkRequestPacket', 175], ['RequestNetworkSettingsPacket', 193], ...t.WANTED.map((n, i) => [n, n === 'StartGamePacket' ? 11 : 300 + i])]);
	const out = fs.mkdtempSync(path.join(os.tmpdir(), 'tracer-'));
	fs.writeFileSync(path.join(out, 'info.json'), JSON.stringify({ version: INFO.version, packets: ids }));
	const token = t.jwt({ salt: 'AAAA' }, t.makeKeys());
	const pk = (id, bytes) => Buffer.concat([t.varint(id), Buffer.from(bytes)]);
	const voxels = pk(ids.VoxelShapesPacket, []);
	const answers = {
		1: [pk(3, Buffer.concat([t.varint(token.length), Buffer.from(token)]))],
		4: [pk(11, [5, 7]), ...t.WANTED.slice(1).map((n) => pk(ids[n], [])).filter((p) => !(late && p.equals(voxels)))],
		69: [pk(58, [3, 4]), pk(2, [0, 0, 0, 3])],
		175: [pk(174, [0, 0, ...Array(12).fill(0), entries])],
		77: [pk(9, 'RIFTAL_DONE')],
	};
	for (const [id, packets] of Object.entries(answer)) answers[id] = packets.map(([i, bytes]) => pk(i, bytes));
	const [sent, lines, state, timeline] = [[], [], { compressed: true }, []];
	let deliver = null;
	const send = (batch) => {
		const [p] = sent.length ? t.decodeBatch(batch, state) : [{ id: 193 }];
		sent.push(p);
		timeline.push(p.id);
		setImmediate(() => deliver(sent.length === 1 ? t.encodeBatch([t.varint(143)], {}) : t.encodeBatch(answers[p.id] || [], state)));
		if (late && p.id === 175) setTimeout(() => deliver(t.encodeBatch([voxels], state)), 200);
		for (const [after, ms, id, bytes] of later) {
			if (p.id === after) setTimeout(() => { timeline.push(`<${id}`); deliver(t.encodeBatch([pk(id, bytes)], state)); }, ms);
		}
		if (p.id === 77 && output.length) setImmediate(() => deliver(t.encodeBatch(output.map(([count, own]) => commandOutput(own ? requestUuid(p.packet) : Buffer.alloc(16, 0xaa), count)), state)));
	};
	const code = await t.trace({ protocol_info: path.join(out, 'info.json'), out, port: 19132, deadline, blocks: true, quiet: 50 }, (s) => lines.push(s), { send, close() {}, open: async (m) => { deliver = m; } });
	return { code, sent, lines, ids, pk, timeline };
}

test('with --blocks it asks for each chunk\'s sub-chunks, says it is initialised once all are answered, and ends on the pack\'s chat line', async () => {
	const { code, sent, lines, ids, pk } = await blocksSession(24, 10);
	assert.deepEqual([code, sent.map((p) => p.id)], [0, [193, 1, 4, 69, 175, 113, 77]]);
	assert.deepEqual(sent[3].packet, pk(69, [12, 6]));
	assert.deepEqual(sent[4].packet, t.subChunkRequest(ids, Buffer.from([3, 4])));
	assert.deepEqual([...sent[4].packet.subarray(2, 7)], [0, 24, 0, 0xfc, 0]);
	assert.deepEqual([...sent[4].packet.subarray(-15, -12)], [0, 19, 0]);
	assert.deepEqual([...sent[4].packet.subarray(-12)], [254, 255, 255, 255, 0, 0, 0, 0, 2, 0, 0, 0]);
	assert.deepEqual(sent[5].packet, pk(113, [7]));
	assert.ok(lines.includes('174\tSubChunkPacket\t1 packets'));
	assert.equal(t.subChunkCount(Buffer.from([1, 0x81, 0x01, ...Array(12).fill(0), 0x96, 0x01])), 150);
});

test('with --blocks a sub-chunk left unanswered keeps the pack from starting, and the session fails at its deadline', async () => {
	const { code, sent, lines } = await blocksSession(23, 1);
	assert.deepEqual([code, sent.map((p) => p.id)], [1, [193, 1, 4, 69, 175]]);
	assert.match(lines.at(-1), /^tracer: missing blocks-pack's RIFTAL_ chat line; 1 sub-chunks unanswered; SetLocalPlayerAsInitialized never sent$/);
});

test('with --blocks a WANTED packet that comes after the sub-chunks still lets it say it is initialised', async () => {
	const { code, sent } = await blocksSession(24, 3, true);
	assert.deepEqual([code, sent.map((p) => p.id)], [0, [193, 1, 4, 69, 175, 113, 77]]);
});

test('with --blocks it says it is initialised only once PlayStatus PLAYER_SPAWN has come', async () => {
	const { code, timeline } = await blocksSession(24, 5, false, { answer: { 69: [[58, [3, 4]]] }, later: [[175, 200, 2, [0, 0, 0, 3]]] });
	assert.deepEqual([code, timeline], [0, [193, 1, 4, 69, 175, '<2', 113, 77]]);
});

test('with --blocks a chat line without RIFTAL_ does not end the session, and it fails at its deadline', async () => {
	const { code, sent, lines } = await blocksSession(24, 1, false, { answer: { 77: [[9, 'fixture chat']] } });
	assert.deepEqual([code, sent.map((p) => p.id)], [1, [193, 1, 4, 69, 175, 113, 77]]);
	assert.match(lines.at(-1), /^tracer: missing blocks-pack's RIFTAL_ chat line; no CommandOutputPacket answered the start command$/);
});

// The chat line comes 3 s after SetLocalPlayerAsInitialized, so more than 2 s after the
// WANTED packets, and another chat line comes before it.
test('with --blocks the session outlasts the WANTED packets by more than 2 s and ends on the pack\'s chat line', async () => {
	const { code, timeline, lines } = await blocksSession(24, 10, false, { answer: { 77: [[9, 'fixture chat']] }, later: [[77, 3000, 9, 'RIFTAL_DONE']] });
	assert.deepEqual([code, timeline], [0, [193, 1, 4, 69, 175, 113, 77, '<9']]);
	assert.ok(lines.includes('9\tTextPacket\t2 packets'));
});

test('with --blocks the pack\'s line naming RIFTAL_ERROR, or any kind but RIFTAL_DONE, fails the session', async () => {
	for (const kind of ['RIFTAL_ERROR', 'RIFTAL_SAVED']) {
		const { code, lines } = await blocksSession(24, 10, false, { answer: { 77: [[9, kind]] } });
		assert.deepEqual([code, lines.at(-1)], [1, `tracer: blocks-pack ended on ${kind}; no CommandOutputPacket answered the start command`]);
	}
});

test('with --blocks a second RIFTAL_ line in the capture fails the session, in its own packet or in the same one', async () => {
	const after = await blocksSession(24, 10, false, { later: [[77, 500, 9, 'RIFTAL_DONE']] });
	assert.deepEqual([after.code, after.lines.at(-1)], [1, 'tracer: 2 RIFTAL_ chat lines from blocks-pack, not one; no CommandOutputPacket answered the start command']);
	const one = await blocksSession(24, 10, false, { answer: { 77: [[9, 'RIFTAL_DONE RIFTAL_ERROR']] } });
	assert.deepEqual([one.code, one.lines.at(-1)], [1, 'tracer: 2 RIFTAL_ chat lines from blocks-pack, not one; no CommandOutputPacket answered the start command']);
});

test('with --blocks a RIFTAL_DONE fails the session while a sub-chunk is unanswered and SetLocalPlayerAsInitialized was never sent', async () => {
	const { code, sent, lines } = await blocksSession(23, 10, false, { answer: { 175: [[174, [0, 0, ...Array(12).fill(0), 23]], [9, 'RIFTAL_DONE']] } });
	assert.deepEqual([code, sent.map((p) => p.id)], [1, [193, 1, 4, 69, 175]]);
	assert.equal(lines.at(-1), 'tracer: blocks-pack sent a RIFTAL_ chat line before the tracer ran its start command; 1 sub-chunks unanswered; SetLocalPlayerAsInitialized never sent');
});

test('with --blocks the start command runs /riftal:start as the player of StartGamePacket\'s unique ID, as the package lays it out', async () => {
	const { code, sent } = await blocksSession(24, 10);
	assert.equal(code, 0);
	const uuid = requestUuid(sent[6].packet);
	assert.deepEqual(sent[6].packet, Buffer.concat([t.varint(77), str('/riftal:start'), str('player'), uuid, str(''), int64(-3n), Buffer.from([0]), str('latest')]));
	assert.deepEqual(t.startCommand({ CommandRequestPacket: 77 }, uuid, -3n), sent[6].packet);
	assert.equal(t.START, 'riftal:start');
	const big = Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]);
	assert.deepEqual(t.readVarlong(big, 0), [2n ** 49n - 1n, 7]);
	assert.throws(() => t.readVarlong(Buffer.alloc(11, 0xff), 0), /longer than 10/);
});

// The order BDS 1.26.60.6 ran in, run 46539909743: every sub-chunk answered and the pack's
// RIFTAL_DONE with them, before the tracer had said it is initialised.
test('with --blocks a RIFTAL_DONE before the start command fails the session with its own reason, though every sub-chunk was answered and SetLocalPlayerAsInitialized was sent', async () => {
	const { code, timeline, lines } = await blocksSession(24, 10, false, { answer: { 175: [[174, [0, 0, ...Array(12).fill(0), 24]], [9, 'RIFTAL_DONE']], 77: [] } });
	assert.deepEqual([code, timeline], [1, [193, 1, 4, 69, 175, 113, 77]]);
	assert.equal(lines.at(-1), 'tracer: blocks-pack sent a RIFTAL_ chat line before the tracer ran its start command; no CommandOutputPacket answered the start command');
});

test('with --blocks the start command follows the last sub-chunk answer and SetLocalPlayerAsInitialized', async () => {
	const half = [0, 0, ...Array(12).fill(0), 12];
	const { code, timeline } = await blocksSession(24, 10, false, { answer: { 175: [[174, half]] }, later: [[175, 200, 174, half]] });
	assert.deepEqual([code, timeline], [0, [193, 1, 4, 69, 175, '<174', 113, 77]]);
});

test('with --blocks a failed session names BDS\'s answer to its start command, and an answer alone fails nothing', async () => {
	const refused = await blocksSession(24, 1, false, { answer: { 77: [] }, output: [[0, true], [1, false]] });
	assert.deepEqual([refused.code, refused.lines.at(-1)], [1, "tracer: missing blocks-pack's RIFTAL_ chat line; BDS answered the start command with success count 0"]);
	const ran = await blocksSession(24, 10, false, { output: [[1, true]] });
	assert.deepEqual([ran.code, ran.lines.filter((l) => l.startsWith('tracer:'))], [0, []]);
	assert.ok(ran.lines.includes('79\tCommandOutputPacket\t1 packets'));
	const cut = await blocksSession(24, 1, false, { answer: { 77: [[79, []]] } });
	assert.deepEqual([cut.code, cut.lines.at(-1)], [1, "tracer: missing blocks-pack's RIFTAL_ chat line; BDS answered the start command with success count unreadable"]);
	assert.equal(t.commandSuccess(commandOutput(Buffer.alloc(16, 1), 5).subarray(1), Buffer.alloc(16, 1)), 5);
	assert.equal(t.commandSuccess(commandOutput(Buffer.alloc(16, 1), 5).subarray(1), Buffer.alloc(16, 2)), undefined);
});

test('a capture record is the ID, the length, then the packet, and arguments need both paths', () => {
	const capture = t.encodeCapture([{ id: 0x1a2, packet: Buffer.from('ab') }, { id: 11, packet: Buffer.alloc(0) }]);
	assert.deepEqual(capture, Buffer.from([0x01, 0xa2, 0, 0, 0, 2, 0x61, 0x62, 0, 11, 0, 0, 0, 0]));
	assert.deepEqual(t.parseArgs(['--protocol-info', 'p.json', '--out', '/o']), { protocol_info: 'p.json', out: '/o', port: 19132, deadline: 90, transport: 'nethernet', blocks: false });
	assert.equal(t.parseArgs(['--protocol-info', 'p', '--out', '/o', '--blocks']).blocks, true);
	assert.equal(t.parseArgs(['--protocol-info', 'p', '--out', '/o', '--transport', 'raknet']).transport, 'raknet');
	assert.throws(() => t.parseArgs(['--protocol-info', 'p', '--out', '/o', '--transport', 'quic']), /nethernet or raknet/);
	assert.throws(() => t.parseArgs(['--out', '/o']), /required/);
	assert.throws(() => t.parseArgs(['--protocol-info', 'p', '--out', '/o', '--port', 'x']), /positive/);
	assert.throws(() => t.parseArgs(['--verbose']), /Unknown option/);
	assert.ok(t.WANTED.includes('ItemRegistryPacket') && t.WANTED.includes('CraftingDataPacket'));
});
