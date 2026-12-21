import { AutomationError } from './error';

type Reply = { status: number; body: object };

export type RequestRepository = {
	claim(
		activationId: string,
		key: string,
		fingerprint: string
	): { state: 'new' | 'unresolved' | 'conflict' } | ({ state: 'done' } & Reply);
	finish(activationId: string, key: string, status: number, body: object): void;
};

export function createRequestExecutor(
	repository: () => RequestRepository,
	errorResponse: (error: unknown) => Reply
) {
	// A claim with no local execution is unconfirmed, not proof that the effect failed.
	const running = new Set<string>();
	const uncertain = () =>
		new AutomationError(
			409,
			'Não foi possível confirmar a operação. Verifique o destino antes de tentar com outra chave.',
			'idempotency_uncertain',
			true
		);
	async function invoke(
		operation: () => unknown | Promise<unknown>
	): Promise<Reply> {
		try {
			return { status: 200, body: { data: (await operation()) ?? null } };
		} catch (error) {
			return errorResponse(error);
		}
	}
	return async function execute(
		request: { activationId: string; key: string; fingerprint: string } | null,
		operation: () => unknown | Promise<unknown>
	): Promise<Reply> {
		if (!request) return invoke(operation);
		const { activationId, key, fingerprint } = request;
		const store = repository();
		const previous = store.claim(activationId, key, fingerprint);
		if (previous.state === 'conflict')
			throw new AutomationError(
				409,
				'O identificador já está associado a uma operação.',
				'idempotency_conflict'
			);
		if (previous.state === 'done')
			return { status: previous.status, body: previous.body };
		const owner = JSON.stringify([activationId, key]);
		if (previous.state === 'unresolved') {
			if (!running.has(owner)) throw uncertain();
			throw new AutomationError(
				409,
				'O identificador já está associado a uma operação.',
				'idempotency_pending',
				true
			);
		}
		running.add(owner);
		try {
			const reply = await invoke(operation);
			try {
				store.finish(activationId, key, reply.status, reply.body);
			} catch {
				// Never retry the effect or write a replacement result after a failed finish.
				throw uncertain();
			}
			return reply;
		} finally {
			running.delete(owner);
		}
	};
}
