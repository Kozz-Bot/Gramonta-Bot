import { randomUUID } from 'node:crypto';
// Callers supply the identity resolved by their server-side authentication.
export type Actor = { id: string; role: 'customer' | 'operator' };
export type Activation = {
	id: string;
	accountId: string;
	whatsappNumber: string;
	aiEnabled: 0 | 1;
	createdAt: number;
	approvedAt: number | null;
	approvedBy: string | null;
	paidThrough: number | null;
	archivedAt: number | null;
	replacedBy: string | null;
	revision: number;
};
export type ProvisioningJob = {
	id: string;
	activationId: string;
	accountId: string;
	whatsappNumber: string;
	aiEnabled: boolean;
	createdAt: number;
	paidThrough: number;
	revision: number;
};
type ErrorCode =
	| 'forbidden'
	| 'invalid_number'
	| 'not_found'
	| 'number_changed'
	| 'plan_changed'
	| 'number_taken'
	| 'billing_conflict'
	| 'already_approved'
	| 'archived'
	| 'replaced'
	| 'stale_instance'
	| 'invalid_plan'
	| 'invalid_account'
	| 'invalid_filter'
	| 'invalid_revision'
	| 'invalid_paid_through';

export class ActivationError extends Error {
	constructor(
		readonly code: ErrorCode,
		message: string
	) {
		super(message);
	}
}

export const requireRole = (actor: Actor, role: Actor['role']) => {
	if (actor?.role !== role || typeof actor.id !== 'string' || !actor.id.trim())
		throw new ActivationError('forbidden', 'Acesso não autorizado.');
	return actor.id;
};

export const normalizeNumber = (input: string) => {
	const number = typeof input === 'string' && input.trim().replace(/[ ().-]/g, '');
	if (!number || !/^\+[1-9]\d{7,14}$/.test(number))
		throw new ActivationError(
			'invalid_number',
			'Informe o número com código do país e DDD.'
		);
	return number;
};

