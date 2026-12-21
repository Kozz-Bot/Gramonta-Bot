const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const express = require('express');
const { AutomationError } = require('../dist/Services/Automate/bridge');
const { createAutomationStore } = require('../dist/Services/Automate/store');
const { registerAutomatedModule } = require('../dist/Services/Automate/runtime');
const { createAutomationPortal } = require('../dist/Services/Automate/web');

const chatId = '123@g.us';
const send = { chatId, text: 'Mensagem de teste' };
const poll = { chatId, name: 'Horário', options: ['Manhã', 'Tarde'] };

async function setup(t, { onAsk, beforeFinish, legacy = false } = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), 'kozz-automate-rest-'));
	const store = createAutomationStore(path.join(dir, 'automate.sqlite'));
	const claim = t.mock.method(store, 'claim');
	const finish = store.finish;
	const persist = t.mock.method(store, 'finish', (...args) => {
		beforeFinish?.();
		return finish(...args);
	});
	const accounts = new Map([
		['a', { accountId: 'customer-a', paidThrough: Date.now() + 60_000 }],
		['b', { accountId: 'customer-b', paidThrough: Date.now() + 60_000 }],
	]);
	const rotate = activationId =>
		store.rotate({ activationId, accountId: accounts.get(activationId).accountId })
			.token;
	const tokens = { a: rotate('a'), b: rotate('b') };
	const calls = [];
	const portal = createAutomationPortal({
		activations: () => ({
			customerStatus: ({ id }, activationId) => {
				const account = accounts.get(activationId);
				return account?.accountId === id ? account : null;
			},
			customerZapo: () => null,
		}),
		instances: () => ({
			automationTarget: (_accountId, namespace) => ({
				address: 'ws://127.0.0.1',
				namespace,
				boundary: 'zapo',
				legacy,
			}),
		}),
		zapo: () => ({}),
		openStore: () => store,
		connect: ({ namespace }) => ({
			close() {},
			async ask(kind, resource, args, timeout) {
				calls.push({ namespace, kind, resource, args, timeout });
				return onAsk
					? onAsk({ namespace, kind, resource, args })
					: { submitted: true, messageId: 'msg-' + namespace };
			},
		}),
	});
	const app = express();
	app.use('/automate/v1', portal.api);
	const server = app.listen(0, '127.0.0.1');
	portal.attach(server);
	t.after(async () => {
		await new Promise(resolve => server.close(resolve));
		rmSync(dir, { recursive: true, force: true });
	});
	await once(server, 'listening');
	async function post(route, body, key, token = tokens.a) {
		const response = await fetch(
			`http://127.0.0.1:${server.address().port}/automate/v1/${route}`,
			{
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					Authorization: 'Bearer ' + token,
					...(key === undefined ? {} : { 'Idempotency-Key': key }),
				},
				body: typeof body === 'string' ? body : JSON.stringify(body),
			}
		);
		return { status: response.status, body: await response.json() };
	}
	return { accounts, calls, claim, persist, post, rotate, tokens };
}

test('Automate POST retains status, validation and the path and JSON fingerprint', async t => {
	const { calls, post } = await setup(t);
	for (const key of [undefined, 'bad key', 'a'.repeat(129)])
		assert.equal(
			(await post('messages', send, key)).body.code,
			'idempotency_required'
		);
	const malformed = await post('messages', '{', 'malformed');
	assert.equal(malformed.status, 400);
	assert.equal(malformed.body.code, 'invalid_body');
	const invalid = await post('messages', { chatId, text: ' ' }, 'invalid');
	assert.equal(invalid.status, 400);
	assert.equal(invalid.body.code, 'invalid_text');
	assert.deepEqual(
		await post('messages', { chatId, text: ' ' }, 'invalid'),
		invalid
	);
	assert.equal(calls.length, 0);
	const first = await post('messages', send, 'send-1');
	assert.deepEqual(first, {
		status: 200,
		body: { data: { submitted: true, messageId: 'msg-a' } },
	});
	assert.deepEqual(
		await post('messages', JSON.stringify(send, null, 2), 'send-1'),
		first
	);
	for (const conflict of [
		await post('messages', { text: send.text, chatId }, 'send-1'),
		await post('polls', send, 'send-1'),
		await post('messages', { ...send, text: 'Outro texto' }, 'send-1'),
	]) {
		assert.equal(conflict.status, 409);
		assert.equal(conflict.body.code, 'idempotency_conflict');
	}
	const submitted = await post('polls', poll, 'poll-1');
	assert.equal(submitted.status, 200);
	assert.deepEqual(await post('polls', poll, 'poll-1'), submitted);
	assert.deepEqual(calls, [
		{
			namespace: 'a',
			kind: 'Boundary',
			resource: 'send_text',
			args: { chatId, body: send.text },
			timeout: 40_000,
		},
		{
			namespace: 'a',
			kind: 'Boundary',
			resource: 'send_poll',
			args: { ...poll, selectableCount: undefined },
			timeout: 65_000,
		},
	]);
});

