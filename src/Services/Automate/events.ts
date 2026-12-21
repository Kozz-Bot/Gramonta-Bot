import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { AutomationError, automationEvents, type AutomationTarget } from './bridge';
import type { BridgeEntry } from './connections';
import type { AutomationGrant } from './store';

const eventPath = '/automate/v1/events';
const maxPendingBytes = 1024 * 1024;

export function attachAutomationEvents(
	server: Server,
	{
		identify,
		connectionFor,
		targetFor,
		sweep,
		dispose,
	}: {
		identify: (header?: string) => AutomationGrant;
		connectionFor: (grant: AutomationGrant) => Promise<BridgeEntry>;
		targetFor: (grant: AutomationGrant) => Promise<AutomationTarget | null>;
		sweep: () => void;
		dispose: () => void;
	}
) {
	const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
	const sessions = new Set<{
		check: () => Promise<void>;
		heartbeat: () => void;
	}>();
	const timer = setInterval(() => {
		for (const session of sessions) void session.check();
		sweep();
	}, 5000);
	timer.unref();
	const heartbeat = setInterval(() => {
		for (const session of sessions) session.heartbeat();
	}, 30_000);
	heartbeat.unref();

	server.on('upgrade', (req, socket, head) => {
		if (req.url?.split('?')[0] !== eventPath) return socket.destroy();
		socket.on('error', () => socket.destroy());
		const header = req.headers.authorization;
		let grant: AutomationGrant;
		try {
			grant = identify(header);
		} catch (error) {
			const status = error instanceof AutomationError ? error.status : 500;
			socket.end(
				`HTTP/1.1 ${status} ${status === 401 ? 'Unauthorized' : status === 403 ? 'Forbidden' : 'Internal Server Error'}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`
			);
			return;
		}
		socket.pause();
		void connectionFor(grant)
			.then(async entry => {
				await entry.connection.bridge.ready();
				if (socket.destroyed) return;
				identify(header);
				if (entry.clients >= 3 || sessions.size >= 250) {
					socket.end(
						'HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
					);
					return;
				}
				wss.handleUpgrade(req, socket, head, ws => {
					entry.clients++;
					let alive = true;
					ws.on('error', () => ws.terminate());
					ws.on('pong', () => {
						alive = true;
					});
					const send = (event: string, data: unknown) => {
						if (ws.readyState !== WebSocket.OPEN) return;
						if (ws.bufferedAmount >= maxPendingBytes)
							return ws.close(1013, 'Consumer too slow');
						const frame = JSON.stringify(
							{ event, data, timestamp: Date.now() },
							(name, value) =>
								name === 'media' &&
								value &&
								typeof value === 'object' &&
								'data' in value
									? { ...value, data: undefined }
									: value
						);
						if (ws.bufferedAmount + Buffer.byteLength(frame) > maxPendingBytes)
							return ws.close(1013, 'Consumer too slow');
						ws.send(frame);
					};
					const mayRead = () => {
						if (ws.readyState !== WebSocket.OPEN) return false;
						try {
							identify(header);
							return true;
						} catch {
							ws.close(1008, 'Access revoked');
							return false;
						}
					};
					const unsubscribe = entry.connection.bridge.listen((event, data) => {
						if (mayRead()) send(event, data);
					});
					const session = {
						async check() {
							if (!mayRead()) return;
							try {
								const target = await targetFor(grant);
								if (
									JSON.stringify(target) !== JSON.stringify(entry.connection.target)
								)
									ws.close(1012, 'Instance unavailable');
							} catch {
								ws.close(1012, 'Instance unavailable');
							}
						},
						heartbeat() {
							if (!alive) return ws.terminate();
							alive = false;
							ws.ping();
						},
					};
					sessions.add(session);
					ws.once('close', () => {
						unsubscribe();
						sessions.delete(session);
						entry.clients--;
					});
					ws.on('message', () => ws.close(1008, 'Read-only stream'));
					send('connected', {
						instanceId: grant.activationId,
						events: automationEvents,
					});
				});
				socket.resume();
			})
			.catch(() => {
				socket.end(
					'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
				);
			});
	});
	server.once('close', () => {
		clearInterval(timer);
		clearInterval(heartbeat);
		for (const client of wss.clients) client.terminate();
		wss.close();
		dispose();
	});
}
