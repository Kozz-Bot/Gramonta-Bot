const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const originalCwd = process.cwd(),
	testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-panel-suite-'));
process.chdir(testRoot);
after(() => {
	process.chdir(originalCwd);
	fs.rmSync(testRoot, { recursive: true, force: true });
});
const { createHmac } = require("node:crypto");
const TEST_PHONE = '+12025550197';
process.env.WPP_OWNER_PHONE = TEST_PHONE;
const delegation = (now = Date.now()) => ({
	token: require('node:crypto').randomBytes(32).toString('hex'),
	expiresAt: now + 5 * 60_000,
});
const { createOwnerPanelApp } = require('../dist/Services/OwnerPanel/server');
const { configureOwnerAccount, writeOwnerBoundaryKey } = require('./fixtures/owner-account.cjs');
const {
	ownerOrigin,
	bindPanelOrigin,
	approvalQueue,
} = require('../dist/Services/OwnerAI/control');
const { periodicGroups } = require('../dist/Services/PeriodicStatus/groups');
const autoStore = require('../dist/Services/AutoTramonta/store');
const observability = require('../dist/API/AiObservability');
const { setPanelAiRunner } = require('../dist/Services/OwnerPanel/bridge');
const SELF = '11@lid';
const source = (overrides = {}) => ({
	message: {
		id: 'live-phone-id',
		chatId: SELF,
		to: SELF,
		from: SELF,
		fromHostAccount: true,
		boundaryName: 'kozz-zapo',
		boundaryId: 'boundary',
		timestamp: Date.now(),
		body: '!ai painel EXAMPLE',
		santizedBody: '!ai painel example',
		...overrides,
	},
	rawCommand: { query: 'painel EXAMPLE' },
	reply: () => {},
	ask: {
		boundary: async (_id, operation, args) => ({
			response:
				operation === 'owner_ai_create_account_session'
					? { authorized: true, ...delegation() }
					: {
							authorized: true,
							ownerPhoneVerified: args?.expectedOwnerPhone === TEST_PHONE,
							revoked: true,
						},
		}),
	},
});

test('web approval origin cannot reuse a WhatsApp or different browser pending action', async () => {
	const r = source(),
		second = source();
	const original = ownerOrigin(r);
	bindPanelOrigin(r, 'first');
	bindPanelOrigin(second, 'second');
	const token = approvalQueue.propose(
		'specific-action',
		ownerOrigin(r),
		'preview',
		async () => 'done'
	);
	assert.notEqual(ownerOrigin(r), original);
	assert.equal(
		(await approvalQueue.take(token, original, true, source())).found,
		false
	);
	assert.equal(
		(await approvalQueue.take(token, ownerOrigin(second), true, second)).found,
		false
	);
	assert.equal(
		(await approvalQueue.take(token, ownerOrigin(r), false, r)).cancelled,
		true
	);
});

