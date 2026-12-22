const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { WebSocket } = require('ws');
const { io } = require('kozz-module-maker/node_modules/socket.io-client');
const { createAutomationStore } = require('../dist/Services/Automate/store');
const { createAutomationPortal } = require('../dist/Services/Automate/web');
const gateway = '../../../framework/kozz-gw';
const { Server } = require(gateway + '/node_modules/socket.io');
const { registerSocketEventHandlers } = require(gateway + '/dist/Events/Handling');
const { getHandler } = require(gateway + '/dist/Handlers');
const { getBoundaryByName } = require(gateway + '/dist/Boundaries');

const eventName = 'chat_message_received';
const boundary = 'synthetic-zapo';
const signal = () => ({ signal: AbortSignal.timeout(4000) });

async function until(condition, message, timeout = 8000) {
	const deadline = Date.now() + timeout;
	do {
		const result = condition();
		if (result) return result;
		await delay(20);
	} while (Date.now() < deadline);
	assert.fail(message);
}

async function listen(server) {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening', signal());
	return `ws://127.0.0.1:${server.address().port}`;
}

async function setup(t, { realGateway = false, clock = Date.now } = {}) {
	const root = fs.mkdtempSync(path.join(tmpdir(), 'kozz-automate-events-'));
	const store = createAutomationStore(path.join(root, 'automate.sqlite'));
	const cwd = process.cwd();
	const panels = [];
	const boundaryClients = [];
	let ioServer;
	const panel = createServer();
	t.after(async () => {
		try {
			panels.forEach(ws => ws.terminate());
			await new Promise(resolve => panel.close(resolve));
			boundaryClients.forEach(socket => socket.disconnect());
			if (ioServer) await ioServer.close();
		} finally {
			process.chdir(cwd);
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	const streams = new Map();
	const bridges = new Map();
	let address;
	let openBoundary;
	if (realGateway) {
		const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
			modulusLength: 2048,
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
		const server = createServer();
		ioServer = new Server(server);
		ioServer.on('connection', socket => {
			registerSocketEventHandlers(socket, false);
			socket.on('introduction', ({ role, namespace }) => {
				if (role === 'handler' && getHandler(socket.id))
					bridges.set(namespace, socket);
			});
		});
		address = await listen(server);
		openBoundary = async namespace => {
			const socket = io(address, { forceNew: true, reconnection: false });
			boundaryClients.push(socket);
			const introduction = {
				name: boundary,
				role: 'boundary',
				namespace,
				OS: 'linux',
			};
			const signature = crypto
				.sign('sha256', Buffer.from(JSON.stringify(introduction, undefined, '  ')), {
					key: privateKey,
					padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
				})
				.toString('base64');
			const ack = once(socket, 'introduction_ack', signal());
			socket.emit('introduction', { ...introduction, signature });
			assert.deepEqual(await ack, [{ success: true }]);
			return socket;
		};
	}

	const grants = ['a', 'b'].map(activationId => ({
		activationId,
		accountId: `customer-${activationId}`,
	}));
	const tokens = Object.fromEntries(
		grants.map(grant => [grant.activationId, store.rotate(grant).token])
	);
	const expiry = { a: clock() + 60000, b: clock() + 120000 };
	const portal = createAutomationPortal({
		clock,
		activations: () => ({
			customerStatus: ({ id }, activationId) =>
				grants.some(
					grant => grant.activationId === activationId && grant.accountId === id
				)
					? { paidThrough: expiry[activationId] }
					: null,
			customerZapo: () => null,
		}),
		instances: () => ({
			automationTarget: (_accountId, namespace) => ({
				address: address ?? 'ws://127.0.0.1',
				namespace,
				boundary,
				legacy: false,
			}),
		}),
		zapo: () => ({}),
		openStore: () => store,
		...(realGateway
			? {}
			: {
					connect({ namespace }) {
						const listeners = new Set();
						streams.set(namespace, listeners);
						return {
							async ready() {},
							listen(listener) {
								listeners.add(listener);
								return () => listeners.delete(listener);
							},
							close() {},
						};
					},
				}),
	});
	portal.attach(panel);
	const origin = await listen(panel);
	function connect(id) {
		const ws = new WebSocket(origin + '/automate/v1/events', {
			headers: { Authorization: 'Bearer ' + tokens[id] },
		});
		panels.push(ws);
		return ws;
	}
	async function subscribe(id) {
		const ws = connect(id);
		const seen = [];
		ws.on('message', frame => seen.push(JSON.parse(frame.toString())));
		await once(ws, 'message', signal());
		assert.equal(seen[0].event, 'connected');
		assert.equal(seen[0].data.instanceId, id);
		return { ws, seen, ids: () => seen.slice(1).map(frame => frame.data.id) };
	}
	return {
		panel,
		bridges,
		connect,
		subscribe,
		openBoundary,
		expiry,
		revoke: id => store.revoke(grants.find(grant => grant.activationId === id)),
		publish(id, payload) {
			for (const listener of streams.get(id)) listener(eventName, payload);
		},
		listenerCount: id => streams.get(id)?.size,
	};
}

test(
	'Automate events restore subscriptions after reconnect, isolate homonymous boundaries and revoke only one stream',
	{ timeout: 25_000 },
	async t => {
		const { bridges, connect, openBoundary, subscribe, revoke } = await setup(t, {
			realGateway: true,
		});
		const [a, b] = await Promise.all([openBoundary('a'), openBoundary('b')]);
		const [readerA, readerB] = await Promise.all([subscribe('a'), subscribe('b')]);
		const subscribed = socket =>
			getHandler(socket.id)?.listeners.some(
				listener => listener.eventName === eventName
			);
		await until(
			() => subscribed(bridges.get('a')) && subscribed(bridges.get('b')),
			'Initial subscriptions missing'
		);
		const publish = (socket, id) =>
			socket.emit('forward_event', {
				eventName,
				payload: {
					id,
					media: { mimeType: 'image/png', data: 'not-for-the-stream' },
				},
			});
		publish(a, 'a-before');
		publish(b, 'b-before');
		await until(
			() => readerA.ids().includes('a-before') && readerB.ids().includes('b-before'),
			'Initial events missing'
		);
		assert.deepEqual(readerA.seen[1].data.media, { mimeType: 'image/png' });

		const oldBridge = bridges.get('a');
		const bridgeB = bridges.get('b');
		oldBridge.conn.close(); // Break the transport so the real Socket.IO client reconnects.
		const newBridge = await until(() => {
			const socket = bridges.get('a');
			return socket !== oldBridge && socket;
		}, 'Automate bridge did not reconnect');
		assert.equal(getHandler(oldBridge.id), undefined);
		assert.equal(bridges.get('b'), bridgeB);
		assert.equal(subscribed(bridgeB), true);
		publish(b, 'b-during-reconnect');
		await until(
			() => readerB.ids().includes('b-during-reconnect'),
			'B stopped while A reconnected'
		);
		await until(() => subscribed(newBridge), 'A did not restore its subscriptions');

		const oldBoundaryId = a.id;
		const replacement = await openBoundary('a');
		assert.notEqual(replacement.id, oldBoundaryId);
		const oldServerSocket = oldBridge.nsp.sockets.get(oldBoundaryId);
		assert.ok(oldServerSocket);
		const disconnected = once(oldServerSocket, 'disconnect', signal());
		a.disconnect();
		await disconnected;
		assert.equal(getBoundaryByName(boundary, 'a').id, replacement.id);
		assert.equal(getBoundaryByName(boundary, 'b').id, b.id);
		publish(replacement, 'a-after');
		publish(b, 'b-after');
		await until(
			() => readerA.ids().includes('a-after') && readerB.ids().includes('b-after'),
			'Events missing after reconnection'
		);
		assert.deepEqual(readerA.ids(), ['a-before', 'a-after']);
		assert.deepEqual(readerB.ids(), ['b-before', 'b-during-reconnect', 'b-after']);

		const revoked = once(readerA.ws, 'close', signal());
		revoke('a');
		publish(replacement, 'a-after-revocation');
		publish(b, 'b-after-revocation');
		assert.equal((await revoked)[0], 1008);
		await until(
			() => readerB.ids().includes('b-after-revocation'),
			'Revoking A interrupted B'
		);
		assert.deepEqual(readerA.ids(), ['a-before', 'a-after']);
		assert.deepEqual(readerB.ids(), [
			'b-before',
			'b-during-reconnect',
			'b-after',
			'b-after-revocation',
		]);
		const denied = connect('a');
		const [, response] = await once(denied, 'unexpected-response', signal());
		assert.equal(response.statusCode, 401);
		response.resume();
		denied.on('error', () => {});
		denied.terminate();
	}
);

test(
	'Automate disconnects only the slow consumer before enqueuing an oversized backlog',
	{ timeout: 8000 },
	async t => {
		const { panel, subscribe, publish, listenerCount } = await setup(t);
		const upgrade = once(panel, 'upgrade', signal());
		const slow = await subscribe('a');
		const [, transport] = await upgrade;
		const fast = await subscribe('a');
		const closed = once(slow.ws, 'close', signal());
		transport.cork();
		try {
			// Stall just the server socket for the slow reader without depending on OS buffer sizes.
			const first = { id: 'fits', text: 'x'.repeat(600_000) };
			publish('a', first);
			assert.ok(transport.writableLength >= first.text.length);
			await until(
				() => fast.ids().includes('fits'),
				'The fast reader did not drain the first frame'
			);
			const pending = transport.writableLength;
			publish('a', { id: 'would-overflow', text: 'é'.repeat(300_000) });
			// Only the close frame (not the payload) may be added to the slow queue.
			assert.ok(transport.writableLength < pending + 128);
		} finally {
			transport.uncork();
		}
		assert.equal((await closed)[0], 1013);
		await until(() => listenerCount('a') === 1, 'Slow reader was not removed');
		publish('a', { id: 'continued' });
		await until(
			() => fast.ids().includes('continued'),
			'Slow reader interrupted the fast reader'
		);
		assert.deepEqual(slow.ids(), ['fits']);
		assert.deepEqual(fast.ids(), ['fits', 'would-overflow', 'continued']);
	}
);

test('an open stream loses access at expiry, renewal reconnects only that tenant', async t => {
	let now = 100;
	const { subscribe, publish, expiry } = await setup(t, { clock: () => now });
	const a = await subscribe('a');
	const b = await subscribe('b');
	now = expiry.a;
	const closed = once(a.ws, 'close', signal());
	publish('a', { id: 'denied' });
	publish('b', { id: 'allowed' });
	assert.equal((await closed)[0], 1008);
	await until(() => b.ids().length);
	assert.deepEqual(a.ids(), []);
	assert.deepEqual(b.ids(), ['allowed']);
	expiry.a = now + 1000;
	const renewed = await subscribe('a');
	publish('a', { id: 'new' });
	await until(() => renewed.ids().length);
	assert.deepEqual(renewed.ids(), ['new']);
});
