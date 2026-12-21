import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Callers supply the identity resolved by their server-side authentication.
type Actor = { id: string; role: 'customer' | 'operator' };
type Activation = {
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
type ProvisioningJob = {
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

export type ManagedProcess = 'kozz-zapo' | 'machine-ai-zapo';
type ManagedZapo = {
	processName: ManagedProcess;
	activationId: string | null;
	adoptedAt: number;
};

const requireRole = (actor: Actor, role: Actor['role']) => {
	if (actor?.role !== role || typeof actor.id !== 'string' || !actor.id.trim())
		throw new ActivationError('forbidden', 'Acesso não autorizado.');
	return actor.id;
};

const normalizeNumber = (input: string) => {
	const number = typeof input === 'string' && input.trim().replace(/[ ().-]/g, '');
	if (!number || !/^\+[1-9]\d{7,14}$/.test(number))
		throw new ActivationError(
			'invalid_number',
			'Informe o número com código do país e DDD.'
		);
	return number;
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

const createRequests = (
	table: 'activation_requests' | 'activation_requests_new'
) => `
	CREATE TABLE IF NOT EXISTS ${table} (
		id TEXT PRIMARY KEY NOT NULL,
		account_id TEXT NOT NULL,
		whatsapp_number TEXT NOT NULL,
		ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ai_enabled IN (0, 1)),
		created_at INTEGER NOT NULL,
		approved_at INTEGER,
		approved_by TEXT,
		paid_through INTEGER,
		archived_at INTEGER,
		replaced_by TEXT,
		revision INTEGER NOT NULL DEFAULT 0,
		CHECK (
			(approved_at IS NULL AND approved_by IS NULL AND paid_through IS NULL)
			OR (approved_at IS NOT NULL AND approved_by IS NOT NULL AND
				paid_through IS NOT NULL AND paid_through > approved_at)
		)
	) STRICT;`;

export const createActivationStore = (
	file = path.resolve('.runtime/tenant-activation/activations.sqlite'),
	now = Date.now
) => {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.closeSync(fs.openSync(file, 'a', 0o600));
	fs.chmodSync(file, 0o600);
	const db = new DatabaseSync(file);
	try {
		db.exec(`
			PRAGMA busy_timeout=5000;
			PRAGMA foreign_keys=OFF;
			BEGIN IMMEDIATE;
			${createRequests('activation_requests')}
		`);
		const fields = db.prepare('PRAGMA table_info(activation_requests)').all();
		if (!fields.some(column => column.name === 'archived_at')) {
			const hasAi = fields.some(column => column.name === 'ai_enabled');
			// Keep activation IDs so jobs, leases and adopted ZAPO processes keep their links.
			db.exec(`
				${createRequests('activation_requests_new')}
				INSERT INTO activation_requests_new
					(id, account_id, whatsapp_number, ai_enabled, created_at, approved_at, approved_by, paid_through)
					SELECT id, account_id, whatsapp_number, ${hasAi ? 'ai_enabled' : '0'},
						created_at, approved_at, approved_by, paid_through
					FROM activation_requests ORDER BY rowid;
				DROP TABLE activation_requests;
				ALTER TABLE activation_requests_new RENAME TO activation_requests;
			`);
			if (db.prepare('PRAGMA foreign_key_check').get())
				throw new Error('Há vínculos inválidos no banco de ativações.');
		}
		db.exec(`
			CREATE UNIQUE INDEX IF NOT EXISTS activation_approved_number
				ON activation_requests (whatsapp_number)
				WHERE approved_at IS NOT NULL AND archived_at IS NULL;
			CREATE UNIQUE INDEX IF NOT EXISTS activation_live_account_number
				ON activation_requests (account_id, whatsapp_number) WHERE archived_at IS NULL;
			CREATE INDEX IF NOT EXISTS activation_pending_number
				ON activation_requests (whatsapp_number)
				WHERE approved_at IS NULL AND archived_at IS NULL;
			CREATE TABLE IF NOT EXISTS provisioning_queue (
				id TEXT PRIMARY KEY NOT NULL,
				activation_id TEXT NOT NULL UNIQUE REFERENCES activation_requests (id),
				created_at INTEGER NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS managed_zapo (
				process_name TEXT PRIMARY KEY NOT NULL,
				activation_id TEXT UNIQUE REFERENCES activation_requests (id),
				adopted_at INTEGER NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS pairing_claims (
				activation_id TEXT PRIMARY KEY REFERENCES activation_requests (id),
				lease_until INTEGER NOT NULL DEFAULT 0,
				started INTEGER NOT NULL DEFAULT 0 CHECK (started IN (0, 1))
			) STRICT;
			COMMIT;
			PRAGMA foreign_keys=ON;
		`);
	} catch (error) {
		db.close();
		throw error;
	}

	const transaction = <T>(action: () => T): T => {
		db.exec('BEGIN IMMEDIATE');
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
	const editableRequest = (id: string, revision: number) => {
		const request = requestById(id);
		if (managedByActivation.get(id))
			throw new ActivationError('forbidden', 'Esta instância é gerenciada pela infraestrutura.');
		if (request.revision !== revision)
			throw new ActivationError('stale_instance', 'A instância mudou. Abra os detalhes novamente.');
		return request;
	};
	const checkAvailable = (accountId: string, number: string, approved: boolean) => {
		if (byCustomerNumber.get(accountId, number) || (approved && approvedNumber.get(number)))
			throw new ActivationError('number_taken', 'O número já está em uso em outra instância.');
	};
	const deadline = (value: number) => {
		if (!Number.isSafeInteger(value) || value <= now())
			throw new ActivationError('invalid_paid_through', 'Informe uma vigência futura para o pagamento.');
		return value;
	};

	const saveRequest = (
		actor: Actor,
		input: string,
		withAi: boolean,
		{ create = false, activationId }: { create?: boolean; activationId?: string }
	) => {
		const accountId = requireRole(actor, 'customer');
		const number = normalizeNumber(input);
		const aiEnabled = withAi ? 1 : 0;
		return transaction(() => {
			const current = create
				? undefined
				: findCustomerRequest(accountId, activationId);
			if (activationId !== undefined && !current)
				throw new ActivationError('not_found', 'Instância não encontrada.');
			if (current?.whatsappNumber === number && current.aiEnabled === aiEnabled)
				return customerView(current);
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

	return {
		submit(actor: Actor, input: string, withAi = false, activationId?: string) {
			return saveRequest(actor, input, withAi, { activationId });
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
			{ filter, query, phone, matchingAccounts, offset }: {
				filter: OperatorFilter;
				query: string;
				phone: string;
				matchingAccounts: string[];
				offset: number;
			}
		) {
			requireRole(actor, 'operator');
			const requests = operatorList.all({
				filter, query, phone, matchingAccounts: JSON.stringify(matchingAccounts),
				now: now(), limit: operatorPageSize + 1, offset,
			}) as Activation[];
			return {
				requests: requests.slice(0, operatorPageSize),
				nextOffset: requests.length > operatorPageSize ? offset + operatorPageSize : null,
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
		operatorEdit(
			actor: Actor,
			id: string,
			revision: number,
			input: { number: string; aiEnabled: boolean; paidThrough?: number; replaceNumber: boolean }
		) {
			requireRole(actor, 'operator');
			const number = normalizeNumber(input.number);
			const aiEnabled = input.aiEnabled ? 1 : 0;
			return transaction(() => {
				const request = editableRequest(id, revision);
				if (request.archivedAt !== null)
					throw new ActivationError('archived', 'Restaure a instância para editar.');
				const changedNumber = request.whatsappNumber !== number;
				const approved = request.approvedAt !== null;
				if (changedNumber) checkAvailable(request.accountId, number, approved);
				if (!approved) {
					if (changedNumber || aiEnabled !== request.aiEnabled)
						changeRequest.run(number, aiEnabled, id);
					return requestById(id);
				}
				const paidThrough = input.paidThrough === undefined
					? request.paidThrough!
					: deadline(input.paidThrough);
				if (!changedNumber) {
					if (aiEnabled !== request.aiEnabled || paidThrough !== request.paidThrough) {
						updateSubscription.run(aiEnabled, paidThrough, id);
						resetPairing.run(id);
					}
					return requestById(id);
				}
				if (!input.replaceNumber)
					throw new ActivationError('number_changed', 'Confirme o novo pareamento para trocar o número.');
				const at = now();
				const replacement = randomUUID();
				// Each approved number keeps its own session directory and external grants.
				setArchived.run(at, replacement, id);
				createRequest.run(replacement, request.accountId, number, aiEnabled, at);
				approveRequest.run(request.approvedAt, request.approvedBy, paidThrough, replacement);
				enqueue.run(randomUUID(), replacement, at);
				return requestById(replacement);
			});
		},
		operatorArchive(actor: Actor, id: string, revision: number, archive: boolean) {
			requireRole(actor, 'operator');
			return transaction(() => {
				const request = editableRequest(id, revision);
				if ((request.archivedAt !== null) === archive) return request;
				if (!archive && request.replacedBy)
					throw new ActivationError('replaced', 'A vigência foi transferida para o novo número.');
				if (!archive) checkAvailable(request.accountId, request.whatsappNumber, request.approvedAt !== null);
				setArchived.run(archive ? now() : null, null, id);
				if (!archive) resetPairing.run(id);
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
				if (request.archivedAt !== null)
					throw new ActivationError('archived', 'Restaure a instância para aprovar.');
				if (expectedRevision !== undefined && request.revision !== expectedRevision)
					throw new ActivationError('stale_instance', 'A instância mudou. Abra os detalhes novamente.');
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
					const job = byActivation.get(request.id);
					if (!job)
						throw new Error('Pedido aprovado sem trabalho de provisionamento.');
					return { request, job: decodeJob(job) };
				}
				if (approvedNumber.get(number))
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
				approveRequest.run(approvedAt, operatorId, paidThrough, request.id);
				enqueue.run(job.id, request.id, approvedAt);
				return {
					request: { ...requestById(request.id) },
					job,
				};
			});
		},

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