test('panel HTTP flow protects data, cookies, CSRF, previews, browser isolation, repeat clicks and logout', async t => {
	const oldStore = autoStore.createAutoStore,
		oldLoad = periodicGroups.load,
		oldSave = periodicGroups.save,
		oldUsage = observability.summarizeAiUsage;
	autoStore.createAutoStore = () => ({ load: () => ({ ownerIds: [SELF] }) });
	periodicGroups.load = () => ({ enabled: false, groups: [] });
	periodicGroups.save = () => {};
	observability.summarizeAiUsage = async () => ({
		totals: { count: 0, errors: 0, totalTokens: 0 },
	});
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-panel-http-')),
		cwd = process.cwd();
	process.chdir(dir);
	const key = writeOwnerBoundaryKey();
	const phone = source();
	const app = createOwnerPanelApp(undefined, message => ({ ...phone, message })),
		server = app.listen(0, '127.0.0.1');
	await new Promise(resolve => server.once('listening', resolve));
	t.after(async () => {
		await new Promise(resolve => server.close(resolve));
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
		autoStore.createAutoStore = oldStore;
		periodicGroups.load = oldLoad;
		periodicGroups.save = oldSave;
		observability.summarizeAiUsage = oldUsage;
	});
	const origin = `https://127.0.0.1:${server.address().port}`,
		base = `http://127.0.0.1:${server.address().port}`;
	const request = async (
		route,
		body,
		cookie = '',
		csrf = '',
		requestOrigin = origin
	) =>
		fetch(base + route, {
			redirect: 'manual',
			method: body === undefined ? 'GET' : 'POST',
			headers: {
				Cookie: cookie,
				Origin: requestOrigin,
				...(body === undefined
					? {}
					: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf }),
			},
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
		});
	assert.equal((await request('/api/state')).status, 401);
	assert.equal(
		(await request('/api/search', { query: 'João', kind: 'contact' })).status,
		401
	);
	const credentials = {
		email: 'owner@example.invalid', password: 'synthetic owner password',
	};
	const registration = await request('/conta/api/register', credentials);
	assert.equal(registration.status, 201);
	const accountCookie = registration.headers.get('set-cookie').split(';')[0];
	configureOwnerAccount(accountCookie);
	const publicPage = await request('/');
	assert.equal(publicPage.status, 200);
	assert.match(
		publicPage.headers.get('content-security-policy'),
		/frame-ancestors 'none'/
	);
	assert.match(publicPage.headers.get('cache-control'), /no-store/);
	assert.ok(!(await publicPage.text()).includes('live-phone-id'));
	let sends = 0;
	let issued = 0;
	let connectedPhone = '+12025550198';
	const tokens = new Set();
	phone.ask.boundary = async (_id, op, args) => {
		if (op === 'owner_ai_create_account_session') {
			assert.equal(args.phone, TEST_PHONE);
			assert.equal(args.signature, createHmac('sha256', key)
				.update(['kozz-owner-panel/v1', args.phone, args.issuedAt, args.nonce].join('\n'))
				.digest('hex'));
			if (args.phone !== connectedPhone) return { response: { authorized: false } };
			const grant = delegation();
			tokens.add(grant.token);
			issued++;
			return { response: { authorized: true, ...grant } };
		}
		assert.ok(tokens.has(args.ownerSessionToken));
		if (op === 'owner_ai_search') return { response: { matches: [{ id: args.query, name: 'Contato' }] } };
		if (op === 'owner_ai_send') {
			sends++;
			return { response: { submitted: true } };
		}
		return { response: { authorized: true, revoked: true } };
	};
	const login = async () => {
		const response = await request('/conta/api/login', credentials);
		assert.equal(response.status, 200);
		const header = response.headers.get('set-cookie');
		assert.match(header, /HttpOnly/);
		assert.match(header, /Secure/);
		assert.match(header, /SameSite=Strict/);
		const cookie = header.split(';')[0];
		const auth = await (await request('/api/auth', undefined, cookie)).json();
		assert.equal(auth.authenticated, true);
		assert.notEqual(auth.csrf, cookie.split('=')[1]);
		return { cookie, csrf: auth.csrf };
	};
	const browser = await login(), second = await login();
	const oldOwner = await request('/proprietario/', undefined, browser.cookie);
	assert.equal(oldOwner.status, 303);
	assert.equal(oldOwner.headers.get('location'), '/wpp/conta/?modo=proprietario');
	const oldManagement = await request('/gestao/', undefined, browser.cookie);
	assert.equal(oldManagement.status, 303);
	assert.equal(oldManagement.headers.get('location'), '/wpp/conta/gestao/');
	assert.match(await (await request('/conta/gestao/', undefined, browser.cookie)).text(), /id="root"/);
	for (const asset of ['/app.js', '/styles.css', '/assinaturas.js'])
		assert.equal((await request(asset)).status, 404);
	assert.equal((await request('/api/state', undefined, browser.cookie)).status, 200);
	assert.equal((await request('/api/pair', {}, browser.cookie, browser.csrf)).status, 404);
	assert.equal(issued, 0);
	assert.equal((await request('/api/search', { query: 'João' }, browser.cookie, browser.csrf)).status, 400);
	connectedPhone = TEST_PHONE;

	assert.equal(
		(
			await request(
				'/api/tool',
				{ name: 'owner_send_message', args: {} },
				browser.cookie,
				''
			)
		).status,
		403
	);
	const target = {
		name: 'owner_send_message',
		args: { chatId: '22@lid', body: 'Me ligue' },
	};
	const prepared = await request('/api/tool', target, browser.cookie, browser.csrf);
	assert.equal(prepared.status, 200);
	const preview = await prepared.json();
	assert.equal(sends, 0);
	assert.equal(preview.pending.length, 1);
	assert.match(preview.pending[0].preview, /Me ligue/);
	const id = preview.pending[0].id;
	assert.equal(
		(await request('/api/approve', { id, accept: true }, second.cookie, second.csrf))
			.status,
		409
	);
	assert.equal(sends, 0);
	assert.equal(
		(
			await request(
				'/api/approve',
				{ id, accept: true },
				browser.cookie,
				browser.csrf
			)
		).status,
		200
	);
	assert.equal(sends, 1);
	assert.equal(
		(
			await request(
				'/api/approve',
				{ id, accept: true },
				browser.cookie,
				browser.csrf
			)
		).status,
		409
	);
	assert.equal(sends, 1);
	assert.equal(
		(
			await request(
				'/api/tool',
				{ name: 'owner_confirm', args: {} },
				browser.cookie,
				browser.csrf
			)
		).status,
		400
	);
	setPanelAiRunner(async (r, history) => {
		assert.equal(history.length, 0);
		assert.notEqual(r.message.body, phone.message.body);
		assert.match(r.message.id, /^web:[a-f0-9]{64}$/);
		r.reply('Resposta no painel');
	});
	const chat = await request(
		'/api/chat',
		{ input: 'qual é o próximo passo?' },
		browser.cookie,
		browser.csrf
	);
	assert.equal(chat.status, 200);
	assert.equal((await chat.json()).text, 'Resposta no painel');
	const dashboard = await request('/api/state', undefined, browser.cookie);
	assert.equal(dashboard.status, 200);
	assert.equal((await dashboard.json()).history.length, 2);
	const malicious = await request(
		'/api/chat',
		{ input: 'test' },
		browser.cookie,
		browser.csrf,
		'https://evil.example'
	);
	assert.equal(malicious.status, 403);
	assert.equal(
		(await request('/api/logout', {}, browser.cookie, browser.csrf)).status,
		200
	);
	assert.equal((await request('/api/state', undefined, browser.cookie)).status, 401);
	assert.equal(
		(await request('/api/auth', undefined, browser.cookie).then(r => r.json()))
			.authenticated,
		false
	);
	const third = await login();
	assert.equal(
		(await request('/api/logout-all', {}, second.cookie, '')).status,
		403
	);
	assert.equal(
		(await request('/api/logout-all', {}, second.cookie, second.csrf)).status,
		200
	);
	assert.equal((await request('/api/state', undefined, third.cookie)).status, 401);
	assert.equal((await request('/api/state', undefined, second.cookie)).status, 401);
});

