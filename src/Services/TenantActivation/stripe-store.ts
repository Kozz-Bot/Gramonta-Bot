import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ActivationError, type Activation } from './lifecycle';

export type StripeOffer = { priceId: string; amount: number; live: boolean };
type Attempt = {
	id: string;
	activationId: string;
	number: string;
	priceId: string;
	amount: number;
	live: number;
	createdAt: number;
	sessionId: string | null;
	subscriptionId: string | null;
	customerId: string | null;
	closedAt: number | null;
	cancelAt: number | null;
	canceled: number;
};

export function stripeStore(
	db: DatabaseSync,
	transaction: <T>(fn: () => T) => T,
	now: () => number,
	requestById: (id: string) => Activation
) {
	const fields = `id, activation_id AS activationId, number, price_id AS priceId, amount, live,
		created_at AS createdAt, session_id AS sessionId, subscription_id AS subscriptionId,
		customer_id AS customerId, closed_at AS closedAt, cancel_at AS cancelAt, canceled`;
	const byId = db.prepare(`SELECT ${fields} FROM stripe_checkout WHERE id = ?`);
	const latest = db.prepare(`SELECT ${fields} FROM stripe_checkout
		WHERE activation_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`);
	const locked = db.prepare('SELECT 1 FROM stripe_checkout WHERE number = ? AND closed_at IS NULL');
	const taken = db.prepare(`SELECT 1 FROM activation_requests WHERE whatsapp_number = ?
		AND id <> ? AND approved_at IS NOT NULL AND archived_at IS NULL`);
	const managed = db.prepare('SELECT 1 FROM managed_zapo WHERE activation_id = ?');
	const reserve = db.prepare(`INSERT INTO stripe_checkout(id, activation_id, number, price_id, amount, live, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`);
	const bind = db.prepare(`UPDATE stripe_checkout SET session_id = COALESCE(session_id, ?),
		subscription_id = COALESCE(subscription_id, ?), customer_id = COALESCE(customer_id, ?) WHERE id = ?`);
	const close = db.prepare('UPDATE stripe_checkout SET closed_at = ? WHERE id = ? AND closed_at IS NULL');
	const schedule = db.prepare('UPDATE stripe_checkout SET cancel_at = ? WHERE id = ? AND closed_at IS NULL');
	const canceled = db.prepare('UPDATE stripe_checkout SET canceled = 1 WHERE id = ?');
	const transfer = db.prepare('UPDATE stripe_checkout SET activation_id = ?, number = ? WHERE id = ? AND activation_id = ?');
	const rememberInvoice = db.prepare('INSERT OR IGNORE INTO stripe_paid_invoice VALUES (?, ?, ?)');
	const approve = db.prepare(`UPDATE activation_requests SET approved_at = ?, approved_by = 'stripe',
		paid_through = ?, revision = revision + 1 WHERE id = ?`);
	// Renewal changes the worker's deadline; preserve its existing pairing claim and session.
	const renew = db.prepare(`UPDATE activation_requests SET paid_through = ?, revision = revision + 1 WHERE id = ?`);
	const enqueue = db.prepare('INSERT INTO provisioning_queue (id, activation_id, created_at) VALUES (?, ?, ?)');
	const attempt = (id: string) => byId.get(id) as Attempt | undefined;
	const current = (id: string) => latest.get(id) as Attempt | undefined;

	return {
		attempt,
		current,
		deadline: (id: string) => requestById(id).paidThrough,
		// Called under the replacement transaction. The Stripe metadata still points
		// to the same attempt, including for renewals and delayed webhooks.
		transferSubscription(id: string, replacement: string, number: string) {
			const entry = current(id);
			if (!entry?.subscriptionId) return;
			if (transfer.run(replacement, number, entry.id, id).changes !== 1)
				throw new ActivationError('billing_conflict', 'A assinatura mudou. Atualize a página.');
		},
		managesBilling(id: string) {
			const entry = current(id);
			return entry?.closedAt === null || Boolean(entry?.subscriptionId);
		},
		numberLocked: (number: string) => Boolean(locked.get(number)),
		isManaged: (id: string) => Boolean(managed.get(id)),
		reserve(accountId: string, id: string, offer: StripeOffer) {
			return transaction(() => {
				const record = requestById(id);
				if (record.accountId !== accountId || record.archivedAt !== null)
					throw new ActivationError('not_found', 'Instância não encontrada.');
				if (managed.get(id) || offer.amount !== (record.aiEnabled ? 4990 : 2000))
					throw new ActivationError('forbidden', 'Pagamento indisponível para esta instância.');
				const existing = current(id);
				if (existing?.canceled)
					throw new ActivationError('billing_conflict', 'Esta assinatura foi encerrada.');
				if (existing?.closedAt === null) {
					if (Boolean(existing.live) !== offer.live) throw new Error('Ambiente Stripe incompatível.');
					return existing;
				}
				if ((record.paidThrough ?? 0) > now())
					throw new ActivationError('billing_conflict', 'Esta instância ainda está no período pago.');
				if (locked.get(record.whatsappNumber) || taken.get(record.whatsappNumber, id))
					throw new ActivationError('number_taken', 'O número já está em uso em outra instância.');
				const key = randomUUID();
				reserve.run(key, id, record.whatsappNumber, offer.priceId, offer.amount, Number(offer.live), now());
				return attempt(key)!;
			});
		},
		observe(id: string, update: {
			live: boolean;
			sessionId?: string;
			subscriptionId?: string;
			customerId?: string;
			closed?: 'expired' | 'subscription';
			cancelAt?: number | null;
			canceled?: boolean;
			invoice?: { id: string; from: number; through: number };
		}) {
			transaction(() => {
				const entry = attempt(id);
				if (!entry || Boolean(entry.live) !== update.live) return;
				if ((update.sessionId && entry.sessionId && update.sessionId !== entry.sessionId) ||
					(update.customerId && entry.customerId && update.customerId !== entry.customerId) ||
					(update.subscriptionId && entry.subscriptionId && update.subscriptionId !== entry.subscriptionId))
					throw new Error('Vínculo Stripe inconsistente.');
				bind.run(update.sessionId ?? null, update.subscriptionId ?? null, update.customerId ?? null, id);
				if (update.cancelAt !== undefined) schedule.run(update.cancelAt, id);
				if (update.canceled && update.closed === 'subscription') canceled.run(id);
				if (update.closed === 'subscription' || (update.closed === 'expired' && !entry.subscriptionId && !update.subscriptionId))
					close.run(now(), id);
				if (!update.invoice) return;
				const { id: invoiceId, from, through } = update.invoice;
				if (!rememberInvoice.run(invoiceId, id, through).changes) return;
				const record = requestById(entry.activationId);
				if (record.archivedAt !== null || current(record.id)?.id !== id ||
					through <= (record.paidThrough ?? 0) || through <= now()) return;
				if (record.whatsappNumber !== entry.number || entry.amount !== (record.aiEnabled ? 4990 : 2000))
					throw new Error('Instância diverge da assinatura Stripe.');
				if (record.approvedAt === null) {
					approve.run(from, through, record.id);
					enqueue.run(randomUUID(), record.id, now());
				} else {
					renew.run(through, record.id);
				}
			});
		},
	};
}