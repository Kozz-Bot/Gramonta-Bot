const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Server } = require('socket.io');

const project = path.resolve(__dirname, '..');
const expected = ['8ball', 'ban', 'faladores', 'group-membership', 'help', 'mute', 'ping', 'reaction-payload-listener', 's'];

function sandbox(t) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gramonta-runtime-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const app = path.join(directory, 'revision');
	fs.mkdirSync(app);
	fs.symlinkSync(path.join(project, 'dist'), path.join(app, 'dist'), 'dir');
	return { directory, app };
}

test('Runtime starts with only its external env and replies on the authenticated listener', { timeout: 25_000 }, async t => {
	const { directory, app } = sandbox(t);
	const io = new Server();
	const token = randomBytes(32).toString('base64url');
	const registered = new Map();
	t.after(() => io.close());
	io.use((socket, next) => next(socket.handshake.auth?.token === token ? undefined : new Error('unauthorized')));
	io.on('connection', socket => {
		socket.on('introduction', data => {
			if (data.role !== 'handler' || registered.has(data.name)) {
				return socket.emit('introduction_ack', { success: false });
			}
			registered.set(data.name, socket);
			socket.emit('introduction_ack', { success: true, namespace: 'default', protocol: 'runtime-full-v1' });
		});
	});
	const { createServer } = require('node:http');
	const server = createServer();
	io.attach(server);
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	assert.equal(server.address().address, '127.0.0.1');
	const endpoint = `http://127.0.0.1:${server.address().port}`;
	const envFile = path.join(directory, 'module.env');
	fs.writeFileSync(envFile, `KOZZ_GATEWAY_URL=${endpoint}\nKOZZ_TOKEN=${token}\n`, { mode: 0o600 });
	const env = { HOME: directory, PATH: process.env.PATH, LANG: 'C.UTF-8', GATEWAY_URL: 'http://127.0.0.1:9' };
	const child = spawn(process.execPath, [`--env-file=${envFile}`, 'dist/index.js'], { cwd: app, env });
	t.after(() => child.kill());
	let stdout = '', stderr = '';
	child.stdout.on('data', chunk => { stdout += chunk; });
	child.stderr.on('data', chunk => { stderr += chunk; });
	assert.equal(fs.existsSync(path.join(app, '.env')), false);
	for (let attempt = 0; attempt < 100 && !stdout.includes('Gramonta registrado'); attempt++) {
		assert.equal(child.exitCode, null, stderr.replaceAll(token, '[redigido]'));
		await new Promise(resolve => setTimeout(resolve, 50));
	}
	for (const name of expected) assert.ok(registered.has(name), name);
	assert.ok(registered.size >= 45);
	assert.equal(registered.has('ai'), false);
	assert.match(stdout, /Gramonta registrado/);
	for (const name of ['8ball', 'ping']) {
		const socket = registered.get(name);
		const chatId = 'test@g.us';
		const message = {
			id: name, from: 'test-user', to: chatId, chatId,
			contact: { id: 'test-user' }, timestamp: Date.now(),
			boundaryId: 'test', boundaryName: 'kozz-zapo', namespace: 'default',
			body: `!${name}`, fromHostAccount: false,
		};
		const received = once(socket, 'reply_with_text', { signal: AbortSignal.timeout(5000) });
		socket.emit('command', {
			module: name, method: 'default', query: name === '8ball' ? 'Vou ter sorte?' : '',
			namedArgs: {}, message, boundaryId: 'test', boundaryName: 'kozz-zapo', namespace: 'default',
		});
		const [reply] = await received;
		assert.match(reply.body, name === 'ping' ? /Pong!/ : /🎱/);
		assert.equal(reply.quoteId, message.id);
		assert.equal(reply.chatId, chatId);
		assert.equal(reply.boundaryId, 'test');
	}
	assert.ok(!(stdout + stderr).includes(token), 'process logs must not contain the credential');

	const rejected = spawn(process.execPath, ['dist/index.js'], {
		cwd: app,
		env: { ...env, KOZZ_GATEWAY_URL: endpoint, KOZZ_TOKEN: randomBytes(32).toString('base64url') },
	});
	t.after(() => rejected.kill());
	let rejectedOutput = '';
	rejected.stdout.on('data', chunk => { rejectedOutput += chunk; });
	rejected.stderr.on('data', chunk => { rejectedOutput += chunk; });
	assert.deepEqual(await once(rejected, 'close', { signal: AbortSignal.timeout(5000) }), [1, null]);
	assert.match(rejectedOutput, /gateway do Runtime não confirmou/);
	assert.doesNotMatch(rejectedOutput, /Gramonta registrado/);
});

test('a token without the Runtime gateway URL fails before connecting', t => {
	const { directory, app } = sandbox(t);
	const child = spawnSync(process.execPath, ['dist/index.js'], {
		cwd: app,
		env: { HOME: directory, PATH: process.env.PATH, KOZZ_TOKEN: randomBytes(32).toString('base64url') },
		encoding: 'utf8', timeout: 5_000,
	});
	assert.equal(child.status, 1);
	assert.match(child.stderr, /Configure KOZZ_GATEWAY_URL/);
	assert.doesNotMatch(child.stdout, /Gramonta registrado/);
});

test('Runtime entitlement requires a current AI additional grant', () => {
	const { tenantAiAllowed } = require('../dist/Services/TenantActivation/entitlements');
	const runtime = { KOZZ_TOKEN: 'generated-by-runtime' };
	const now = Date.now();
	assert.equal(tenantAiAllowed(runtime, now), false);
	assert.equal(tenantAiAllowed({ ...runtime, KOZZ_TENANT_AI_ENABLED: 'true' }, now), false);
	assert.equal(tenantAiAllowed({ ...runtime, KOZZ_TENANT_AI_ENABLED: 'true', KOZZ_TENANT_PAID_THROUGH: String(now) }, now), false);
	assert.equal(tenantAiAllowed({ ...runtime, KOZZ_TENANT_AI_ENABLED: 'true', KOZZ_TENANT_PAID_THROUGH: String(now + 1000) }, now), true);
});