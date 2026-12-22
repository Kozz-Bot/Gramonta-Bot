const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { fork } = require('node:child_process');
const { randomBytes, createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocket } = require('ws');
const edge =
	process.env.KOZZ_TEST_EDGE_BUILD ||
	path.resolve(__dirname, '../../../../../API-Gateway/dist');
const { createGateway } = require(path.join(edge, 'server'));
const { edgeOptions } = require(path.join(edge, 'connect'));
const { createRoutines } = require('../../dist/Services/TenantAI/routines');

function sandbox(t) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
	const cwd = process.cwd();
	const env = { ...process.env };
	process.chdir(root);
	const children = [];
	t.after(async () => {
		await Promise.all(children.map(stop));
		process.chdir(cwd);
		for (const key of Object.keys(process.env))
			if (!(key in env)) delete process.env[key];
		Object.assign(process.env, env);
		fs.rmSync(root, { recursive: true, force: true });
	});
	process.env.KOZZ_CONNECT_DATA_DIR = path.join(root, 'connect');
	return (file, settings = {}) => {
		const child = fork(
			path.join(__dirname, file + (file.startsWith('../') ? '.js' : '.cjs')),
			[],
			{
				cwd: root,
				env: {
					KOZZ_CONNECT_DATA_DIR: process.env.KOZZ_CONNECT_DATA_DIR,
					...settings,
				},
				execArgv: [],
			}
		);
		children.push(child);
		return child;
	};
}
async function stop(child) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	const done = once(child, 'exit');
	child.kill('SIGKILL');
	await done;
}
const signal = () => ({ signal: AbortSignal.timeout(6000) });
test(
	'exclusive scheduler drains before transfer and does not replay on reversal',
	{ timeout: 20000 },
	async t => {
		const spawn = sandbox(t);
		const db = createRoutines('routines.sqlite', async () => {
			throw Error('unexpected');
		});
		const sql = new DatabaseSync('routines.sqlite');
		const prepare = key => {
			db.save(key, {
				prompt: 'synthetic',
				time: '08:00',
				day: null,
				zone: 'UTC',
				actions: [],
			});
			sql.prepare('UPDATE routines SET due=1 WHERE owner=?').run(key);
		};
		async function cycle(key) {
			prepare(key);
			const leader = spawn('scheduler');
			const messages = [];
			leader.on('message', value => messages.push(value));
			assert.equal((await once(leader, 'message', signal()))[0], 'active');
			for (let i = 0; i < 100 && messages.length < 2; i++) await delay(10);
			assert.deepEqual(messages, ['active', { key }]);
			const other = spawn('scheduler');
			assert.equal((await once(other, 'message', signal()))[0], 'busy');
			assert.equal(db.view(key).running, true);
			const ended = once(leader, 'exit', signal());
			leader.send('stop');
			assert.equal((await ended)[0], 0);
			assert.equal(db.view(key).history[0].status, 'sucesso');
		}
		for (const key of ['old', 'new', 'back']) await cycle(key);
		assert.equal(sql.prepare('SELECT count(*) AS n FROM runs').get().n, 3);
		sql.close();
		db.close();
	}
);