test('Automate POST authorizes even cached responses and scopes keys to each instance', async t => {
	const { accounts, calls, claim, post, rotate, tokens } = await setup(t);
	assert.equal(
		(await post('messages', send, 'same-key')).body.data.messageId,
		'msg-a'
	);
	assert.equal(
		(await post('messages', send, 'same-key', tokens.b)).body.data.messageId,
		'msg-b'
	);
	accounts.get('a').paidThrough = 1;
	const inactive = await post('messages', send, 'same-key');
	assert.equal(inactive.status, 403);
	assert.equal(inactive.body.code, 'instance_inactive');
	accounts.get('a').paidThrough = Date.now() + 60_000;
	const newToken = rotate('a');
	const revoked = await post('messages', send, 'same-key');
	assert.equal(revoked.status, 401);
	assert.equal(revoked.body.code, 'invalid_key');
	assert.equal(claim.mock.callCount(), 2);
	assert.equal(
		(await post('messages', send, 'same-key', newToken)).body.data.messageId,
		'msg-a'
	);
	assert.deepEqual(
		calls.map(item => item.namespace),
		['a', 'b']
	);
});

test('Automate POST rejects a concurrent duplicate and replays an uncertain upstream result', async t => {
	const submitted = Promise.withResolvers();
	const outcome = Promise.withResolvers();
	const { calls, post } = await setup(t, {
		onAsk() {
			submitted.resolve();
			return outcome.promise;
		},
	});
	const request = post('messages', send, 'pending');
	await submitted.promise;
	try {
		const pending = await post('messages', send, 'pending');
		assert.equal(pending.status, 409);
		assert.equal(pending.body.code, 'idempotency_pending');
		assert.equal(pending.body.uncertain, true);
	} finally {
		outcome.reject(
			new AutomationError(
				504,
				'Sem confirmação.',
				'upstream_timeout',
				true,
				'test-op'
			)
		);
	}
	const result = await request;
	assert.deepEqual(result, {
		status: 504,
		body: {
			error: 'Sem confirmação.',
			code: 'upstream_timeout',
			uncertain: true,
			operationId: 'test-op',
		},
	});
	assert.deepEqual(await post('messages', send, 'pending'), result);
	assert.equal(calls.length, 1);
});

test('Automate POST reports uncertainty if recording the result fails after submission', async t => {
	const { calls, persist, post } = await setup(t, {
		beforeFinish() {
			throw new Error('simulated SQLite write failure');
		},
	});
	const initial = await post('messages', send, 'unconfirmed');
	assert.equal(initial.status, 409);
	assert.equal(initial.body.code, 'idempotency_uncertain');
	assert.equal(initial.body.uncertain, true);
	assert.deepEqual(await post('messages', send, 'unconfirmed'), initial);
	assert.equal(persist.mock.callCount(), 1);
	assert.equal(calls.length, 1);
});

test('Automate POST replays a command result without calling the handler twice', async t => {
	const executeCommand = t.mock.fn(async () => ({ executed: true }));
	registerAutomatedModule({
		name: 'ping',
		commandMethods: { fallback: {} },
		socket: { connected: true },
		use() {},
		executeCommand,
	});
	const { calls, post } = await setup(t, {
		legacy: true,
		onAsk({ kind, resource }) {
			assert.equal(kind, 'Gateway');
			if (resource === 'resolve_command')
				return { module: 'ping', method: 'fallback' };
			assert.equal(resource, 'all_boundaries');
			return [{ id: 'synthetic-boundary', boundary: { name: 'zapo' } }];
		},
	});
	const body = { chatId, command: '!ping' };
	const reply = await post('commands/run', body, 'command-1');
	assert.deepEqual(reply, {
		status: 200,
		body: { data: { command: 'ping', method: 'fallback', status: 'handled' } },
	});
	assert.deepEqual(await post('commands/run', body, 'command-1'), reply);
	assert.equal(executeCommand.mock.callCount(), 1);
	assert.deepEqual(calls.map(call => call.resource).sort(), [
		'all_boundaries',
		'resolve_command',
	]);
});