type Repository = {
	transaction<T>(action: () => T): T;
	now(): number;
	requestById(id: string): Activation;
	editableRequest(id: string, revision: number): Activation;
	checkAvailable(account: string, number: string, approved: boolean): void;
	queued(id: string): ProvisioningJob | undefined;
	taken(number: string): boolean;
	stripeManaged(id: string): boolean;
	stripeCanceled(id: string): boolean;
	stripeOpen(id: string): boolean;
	changeRequest(number: string, ai: number, id: string): void;
	updateSubscription(ai: number, through: number, id: string): void;
	resetPairing(id: string): void;
	setArchived(at: number | null, replacement: string | null, id: string): void;
	createRequest(
		id: string,
		account: string,
		number: string,
		ai: number,
		at: number
	): void;
	approveRequest(at: number, operator: string, through: number, id: string): void;
	enqueue(id: string, activationId: string, at: number): void;
};
export function activationOperations({
	transaction,
	now,
	requestById,
	editableRequest,
	checkAvailable,
	queued,
	taken,
	stripeManaged,
	stripeOpen,
	stripeCanceled,
	changeRequest,
	updateSubscription,
	resetPairing,
	setArchived,
	createRequest,
	approveRequest,
	enqueue,
}: Repository) {
	const deadline = (value: number) => {
		if (!Number.isSafeInteger(value) || value <= now())
			throw new ActivationError(
				'invalid_paid_through',
				'Informe uma vigência futura para o pagamento.'
			);
		return value;
	};

	return {
		operatorEdit(
			actor: Actor,
			id: string,
			revision: number,
			input: {
				number: string;
				aiEnabled: boolean;
				paidThrough?: number;
				replaceNumber: boolean;
			}
		) {
			requireRole(actor, 'operator');
			const number = normalizeNumber(input.number);
			const aiEnabled = input.aiEnabled ? 1 : 0;
			return transaction(() => {
				const request = editableRequest(id, revision);
				if (stripeManaged(id))
					throw new ActivationError('billing_conflict', 'Esta assinatura é gerenciada pelo Stripe.');
				if (request.archivedAt !== null)
					throw new ActivationError('archived', 'Restaure a instância para editar.');
				const changedNumber = request.whatsappNumber !== number;
				const approved = request.approvedAt !== null;
				if (changedNumber) checkAvailable(request.accountId, number, approved);
				if (!approved) {
					if (changedNumber || aiEnabled !== request.aiEnabled)
						changeRequest(number, aiEnabled, id);
					return requestById(id);
				}
				const paidThrough =
					input.paidThrough === undefined
						? request.paidThrough!
						: deadline(input.paidThrough);
				if (!changedNumber) {
					if (
						aiEnabled !== request.aiEnabled ||
						paidThrough !== request.paidThrough
					) {
						updateSubscription(aiEnabled, paidThrough, id);
						resetPairing(id);
					}
					return requestById(id);
				}
				if (!input.replaceNumber)
					throw new ActivationError(
						'number_changed',
						'Confirme o novo pareamento para trocar o número.'
					);
				const at = now();
				const replacement = randomUUID();
				// Each approved number keeps its own session directory and external grants.
				setArchived(at, replacement, id);
				createRequest(replacement, request.accountId, number, aiEnabled, at);
				approveRequest(
					request.approvedAt!,
					request.approvedBy!,
					paidThrough,
					replacement
				);
				enqueue(randomUUID(), replacement, at);
				return requestById(replacement);
			});
		},
		operatorArchive(actor: Actor, id: string, revision: number, archive: boolean) {
			requireRole(actor, 'operator');
			return transaction(() => {
				const request = editableRequest(id, revision);
				if (!archive && stripeCanceled(id))
					throw new ActivationError('billing_conflict', 'A assinatura terminou. Crie uma nova instância.');
				if (archive && (stripeOpen(id) || (stripeManaged(id) && (request.paidThrough ?? 0) > now())))
				throw new ActivationError('billing_conflict', 'Encerre a assinatura no Stripe e aguarde o fim da vigência antes de arquivar.');
				if ((request.archivedAt !== null) === archive) return request;
				if (!archive && request.replacedBy)
					throw new ActivationError(
						'replaced',
						'A vigência foi transferida para o novo número.'
					);
				if (!archive)
					checkAvailable(
						request.accountId,
						request.whatsappNumber,
						request.approvedAt !== null
					);
				setArchived(archive ? now() : null, null, id);
				if (!archive) resetPairing(id);
				return requestById(id);
			});
		},

		approve(
			actor: Actor,
			requestId: string,
			expectedNumber: string,
			paidThrough: number,
			expectedAi = false,
			expectedRevision?: number
		) {
			const operatorId = requireRole(actor, 'operator');
			const number = normalizeNumber(expectedNumber);
			return transaction(() => {
				const request = requestById(requestId);
				if (stripeManaged(requestId))
					throw new ActivationError('billing_conflict', 'Esta assinatura é gerenciada pelo Stripe.');
				if (request.archivedAt !== null)
					throw new ActivationError(
						'archived',
						'Restaure a instância para aprovar.'
					);
				if (expectedRevision !== undefined && request.revision !== expectedRevision)
					throw new ActivationError(
						'stale_instance',
						'A instância mudou. Abra os detalhes novamente.'
					);
				if (request.whatsappNumber !== number)
					throw new ActivationError(
						'number_changed',
						'O número mudou. Confira o pedido novamente.'
					);
				if (Boolean(request.aiEnabled) !== expectedAi)
					throw new ActivationError(
						'plan_changed',
						'O plano mudou. Confira o pedido novamente.'
					);
				if (request.approvedAt !== null) {
					const job = queued(request.id);
					if (!job)
						throw new Error('Pedido aprovado sem trabalho de provisionamento.');
					return { request, job };
				}
				if (taken(number))
					throw new ActivationError(
						'number_taken',
						'Já existe um pedido aprovado para este número.'
					);
				const approvedAt = now();
				deadline(paidThrough);

				const job = {
					id: randomUUID(),
					activationId: request.id,
					accountId: request.accountId,
					whatsappNumber: number,
					aiEnabled: Boolean(request.aiEnabled),
					createdAt: approvedAt,
					paidThrough,
					revision: request.revision + 1,
				};
				approveRequest(approvedAt, operatorId, paidThrough, request.id);
				enqueue(job.id, request.id, approvedAt);
				return {
					request: { ...requestById(request.id) },
					job,
				};
			});
		},
	};
}
