import { randomUUID } from 'node:crypto';
import { createModule } from 'kozz-module-maker';

export type AutomationTarget = {
	address: string;
	namespace: string;
	boundary: string;
	socketPath?: string;
	legacy: boolean;
};
export const automationEvents = [
	'chat_connection',
	'chat_ready',
	'chat_message_received',
	'chat_message_edited',
	'chat_message_deleted',
	'chat_message_reaction',
	'chat_message_receipt',
	'chat_message_submission',
	'chat_poll_vote',
	'chat_pinned_message',
	'chat_presence',
	'chat_typing',
	'chat_group_updated',
	'group_admin_changed',
	'user_joined_group',
	'user_left_group',
	'user_kicked_from_group',
	'user_removed_from_group',
	'chat_operation_failed',
	'chat_message_edit_unavailable',
] as const;

export const publicStatus = (data: any) => ({
	connected: data?.connected === true,
	registered: data?.registered === true,
	ready: data?.ready === true,
});

export class AutomationError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly code: string,
		readonly uncertain = false,
		readonly operationId?: string
	) {
		super(message);
	}
}

export function createAutomationBridge(target: AutomationTarget) {
	const name = 'kozz-automate-' + randomUUID();
	const connection = createModule({
		name,
		namespace: target.namespace,
		address: target.address,
		customSocketPath: target.socketPath,
	});
	const socket = connection.socket;
	socket.removeAllListeners('forwarded_event');
	let registered = false;
	const clients = new Set<(event: string, data: unknown) => void>();
	const subscribe = () => {
		for (const eventName of automationEvents)
			socket.emit('event_forward_request', {
				sourceId: target.boundary,
				destination: { id: name, type: 'Handler' },
				eventName,
			});
	};
	let subscribed = false;
	socket.on('introduction_ack', ({ success } = {}) => {
		registered = success === true;
		if (registered && clients.size) {
			subscribe();
			subscribed = true;
		}
	});
	socket.on('disconnect', () => {
		registered = false;
		subscribed = false;
	});
	socket.on('forwarded_event', ({ eventName, payload } = {}) => {
		if (!clients.size || !automationEvents.some(event => event === eventName))
			return;
		const data =
			eventName === 'chat_connection' ? publicStatus(payload) : (payload ?? null);
		for (const client of clients) client(eventName, data);
	});

	async function ready() {
		if (registered) return;
		await new Promise<void>((resolve, reject) => {
			const finish = (success: boolean) => {
				clearTimeout(timer);
				socket.off('introduction_ack', onAck);
				if (success) resolve();
				else
					reject(
						new AutomationError(
							503,
							'Gateway da instância indisponível.',
							'gateway_unavailable'
						)
					);
			};
			const onAck = ({ success }: { success?: boolean } = {}) =>
				finish(success === true);
			const timer = setTimeout(() => finish(false), 4000);
			socket.on('introduction_ack', onAck);
		});
	}

	return {
		ready,
		listen(onEvent: (event: string, data: unknown) => void) {
			clients.add(onEvent);
			if (registered && !subscribed) {
				subscribe();
				subscribed = true;
			}
			return () => clients.delete(onEvent);
		},
		close: () => socket.disconnect(),
		async ask<T = unknown>(
			kind: 'Boundary' | 'Gateway',
			resource: string,
			data: object = {},
			timeout = 8000
		): Promise<T> {
			await ready();
			return new Promise((resolve, reject) => {
				const id = randomUUID();
				const event = 'reply_resource/' + id;
				const timer = setTimeout(() => {
					socket.off(event, receive);
					reject(
						new AutomationError(
							504,
							'A instância excedeu o tempo de resposta.',
							'upstream_timeout',
							true
						)
					);
				}, timeout);
				const receive = ({ response, error }: any) => {
					clearTimeout(timer);
					const failure = error || response?.__kozzResourceError;
					if (failure)
						return reject(
							new AutomationError(
								failure.uncertain ? 502 : 422,
								'A operação não foi confirmada pela instância.',
								failure.code || 'upstream_error',
								failure.uncertain === true,
								failure.operationId
							)
						);
					resolve(response);
				};
				socket.once(event, receive);
				socket.emit('ask_resource', {
					requester: { id: name, type: 'Handler', namespace: target.namespace },
					responder: {
						id: kind === 'Boundary' ? target.boundary : 'Gateway',
						type: kind,
					},
					timestamp: Date.now(),
					request: { id, resource, data },
				});
			});
		},
	};
}

export type AutomationBridge = ReturnType<typeof createAutomationBridge>;
