import { COMPLIMENTARY_ACCESS } from './subscription';
import { connectRoot, absolute, beginWrite, migrate } from './storage';
import { activationV1, activationV2, activationV3, activationV4 } from './migrations';
import { stripeStore } from './stripe-store';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { ActivationError, type Actor, type Activation, type ProvisioningJob, requireRole, normalizeNumber, activationOperations } from './lifecycle';
export { ActivationError } from './lifecycle';
export type ManagedProcess = 'kozz-zapo' | 'machine-ai-zapo';
type ManagedZapo = {
	processName: ManagedProcess;
	activationId: string | null;
	adoptedAt: number;
};

const customerView = (request: Activation) => ({
	id: request.id,
	whatsappNumber: request.whatsappNumber,
	aiEnabled: Boolean(request.aiEnabled),
	status: request.approvedAt === null ? ('pending' as const) : ('approved' as const),
	createdAt: request.createdAt,
	approvedAt: request.approvedAt,
	paidThrough: request.paidThrough,
});

const columns = `
	id, account_id AS accountId, whatsapp_number AS whatsappNumber, ai_enabled AS aiEnabled, created_at AS createdAt,
	approved_at AS approvedAt, approved_by AS approvedBy, paid_through AS paidThrough,
	archived_at AS archivedAt, replaced_by AS replacedBy, revision`;

export type OperatorFilter = 'all' | 'pending' | 'current' | 'expired' | 'archived';
export const operatorPageSize = 40;