test(
	'split panel, owner executor and edge survive a bot restart and route rollback',
	{ timeout: 35000 },
	async t => {
		const spawn = sandbox(t);
		const origin = 'https://connect.example.invalid';
		process.env.WPP_MCP_ORIGIN = origin;
		const {
			createAccountStore,
		} = require('../../dist/Services/TenantActivation/accounts');
		const {
			createActivationStore,
		} = require('../../dist/Services/TenantActivation/store');
		const { createAutomationStore } = require('../../dist/Services/Automate/store');
		const accounts = createAccountStore(),
			store = createActivationStore(),
			keys = createAutomationStore();
		const pass = randomBytes(24).toString('hex');
		const owner = await accounts.create('admin@example.invalid', pass);
		const customer = await accounts.create('customer@example.invalid', pass);
		process.env.WPP_OWNER_ACCOUNT_ID = owner.id;
		const operator = { role: 'operator', id: owner.id };
		function grant(account, number) {
			const { id } = store.create(
				{ role: 'customer', id: account.id },
				number,
				true
			);
			store.approve(operator, id, number, Date.now() + 600000, true);
			return { accountId: account.id, activationId: id };
		}
		const legacy = grant(owner, '+12025550101');
		store.adoptZapo(operator, 'kozz-zapo', '+12025550101');
		const other = grant(customer, '+12025550102');
		const token = keys.rotate(other).token;
		const directory = path.join(
			process.env.KOZZ_CONNECT_DATA_DIR,
			'pairing',
			other.activationId
		);
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(
			path.join(directory, 'pairing-state.json'),
			'{"state":"paired"}'
		);
		const auth = new DatabaseSync(path.join(directory, 'zapo-auth.sqlite'));
		auth.exec(
			"CREATE TABLE auth_credentials (session_id,me_jid); INSERT INTO auth_credentials VALUES ('default','12025550102@s.whatsapp.net')"
		);
		auth.close();
		// Only the external WhatsApp transport is synthetic.
		const bridge = require('../../dist/Services/Automate/bridge');
		t.mock.method(bridge, 'createAutomationBridge', require('./transport.cjs'));
		const {
			startStandalonePanel,
		} = require('../../dist/Services/OwnerPanel/server');

		const { remote } = require('../../dist/Services/OwnerPanel/execution');
		const servers = [];
		async function listen(server) {
			servers.push(server);
			if (!server.listening) await once(server, 'listening', signal());
			return server.address().port;
		}
		const sockets = [];
		t.after(() => {
			sockets.forEach(ws => ws.terminate());
			servers.forEach(server => {
				server.closeAllConnections();
				server.close();
			});
			accounts.close();
			store.close();
			keys.close();
		});
		const preview = await listen(startStandalonePanel(0));
		assert.equal(
			(await fetch('http://127.0.0.1:' + preview + '/conta/')).status,
			200
		);
		assert.equal(
			(
				await fetch('http://127.0.0.1:' + preview + '/conta/api/register', {
					method: 'POST',
				})
			).status,
			503
		);
		const current = await listen(startStandalonePanel(0, false));
		const start = async () => {
			const child = spawn('bot', {
				KOZZ_BOT_PANEL: 'bridge',
				WPP_PANEL_PORT: '0',
				KOZZ_SCHEDULER: 'off',
				WPP_OWNER_ACCOUNT_ID: owner.id,
				WPP_MCP_ORIGIN: origin,
			});
			child.port = (await once(child, 'message', signal()))[0].port;
			assert.ok(child.port);
			return child;
		};
		const bot = await start();
		const previous = bot.port;
		const routes = [
			{
				source: '/wpp',
				target: 'http://127.0.0.1:' + previous,
				changeOrigin: false,
			},
		];
		for (const bad of [
			{ KOZZ_PANEL_PORT: '0' },
			{ KOZZ_API_ENABLED: 'yes' },
			{ KOZZ_PANEL_PORT: '4892', KOZZ_API_ENABLED: 'true' },
		])
			assert.throws(() => edgeOptions(routes, bad));
		assert.throws(() => edgeOptions([], {}));
		assert.throws(() => edgeOptions([...routes, ...routes], {}));
		assert.throws(() => edgeOptions([{ ...routes[0], changeOrigin: true }], {}));
		async function proxy(active) {
			const settings = edgeOptions(
				routes,
				active ? { KOZZ_PANEL_PORT: String(current) } : {}
			);
			return (
				'127.0.0.1:' +
				(await listen(createGateway(routes, settings).listen(0, '127.0.0.1')))
			);
		}
		let address = await proxy(true);
		async function request(
			url,
			body,
			cookie = '',
			bearer = '',
			status = 200,
			extra = {}
		) {
			const result = await new Promise((resolve, reject) => {
				const call = require('node:http').request(
					'http://' + address + url,
					{
						method: body ? 'POST' : 'GET',
						redirect: 'manual',
						headers: {
							host: new URL(origin).host,
							origin,
							cookie,
							'content-type': 'application/json',
							accept: 'application/json, text/event-stream',
							...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
							...extra,
						},
						signal: AbortSignal.timeout(4000),
					},
					reply => {
						const chunks = [];
						reply.on('data', part => chunks.push(part));
						reply.once('error', reject);
						reply.once('end', () =>
							resolve(
								new Response(Buffer.concat(chunks), {
									status: reply.statusCode,
									headers: reply.headers,
								})
							)
						);
					}
				);
				call.once('error', reject);
				call.end(body ? JSON.stringify(body) : undefined);
			});
			assert.equal(result.status, status, url.split('?')[0]);
			return result;
		}
		const json = async (...args) => (await request(...args)).json();
		const login = async person =>
			(
				await request('/wpp/conta/api/login', {
					email: person.email,
					password: pass,
				})
			).headers
				.get('set-cookie')
				.split(';')[0];
		const admin = await login(owner);
		const client = await login(customer);
		const records = '/wpp/api/tenant-activations/records';
		const status = '/wpp/automate/v1/status';
		const traffic = async () => {
			const [session, management, rest, logged] = await Promise.all([
				json('/wpp/conta/api/session', null, admin),
				json(records, null, admin),
				json(status, null, '', token),
				login(customer),
			]);
			assert.equal(session.role, 'owner');
			assert.ok(JSON.stringify(management).includes(other.activationId));
			assert.equal(rest.data.ready, true);
			assert.ok(logged);
		};
		async function open() {
			const socket = new WebSocket('ws://' + address + '/wpp/automate/v1/events', {
				headers: { authorization: 'Bearer ' + token },
			});
			sockets.push(socket);
			const [frame] = await once(socket, 'message', signal());
			assert.equal(JSON.parse(frame).data.instanceId, other.activationId);
			return socket;
		}
		const command = {
			namespace: 'default',
			boundaryId: 'local',
			boundaryName: 'kozz-zapo',
			module: 'ping',
			method: 'fallback',
			message: {
				namespace: 'default',
				boundaryName: 'kozz-zapo',
				boundaryId: 'local',
				from: 'kozz-automate',
				fromHostAccount: false,
				contact: { isHostAccount: false },
				chatId: 'test@g.us',
				to: 'test@g.us',
				taggedContacts: [],
			},
		};
		const received = once(bot, 'message', signal());
		const result = await remote.run(legacy, command, false);
		assert.equal(result.outcome.success, false);
		assert.deepEqual((await received)[0], {
			from: 'kozz-automate',
			chat: 'test@g.us',
			namespace: 'default',
		});
		await assert.rejects(remote.run(other, command, false));
		await assert.rejects(
			remote.run(
				legacy,
				{ ...command, message: { ...command.message, fromHostAccount: true } },
				false
			)
		);
		await request(records, null, client, '', 401);
		await request('/wpp/api/state', null, client, '', 401);
		await request('/wpp/api/tool', {}, admin, '', 403);
		await request('/wpp/api/state', null, admin);
		const page = await (await request('/wpp/conta/')).text();
		const asset = page.match(/\/wpp\/painel-assets\/assets\/[^"']+\.js/)[0];
		await request(asset);
		const stream = await open();
		const routineURL =
			'/wpp/conta/api/activations/' + other.activationId + '/assistant/routine';
		await request(routineURL, { op: 'run' }, client, '', 503);
		// Exercise the actual scheduler entrypoint with a private, unconfigured supervisor.
		const scheduler = spawn('../../dist/connect-scheduler', {
			KOZZ_SCHEDULER: 'standalone',
			PM2_HOME: path.resolve('no-supervisor'),
		});
		for (
			let n = 0;
			n < 150 &&
			!fs.existsSync(path.join(process.env.KOZZ_CONNECT_DATA_DIR, 'scheduler.sock'));
			n++
		)
			await delay(20);
		await request(
			routineURL,
			{
				op: 'save',
				prompt: 'synthetic',
				zone: 'UTC',
				time: '09:00',
				day: null,
				actions: [],
			},
			client
		);
		await request(
			routineURL,
			{
				op: 'save',
				prompt: 'synthetic',
				zone: 'UTC',
				time: '09:00',
				day: null,
				actions: [],
			},
			admin,
			'',
			404
		);
		const exit = once(scheduler, 'exit', signal());
		scheduler.kill('SIGTERM');
		assert.equal((await exit)[0], 0);

		await traffic();
		const { csrf } = await json('/wpp/api/auth', null, admin);
		await request('/wpp/api/tool', {}, admin, '', 400, { 'x-csrf-token': csrf });
		const pending = traffic();
		await stop(bot);
		await request(
			records,
			{ email: customer.email, number: '+12025550103', aiEnabled: false },
			admin,
			'',
			201,
			{ 'x-csrf-token': csrf }
		);
		await pending;
		await request('/wpp/api/state', null, admin, '', 503);
		await traffic();
		const [replacement] = await Promise.all([start(), traffic()]);
		await traffic();
		assert.equal(stream.readyState, WebSocket.OPEN);
		await request('/wpp/api/state', null, admin);
		await oauth(json, request, origin, client, other.activationId);
		routes[0].target = 'http://127.0.0.1:' + replacement.port;
		address = await proxy(false);
		await traffic();
		await request(asset);
		await open();
		await oauth(json, request, origin, client, other.activationId);
		assert.equal(replacement.exitCode, null);
		assert.equal(replacement.signalCode, null);
	}
);

async function oauth(json, request, origin, cookie, activationId) {
	for (const prefix of ['', '/connect']) {
		const resource = await json(
			'/.well-known/oauth-protected-resource/wpp' + prefix + '/mcp'
		);
		assert.equal(resource.resource, origin + '/wpp' + prefix + '/mcp');
		const metadata = await json(
			'/.well-known/oauth-authorization-server/wpp' + prefix + '/oauth'
		);
		assert.equal(metadata.issuer, origin + '/wpp' + prefix + '/oauth');
		await request(
			'/wpp' + prefix + '/mcp',
			{ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
			'',
			'',
			401
		);
	}
	const base = '/wpp/connect';
	const redirect_uri = 'https://agent.example.invalid/callback';
	const { client_id } = await json(
		base + '/oauth/register',
		{ redirect_uris: [redirect_uri] },
		'',
		'',
		201
	);
	const code_verifier = randomBytes(48).toString('base64url');
	const code_challenge = createHash('sha256')
		.update(code_verifier)
		.digest('base64url');
	const resource = origin + base + '/mcp';
	const query = new URLSearchParams({
		client_id,
		redirect_uri,
		code_challenge,
		resource,
		response_type: 'code',
		code_challenge_method: 'S256',
		scope: 'whatsapp.read',
		state: 'synthetic',
	});
	const redirect = await request(
		base + '/oauth/authorize?' + query,
		null,
		'',
		'',
		303
	);
	const ticket = new URL(redirect.headers.get('location')).searchParams.get(
		'pedido'
	);
	const consent = await json(
		'/wpp/conta/api/assistant/authorize/' + ticket,
		{ activationId, accept: true, writes: false },
		cookie
	);
	const code = new URL(consent.redirect).searchParams.get('code');
	const { access_token } = await json(base + '/oauth/token', {
		code,
		code_verifier,
		client_id,
		redirect_uri,
		resource,
		grant_type: 'authorization_code',
	});
	const init = await json(
		base + '/mcp',
		{
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: { protocolVersion: '2025-11-25' },
		},
		'',
		access_token
	);
	assert.equal(init.result.serverInfo.name, 'kozz-connect-whatsapp');
}
