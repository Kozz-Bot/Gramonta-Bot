const assert = require('node:assert/strict');
const { createHmac, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const express = require('express');
const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createTenantPortal } = require(path.join(build, 'Services/TenantActivation/web'));
const { createActivationStore } = require(path.join(build, 'Services/TenantActivation/store'));
const { createStripeBilling } = require(path.join(build, 'Services/TenantActivation/stripe'));
const { workerAccess } = require(path.join(build, 'Services/TenantActivation/worker-access'));
const { rights } = require(path.join(build, 'Services/TenantActivation/subscription'));

test('Stripe Checkout through authenticated HTTP and signed webhooks controls provisioning and renewal', async t => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-stripe-'));
	const secret = 'whsec_' + randomBytes(32).toString('hex');
	const env = {
		KOZZ_CONNECT_DATA_DIR: folder,
		KOZZ_STRIPE_ENABLED: 'true', KOZZ_STRIPE_MODE: 'test',
		KOZZ_STRIPE_KEY: 'sk_test_' + randomBytes(16).toString('hex'),
		KOZZ_STRIPE_WEBHOOK_SECRET: secret,
		KOZZ_STRIPE_RETURN_ORIGIN: 'https://sandbox.example.invalid',
		KOZZ_STRIPE_AI_PRICE: 'price_aiSandbox',
		KOZZ_STRIPE_METHOD_CONFIG: 'pmc_mock', KOZZ_STRIPE_PORTAL_CONFIG: 'bpc_mock',
	};
	const previous = { ...process.env };
	Object.assign(process.env, env);
	t.after(() => {
		for (const key of Object.keys(env)) {
			if (previous[key] === undefined) delete process.env[key];
			else process.env[key] = previous[key];
		}
	});
	let cancellations = 0;
	let creations = 0;
	let session;
	let subscription;
	let params;
	let expiresNext = false;
	let loseCreateResponse = false;
	let omitSessionFromList = false;
	let lookups = 0;
	const invoices = new Map();
	const paymentsByInvoice = new Map();
	const keys = new Set();
	const transport = async (url, options) => {
		const { pathname, searchParams } = new URL(url);
		assert.equal(new URL(url).origin, 'https://api.stripe.com');
		assert.equal(options.headers['Stripe-Version'], '2026-12-16.endive');
		if (pathname.startsWith('/v1/prices/')) return Response.json({
			active: true, livemode: false, currency: 'brl', unit_amount: 4990, billing_scheme: 'per_unit',
			recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
		});
		if (pathname === '/v1/checkout/sessions' && options.method === 'POST') {
			const key = options.headers['Idempotency-Key'];
			if (!keys.has(key)) {
				keys.add(key);
				params = options.body;
				session = {
					id: 'cs_test_mock' + ++creations, livemode: false, mode: 'subscription',
					status: 'open', client_reference_id: params.get('client_reference_id'), url: 'https://checkout.stripe.com/test',
				};
			}
			if (loseCreateResponse) {
				loseCreateResponse = false;
				throw new Error('Connection lost after creating the Stripe Session');
			}
			return Response.json(session);
		}
		if (pathname === '/v1/checkout/sessions' && options.method === 'GET') {
			lookups++;
			assert.ok(Number(searchParams.get('created[lte]')) > Number(searchParams.get('created[gte]')));
			return Response.json({ data: omitSessionFromList ? [] : [session], has_more: false });
		}
		if (pathname === `/v1/checkout/sessions/${session?.id}`) {
			if (expiresNext) { session.status = 'expired'; expiresNext = false; }
			return Response.json(session);
		}
		if (pathname === `/v1/subscriptions/${subscription?.id}`) {
			if (options.method === 'POST') {
				assert.deepEqual(Object.fromEntries(options.body), { cancel_at_period_end: 'true' });
				cancellations++;
				subscription.cancel_at_period_end = true;
			}
			return Response.json(subscription);
		}
		if (pathname === '/v1/invoices') return Response.json({ data: [...invoices.values()].filter(item => item.status === 'paid') });
		if (pathname.startsWith('/v1/invoices/')) return Response.json(invoices.get(pathname.split('/').at(-1)));
		if (pathname === '/v1/invoice_payments') return Response.json({ data: paymentsByInvoice.get(searchParams.get('invoice')) ?? [] });
		if (pathname === '/v1/billing_portal/sessions') {
			assert.equal(options.body.get('customer'), subscription.customer);
			assert.equal(options.body.get('configuration'), env.KOZZ_STRIPE_PORTAL_CONFIG);
			return Response.json({ livemode: false, url: 'https://billing.stripe.com/mock' });
		}
		throw new Error('Unexpected Stripe path');
	};
	const portal = createTenantPortal(undefined, transport);
	const app = express();
	app.use('/webhook', portal.stripeWebhook);
	app.use('/customer', express.json(), portal.customer);
	const server = app.listen(0, '127.0.0.1');
	const store = createActivationStore();
	t.after(async () => {
		await new Promise(resolve => server.close(resolve));
		store.close();
		fs.rmSync(folder, { recursive: true, force: true });
	});
	await once(server, 'listening');
	const root = 'http://127.0.0.1:' + server.address().port;
	const request = (route, body, cookie = '') => fetch(root + '/customer/' + route, {
		method: body ? 'POST' : 'GET', headers: { cookie, 'content-type': 'application/json' },
		body: body && JSON.stringify(body),
	});
	const register = async email => {
		const result = await request('register', { email, password: randomBytes(14).toString('hex') });
		assert.equal(result.status, 201);
		return result.headers.get('set-cookie').split(';')[0];
	};
	const webhook = (type, object, opts = {}) => {
		const raw = JSON.stringify({ id: 'evt_mock', type, livemode: opts.live ?? false, data: { object } }, null, 2);
		const stamp = Math.floor(Date.now() / 1000) - (opts.age ?? 0);
		const mac = createHmac('sha256', secret).update(`${stamp}.${raw}`).digest('hex');
		return fetch(root + '/webhook', {
			method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${stamp},v1=${mac}` },
			body: opts.tamper ? raw + '\n' : raw,
		});
	};
	const owner = await register('owner@example.invalid');
	const other = await register('other@example.invalid');
	const number = '+15555550101';
	const activation = async cookie => (await (await request('activations', { number }, cookie)).json()).activation;
	const { id } = await activation(owner);
	const competing = await activation(other);
	const admin = { role: 'operator', id: 'operator-test' };
	const state = () => store.operatorInstance(admin, id);
	const route = `activations/${id}/stripe/`;
	const checkout = () => request(route + 'checkout', {}, owner);
	const remove = (target = id, revision = state().revision, cookie = owner) =>
		request(`activations/${target}/remove`, { revision }, cookie);
	assert.equal((await request(route + 'checkout', {})).status, 401);
	assert.equal((await request(route + 'checkout', {}, other)).status, 404);
	const starts = await Promise.all([checkout(), checkout()]);
	for (const response of starts) assert.equal((await response.json()).url, 'https://checkout.stripe.com/test');
	assert.equal(creations, 1);
	assert.equal(store.controls(admin, id).removeBlockedReason, 'checkout');
	assert.equal((await remove()).status, 409);
	assert.throws(() => store.activateFree(admin, id, state().revision), {code:'billing_conflict'});
	assert.throws(() => store.activateFree(admin, competing.id, store.operatorInstance(admin, competing.id).revision), {code:'billing_conflict'});
	assert.equal((await request(`activations/${competing.id}/stripe/checkout`, {}, other)).status, 409);
	assert.equal((await request(`activations/${id}`, { number: '+15555550102' }, owner)).status, 409);
	assert.throws(() => store.operatorArchive(admin, id, state().revision, true), { code: 'billing_conflict' });
	assert.throws(() => store.approve(admin, id, number, Date.now() + 10_000, true), { code: 'billing_conflict' });
	assert.equal(params.get('mode'), 'subscription');
	assert.equal(params.get('line_items[0][price]'), env.KOZZ_STRIPE_AI_PRICE);
	assert.equal(params.get('line_items[0][quantity]'), '1');
	assert.equal(params.get('payment_method_configuration'), env.KOZZ_STRIPE_METHOD_CONFIG);
	assert.equal(params.get('excluded_payment_method_types[0]'), 'pix');
	assert.equal(params.has('payment_method_types[0]'), false);
	assert.match(params.get('integration_identifier'), /^kozz-connect-hosted-[a-z]{8}$/);
	assert.equal(params.get('success_url'), `${env.KOZZ_STRIPE_RETURN_ORIGIN}/wpp/conta/pagamentos/${id}/?stripe=retorno`);
	assert.equal(params.get('cancel_url').endsWith('?stripe=cancelado'), true);
	assert.equal(state().paidThrough, null);
	expiresNext = true;
	loseCreateResponse = true;
	assert.equal((await checkout()).status, 503);
	assert.equal(creations, 2);
	const lost = store.stripe.current(id);
	assert.equal(lost.sessionId, null);
	const db = new DatabaseSync(path.join(folder, 'activations.sqlite'));
	t.after(() => db.close());
	// Age the synthetic history without changing the relative order of the two attempts.
	db.prepare('UPDATE stripe_checkout SET created_at = created_at - ? WHERE activation_id = ?').run(91 * 60_000, id);
	omitSessionFromList = true;
	assert.equal((await checkout()).status, 409);
	assert.equal(creations, 2);
	assert.equal(store.stripe.current(id).closedAt, null);
	omitSessionFromList = false;
	assert.equal((await checkout()).status, 200);
	assert.equal(lookups, 2);
	assert.equal(store.stripe.current(id).sessionId, session.id);
	assert.equal(creations, 2);
	subscription = { id: 'sub_mock', livemode: false, customer: 'cus_mock', status: 'incomplete', metadata: { kozz_attempt: params.get('subscription_data[metadata][kozz_attempt]') } };
	session = { ...session, status: 'complete', payment_status: 'unpaid', customer: subscription.customer, subscription: subscription.id };
	assert.equal((await webhook('checkout.session.completed', session)).status, 204);
	assert.equal((await checkout()).status, 409);
	assert.equal(state().approvedAt, null);
	assert.equal((await request(route + 'portal', {}, other)).status, 404);
	assert.equal((await (await request(route + 'portal', {}, owner)).json()).url, 'https://billing.stripe.com/mock');
	const start = Math.floor(Date.now() / 1000) - 10;
	const month = 30 * 86400;
	function invoice(id, index) {
		const entry = { id, livemode: false, status: 'open', collection_method: 'charge_automatically', amount_paid: 0,
			currency: 'brl', customer: subscription.customer, billing_reason: index ? 'subscription_cycle' : 'subscription_create',
			parent: { subscription_details: { subscription: subscription.id } },
			lines: { has_more: false, data: [{ amount: 4990, currency: 'brl', quantity_decimal: '1',
				period: { start: start + month * index, end: start + month * (index + 1) },
				parent: { subscription_item_details: { subscription: subscription.id, proration: false } },
				pricing: { price_details: { price: env.KOZZ_STRIPE_AI_PRICE } },
			}] },
		};
		invoices.set(id, entry);
		return entry;
	}
	function pay(entry) {
		entry.status = 'paid'; entry.amount_paid = 4990;
		paymentsByInvoice.set(entry.id, [{ status: 'paid', amount_paid: 4990, currency: 'brl', livemode: false, payment: { type: 'payment_intent' } }]);
	}
	const first = invoice('in_first', 0);
	assert.equal((await webhook('invoice.payment_failed', first)).status, 204);
	assert.equal(state().approvedAt, null);
	first.status = 'paid'; first.amount_paid = 4990;
	assert.equal((await webhook('invoice.paid', first)).status, 204); // paid outside Stripe is not sufficient
	assert.equal(state().approvedAt, null);
	pay(first);
	subscription.status = 'active';
	assert.equal((await webhook('invoice.paid', first, { tamper: true })).status, 400);
	assert.equal((await webhook('invoice.paid', first, { age: 301 })).status, 400);
	assert.equal((await webhook('invoice.paid', first, { live: true })).status, 400);
	assert.equal(state().approvedAt, null);
	for (const response of await Promise.all([webhook('invoice.paid', first), webhook('invoice.paid', first)]))
		assert.equal(response.status, 204);
	assert.equal(state().approvedBy, 'stripe');
	assert.equal(state().paidThrough, (start + month) * 1000);
	assert.equal(store.listProvisioningQueue(admin).length, 1);
	const active = state();
	const activeAttempt = store.stripe.current(id);
	assert.equal(store.controls(admin, id).removeBlockedReason, 'subscription');
	assert.throws(() => store.removeInstance(admin, id, active.revision), { code: 'billing_conflict' });
	assert.equal((await remove()).status, 409);
	assert.deepEqual(state(), active);
	assert.deepEqual(store.stripe.current(id), activeAttempt);
	const claim = store.claimPairing(admin, id, false);
	assert.ok(claim);
	store.markPairingStarted(admin, id, claim.lease);
	const pairing = () => db.prepare('SELECT * FROM pairing_claims WHERE activation_id = ?').get(id);
	const pairedBefore = pairing();
	assert.ok(pairedBefore);
	fs.writeFileSync(path.join(folder, 'gramonta.json'), JSON.stringify({
		activationId: id, accountId: claim.job.accountId, whatsappNumber: number,
	}));
	const launch = record => {
		const worker = workerAccess({
			KOZZ_CONNECT_DATA_DIR: folder, KOZZ_NAMESPACE: 'tenant-' + id,
			KOZZ_TENANT_ID: id, KOZZ_TENANT_NUMBER: number, KOZZ_TENANT_AI_ENABLED: 'true',
			KOZZ_TENANT_REVISION: String(record.revision), KOZZ_TENANT_PAID_THROUGH: String(record.paidThrough),
		});
		t.after(() => worker.close());
		return worker;
	};
	const cancelPath = 'activations/' + id + '/cancel-renewal';
	const cancel = { revision: active.revision, subscription: 'sub_other', role: 'operator' };
	assert.equal((await request(cancelPath, cancel)).status, 401);
	assert.equal((await request(cancelPath, cancel, other)).status, 404);
	assert.equal((await request(cancelPath, { revision: -1 }, owner)).status, 400);
	assert.equal((await request(cancelPath, { revision: active.revision + 1 }, owner)).status, 409);
	assert.equal(cancellations, 0);
	assert.equal((await request(cancelPath, cancel, owner)).status, 200);
	assert.equal((await request(cancelPath, cancel, owner)).status, 409);
	assert.equal(cancellations, 1);
	assert.equal(state().paidThrough, active.paidThrough);
	assert.equal(store.controls(admin, id).endsAt, active.paidThrough);
	subscription.cancel_at_period_end = false;
	assert.equal((await webhook('customer.subscription.updated', subscription)).status, 204);
	assert.equal(store.controls(admin, id).endsAt, null);
	const worker = launch(active);
	assert.equal(worker.allowed(active.paidThrough - 1, true), true);
	assert.equal(worker.allowed(active.paidThrough, true), false);
	const second = invoice('in_second', 1);
	subscription.status = 'past_due';
	assert.equal((await webhook('invoice.payment_failed', second)).status, 204);
	assert.equal(state().paidThrough, (start + month) * 1000);
	assert.equal(rights(state(), state().paidThrough).whatsapp, false);
	pay(second);
	subscription.status = 'active';
	assert.equal((await webhook('invoice.payment_failed', second)).status, 204);
	assert.equal(state().paidThrough, active.paidThrough);
	subscription.status = 'canceled';
	assert.equal((await webhook('customer.subscription.deleted', subscription)).status, 204);
	assert.equal(state().paidThrough, (start + 2 * month) * 1000);
	assert.equal(store.controls(admin, id).removeBlockedReason, 'paid_period');
	assert.equal((await remove()).status, 409);
	assert.deepEqual(pairing(), pairedBefore);
	assert.equal(worker.allowed(Date.now(), true), false);
	const renewedWorker = launch(state());
	assert.equal(renewedWorker.allowed(active.paidThrough, true), true);
	assert.equal(renewedWorker.allowed(state().paidThrough, true), false);
	const revision = state().revision;
	assert.equal((await webhook('invoice.paid', second)).status, 204);
	assert.equal((await webhook('invoice.paid', first)).status, 204);
	assert.equal(state().revision, revision);
	assert.equal(store.listProvisioningQueue(admin).length, 1);
	assert.equal((await checkout()).status, 409);
	assert.equal((await request(`activations/${competing.id}/stripe/checkout`, {}, other)).status, 409);
	const paused = createStripeBilling(() => store, { ...env, KOZZ_STRIPE_CHECKOUT_PAUSED: 'true' }, transport);
	const customer = { id: claim.job.accountId, role: 'customer' };
	assert.equal(paused.action(id, true, state().paidThrough), 'portal');
	assert.equal(await paused.start(customer, id, 'owner@example.invalid', 'portal'), 'https://billing.stripe.com/mock');
	await assert.rejects(paused.start(customer, id, 'owner@example.invalid', 'checkout'), { code: 'billing_conflict' });
	const newNumber = '+15555550168';
	const swap = { number: newNumber, revision, aiEnabled: false, accountId: 'another', paidThrough: 1 };
	const swapPath = 'activations/' + id + '/replace-number';
	assert.equal((await request(swapPath, swap, other)).status, 404);
	assert.equal((await request(swapPath, { ...swap, revision: revision - 1 }, owner)).status, 409);
	const replacement = await request(swapPath, swap, owner);
	assert.equal(replacement.status, 201);
	const next = (await replacement.json()).id;
	assert.notEqual(next, id);
	assert.equal((await request(swapPath, swap, owner)).status, 404);
	assert.equal((await request('activations/' + id, null, owner)).status, 404);
	assert.equal((await request('activations/' + next, null, other)).status, 404);
	assert.equal(store.stripe.current(next).subscriptionId, subscription.id);
	assert.equal(store.stripe.current(next).number, newNumber);
	assert.equal(store.customerStatus(customer, next).paidThrough, state().paidThrough);
	assert.equal(store.customerStatus(customer, next).aiEnabled, true);
	assert.equal(renewedWorker.allowed(Date.now(), true), false);
	assert.equal(store.controls(customer, next).endsAt, state().paidThrough);
	assert.equal((await webhook('invoice.paid', second)).status, 204);
	assert.equal(store.customerStatus(customer, next).paidThrough, state().paidThrough);
	assert.equal(creations, 2);
	const free = store.operatorCreate(admin, customer.id, '+15555550177', true);
	assert.throws(() => store.activateFree(customer, free.id, free.revision), { code: 'forbidden' });
	const abandoned = store.stripe.reserve(customer.id, free.id, { priceId: env.KOZZ_STRIPE_AI_PRICE, amount: 4990, live: false });
	assert.throws(() => store.activateFree(admin, free.id, free.revision), { code: 'billing_conflict' });
	store.stripe.observe(abandoned.id, { live: false, closed: 'expired' });
	const before = creations;
	const granted = store.activateFree(admin, free.id, free.revision);
	assert.equal(rights({...granted, aiEnabled: true}, Date.UTC(2200, 0)).ai, true);
	assert.equal((await request('activations/' + free.id + '/stripe/checkout', {}, owner)).status, 409);
	assert.equal((await request('activations/' + free.id + '/stripe/portal', {}, owner)).status, 409);
	const list = await (await request('payments', null, owner)).json();
	assert.equal(list.payments.find(item => item.activation.id === free.id).stripeAction, null);
	assert.equal(creations, before);
	assert.equal(store.listProvisioningQueue(admin).filter(job => job.activationId === free.id).length, 1);
	assert.ok(store.operatorArchive(admin, free.id, granted.revision, true).archivedAt);

	// After the paid period ends, removal may win the race with automatic archival.
	// Only the fixture's paid deadline changes; cancellation came from the webhook.
	const closed = store.stripe.current(next);
	assert.equal(closed.canceled, 1);
	assert.notEqual(closed.closedAt, null);
	db.prepare('UPDATE activation_requests SET paid_through = ? WHERE id = ?').run(Date.now() - 1, next);
	const ended = store.controls(customer, next);
	assert.equal(ended.canRemove, true);
	assert.equal(ended.removeBlockedReason, null);
	assert.equal((await remove(next, ended.revision, other)).status, 404);
	assert.equal((await remove(next, ended.revision, owner)).status, 200);
	assert.equal((await request('activations/' + next, null, owner)).status, 404);
	assert.deepEqual(store.stripe.current(next), closed);
	assert.equal(cancellations, 1);
});