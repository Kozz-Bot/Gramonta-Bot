const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const express = require('express');
const { WebSocket } = require('ws');
const { createAutomationPortal } = require('../dist/Services/Automate/web');
const { parseCommandInput } = require('../dist/Services/Automate/operations');
const { io } = require('kozz-module-maker/node_modules/socket.io-client');
const { probe } = require('../dist/Services/TenantActivation/zapo-manager');
const {
	tenantCommands,
} = require('../dist/Services/TenantActivation/tenant-catalogue');

test(
	'the private gateway delivers commands to two independently running tenant bots',
	{ timeout: 35_000 },
	async t => {
		// Force an absolute socket path longer than sockaddr_un even under /tmp.
		const root = fs.mkdtempSync(
			path.join(os.tmpdir(), 'kozz-connect-routing-' + 'x'.repeat(64))
		);
		const originalDir = process.cwd();
		const app = path.resolve(__dirname, '../dist/tenant-worker.js');
		const gateway = path.resolve(
			__dirname,
			'../../../framework/kozz-gw/dist/tenant-gateway.js'
		);
		const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
			modulusLength: 2048,
		});
		const children = [];
		const sockets = [];
		const streams = [];
		let panel;
		let provider;
		async function stop(child) {
			if (child.exitCode !== null || child.signalCode !== null) return;
			const exit = once(child, 'exit');
			child.kill();
			await exit;
		}
		t.after(async () => {
			streams.forEach(socket => socket.terminate());
			if (panel) await new Promise(resolve => panel.close(resolve));
			if (provider) await new Promise(resolve => provider.close(resolve));
			sockets.forEach(socket => socket.disconnect());
			await Promise.all(children.map(stop));
			process.chdir(originalDir);
			fs.rmSync(root, { recursive: true, force: true });
		});

		fs.mkdirSync(path.join(root, 'keys'));
		fs.writeFileSync(
			path.join(root, 'keys/publickey.pem'),
			publicKey.export({ type: 'spki', format: 'pem' })
		);
		fs.writeFileSync(
			path.join(root, 'keys/privatekey.pem'),
			privateKey.export({ type: 'pkcs8', format: 'pem' })
		);
		process.chdir(root);

		function start(script, cwd, env) {
			const child = spawn(process.execPath, [script], {
				cwd,
				env,
				stdio: ['ignore', 'pipe', 'pipe'],
			});
			children.push(child);
			child.stderr.on('data', chunk => t.diagnostic(chunk.toString().trim()));
			return child;
		}
		const server = start(gateway, root, { KOZZ_CONNECT_PORT: '0' });
		const lines = createInterface({ input: server.stdout });
		const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(5_000) });
		lines.on('line', () => {});
		const address = 'ws://' + line.match(/127\.0\.0\.1:\d+/)[0];
		const ready = { connected: true, registered: true, hasQr: false, ready: true };
		const toolSteps = [];
		const toolInputs = [];
		const fakeFuel = express();
		fakeFuel.use(express.json());
		fakeFuel.post('/responses', (req, res) => {
			toolInputs.push(req.body.input);
			const step = toolSteps.shift();
			if (!step) return res.sendStatus(400);
			res.json({ id: 'response-' + toolInputs.length, output: [step] });
		});
		provider = fakeFuel.listen(0, '127.0.0.1');
		await once(provider, 'listening');
		const fuelUrl = 'http://127.0.0.1:' + provider.address().port;

		async function tenant(id, aiEnabled) {
			const cwd = path.join(root, '.runtime/tenant-activation/pairing', id, 'bot');
			fs.mkdirSync(cwd, { recursive: true });
			fs.symlinkSync(path.join(root, 'keys'), path.join(cwd, 'keys'));
			const namespace = 'tenant-' + id;
			const workerEnv = {
				GATEWAY_URL: address,
				KOZZ_NAMESPACE: namespace,
				KOZZ_TENANT_ID: id,
				KOZZ_TENANT_REVISION: '1',
				KOZZ_CONNECT_DATA_DIR: path.join(root, '.runtime/tenant-activation'),
				KOZZ_TENANT_NUMBER: aiEnabled ? '+12025550110' : '+12025550111',
				KOZZ_TENANT_PAID_THROUGH: String(Date.now() + 60_000),
				KOZZ_TENANT_AI_ENABLED: String(aiEnabled),
				FUELIX_BASE_URL: fuelUrl,
				FUELIX_API_KEY: 'mock-fuel-key',
			};
			const db = new (require('node:sqlite').DatabaseSync)(
				path.join(workerEnv.KOZZ_CONNECT_DATA_DIR, 'activations.sqlite')
			);
			db.exec(
				'CREATE TABLE IF NOT EXISTS activation_requests (id, whatsapp_number, ai_enabled, paid_through, approved_at, archived_at, revision); CREATE TABLE IF NOT EXISTS managed_zapo (activation_id)'
			);
			db.prepare('INSERT INTO activation_requests VALUES (?,?,?,?,1,NULL,1)').run(
				id,
				workerEnv.KOZZ_TENANT_NUMBER,
				Number(aiEnabled),
				Number(workerEnv.KOZZ_TENANT_PAID_THROUGH)
			);
			db.close();
			let child;
			function launch() {
				child = start(app, cwd, workerEnv);
				child.stdout.resume();
			}
			launch();
			const socket = io(address);
			sockets.push(socket);
			const boundary = 'kozz-zapo-' + id;
			const introduction = {
				name: boundary,
				role: 'boundary',
				platform: 'Baileys',
				OS: 'linux',
				namespace,
			};
			const signature = crypto.sign(
				'sha256',
				Buffer.from(JSON.stringify(introduction, undefined, '  ')),
				{
					key: privateKey,
					padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
				}
			);
			const ack = once(socket, 'introduction_ack');
			socket.emit('introduction', { ...introduction, signature });
			assert.deepEqual(await ack, [{ success: true }]);
			socket.on('ask_resource', request => {
				const resource = request.request.resource;
				if (resource === 'chat_status')
					socket.emit('reply_resource', { ...request, response: ready });
				if (resource === 'recent_chat_messages' || resource === 'group_members')
					socket.emit('reply_resource', {
						...request,
						response: resource === 'group_members' ? { matches: [] } : [],
					});
				if (resource === 'send_text') {
					socket.emit('reply_resource', {
						...request,
						response: { submitted: true, messageId: namespace },
					});
					socket.sentTexts = (socket.sentTexts || 0) + 1;
				}
			});
			const requiredHandlers = aiEnabled
				? [...tenantCommands, 'ai']
				: tenantCommands;
			const status = () => probe({ address, namespace, boundary, requiredHandlers });
			async function waitForWorker(expected) {
				for (let attempt = 0; attempt < 40; attempt++) {
					if ((await status()).botReady === expected) return;
					await delay(50);
				}
				assert.fail(`Expected worker ${namespace} readiness to become ${expected}.`);
			}
			await waitForWorker(true);
			if (!aiEnabled) {
				const status = await probe({
					address,
					namespace,
					boundary,
					requiredHandlers: ['ai'],
				});
				assert.equal(status.botReady, false);
			}
			return {
				socket,
				async stopWorker() {
					await stop(child);
					await waitForWorker(false);
				},
				async restartWorker() {
					launch();
					await waitForWorker(true);
				},
			};
		}
		const [base, ai] = await Promise.all([
			tenant('base', false),
			tenant('ai', true),
		]);
		const { socket: a } = base;
		const { socket: b } = ai;
		const replies = new Map([
			[a, []],
			[b, []],
		]);
		for (const [socket, messages] of replies)
			socket.on('reply_with_text', reply => messages.push(reply));
		const chatId = '123@g.us';
		const input = {
			id: 'same-message',
			chatId,
			to: chatId,
			from: '11@lid',
			contact: {
				id: '11@lid',
				publicName: 'Participante de teste',
				privateName: '',
				hostAdded: false,
				isBlocked: false,
				isGroup: false,
				isHostAccount: false,
			},
			timestamp: Date.now(),
			body: '!ping',
			santizedBody: '!ping',
			taggedContacts: [],
			messageType: 'TEXT',
		};
		const first = once(a, 'reply_with_text');
		a.emit('message', { ...input, namespace: 'tenant-ai' });
		assert.match((await first)[0].body, /Pong!/);
		assert.equal(replies.get(b).length, 0);
		const second = once(b, 'reply_with_text');
		b.emit('message', input);
		assert.match((await second)[0].body, /Pong!/);
		assert.equal(replies.get(a).length, 1);
		assert.equal(replies.get(b).length, 1);

		const portal = createAutomationPortal({
			activations: () => ({
				customerStatus: ({ id: account }, id) =>
					(account === 'customer-a'
						? ['base', 'ai', 'pending', 'expired']
						: []
					).includes(id)
						? {
								paidThrough:
									id === 'pending'
										? null
										: Date.now() + (id === 'expired' ? -60_000 : 60_000),
								aiEnabled: id !== 'base',
							}
						: null,
				customerZapo: () => null,
			}),
			zapo: () => ({}),
			instances: () => ({
				automationTarget: (_account, id) => ({
					address,
					namespace: 'tenant-' + id,
					boundary: 'kozz-zapo-' + id,
					legacy: false,
				}),
			}),
		});
		const appPanel = express();
		appPanel.use(express.json());
		appPanel.use(
			'/dashboard/:id',
			(req, res, next) => {
				res.locals.customer = { id: req.get('X-Test-Session') };
				next();
			},
			portal.customer
		);
		appPanel.use('/automate/v1', portal.api);
		panel = appPanel.listen(0, '127.0.0.1');
		portal.attach(panel);
		await once(panel, 'listening');
		const origin = 'http://127.0.0.1:' + panel.address().port;
		const request = async (url, { body, headers = {} } = {}) => {
			const response = await fetch(origin + url, {
				method: body ? 'POST' : 'GET',
				headers: { 'Content-Type': 'application/json', ...headers },
				body: body ? JSON.stringify(body) : undefined,
			});
			return [response.status, await response.json()];
		};
		const settings = (url, body, account = 'customer-a') =>
			request('/dashboard/' + url, {
				body,
				headers: { 'X-Test-Session': account },
			});
		const [, grant] = await settings('base/key', { action: 'rotate' });
		const [, otherGrant] = await settings('ai/key', { action: 'rotate' });
		assert.match(grant.token, /^kza_/);
		assert.notEqual(grant.token, otherGrant.token);
		assert.equal((await settings('base', undefined, 'other-account'))[0], 404);
		assert.equal((await settings('base'))[1].token, undefined);
		for (const id of ['pending', 'expired']) {
			const [status, plan] = await settings(id);
			assert.equal(status, 200);
			assert.equal(plan.canIssueKey, false);
			assert.ok(plan.commands.some(item => item.name === 'ping'));
			assert.ok(!plan.commands.some(item => item.name === 'ai'));
		}
		const api = (url, { body, key, token = grant.token } = {}) =>
			request('/automate/v1/' + url, {
				body,
				headers: {
					Authorization: 'Bearer ' + token,
					...(key ? { 'Idempotency-Key': key } : {}),
				},
			});
		assert.equal((await api('commands', { token: 'wrong' }))[0], 401);
		assert.equal((await api('status'))[1].data.ready, true);
		assert.equal(
			(await api('commands'))[1].data.some(item => item.name === 'ai'),
			false
		);
		assert.equal(
			(await api('commands', { token: otherGrant.token }))[1].data.some(
				item => item.name === 'ai'
			),
			true
		);
		const [, aiCatalogue] = await api('commands', { token: otherGrant.token });
		assert.deepEqual(aiCatalogue.data.find(item => item.name === 'ai').methods, [
			'fallback',
		]);
		assert.deepEqual(
			aiCatalogue.data.find(item => item.name === 'antitag').methods,
			['default', 'cancel', 'help']
		);
		for (const name of [
			'audio',
			'autostatus',
			'ban',
			'clima',
			'coins',
			'lembrete',
			'meme',
			'role',
			'rpg',
			'updates',
			'video',
		])
			assert.ok(
				aiCatalogue.data.some(item => item.name === name),
				'Missing ' + name
			);

		assert.equal(
			(await settings('base/commands', { name: 'ping', enabled: false }))[0],
			200
		);
		assert.equal(
			(await api('commands'))[1].data.find(item => item.name === 'ping').enabled,
			false
		);
		assert.equal(
			(await api('commands', { token: otherGrant.token }))[1].data.find(
				item => item.name === 'ping'
			).enabled,
			true
		);
		const command = { chatId, command: '!ping' };
		assert.equal(
			(await api('commands/run', { body: command, key: 'disabled' }))[1].code,
			'command_disabled'
		);
		const nextWhatsApp = once(b, 'reply_with_text');
		a.emit('message', { ...input, id: 'disabled-wa' });
		b.emit('message', input);
		await nextWhatsApp;
		await delay(120);
		assert.equal(replies.get(a).length, 1);

		await settings('base/commands', { name: 'ping', enabled: true });
		const fromApi = once(a, 'reply_with_text');
		const sent = await api('commands/run', { body: command, key: 'run' });
		assert.equal(sent[0], 200, JSON.stringify(sent));
		assert.equal(sent[1].data.status, 'handled');
		assert.match((await fromApi)[0].body, /Pong!/);
		assert.deepEqual(await api('commands/run', { body: command, key: 'run' }), sent);
		assert.equal(
			(
				await api('commands/run', {
					body: { ...command, command: '!help' },
					key: 'run',
				})
			)[1].code,
			'idempotency_conflict'
		);
		const toolAccess = portal.tenantAccess({
			accountId: 'customer-a',
			activationId: 'ai',
		});
		const scopedReply = once(b, 'reply_with_text');
		assert.equal(
			(await toolAccess.run(parseCommandInput(command), undefined, true)).status,
			'handled'
		);
		assert.match((await scopedReply)[0].body, /Pong!/);
		await assert.rejects(
			toolAccess.run(parseCommandInput({ chatId, command: '!ai' }), undefined, true),
			error => error.code === 'command_scope'
		);
		const fromWhatsApp = once(a, 'reply_with_text');
		a.emit('message', {
			...input,
			id: 'reminder-help',
			body: '!lembrete help',
			santizedBody: '!lembrete help',
		});
		assert.match((await fromWhatsApp)[0].body, /lembrete/);
		const eventHelp = once(b, 'reply_with_text');
		const event = await api('commands/run', {
			body: { chatId, command: '!evento help' },
			key: 'event-help',
			token: otherGrant.token,
		});
		assert.equal(event[1].data.status, 'handled');
		assert.match((await eventHelp)[0].body, /!evento/);
		const restricted = await api('commands/run', {
			body: { chatId, command: '!coins' },
			key: 'coins',
		});
		assert.equal(restricted[0], 503);
		assert.equal(restricted[1].code, 'command_integration_required');
		const send = { chatId, text: 'Test' };
		assert.equal((await api('messages', { body: send }))[0], 400);
		const delivery = await api('messages', { body: send, key: 'send' });
		assert.equal(delivery[1].data.messageId, 'tenant-base');
		assert.deepEqual(await api('messages', { body: send, key: 'send' }), delivery);
		assert.equal(a.sentTexts, 1);
		assert.equal(b.sentTexts, undefined);

		const eventStream = new WebSocket(
			origin.replace('http', 'ws') + '/automate/v1/events',
			{
				headers: { Authorization: 'Bearer ' + grant.token },
			}
		);
		streams.push(eventStream);
		const [connected] = await once(eventStream, 'message');
		assert.equal(JSON.parse(connected).data.instanceId, 'base');
		// The private gateway registers forwarding subscriptions asynchronously.
		await delay(5300);
		const nextEvent = once(eventStream, 'message');
		const emitEvent = (socket, id) =>
			socket.emit('forward_event', {
				eventName: 'chat_message_received',
				payload: { id, chatId, media: { mimeType: 'image/png', data: 'base64' } },
			});
		emitEvent(b, 'wrong-namespace');
		emitEvent(a, 'same-namespace');
		const [raw] = await nextEvent;
		assert.deepEqual(JSON.parse(raw).data, {
			id: 'same-namespace',
			chatId,
			media: { mimeType: 'image/png' },
		});
		const closed = once(eventStream, 'close');
		await settings('base/key', { action: 'revoke' });
		assert.equal((await api('commands'))[0], 401);
		emitEvent(a, 'after-revocation');
		assert.equal((await closed)[0], 1008);
		assert.equal((await api('commands', { token: otherGrant.token }))[0], 200);

		const tool = (name, args) => ({
			type: 'function_call',
			call_id: name,
			name,
			arguments: JSON.stringify(args),
		});
		const catalogue = tool('chat_list_commands', { module: '' });
		const execute = (module, method = 'default') =>
			tool('chat_execute_command', {
				module,
				method,
				immediateArg: '',
				namedArgs: '{}',
				recipientIds: [],
			});
		async function askAi(id, steps, fromHostAccount = false) {
			const start = toolInputs.length;
			const final = 'Fim do teste ' + id;
			toolSteps.push(...steps, {
				type: 'message',
				content: [{ type: 'output_text', text: final }],
			});
			const completed = new Promise(resolve => {
				const onReply = ({ body }) => {
					if (body !== final) return;
					b.off('reply_with_text', onReply);
					resolve();
				};
				b.on('reply_with_text', onReply);
			});
			const body = '!ai execute os comandos de teste';
			b.emit('message', {
				...input,
				id,
				body,
				santizedBody: body,
				fromHostAccount,
				namespace: 'tenant-base',
			});
			await completed;
			return toolInputs.slice(start + 1).map(round => round[0].output);
		}
		const baseReplyCount = replies.get(a).length;
		const aiReplyCount = replies.get(b).length;
		const [memberCatalogue, pong, denied] = await askAi('member', [
			catalogue,
			execute('ping'),
			execute('ban', 'list'),
		]);
		assert.ok(JSON.parse(memberCatalogue).some(item => item.name === 'ping'));
		assert.ok(!JSON.parse(memberCatalogue).some(item => item.name === 'ban'));
		assert.match(JSON.parse(pong).replies[0], /Pong!/);
		assert.match(denied, /Apenas a conta dona/);
		assert.ok(
			replies
				.get(b)
				.slice(aiReplyCount)
				.some(reply => /Pong!/.test(reply.body) && reply.chatId === chatId)
		);

		const [ownerCatalogue, bans, updates] = await askAi(
			'host',
			[catalogue, execute('ban', 'list'), execute('updates', 'listar')],
			true
		);
		assert.ok(JSON.parse(ownerCatalogue).some(item => item.name === 'ban'));
		assert.ok(!JSON.parse(ownerCatalogue).some(item => item.name === 'updates'));
		assert.equal(JSON.parse(bans).status, 'completed');
		assert.match(updates, /infraestrutura/);
		assert.equal(replies.get(a).length, baseReplyCount);

		async function ping(socket, id) {
			const reply = once(socket, 'reply_with_text', {
				signal: AbortSignal.timeout(5_000),
			});
			const from = '22@lid'; // Independent participant, not subject to the earlier !ping cooldown.
			socket.emit('message', {
				...input,
				id,
				from,
				contact: { ...input.contact, id: from },
				timestamp: Date.now(),
			});
			assert.match((await reply)[0].body, /Pong!/);
		}
		await base.stopWorker();
		const aiBeforeRestart = replies.get(b).length;
		await ping(b, 'base-offline');
		assert.equal(replies.get(a).length, baseReplyCount);
		await base.restartWorker();
		await ping(a, 'base-restarted');
		assert.equal(replies.get(a).length, baseReplyCount + 1);
		assert.equal(replies.get(b).length, aiBeforeRestart + 1);
	}
);
