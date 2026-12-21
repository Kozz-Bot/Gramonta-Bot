const assert = require('node:assert/strict');
const { randomBytes, createHash } = require('node:crypto');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const express = require('express');
const build = process.env.KOZZ_TEST_APP_BUILD || path.resolve(__dirname, '../dist');
const { createTenantAiPortal } = require(path.join(build, 'Services/TenantAI/web'));
const { AutomationError } = require(path.join(build, 'Services/Automate/bridge'));

test('dashboard chat and MCP share scoped tools and require one explicit approval for writes', async t => {
	const cwd = process.cwd();
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-assistant-'));
	const oldOrigin = process.env.WPP_MCP_ORIGIN;
	process.chdir(dir);
	process.env.WPP_MCP_ORIGIN = 'https://assistant.example.invalid';
	let origin = process.env.WPP_MCP_ORIGIN;
	const until = Date.now() + 60 * 60_000;
	let paid = until;
	const records = new Map([
		['alpha', { accountId: 'alice', aiEnabled: true }],
		['beta', { accountId: 'alice', aiEnabled: true }],
		['base', { accountId: 'alice', aiEnabled: false }],
		['other', { accountId: 'bob', aiEnabled: true }],
	]);
	const searches = [];
	const { readHistoryPage } = require(
		path.join(build, 'Services/Automate/history-page')
	);
	const observed = [];
	let scan = false;
	const paged = Array.from({ length: 407 }, (_, i) => ({
		chatId: '123@s.whatsapp.net',
		id: 'm' + i,
		body: 'Histórico de alpha',
	}));
	const reads = [],
		sent = [];
	const chatId = '123@s.whatsapp.net';
	const call = (id, name, args) => ({
		id,
		type: 'function',
		function: { name, arguments: JSON.stringify(args) },
	});
	const completions = [];
	let release;
	const portal = createTenantAiPortal({
		automation: {
			tenantAccess(grant) {
				const { accountId, activationId } = grant;
				return {
					record() {
						const record = records.get(activationId);
						if (record?.accountId !== accountId)
							throw new AutomationError(
								404,
								'Instância não encontrada.',
								'not_found'
							);
						const paidThrough = activationId === 'alpha' ? paid : until;
						if (paidThrough < Date.now())
							throw new AutomationError(403, 'Instância expirada.', 'expired');
						return { ...record, paidThrough };
					},
					searchChats: async (query, limit) => {
						searches.push({ activationId, query, limit });
						return [
							{
								id: chatId,
								name: 'Grupo ' + activationId,
								kind: 'contact',
								lastMessageTimestamp: 123,
							},
						];
					},
					historyPage: async (chatId, limit, before) =>
						readHistoryPage(
							{
								ask: async (kind, name, input) => {
									assert.equal(kind, 'Boundary');
									assert.equal(name, 'chat_history_page');
									assert.equal(activationId, 'alpha');
									assert.equal(input.chatId, '123@s.whatsapp.net');
									const start = input.before
										? paged.findIndex(m => m.id === input.before) + 1
										: 0;
									const messages = paged.slice(start, start + input.limit);
									return {
										messages,
										partial: false,
										nextCursor:
											start + messages.length < paged.length
												? messages.at(-1).id
												: null,
									};
								},
							},
							chatId,
							limit,
							before
						),
					history: async (chatId, limit) => {
						reads.push({ activationId, chatId, limit });
						return [
							{
								id: activationId + '-message',
								chatId,
								from: '321@lid',
								body: 'Histórico de ' + activationId,
								contact: { publicName: 'Contato' },
							},
						];
					},
					commands: () => [
						{ name: 'ping', methods: ['default'], enabled: true },
						{ name: 'ai', methods: ['default'], enabled: true },
					],
					text: async (chat, text, authorize) => {
						authorize();
						sent.push({ activationId, chat, text });
						if (text === 'Com confirmação')
							await new Promise(resolve => {
								release = resolve;
							});
						return { submitted: true };
					},
				};
			},
		},
		listInstances: account =>
			Array.from(records)
				.filter(([, record]) => record.accountId === account)
				.map(([id, record]) => ({
					activation: { id },
					aiStatus: record.aiEnabled ? 'active' : 'not_included',
				})),
		activeSession: (session, account) => session.startsWith(account + '-'),
		modelAvailable: () => true,
		complete: async ({ messages }) => {
			completions.push(messages.map(message => ({ ...message })));
			const last = messages.at(-1);
			if (scan) {
				assert.ok(messages.length < 10);
				if (last.role === 'tool') {
					const page = JSON.parse(last.content);
					observed.push(...page.messages.map(m => m.id));
					if (page.end) return { role: 'assistant', content: 'Fim da consulta' };
				}
				return {
					role: 'assistant',
					content: null,
					tool_calls: [
						call('scan' + observed.length, 'whatsapp_chat_history', {
							chatId,
							limit: 30,
							notas: 'Lidas ' + observed.length,
						}),
					],
				};
			}
			if (last.role === 'user')
				return {
					role: 'assistant',
					content: null,
					tool_calls: [
						call('search', 'whatsapp_find_chats', { query: 'Grupo', limit: 1 }),
						call('read', 'whatsapp_chat_history', { chatId }),
						call('draft', 'whatsapp_send_message', {
							chatId,
							text:
								last.content === 'Envie uma mensagem'
									? 'Agendado'
									: 'Com confirmação',
						}),
						call('duplicate', 'whatsapp_send_message', {
							chatId,
							text:
								last.content === 'Envie uma mensagem'
									? 'Agendado'
									: 'Com confirmação',
						}),
					],
				};
			return { role: 'assistant', content: 'Preparei uma prévia para revisar.' };
		},
	});
	const app = express();
	app.use(portal.mcp);
	app.use('/panel', express.json(), (req, res, next) => {
		const session = req.get('X-Test-Session') || '';
		res.locals.customer = { id: session.split('-')[0] };
		res.locals.customerToken = session;
		next();
	});
	app.use('/panel/assistant', portal.customer);
	app.use('/panel/instance/:id', portal.instance);
	const server = app.listen(0, '127.0.0.1');
	t.after(async () => {
		release?.();
		await new Promise(resolve => server.close(resolve));
		if (oldOrigin === undefined) delete process.env.WPP_MCP_ORIGIN;
		else process.env.WPP_MCP_ORIGIN = oldOrigin;
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
	});
	await once(server, 'listening');
	const local = 'http://127.0.0.1:' + server.address().port;
	origin = 'https://127.0.0.1:' + server.address().port;
	process.env.WPP_MCP_ORIGIN = origin;
	const request = async (route, { body, headers = {}, ...rest } = {}) => {
		const response = await fetch(local + route, {
			method: body === undefined ? 'GET' : 'POST',
			headers: {
				Host: new URL(origin).host,
				'Content-Type': 'application/json',
				...headers,
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			redirect: 'manual',
			...rest,
		});
		return {
			status: response.status,
			headers: response.headers,
			body: await response.json().catch(() => null),
		};
	};
	const panel = (route, body, session = 'alice-session') =>
		request('/panel/' + route, { body, headers: { 'X-Test-Session': session } });

	const routine = 'instance/alpha/routine';
	const runNow = async () => {
		let result = await panel(routine, { op: 'run' });
		assert.equal(result.status, 202);
		for (let i = 0; i < 100 && result.body.running; i++) {
			await delay(5);
			result = await panel(routine);
		}
		assert.equal(result.body.running, false);
		return result;
	};
	const cfg = {
		op: 'save',
		time: '08:00',
		zone: 'America/Sao_Paulo',
		day: null,
		prompt: 'Envie uma mensagem',
		actions: [],
	};
	assert.equal((await panel(routine, cfg, 'bob-session')).status, 404);
	assert.equal((await panel('instance/base/routine', cfg)).status, 403);
	assert.equal((await panel(routine, { ...cfg, actions: ['admin'] })).status, 400);
	assert.equal((await panel(routine, cfg)).status, 200);
	assert.equal((await panel('instance/beta/routine')).body.config, null);
	assert.equal((await runNow()).body.history[0].status, 'falha');
	assert.equal(sent.length, 0);
	assert.equal(
		(await panel(routine, { ...cfg, actions: ['whatsapp_send_message'] })).status,
		200
	);
	const routineResult = await runNow();
	assert.equal(routineResult.body.history[0].status, 'sucesso');
	assert.deepEqual(routineResult.body.history[0].chats, [chatId]);
	assert.deepEqual(sent, [
		{ activationId: 'alpha', chat: chatId, text: 'Agendado' },
	]);
	assert.equal(
		(await panel(routine + '/history', { chatId })).body.messages[0].body,
		'Histórico de alpha'
	);
	assert.equal(
		(await panel('instance/beta/routine/history', { chatId })).status,
		403
	);
	assert.match(routineResult.body.history[0].result, /histórico parcial/);
	scan = true;
	const full = await runNow();
	scan = false;
	assert.deepEqual(
		observed,
		paged.map(m => m.id)
	);
	assert.match(
		full.body.history[0].result,
		/407 mensagens · fim do histórico local/
	);
	assert.equal(
		(await panel(routine + '/history', { chatId, before: 'm29' })).body.messages[0]
			.id,
		'm30'
	);
	assert.equal(
		(await panel(routine + '/history', { chatId: '456@lid' })).status,
		403
	);
	await assert.rejects(
		readHistoryPage(
			{
				ask: async () => ({
					messages: [{ id: 'x', chatId: '456@lid' }],
					nextCursor: null,
				}),
			},
			chatId,
			30
		)
	);
	await assert.rejects(
		readHistoryPage(
			{
				ask: async () => ({
					messages: [
						{ id: 'x', chatId },
						{ id: 'x', chatId },
					],
					nextCursor: null,
				}),
			},
			chatId,
			30
		)
	);
	assert.equal((await panel(routine, { op: 'pause' })).body.due, null);
	assert.ok((await panel(routine, { op: 'resume' })).body.due);
	paid = 0;
	assert.equal((await panel(routine, { op: 'run' })).status, 403);
	assert.equal(sent.length, 1);
	const schedule = new DatabaseSync('.runtime/tenant-activation/routines.sqlite');
	schedule.exec('UPDATE routines SET due=1');
	await portal.tickRoutines();
	assert.equal(sent.length, 1);
	paid = until;
	assert.equal((await panel(routine)).body.history[0].status, 'falha');
	schedule.exec('UPDATE routines SET due=1');
	await Promise.all([portal.tickRoutines(), portal.tickRoutines()]);
	assert.equal(sent.length, 2);
	assert.equal(sent[1].activationId, 'alpha');
	schedule.close();
	sent.length = reads.length = searches.length = completions.length = 0;
	assert.equal((await panel('instance/other')).status, 404);
	assert.equal((await panel('instance/base')).status, 403);
	const want = await panel('instance/alpha/chat', {
		input: 'Leia e prepare uma resposta',
	});
	assert.equal(want.status, 200, JSON.stringify(want.body));
	assert.equal(
		want.body.messages.at(-1).content,
		'Preparei uma prévia para revisar.'
	);
	assert.equal(want.body.actions.length, 1);
	assert.equal(want.body.actions[0].status, 'pending');
	assert.equal(want.body.actions[0].chatName, 'Grupo alpha');
	assert.deepEqual(searches, [
		{ activationId: 'alpha', query: 'Grupo', limit: 1 },
		{ activationId: 'alpha', query: chatId, limit: 1 },
	]);
	assert.equal(reads.at(-1).activationId, 'alpha');
	assert.doesNotMatch(
		JSON.stringify(completions),
		/Histórico de beta|Histórico de other/
	);
	assert.equal((await panel('instance/beta')).body.messages.length, 0);
	assert.equal(
		(await panel('instance/alpha', undefined, 'alice-tab')).body.actions.length,
		0
	);
	assert.equal(sent.length, 0);
	const savePath = 'instance/alpha/conversations/save';
	const saved = await panel(savePath, {});
	assert.equal(saved.status, 200);
	const savedId = saved.body.conversationId;
	assert.ok(savedId);
	assert.deepEqual(saved.body.messages, want.body.messages);
	assert.deepEqual(
		saved.body.savedConversations.map(conversation => conversation.id),
		[savedId]
	);
	assert.equal((await panel(savePath, {})).body.conversationId, savedId);
	assert.deepEqual((await panel('instance/beta')).body.savedConversations, []);
	assert.equal(
		(await panel('instance/beta/conversations/' + savedId + '/open', {})).status,
		404
	);
	assert.equal(
		(
			await panel(
				'instance/alpha/conversations/' + savedId + '/open',
				{},
				'bob-session'
			)
		).status,
		404
	);
	const otherSession = await panel(
		'instance/alpha/conversations/' + savedId + '/open',
		{},
		'alice-tab'
	);
	assert.deepEqual(otherSession.body.messages, want.body.messages);
	assert.equal(otherSession.body.actions.length, 0);
	const rounds = completions.length;
	const confirmation = await panel('instance/alpha/chat', { input: 'Confirmo!' });
	assert.match(
		confirmation.body.messages.at(-1).content,
		/Confirmações do WhatsApp/
	);
	assert.equal(confirmation.body.actions[0].id, want.body.actions[0].id);
	assert.equal(completions.length, rounds);
	assert.equal(sent.length, 0);
	const approvalPath = 'instance/alpha/actions/' + want.body.actions[0].id;
	assert.equal(
		(await panel(approvalPath, { accept: true }, 'alice-tab')).status,
		409
	);
	assert.equal(
		(await panel(approvalPath + '/dismiss', {}, 'alice-tab')).status,
		409
	);
	assert.equal((await panel(approvalPath, { accept: true })).status, 202);
	assert.equal((await panel(approvalPath + '/dismiss', {})).status, 409);
	assert.ok(
		[409, 429].includes((await panel(approvalPath, { accept: true })).status)
	);
	release();
	await delay(30);
	assert.equal((await panel('instance/alpha')).body.actions[0].status, 'completed');
	assert.deepEqual(sent, [
		{ activationId: 'alpha', chat: chatId, text: 'Com confirmação' },
	]);
	const withoutPending = await panel('instance/alpha/chat', { input: 'Confirmo' });
	assert.match(
		withoutPending.body.messages.at(-1).content,
		/nenhuma ação aguardando/
	);
	assert.equal(sent.length, 1);
	const removed = await panel(approvalPath + '/dismiss', {});
	assert.equal(removed.status, 200);
	assert.deepEqual(removed.body.actions, []);
	const activity = await panel('instance/alpha/activity');
	assert.deepEqual(activity.body.actions, []);
	assert.equal(activity.body.messages, undefined);
	assert.equal(activity.body.savedConversations[0].id, savedId);
	assert.equal((await panel(approvalPath, { accept: true })).status, 409);
	assert.equal((await panel('instance/alpha/reset', {})).body.messages.length, 0);
	const reopened = await panel(
		'instance/alpha/conversations/' + savedId + '/open',
		{}
	);
	assert.deepEqual(reopened.body.messages, withoutPending.body.messages);
	const disk = new DatabaseSync('.runtime/tenant-activation/assistant.sqlite', {
		readOnly: true,
	});
	try {
		const stored = disk
			.prepare(
				'SELECT role, content FROM saved_messages WHERE conversation=? ORDER BY sequence'
			)
			.all(savedId);
		assert.deepEqual(
			stored.map(row => ({ ...row })),
			reopened.body.messages
		);
	} finally {
		disk.close();
	}

	const mcp = (method, params, token) =>
		request('/connect/mcp', {
			body: { jsonrpc: '2.0', id: 1, method, params },
			headers: {
				Accept: 'application/json, text/event-stream',
				...(token ? { Authorization: 'Bearer ' + token } : {}),
			},
		});
	const anon = await mcp('initialize', {});
	assert.equal(anon.status, 401);
	assert.match(
		anon.headers.get('www-authenticate'),
		/protected-resource\/wpp\/connect\/mcp/
	);
	const metadata = await request(
		'/.well-known/oauth-protected-resource/wpp/connect/mcp'
	);
	assert.equal(metadata.body.resource, origin + '/wpp/connect/mcp');
	const issuer = await request(
		'/.well-known/oauth-authorization-server/wpp/connect/oauth'
	);
	assert.deepEqual(issuer.body.code_challenge_methods_supported, ['S256']);
	const redirect = 'https://agent.example.invalid/callback';
	const client = await request('/connect/oauth/register', {
		body: { client_name: 'Agente de teste', redirect_uris: [redirect] },
	});
	assert.equal(client.status, 201);
	const verifier = randomBytes(48).toString('base64url');
	const challenge = createHash('sha256').update(verifier).digest('base64url');
	const authorize = new URLSearchParams({
		client_id: client.body.client_id,
		redirect_uri: redirect,
		response_type: 'code',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state: 'round-trip',
		resource: metadata.body.resource,
		scope: 'whatsapp.read whatsapp.actions',
	});
	const start = await request('/connect/oauth/authorize?' + authorize);
	assert.equal(start.status, 303);
	const ticket = new URL(start.headers.get('location')).searchParams.get('pedido');
	const consent = 'assistant/authorize/' + ticket;
	assert.deepEqual(
		(await panel(consent)).body.instances.map(item => item.activation.id),
		['alpha', 'beta']
	);
	assert.equal(
		(await panel(consent, { activationId: 'other', writes: true, accept: true }))
			.status,
		404
	);
	const grant = await panel(consent, {
		activationId: 'alpha',
		writes: true,
		accept: true,
	});
	const callback = new URL(grant.body.redirect);
	assert.equal(callback.searchParams.get('state'), 'round-trip');
	const grantBody = {
		client_id: client.body.client_id,
		redirect_uri: redirect,
		grant_type: 'authorization_code',
		code: callback.searchParams.get('code'),
		resource: metadata.body.resource,
	};
	const exchange = code_verifier =>
		request('/connect/oauth/token', { body: { ...grantBody, code_verifier } });
	assert.equal((await exchange('x'.repeat(64))).status, 400);
	const result = await exchange(verifier);
	assert.equal(
		result.status,
		200,
		JSON.stringify({ status: result.status, error: result.body?.error })
	);
	assert.equal((await exchange(verifier)).status, 400);
	const access = result.body.access_token;
	const init = await mcp('initialize', { protocolVersion: '2025-11-25' }, access);
	assert.equal(init.body.result.serverInfo.name, 'kozz-connect-whatsapp');
	assert.ok(
		(await mcp('tools/list', {}, access)).body.result.tools.some(
			tool => tool.name === 'whatsapp_send_message'
		)
	);
	const ask = (name, args) => mcp('tools/call', { name, arguments: args }, access);
	const history = await ask('whatsapp_chat_history', { chatId, limit: 1 });
	assert.equal(history.body.result.structuredContent.result[0].id, 'alpha-message');
	assert.equal(
		(await ask('whatsapp_chat_history', { chatId, activationId: 'other' })).body
			.result.isError,
		true
	);
	const toDismiss = await ask('whatsapp_send_message', {
		chatId,
		text: 'Excluir sem enviar',
	});
	const dismissedId = toDismiss.body.result.structuredContent.id;
	const dismissPath = 'instance/alpha/actions/' + dismissedId;
	assert.equal(
		(await panel('instance/beta/actions/' + dismissedId + '/dismiss', {})).status,
		409
	);
	assert.equal((await panel(dismissPath + '/dismiss', {})).status, 200);
	assert.equal((await panel(dismissPath, { accept: true })).status, 409);
	assert.equal(
		(await ask('whatsapp_action_status', { id: dismissedId })).body.result
			.structuredContent.status,
		'cancelled'
	);
	assert.ok(
		!(await panel('instance/alpha/activity')).body.actions.some(
			item => item.id === dismissedId
		)
	);
	const draft = await ask('whatsapp_send_message', {
		chatId,
		text: 'Revogar antes do envio',
	});
	const action = draft.body.result.structuredContent;
	assert.equal(action.status, 'pending');
	assert.equal(sent.length, 1);
	const state = await panel('instance/alpha');
	const agentId = state.body.agents[0].id;
	assert.equal(
		(await panel('instance/beta/agents/' + agentId + '/revoke', {})).status,
		404
	);
	paid = Date.now() - 1;
	assert.equal((await mcp('ping', {}, access)).status, 403);
	paid = until;
	const refresh = async token =>
		request('/connect/oauth/token', {
			body: {
				client_id: client.body.client_id,
				grant_type: 'refresh_token',
				refresh_token: token,
			},
		});
	const rotated = await refresh(result.body.refresh_token);
	assert.equal(rotated.status, 200);
	assert.equal((await refresh(result.body.refresh_token)).status, 400);
	const revoked = await panel('instance/alpha/agents/' + agentId + '/revoke', {});
	assert.equal(
		revoked.body.actions.find(item => item.id === action.id).status,
		'cancelled'
	);
	assert.equal(
		(await panel('instance/alpha/actions/' + action.id, { accept: true })).status,
		409
	);
	assert.equal((await mcp('ping', {}, rotated.body.access_token)).status, 401);
	assert.equal((await refresh(rotated.body.refresh_token)).status, 400);
	assert.equal(sent.length, 1);
});