test('web AI uses the same owner tools without sending login codes or unsupported media tools to Fuel IX', async t => {
	const Module = require('node:module'),
		previous = Module._load;
	Module._load = function (request, parent, main) {
		const loaded = previous.call(this, request, parent, main);
		if (request === 'kozz-module-maker')
			return {
				...loaded,
				createModule: () => {
					const runtime = { resources: { upsertResource: () => runtime } };
					return runtime;
				},
			};
		return loaded;
	};
	try {
		require('../dist/Handlers/AI').startAIHandler();
	} finally {
		Module._load = previous;
	}
	const Fuel = require('../dist/API/FuelIXApi').default,
		original = Fuel.createToolResponseCompletion;
	t.after(() => {
		Fuel.createToolResponseCompletion = original;
	});
	const { createPanelRequester } = require('../dist/Services/OwnerPanel/server');
	const { runPanelAi } = require('../dist/Services/OwnerPanel/bridge');
	const phone = source({
		body: '!ai painel ABCDEF123456',
		santizedBody: '!ai painel abcdef123456',
	});
	phone.ask.boundary = async (_id, name) => {
		assert.equal(name, 'owner_ai_authorize');
		return { response: { authorized: true } };
	};
	const { requester, output } = createPanelRequester(
		{ requester: () => phone, id: 'test-web-session', boundaryToken: async () => delegation().token },
		'Qual é o próximo passo?',
		() => true
	);
	Fuel.createToolResponseCompletion = async payload => {
		const encoded = JSON.stringify(payload.messages);
		assert.ok(!encoded.includes('ABCDEF123456'));
		assert.ok(!encoded.includes('abcdef123456'));
		assert.ok(encoded.includes('Qual é o próximo passo?'));
		assert.ok(
			payload.tools.some(
				tool =>
					tool.type === 'function' && tool.function.name === 'owner_send_message'
			)
		);
		assert.ok(
			!payload.tools.some(
				tool =>
					tool.type === 'function' &&
					['generate_speech', 'generate_image', 'get_tia_message'].includes(
						tool.function.name
					)
			)
		);
		return { content: 'Tudo pronto.', tool_calls: [] };
	};
	await runPanelAi(requester, []);
	assert.equal(output[0], 'Tudo pronto.');
});