export const createActivationStore = (
	file = path.join(connectRoot(), 'activations.sqlite'),
	now = Date.now
) => {
	absolute(file);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.closeSync(fs.openSync(file, 'a', 0o600));
	fs.chmodSync(file, 0o600);
	const db = new DatabaseSync(file);
	migrate(db, [activationV1, activationV2, activationV3, activationV4]);

	const transaction = <T>(action: () => T): T => {
		beginWrite(db);
		try {
			const result = action();
			db.exec('COMMIT');
			return result;
		} catch (error) {
			db.exec('ROLLBACK');
			throw error;
		}
	};

	const byId = db.prepare(`SELECT ${columns} FROM activation_requests WHERE id = ?`);
	const byAccount = db.prepare(
		`SELECT ${columns} FROM activation_requests WHERE account_id = ? AND archived_at IS NULL ORDER BY created_at, rowid`
	);
	const byCustomerId = db.prepare(
		`SELECT ${columns} FROM activation_requests WHERE account_id = ? AND id = ? AND archived_at IS NULL`
	);
	const byCustomerNumber = db.prepare(
		`SELECT ${columns} FROM activation_requests WHERE account_id = ? AND whatsapp_number = ? AND archived_at IS NULL`
	);
	const approvedNumber = db.prepare(
		'SELECT 1 FROM activation_requests WHERE whatsapp_number = ? AND approved_at IS NOT NULL AND archived_at IS NULL'
	);
	const findCustomerRequest = (accountId: string, activationId?: string) =>
		(activationId === undefined
			? byAccount.get(accountId)
			: byCustomerId.get(accountId, activationId)) as Activation | undefined;
	const jobColumns = `
		SELECT q.id, q.activation_id AS activationId, q.created_at AS createdAt,
			a.account_id AS accountId, a.whatsapp_number AS whatsappNumber, a.ai_enabled AS aiEnabled,
			a.paid_through AS paidThrough, a.revision
		FROM provisioning_queue q JOIN activation_requests a ON a.id = q.activation_id`;
	const byActivation = db.prepare(`${jobColumns} WHERE q.activation_id = ?`);
	const pendingByNumber = db.prepare(`SELECT ${columns} FROM activation_requests
		WHERE whatsapp_number = ? AND approved_at IS NULL AND archived_at IS NULL ORDER BY created_at, id`);
	const allJobs = db.prepare(`${jobColumns}
		WHERE a.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM managed_zapo m WHERE m.activation_id = a.id)
		ORDER BY q.created_at, q.id`);
	const archivedJobs = db.prepare(`${jobColumns}
		WHERE a.archived_at IS NOT NULL
		AND NOT EXISTS (SELECT 1 FROM managed_zapo m WHERE m.activation_id = a.id)`);
	const pairingJobs = db.prepare(`${jobColumns}
		WHERE a.paid_through > ? AND a.archived_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM managed_zapo m WHERE m.activation_id = a.id)
		AND NOT EXISTS (
			SELECT 1 FROM pairing_claims p WHERE p.activation_id = a.id AND (p.started = 1 OR p.lease_until > ?)
		)
		ORDER BY q.created_at, q.id LIMIT 4`);
	const eligiblePairing = db.prepare(`${jobColumns}
		WHERE a.id = ? AND a.paid_through > ? AND a.archived_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM managed_zapo m WHERE m.activation_id = a.id)`);
	const createPairingClaim = db.prepare(
		'INSERT OR IGNORE INTO pairing_claims (activation_id) VALUES (?)'
	);
	const assignPairingLease = db.prepare(
		'UPDATE pairing_claims SET lease_until = ? WHERE activation_id = ? AND lease_until <= ? AND (started = 0 OR ? = 1)'
	);
	const currentLease = db.prepare(
		'SELECT 1 FROM pairing_claims WHERE activation_id = ? AND lease_until = ? AND lease_until > ?'
	);
	const markPairingStarted = db.prepare(
		'UPDATE pairing_claims SET started = 1, lease_until = 0 WHERE activation_id = ? AND lease_until = ?'
	);
	const byApprovedNumber = db.prepare(
		'SELECT id FROM activation_requests WHERE whatsapp_number = ? AND paid_through > ? AND archived_at IS NULL'
	);
	const managedFields =
		'process_name AS processName, activation_id AS activationId, adopted_at AS adoptedAt';
	const managedList = db.prepare(
		`SELECT ${managedFields} FROM managed_zapo ORDER BY process_name`
	);
	const managedByName = db.prepare(
		`SELECT ${managedFields} FROM managed_zapo WHERE process_name = ?`
	);
	const managedByActivation = db.prepare(
		'SELECT process_name AS processName FROM managed_zapo WHERE activation_id = ?'
	);
	const addManaged = db.prepare(
		'INSERT INTO managed_zapo (process_name, activation_id, adopted_at) VALUES (?, ?, ?)'
	);
	const createRequest = db.prepare(
		'INSERT INTO activation_requests (id, account_id, whatsapp_number, ai_enabled, created_at) VALUES (?, ?, ?, ?, ?)'
	);
	const changeRequest = db.prepare(
		'UPDATE activation_requests SET whatsapp_number = ?, ai_enabled = ?, revision = revision + 1 WHERE id = ?'
	);
	const approveRequest = db.prepare(
		'UPDATE activation_requests SET approved_at = ?, approved_by = ?, paid_through = ?, revision = revision + 1 WHERE id = ?'
	);
	const updateSubscription = db.prepare(
		'UPDATE activation_requests SET ai_enabled = ?, paid_through = ?, revision = revision + 1 WHERE id = ?'
	);
	const setArchived = db.prepare(
		'UPDATE activation_requests SET archived_at = ?, replaced_by = ?, revision = revision + 1 WHERE id = ?'
	);
	const resetPairing = db.prepare(
		'UPDATE pairing_claims SET started = 0 WHERE activation_id = ?'
	);
	const operatorList = db.prepare(`
		SELECT ${columns} FROM activation_requests
		WHERE (CASE $filter
			WHEN 'archived' THEN archived_at IS NOT NULL
			WHEN 'pending' THEN archived_at IS NULL AND approved_at IS NULL
			WHEN 'current' THEN archived_at IS NULL AND paid_through > $now
			WHEN 'expired' THEN archived_at IS NULL AND paid_through <= $now
			ELSE archived_at IS NULL END)
		AND ($query = '' OR ($phone <> '' AND instr(whatsapp_number, $phone) > 0)
			OR account_id IN (SELECT value FROM json_each($matchingAccounts)))
		AND ($afterId IS NULL OR created_at < $afterCreatedAt OR
			(created_at = $afterCreatedAt AND id > $afterId))
		ORDER BY created_at DESC, id LIMIT $limit OFFSET $offset
	`);
	const enqueue = db.prepare(
		'INSERT INTO provisioning_queue (id, activation_id, created_at) VALUES (?, ?, ?)'
	);

	const decodeJob = (row: unknown): ProvisioningJob => {
		const job = row as Omit<ProvisioningJob, 'aiEnabled'> & { aiEnabled: number };
		return { ...job, aiEnabled: Boolean(job.aiEnabled) };
	};
	const requestById = (id: string) => {
		const request = byId.get(id) as Activation | undefined;
		if (!request) throw new ActivationError('not_found', 'Instância não encontrada.');
		return request;
	};
	const stripe = stripeStore(db, transaction, now, requestById);
	const editableRequest = (id: string, revision: number) => {
		const request = requestById(id);
		if (managedByActivation.get(id))
			throw new ActivationError('forbidden', 'Esta instância é gerenciada pela infraestrutura.');
		if (request.revision !== revision)
			throw new ActivationError('stale_instance', 'A instância mudou. Abra os detalhes novamente.');
		return request;
	};
	const checkAvailable = (accountId: string, number: string, approved: boolean) => {
		if (byCustomerNumber.get(accountId, number) || (approved && (approvedNumber.get(number) || stripe.numberLocked(number))))
			throw new ActivationError('number_taken', 'O número já está em uso em outra instância.');
	};
	const saveRequest = (
		actor: Actor,
		input: string,
		withAi: boolean | undefined,
		{ create = false, activationId }: { create?: boolean; activationId?: string }
	) => {
		const accountId = requireRole(actor, 'customer');
		const number = normalizeNumber(input);
		return transaction(() => {
			const current = create
				? undefined
				: findCustomerRequest(accountId, activationId);
			if (activationId !== undefined && !current)
				throw new ActivationError('not_found', 'Instância não encontrada.');
			const aiEnabled = (withAi ?? (current ? Boolean(current.aiEnabled) : true)) ? 1 : 0;
			if (current?.whatsappNumber === number && current.aiEnabled === aiEnabled)
				return customerView(current);
			if (current && stripe.current(current.id)?.closedAt === null)
				throw new ActivationError('billing_conflict', 'Conclua o pagamento ou aguarde o Checkout expirar antes de mudar o número.');
			if (current?.approvedAt != null)
				throw new ActivationError(
					'already_approved',
					'Este pedido já foi aprovado.'
				);
			const duplicate = byCustomerNumber.get(accountId, number) as
				Activation | undefined;
			if (duplicate && duplicate.id !== current?.id) {
				if (create && duplicate.aiEnabled === aiEnabled)
					return customerView(duplicate);
				throw new ActivationError(
					'number_taken',
					'Este número já está cadastrado na sua conta.'
				);
			}
			const id = current?.id ?? randomUUID();
			if (current) changeRequest.run(number, aiEnabled, id);
			else createRequest.run(id, accountId, number, aiEnabled, now());
			return customerView(findCustomerRequest(accountId, id)!);
		});
	};

	const authorized = (actor: Actor, id: string) => {
		const row = requestById(id);
		if (actor.role === 'operator') requireRole(actor, 'operator');
		else if (requireRole(actor, 'customer') !== row.accountId)
			throw new ActivationError('not_found', 'Instância não encontrada.');
		if (row.archivedAt !== null) throw new ActivationError('not_found', 'Instância não encontrada.');
		return row;
	};
	const controls = (actor: Actor, id: string) => {
		const row = authorized(actor, id);
		const entry = stripe.current(id);
		const managed = stripe.isManaged(id);
		const checkoutOpen = entry?.closedAt === null && !entry.subscriptionId;
		const subscriptionOpen = entry?.closedAt === null && Boolean(entry.subscriptionId);
		const active = (row.paidThrough ?? 0) > now();
		const removeBlockedReason = managed ? 'managed' : checkoutOpen ? 'checkout' :
			subscriptionOpen ? 'subscription' : active && row.paidThrough !== COMPLIMENTARY_ACCESS ? 'paid_period' : null;
		return {
			revision: row.revision,
			canReplace: !managed && !checkoutOpen && row.approvedAt !== null && active,
			canRemove: removeBlockedReason === null,
			removeBlockedReason,
			canCancel: !managed && subscriptionOpen && !entry?.cancelAt,
			endsAt: entry?.canceled ? row.paidThrough : entry?.cancelAt ?? null,
		};
	};
	const due = db.prepare(`SELECT a.id FROM stripe_checkout s JOIN activation_requests a ON a.id=s.activation_id
		WHERE s.canceled=1 AND a.archived_at IS NULL AND COALESCE(a.paid_through,0)<=?
		AND NOT EXISTS(SELECT 1 FROM managed_zapo WHERE activation_id=a.id)`);

	return {
		stripe,
		controls,
		cancellationTarget(actor: Actor, id: string, revision: number) {
			const options = controls(actor, id);
			editableRequest(id, revision);
			const entry = stripe.current(id);
			if (!options.canCancel || !entry?.subscriptionId)
				throw new ActivationError('billing_conflict', 'Não há renovação para cancelar. Atualize a página.');
			return entry;
		},
		archiveEndedSubscriptions() {
			// A planned cancellation can be undone in the portal. Only a terminal
			// Stripe notification plus the end of paid access permits archival.
			if (!due.get(now())) return;
			transaction(() => {
				const at = now();
				for (const row of due.all(at)) {
					const id = String(row.id);
					if (stripe.current(id)?.canceled) setArchived.run(at, null, id);
				}
			});
		},
		removeInstance(actor: Actor, id: string, revision: number) {
			transaction(() => {
				const options = controls(actor, id);
				editableRequest(id, revision);
				if (!options.canRemove)
					throw new ActivationError('billing_conflict', 'Esta instância tem cobrança ou vigência em andamento.');
				setArchived.run(now(), null, id);
			});
		},
		replaceNumber(actor: Actor, id: string, revision: number, input: string) {
			return transaction(() => {
				const options = controls(actor, id);
				const row = editableRequest(id, revision);
				if (!options.canReplace)
					throw new ActivationError('billing_conflict', 'A troca exige uma instância ativa sem Checkout pendente.');
				const number = normalizeNumber(input);
				checkAvailable(row.accountId, number, true);
				const replacement = randomUUID();
				const at = now();
				setArchived.run(at, replacement, id);
				createRequest.run(replacement, row.accountId, number, row.aiEnabled, at);
				approveRequest.run(row.approvedAt!, row.approvedBy!, row.paidThrough!, replacement);
				stripe.transferSubscription(id, replacement, number);
				enqueue.run(randomUUID(), replacement, at);
				return replacement;
			});
		},
		submit(actor: Actor, input: string, withAi = false, activationId?: string) {
			return saveRequest(actor, input, withAi, { activationId });
		},
		submitWithCurrentPlan(actor: Actor, input: string, activationId?: string) {
			return saveRequest(actor, input, undefined, { activationId });
		},

		create(actor: Actor, input: string, withAi = false) {
			return saveRequest(actor, input, withAi, { create: true });
		},

		customerActivations(actor: Actor) {
			return (byAccount.all(requireRole(actor, 'customer')) as Activation[]).map(
				customerView
			);
		},

		customerStatus(actor: Actor, activationId?: string) {
			const request = findCustomerRequest(
				requireRole(actor, 'customer'),
				activationId
			);
			return request ? customerView(request) : null;
		},

		findPending(actor: Actor, input: string) {
			requireRole(actor, 'operator');
			return pendingByNumber.all(normalizeNumber(input)) as Activation[];
		},
		operatorInstances(
			actor: Actor,
			{ filter, query, phone, matchingAccounts, offset, after }: {
				filter: OperatorFilter;
				query: string;
				phone: string;
				matchingAccounts: string[];
				offset: number;
				after?: string;
			}
		) {
			requireRole(actor, 'operator');
			// The anchor is still usable after archival or a change of filter status.
			const anchor = after === undefined ? null : byId.get(after) as Activation | undefined;
			if (anchor === undefined) throw new ActivationError('invalid_filter', 'Página inválida. Faça a busca novamente.');
			const requests = operatorList.all({
				filter, query, phone, matchingAccounts: JSON.stringify(matchingAccounts),
				now: now(), limit: operatorPageSize + 1, offset,
				afterId: anchor?.id ?? null, afterCreatedAt: anchor?.createdAt ?? null,
			}) as Activation[];
			const page = requests.slice(0, operatorPageSize);
			const hasMore = requests.length > operatorPageSize;
			return {
				requests: page,
				nextOffset: !anchor && hasMore ? offset + operatorPageSize : null,
				nextCursor: hasMore ? page[page.length - 1].id : null,
			};
		},
		operatorInstance(actor: Actor, id: string) {
			requireRole(actor, 'operator');
			return requestById(id);
		},
		operatorCreate(actor: Actor, accountId: string, number: string, aiEnabled: boolean) {
			requireRole(actor, 'operator');
			const created = saveRequest({ id: accountId, role: 'customer' }, number, aiEnabled, { create: true });
			return requestById(created.id);
		},
		activateFree(actor: Actor, id: string, revision: number) {
			const operator = requireRole(actor, 'operator');
			return transaction(() => {
				const request = editableRequest(id, revision);
				if (request.archivedAt !== null || request.approvedAt !== null)
					throw new ActivationError('billing_conflict', 'Selecione uma instância pendente.');
				if (stripe.managesBilling(id) || stripe.numberLocked(request.whatsappNumber))
					throw new ActivationError('billing_conflict', 'Há uma assinatura ou Checkout em andamento. Aguarde a expiração antes de ativar sem cobrança.');
				if (approvedNumber.get(request.whatsappNumber))
					throw new ActivationError('number_taken', 'O número já está ativo em outra instância.');
				const at = now();
				approveRequest.run(at, operator, COMPLIMENTARY_ACCESS, id);
				enqueue.run(randomUUID(), id, at);
				return requestById(id);
			});
		},
		...activationOperations({
			transaction, now, requestById, editableRequest, checkAvailable,
			queued(id) {
				const row = byActivation.get(id);
				return row && decodeJob(row);
			},
			taken: number => Boolean(approvedNumber.get(number)) || stripe.numberLocked(number),
			stripeManaged: stripe.managesBilling,
			stripeCanceled: id => Boolean(stripe.current(id)?.canceled),
			stripeOpen: id => stripe.current(id)?.closedAt === null,
			changeRequest: (...args) => changeRequest.run(...args),
			updateSubscription: (...args) => updateSubscription.run(...args),
			resetPairing: id => resetPairing.run(id),
			setArchived: (...args) => setArchived.run(...args),
			createRequest: (...args) => createRequest.run(...args),
			approveRequest: (...args) => approveRequest.run(...args),
			enqueue: (...args) => enqueue.run(...args),
		}),

		listProvisioningQueue(actor: Actor) {
			requireRole(actor, 'operator');
			return allJobs.all().map(decodeJob);
		},
		listArchivedProvisioning(actor: Actor) {
			requireRole(actor, 'operator');
			return archivedJobs.all().map(decodeJob);
		},

		unstartedPairing(actor: Actor) {
			requireRole(actor, 'operator');
			const at = now();
			return pairingJobs.all(at, at).map(decodeJob);
		},

		customerPairing(actor: Actor, activationId?: string) {
			const request = findCustomerRequest(
				requireRole(actor, 'customer'),
				activationId
			);
			const job = request && eligiblePairing.get(request.id, now());
			return job ? decodeJob(job) : null;
		},

		claimPairing(actor: Actor, activationId: string, restart: boolean) {
			requireRole(actor, 'operator');
			return transaction(() => {
				const at = now();
				const row = eligiblePairing.get(activationId, at);
				if (!row) return null;
				createPairingClaim.run(activationId);
				const lease = at + 30_000;
				if (
					!assignPairingLease.run(lease, activationId, at, restart ? 1 : 0).changes
				)
					return null;
				return { job: decodeJob(row), lease };
			});
		},

		ownsPairing(actor: Actor, id: string, lease: number) {
			requireRole(actor, 'operator');
			return Boolean(currentLease.get(id, lease, now()));
		},

		markPairingStarted(actor: Actor, activationId: string, lease: number) {
			requireRole(actor, 'operator');
			markPairingStarted.run(activationId, lease);
		},

		adoptZapo(actor: Actor, processName: ManagedProcess, verifiedNumber?: string) {
			requireRole(actor, 'operator');
			return transaction(() => {
				const at = now();
				const existing = managedByName.get(processName) as ManagedZapo | undefined;
				const activationId = verifiedNumber
					? (byApprovedNumber.get(normalizeNumber(verifiedNumber), at)?.id as
							string | undefined)
					: null;
				if (activationId === undefined)
					throw new ActivationError(
						'not_found',
						'O número da sessão não tem uma ativação vigente.'
					);
				if (existing) {
					if (existing.activationId !== activationId)
						throw new ActivationError(
							'number_taken',
							'Esta instância já tem outro vínculo.'
						);
					return existing;
				}
				addManaged.run(processName, activationId, at);
				return { processName, activationId, adoptedAt: at };
			});
		},

		managedZapo(actor: Actor) {
			requireRole(actor, 'operator');
			return managedList.all() as ManagedZapo[];
		},

		customerZapo(actor: Actor, activationId?: string) {
			const request = findCustomerRequest(
				requireRole(actor, 'customer'),
				activationId
			);
			if (!request?.paidThrough) return null;
			const managed = managedByActivation.get(request.id);
			return managed
				? {
						processName: managed.processName as ManagedProcess,
						whatsappNumber: request.whatsappNumber,
						paidThrough: request.paidThrough,
					}
				: null;
		},

		close: () => db.close(),
	};
};
