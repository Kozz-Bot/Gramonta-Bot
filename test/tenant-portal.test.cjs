const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');
const appBuild =
	process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createOwnerPanelApp } = require(
	path.join(appBuild, 'Services/OwnerPanel/server')
);
const { configureOwnerAccount } = require('./fixtures/owner-account.cjs');
const { accountAiStatus, tenantAiAllowed, useTenantAiEntitlement } = require(
	path.join(appBuild, 'Services/TenantActivation/entitlements')
);

test('the configured account manages legacy activation and an approved owner number stays a customer', async t => {
	const cwd = process.cwd();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-portal-'));
	process.chdir(dir);
	const settings = {
		WPP_OWNER_PHONE: '+12025550197',
		KOZZ_LEGACY_MANUAL_BILLING: 'true',
	};
	const original = Object.keys(settings).map(key => [key, process.env[key]]);
	original.push(['WPP_OWNER_ACCOUNT_ID', process.env.WPP_OWNER_ACCOUNT_ID]);
	delete process.env.WPP_OWNER_ACCOUNT_ID;
	Object.assign(process.env, settings);
	const server = createOwnerPanelApp().listen(0, '127.0.0.1');
	t.after(async () => {
		if (server.listening) await new Promise(resolve => server.close(resolve));
		for (const [key, value] of original)
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
	});
	await once(server, 'listening');
	const host = `127.0.0.1:${server.address().port}`;
	const origin = `https://${host}`;
	const request = (
		route, body, cookie = '', csrf = '', requestOrigin = origin,
		method = body === undefined ? 'GET' : 'POST'
	) =>
		fetch(`http://${host}${route}`, {
			redirect: 'manual',
			method,
			headers: {
				'Content-Type': 'application/json',
				Origin: requestOrigin,
				Cookie: cookie,
				'X-CSRF-Token': csrf,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
		});
	const home = await (await request('/')).text();
	assert.match(home, /Entrar na minha conta/);
	assert.doesNotMatch(home, /href="\/wpp\/proprietario\/"/);
	assert.doesNotMatch(home, /id="login-controls"/);
	const shell = await (await request('/conta/')).text();
	assert.match(shell, /\/wpp\/painel-assets\/assets\//);
	assert.equal(await (await request('/conta/instancias/novo-id/')).text(), shell);
	assert.equal(await (await request('/conta/pagamentos/')).text(), shell);
	const anonymousEntry = await request('/proprietario/');
	assert.equal(anonymousEntry.status, 303);
	assert.equal(anonymousEntry.headers.get('location'), '/wpp/?voltar=%2Fwpp%2Fconta%2F%3Fmodo%3Dproprietario');
	for (const alias of [
		'/index.html',
		'/ativacoes.html',
		'/%69ndex.html',
		'/%61tivacoes.html',
	])
		assert.equal((await request(alias)).status, 404);
	assert.equal((await request('/conta/api/state')).status, 401);
	for (const page of ['session', 'overview', 'activations', 'payments'])
		assert.equal((await request('/conta/api/' + page)).status, 401);
	const credentials = {
		email: 'teste@example.invalid',
		password: 'a password for a test',
	};
	assert.equal(
		(
			await request(
				'/conta/api/register',
				credentials,
				'',
				'',
				'https://other.example'
			)
		).status,
		403
	);
	const register = await request('/conta/api/register', credentials);
	assert.equal(register.status, 201);
	const registered = await register.json();
	assert.equal(registered.email, credentials.email);
	assert.equal(registered.role, 'customer');
	assert.equal(registered.aiStatus, 'not_included');
	const header = register.headers.get('set-cookie');
	assert.match(header, /Path=\/wpp\//);
	assert.match(header, /HttpOnly/);
	assert.match(header, /Secure/);
	const customer = header.split(';')[0];
	const phone = settings.WPP_OWNER_PHONE;
	const activationUrl = '/conta/api/activation';
	const withAi = await (
		await request(
			activationUrl,
			{ number: phone, aiEnabled: false, price: 0 },
			customer
		)
	).json();
	assert.equal(withAi.activation.aiEnabled, true);
	assert.equal(withAi.activation.status, 'pending');
	assert.equal(withAi.aiStatus, 'pending');
	assert.match(withAi.price, /49,90/);
	assert.equal('payment' in withAi, false);
	const adminUrl = '/api/tenant-activations';
	assert.equal(
		(
			await request(
				`${adminUrl}?number=${encodeURIComponent(phone)}`,
				undefined,
				customer
			)
		).status,
		401
	);

	for (const route of ['/proprietario/', '/gestao/', '/conta/gestao/', '/conta/conversas/', '/conta/atividade/'])
		assert.equal((await request(route, undefined, customer)).status, 403);

	const ownerRegistration = await request('/conta/api/register', {
		...credentials, email: 'owner@example.invalid',
	});
	assert.equal(ownerRegistration.status, 201);
	const ownerCookie = ownerRegistration.headers.get('set-cookie').split(';')[0];
	const ownerAccount = configureOwnerAccount(ownerCookie, appBuild);
	const ownerSession = await request('/conta/api/session', undefined, ownerCookie);
	assert.deepEqual(await ownerSession.json(), { email: ownerAccount.email, role: 'owner' });
	assert.deepEqual((await (await request('/conta/api/activations', undefined, ownerCookie)).json()).instances, []);
	const legacyCookie = ownerCookie.replace('__Secure-kozz_account=', '__Secure-kozz_customer=');
	const migratedSession = await request('/conta/api/session', undefined, legacyCookie);
	assert.equal((await migratedSession.json()).role, 'owner');
	assert.ok(migratedSession.headers.getSetCookie().some(value => value.startsWith(ownerCookie + ';')));
	await request('/conta/api/activations', { number: '+5511000000007' }, ownerCookie);
	assert.equal(
		(await (await request('/conta/api/session', undefined, ownerCookie)).json()).role,
		'owner'
	);
	const ownerEntry = await request('/proprietario/', undefined, ownerCookie);
	assert.equal(ownerEntry.headers.get('location'), '/wpp/conta/?modo=proprietario');
	for (const page of ['gestao', 'atividade', 'conversas']) {
		const result = await request('/conta/' + page + '/', undefined, ownerCookie);
		assert.equal(result.status, 200);
		assert.match(await result.text(), /id="root"/);
	}
	const owner = ownerCookie;
	delete process.env.WPP_OWNER_PHONE;
	const auth = await (await request('/api/auth', undefined, owner)).json();
	assert.equal(auth.authenticated, true);
	const oldCookie = '__Secure-gramonta_wpp=' + 'a'.repeat(64);
	assert.equal((await request(adminUrl, undefined, customer + '; ' + oldCookie)).status, 401);
	assert.equal((await request(adminUrl, undefined, oldCookie)).status, 401);
	const lookup = await (
		await request(
			`${adminUrl}?number=${encodeURIComponent(phone)}`,
			undefined,
			owner
		)
	).json();
	assert.equal(lookup.pending[0].email, credentials.email);
	assert.equal(lookup.pending[0].aiEnabled, true);
	assert.match(lookup.pending[0].price, /49,90/);
	const paidThrough = Date.now() + 31 * 86_400_000;
	const approval = {
		id: withAi.activation.id,
		number: phone,
		aiEnabled: true,
		paidThrough,
	};
	assert.equal((await request(`${adminUrl}/approve`, approval, owner)).status, 403);
	assert.equal(
		(
			await request(
				`${adminUrl}/approve`,
				{ ...approval, aiEnabled: false },
				owner,
				auth.csrf
			)
		).status,
		409
	);
	assert.equal(
		(await request(`${adminUrl}/approve`, approval, owner, auth.csrf))
			.status,
		200
	);
	const stateUrl = '/conta/api/state';
	const state = await (await request(stateUrl, undefined, customer)).json();
	assert.equal(state.activation.status, 'approved');
	assert.equal(state.activation.aiEnabled, true);
	assert.equal(state.aiStatus, 'active');
	assert.equal('payment' in state, false);
	process.env.WPP_OWNER_PHONE = settings.WPP_OWNER_PHONE;
	assert.equal((await request(adminUrl, undefined, customer)).status, 401);
	const secondNumber = '+5511000000002';
	const second = await (
		await request('/conta/api/activations', { number: secondNumber }, customer)
	).json();
	assert.equal(second.activation.status, 'pending');
	assert.equal(second.activation.aiEnabled, true);
	assert.match(second.price, /49,90/);
	assert.notEqual(second.activation.id, withAi.activation.id);
	const secondUrl = `/conta/api/activations/${second.activation.id}`;
	assert.equal(
		(await request(`${secondUrl}/instance`, undefined, customer)).status,
		200
	);
	const editedSecond = await request(secondUrl, { number: secondNumber, aiEnabled: false }, customer);
	assert.equal(editedSecond.status, 200);
	assert.equal((await editedSecond.json()).activation.aiEnabled, true);
	const newState = await (await request(stateUrl, undefined, customer)).json();
	assert.deepEqual(
		newState.activations.map(item => [item.activation.id, item.aiStatus]),
		[
			[withAi.activation.id, 'active'],
			[second.activation.id, 'pending'],
		]
	);
	const readPage = async page => {
		const response = await request('/conta/api/' + page, undefined, customer);
		assert.equal(response.status, 200);
		return response.json();
	};
	assert.deepEqual(await readPage('session'), { email: credentials.email, role: 'customer' });
	const overview = await readPage('overview');
	assert.deepEqual([overview.total, overview.current, overview.pending], [2, 1, 1]);
	assert.equal(overview.recent[0].activation.id, second.activation.id);
	const { instances } = await readPage('activations');
	assert.deepEqual(
		instances.map(instance => instance.billingStatus),
		['current', 'pending']
	);
	assert.ok(instances.every(instance => !('payment' in instance)));
	const detail = await readPage('activations/' + second.activation.id);
	assert.equal(detail.activation.whatsappNumber, secondNumber);
	assert.equal('payment' in detail, false);
	const { payments } = await readPage('payments');
	assert.equal(payments[0].stripeAction, null);
	assert.match(payments[0].price, /49,90/);
	assert.match(payments[1].price, /49,90/);
	assert.equal(payments[1].stripeAction, null);
	assert.equal(
		(await request('/conta/api/desconhecida', undefined, customer)).status,
		404
	);
	assert.equal((await request('/conta/api/logout', {}, customer)).status, 200);
	assert.equal((await request(stateUrl, undefined, customer)).status, 401);
	const login = await request('/conta/api/login', credentials);
	assert.equal(login.status, 200);
	assert.equal((await login.json()).aiStatus, 'active');
	const another = await request('/conta/api/register', {
		...credentials,
		email: 'outra@example.invalid',
	});
	assert.equal(another.status, 201);
	const anotherCookie = another.headers.get('set-cookie').split(';')[0];
	assert.equal((await another.json()).aiStatus, 'not_included');
	assert.equal(
		(await request(`${secondUrl}/instance`, undefined, anotherCookie)).status,
		404
	);
	assert.equal(
		(await request(`${secondUrl}/instance/pair`, {}, anotherCookie)).status,
		404
	);
	assert.equal(
		(await request(secondUrl, { number: secondNumber }, anotherCookie)).status,
		404
	);
	assert.equal((await request(secondUrl, undefined, anotherCookie)).status, 404);
	assert.deepEqual(
		(await (await request('/conta/api/payments', undefined, anotherCookie)).json())
			.payments,
		[]
	);
	assert.equal(
		(await request('/conta/api/activations', {
			number: settings.WPP_OWNER_PHONE, role: 'owner',
		}, anotherCookie)).status,
		200
	);
	assert.equal(
		(await (await request('/conta/api/session', undefined, anotherCookie)).json()).role,
		'customer'
	);
	assert.equal((await request('/api/pair', {}, anotherCookie)).status, 401);

	const adminRecords = adminUrl + '/records';
	const write = (route, body, method = 'POST') =>
		request(route, body, owner, auth.csrf, origin, method);
	assert.equal((await request(adminRecords, undefined, anotherCookie)).status, 401);
	assert.equal((await request(adminRecords, { email: 'outra@example.invalid' }, owner)).status, 403);
	const created = await write(adminRecords, {
		email: 'outra@example.invalid', number: '+5511000000010', aiEnabled: false,
	});
	assert.equal(created.status, 201);
	const { record } = await created.json();
	assert.equal(record.status, 'pending');
	assert.equal(record.email, 'outra@example.invalid');
	const legacy = await request('/conta/api/activations/' + record.id, {
		number: record.whatsappNumber, aiEnabled: true,
	}, anotherCookie);
	assert.equal(legacy.status, 200);
	const legacyState = await legacy.json();
	assert.equal(legacyState.activation.aiEnabled, false);
	assert.match(legacyState.price, /20,00/);
	const filtered = await request(adminRecords + '?q=outra&filter=pending', undefined, owner);
	assert.equal(filtered.status, 200);
	assert.ok((await filtered.json()).records.some(item => item.id === record.id));
	const approveNew = await write(adminUrl + '/approve', {
		id: record.id, number: record.whatsappNumber, aiEnabled: false, revision: record.revision,
		paidThrough,
	});
	assert.equal(approveNew.status, 200);
	const detailAdmin = async id =>
		(await (await request(adminRecords + '/' + id, undefined, owner)).json()).record;
	const originalRecord = await detailAdmin(record.id);
	assert.equal(originalRecord.status, 'current');
	assert.equal('qr' in originalRecord, false);
	const update = {
		number: '+5511000000011', aiEnabled: false, revision: originalRecord.revision,
	};
	assert.equal((await write(adminRecords + '/' + record.id, update, 'PATCH')).status, 409);
	const updated = await write(adminRecords + '/' + record.id, { ...update, replaceNumber: true }, 'PATCH');
	assert.equal(updated.status, 200);
	const { record: replacement } = await updated.json();
	assert.notEqual(replacement.id, record.id);
	assert.equal(replacement.paidThrough, paidThrough);
	assert.equal((await detailAdmin(record.id)).archived, true);
	const anotherInstance = id => request('/conta/api/activations/' + id, undefined, anotherCookie);
	assert.equal((await anotherInstance(record.id)).status, 404);
	assert.equal((await anotherInstance(replacement.id)).status, 200);
	const archive = await write(adminRecords + '/' + replacement.id, { revision: replacement.revision }, 'DELETE');
	assert.equal(archive.status, 200);
	const { record: hidden } = await archive.json();
	assert.equal((await anotherInstance(replacement.id)).status, 404);
	assert.equal((await write(adminRecords + '/' + replacement.id + '/restore', { revision: hidden.revision })).status, 200);
	assert.equal((await anotherInstance(replacement.id)).status, 200);
	assert.equal((await detailAdmin(replacement.id)).controls.removeBlockedReason, 'paid_period');
	assert.equal((await write(adminRecords + '/' + replacement.id + '/remove', { revision: hidden.revision + 1 })).status, 409);
	assert.equal((await anotherInstance(replacement.id)).status, 200);
	const complimentary = await write(adminRecords, {
		email: 'outra@example.invalid', number: '+5511000000015', aiEnabled: true,
	});
	const { record: pendingFree } = await complimentary.json();
	assert.equal(pendingFree.canActivateFree, true);
	const grant = adminRecords + '/' + pendingFree.id + '/activate-free';
	const grantBody = { revision: pendingFree.revision };
	assert.equal((await request(grant, grantBody, anotherCookie, auth.csrf)).status, 401);
	assert.equal((await request(grant, grantBody, owner)).status, 403);
	assert.equal((await write(grant, {})).status, 400);
	const granted = await write(grant, grantBody);
	assert.equal(granted.status, 200);
	const free = (await granted.json()).record;
	assert.equal(free.complimentary, true);
	assert.equal(free.canActivateFree, false);
	assert.equal(free.status, 'current');
	assert.equal((await write(grant, grantBody)).status, 409);
	assert.equal((await write(grant, { revision: free.revision })).status, 409);
	const details = await (await anotherInstance(free.id)).json();
	assert.equal(details.aiStatus, 'active');
	assert.equal(details.price, 'Sem cobrança');
	assert.equal(details.complimentary, true);
	const swap = adminRecords + '/' + free.id + '/replace-number';
	const change = { number: '+5511000000016', revision: free.revision };
	assert.equal((await request(swap, change, anotherCookie, auth.csrf)).status, 401);
	assert.equal((await request(swap, change, owner)).status, 403);
	const move = await write(swap, change);
	assert.equal(move.status, 201);
	const newId = (await move.json()).id;
	assert.equal((await anotherInstance(free.id)).status, 404);
	const newDetails = await (await anotherInstance(newId)).json();
	assert.equal(newDetails.complimentary, true);
	const remove = '/conta/api/activations/' + newId + '/remove';
	const body = { revision: newDetails.controls.revision };
	assert.equal(newDetails.controls.canRemove, true);
	assert.equal((await request(remove, body, owner)).status, 404);
	assert.equal((await request(remove, { revision: body.revision + 1 }, anotherCookie)).status, 409);
	assert.equal((await request(remove, body, anotherCookie)).status, 200);
	assert.equal((await anotherInstance(newId)).status, 404);

	const { createActivationStore, operatorPageSize } = require(path.join(appBuild, 'Services/TenantActivation/store'));
	const at = Date.now();
	let now = at;
	const store = createActivationStore(undefined, () => now);
	t.after(() => store.close());
	const actor = { role: 'operator', id: 'pagination-fixture' };
	const { createAccountStore } = require(path.join(appBuild, 'Services/TenantActivation/accounts'));
	const accounts = createAccountStore();
	const fixtures = [];
	try {
		const firstAccount = await accounts.create('pagination-first@example.invalid', 'synthetic password');
		const secondAccount = await accounts.create('pagination-second@example.invalid', 'synthetic password');
		for (let index = 0; index < operatorPageSize + 2; index++) {
			// Two accounts may have distinct pending requests for the same number.
			const account = index === operatorPageSize + 1 ? secondAccount : firstAccount;
			const number = '+1202555' + (100 + (index % (operatorPageSize + 1))).toString().padStart(4, '0');
			fixtures.push(store.operatorCreate(actor, account.id, number, true));
		}
		now++;
		const list = adminRecords + '?filter=pending&q=pagination-';
		const page = async (params = '') => {
			const response = await request(list + params, undefined, owner);
			assert.equal(response.status, 200);
			return response.json();
		};
		const ordered = fixtures.map(item => item.id).sort();
		const first = await page();
		assert.deepEqual(first.records.map(item => item.id), ordered.slice(0, operatorPageSize));
		assert.equal(first.nextOffset, operatorPageSize);
		assert.equal(first.nextCursor, ordered[operatorPageSize - 1]);
		assert.deepEqual((await page('&offset=' + first.nextOffset)).records.map(item => item.id), ordered.slice(operatorPageSize));

		const inserted = store.operatorCreate(actor, firstAccount.id, '+12025550199', true);
		const shifted = await page('&offset=' + first.nextOffset);
		assert.equal(shifted.records[0].id, first.nextCursor);
		const cursor = '&after=' + first.nextCursor;
		const afterInsertion = await page(cursor);
		assert.deepEqual(afterInsertion.records.map(item => item.id), ordered.slice(operatorPageSize));
		assert.equal(afterInsertion.nextCursor, null);
		assert.equal(first.records.concat(afterInsertion.records).filter(item => item.whatsappNumber === '+12025550100').length, 2);
		for (const suffix of ['&after=invalid', '&after=00000000-0000-0000-0000-000000000000', cursor + '&offset=0']) {
			assert.equal((await request(list + suffix, undefined, owner)).status, 400);
		}

		const anchor = await detailAdmin(first.nextCursor);
		assert.equal(anchor.controls.canRemove, true);
		const removeAnchor = adminRecords + '/' + anchor.id + '/remove';
		assert.equal((await request(removeAnchor, { revision: anchor.revision }, anotherCookie, auth.csrf)).status, 401);
		assert.equal((await request(removeAnchor, { revision: anchor.revision }, owner)).status, 403);
		assert.equal((await write(removeAnchor, { revision: anchor.revision + 1 })).status, 409);
		assert.equal((await write(removeAnchor, { revision: anchor.revision })).status, 200);
		assert.equal((await detailAdmin(anchor.id)).archived, true);
		assert.deepEqual((await page(cursor)).records.map(item => item.id), ordered.slice(operatorPageSize));
		const refreshed = await page();
		assert.equal(refreshed.records[0].id, inserted.id);
		assert.ok(!refreshed.records.some(item => item.id === anchor.id));
	} finally {
		accounts.close();
	}
});

test('login and registration use the same account routes and display validation errors', async t => {
	const publicDir = path.join(appBuild, 'Services/OwnerPanel/public');
	const dom = new JSDOM(
		fs.readFileSync(path.join(publicDir, 'cliente.html'), 'utf8'),
		{
			url: 'https://example.invalid/wpp/',
			runScripts: 'outside-only',
		}
	);
	t.after(() => dom.window.close());
	const requests = [];
	dom.window.fetch = async (url, options) => {
		requests.push([url, options.method]);
		return {
			ok: false,
			status: 401,
			json: async () => ({ error: 'E-mail ou senha incorretos.' }),
		};
	};
	dom.window.eval(fs.readFileSync(path.join(publicDir, 'login.js'), 'utf8'));
	await new Promise(setImmediate);
	const get = id => dom.window.document.getElementById(id);
	assert.equal(get('access').hidden, false);
	get('access-form').dispatchEvent(
		new dom.window.Event('submit', { cancelable: true })
	);
	await new Promise(setImmediate);
	assert.equal(get('feedback').textContent, 'E-mail ou senha incorretos.');
	get('toggle-access').click();
	assert.equal(get('access-form').elements.password.autocomplete, 'new-password');
	assert.equal(get('password-hint').hidden, false);
	get('access-form').dispatchEvent(
		new dom.window.Event('submit', { cancelable: true })
	);
	await new Promise(setImmediate);
	assert.deepEqual(requests, [
		['/wpp/conta/api/session', undefined],
		['/wpp/conta/api/login', 'POST'],
		['/wpp/conta/api/register', 'POST'],
	]);
});

test('AI access for a tenant requires an unexpired paid entitlement', () => {
	const now = 1000;
	assert.equal(
		accountAiStatus({ aiEnabled: true, status: 'approved', paidThrough: now }, now),
		'expired'
	);
	assert.equal(tenantAiAllowed({}, now), true);
	const tenant = { KOZZ_TENANT_ID: 'pilot' };
	assert.equal(tenantAiAllowed(tenant, now), false);
	assert.equal(
		tenantAiAllowed(
			{
				...tenant,
				KOZZ_TENANT_AI_ENABLED: 'true',
				KOZZ_TENANT_PAID_THROUGH: '1000',
			},
			now
		),
		false
	);
	assert.equal(
		tenantAiAllowed(
			{
				...tenant,
				KOZZ_TENANT_AI_ENABLED: 'true',
				KOZZ_TENANT_PAID_THROUGH: '1001',
			},
			now
		),
		true
	);
	const former = process.env.KOZZ_TENANT_ID;
	try {
		process.env.KOZZ_TENANT_ID = 'pilot';
		assert.equal(useTenantAiEntitlement({}).namedArgs.abort, true);
	} finally {
		if (former === undefined) delete process.env.KOZZ_TENANT_ID;
		else process.env.KOZZ_TENANT_ID = former;
	}
});
