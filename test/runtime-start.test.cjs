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
const expected = ['8ball', 'ban', 'copypasta', 'faladores', 'group-membership', 'help', 'mute', 'ping', 'reaction-payload-listener', 's', 'save'];

function sandbox(t) {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gramonta-runtime-'));
	t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
	const app = path.join(directory, 'revision');
	fs.mkdirSync(app);
	fs.symlinkSync(path.join(project, 'dist'), path.join(app, 'dist'), 'dir');
	return { directory, app };
}

const verifyRuntime = async (t, restored) => {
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
	const state = path.join(directory, 'state');
	const copypastaFile = path.join(state, 'legacy-db/src/Handlers/Copypasta/Copypastas.json');
	if (restored) {
		const { defaults } = require('../dist/Services/AutoTramonta/engine');
		const { createAutoStore } = require('../dist/Services/AutoTramonta/store');
		const { createGroupSettingsStore } = require('../dist/Services/PeriodicStatus/groups');
		createAutoStore(path.join(state, 'autotramonta')).save({
			...defaults(), ownerIds: ['15550002409@s.whatsapp.net'],
		});
		createGroupSettingsStore(path.join(state, 'periodic-status')).save({ enabled: false, groups: [] });
		fs.mkdirSync(path.dirname(copypastaFile), { recursive: true });
		fs.writeFileSync(copypastaFile, JSON.stringify({ copypastas: [
			{ id: 'teste', index: 0, text: 'Primeira linha\nSegunda linha', dateDeleted: null },
			{ id: '{{apagada}}', index: 1, text: 'Texto apagado', dateDeleted: 1 },
			{ id: 'outra', index: 2, text: 'Outro texto', dateDeleted: null },
		] }));
	}
	const aiGrant = restored ? `KOZZ_TENANT_AI_ENABLED=true\nKOZZ_TENANT_PAID_THROUGH=${Date.now() + 60_000}\n` : '';
	fs.writeFileSync(envFile, `KOZZ_GATEWAY_URL=${endpoint}\nKOZZ_TOKEN=${token}\nKOZZ_MODULE_STATE_DIR=${state}\n${aiGrant}`, { mode: 0o600 });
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
	assert.equal(registered.has('ai'), restored);
	assert.equal(registered.has('autotramonta'), restored);
	assert.equal(registered.has('autostatus'), restored);
	assert.equal(registered.has('periodic-status'), false);
	assert.equal(registered.has('coins'), false);
	assert.equal(registered.has('cnpj'), false);
	assert.match(stdout, /Gramonta registrado/);
	const copypastaSocket = registered.get('copypasta');
	const fetchCopypasta = async (method, command = `!copypasta ${method}`) => {
		const chatId = 'test@g.us';
		const message = { id: `copypasta-${method}`, body: command, from: 'test-user', to: chatId, chatId,
			contact: { id: 'test-user' }, timestamp: Date.now(), fromHostAccount: false,
			boundaryName: 'kozz-zapo', boundaryId: 'test', namespace: 'default' };
		const received = once(copypastaSocket, 'reply_with_text', { signal: AbortSignal.timeout(5000) });
		copypastaSocket.emit('command', { module: 'copypasta', method, query: '', namedArgs: {},
			message, boundaryId: 'test', boundaryName: 'kozz-zapo', namespace: 'default' });
		const [reply] = await received;
		assert.equal(reply.quoteId, message.id);
		assert.equal(reply.chatId, chatId);
		return reply.body;
	};
	const copypastaList = await fetchCopypasta('default', '!copypasta');
	assert.equal(await fetchCopypasta('list'), copypastaList);
	if (restored) {
		assert.equal(copypastaList.trim(), '0 - teste\n2 - outra');
		for (const key of ['teste', '0']) {
			assert.equal((await fetchCopypasta(key)).trimEnd(), 'teste\n\nPrimeira linha\nSegunda linha');
		}
		assert.match(await fetchCopypasta('1'), /Essa copypasta não existe/);
	} else {
		assert.match(copypastaList, /Não há copypastas salvas/);
		assert.equal(fs.existsSync(copypastaFile), false);
	}
	assert.match(await fetchCopypasta('help'), /!copypasta list/);
	if (restored) {
		for (const name of ['autostatus', 'autotramonta']) {
			const socket = registered.get(name);
			const owner = '15550002409@s.whatsapp.net';
			const body = `!${name} help`;
			const message = { id: name, body, from: owner, to: owner, chatId: owner,
				contact: { id: owner }, timestamp: Date.now(), fromHostAccount: true,
				boundaryName: 'kozz-zapo', boundaryId: 'test', namespace: 'default' };
			const reply = once(socket, 'reply_with_text', { signal: AbortSignal.timeout(5000) });
			socket.emit('command', { module: name, method: 'help', query: '', namedArgs: {},
				message, boundaryId: 'test', boundaryName: 'kozz-zapo', namespace: 'default' });
			assert.match((await reply)[0].body, new RegExp(name, 'i'));
		}
	}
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
	const socket = registered.get('save');
	const sticker = Buffer.from('personalized-sticker');
	const group = 'test@g.us';
	const command = {
		module: 'save', method: 'fallback', query: 'tagged', namedArgs: {},
		boundaryId: 'test', boundaryName: 'kozz-zapo', namespace: 'default',
		message: {
			id: 'save-1', from: 'test-user', to: group, chatId: group,
			contact: { id: 'test-user' }, timestamp: Date.now(), boundaryId: 'test',
			boundaryName: 'kozz-zapo', namespace: 'default', body: '!save tagged',
			fromHostAccount: false,
			quotedMessage: { media: { transportType: 'b64', mimeType: 'image/webp', data: sticker.toString('base64') } },
		},
	};
	const save = async (fromHostAccount, query = 'tagged', media = command.message.quotedMessage.media) => {
		const response = once(socket, 'reply_with_text', { signal: AbortSignal.timeout(5000) });
		socket.emit('command', { ...command, query, message: { ...command.message, fromHostAccount, quotedMessage: { media } } });
		return (await response)[0].body;
	};
	const relativeMedia = 'media/saved/tagged.webp';
	const persistent = path.join(state, relativeMedia);
	assert.match(await save(false), /Apenas a conta conectada/);
	assert.equal(fs.existsSync(persistent), false);
	assert.match(await save(true), /Arquivo salvo/);
	assert.match(await save(true, 'periodic monday-noon', { transportType: 'b64', mimeType: 'image/png', data: sticker.toString('base64') }), /Arquivo salvo/);
	assert.deepEqual(fs.readFileSync(persistent), sticker);
	assert.equal(fs.existsSync(path.join(app, relativeMedia)), false);

	const next = path.join(directory, 'next-revision');
	fs.mkdirSync(path.join(next, 'media/saved'), { recursive: true });
	fs.writeFileSync(path.join(next, relativeMedia), 'bundled-sticker');
	fs.writeFileSync(path.join(next, 'media/saved/other.webp'), 'bundled-only');
	const readNext = spawnSync(process.execPath, [`--env-file=${envFile}`, '-e', `
		const fs = require('node:fs');
		const { savedMediaReadPath } = require(${JSON.stringify(path.join(project, 'dist/Utils/savedMedia'))});
		const { createMediaProvider } = require(${JSON.stringify(path.join(project, 'dist/Services/PeriodicStatus/mediaCatalog'))});
		const read = file => fs.readFileSync(savedMediaReadPath('media/saved/' + file), 'utf8');
		createMediaProvider('monday-noon.png', null)().then(({ media }) => {
			process.stdout.write(JSON.stringify([read('tagged.webp'), read('other.webp'), Buffer.from(media.data, 'base64').toString()]));
		});
	`], { cwd: next, env, encoding: 'utf8', timeout: 5000 });
	assert.equal(readNext.status, 0, readNext.stderr);
	assert.deepEqual(JSON.parse(readNext.stdout), [sticker.toString(), 'bundled-only', sticker.toString()]);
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
};

test('Runtime starts with only its external env and replies on the authenticated listener', { timeout: 25_000 }, t => verifyRuntime(t, false));

test('Runtime reads persisted automation JSON and registers AI only with its active grant', { timeout: 25_000 }, t => verifyRuntime(t, true));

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