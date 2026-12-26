import type { DatabaseSync } from 'node:sqlite';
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

export function activationV1(db: DatabaseSync) {
	db.exec(`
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
`);
}

export function activationV2(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE module_tokens (
			id TEXT PRIMARY KEY,
			activation_id TEXT NOT NULL REFERENCES activation_requests(id),
			account_id TEXT NOT NULL,
			digest TEXT NOT NULL UNIQUE,
			created_at INTEGER NOT NULL,
			revoked_at INTEGER
		) STRICT;
		CREATE INDEX module_token_owner ON module_tokens(activation_id,account_id);
		CREATE VIEW gateway_module_tokens AS
			SELECT t.id, t.digest, t.activation_id, t.account_id, a.paid_through
			FROM module_tokens t JOIN activation_requests a
			ON a.id=t.activation_id AND a.account_id=t.account_id
			WHERE t.revoked_at IS NULL AND a.archived_at IS NULL
			AND a.approved_at IS NOT NULL
			AND NOT EXISTS (SELECT 1 FROM managed_zapo WHERE activation_id=a.id);
	`);
}

export function activationV3(db: DatabaseSync) {
	db.exec(`
		CREATE TABLE stripe_checkout (
			id TEXT PRIMARY KEY NOT NULL,
			activation_id TEXT NOT NULL REFERENCES activation_requests(id),
			number TEXT NOT NULL,
			price_id TEXT NOT NULL,
			amount INTEGER NOT NULL,
			live INTEGER NOT NULL CHECK (live IN (0, 1)),
			created_at INTEGER NOT NULL,
			session_id TEXT UNIQUE,
			subscription_id TEXT UNIQUE,
			customer_id TEXT,
			closed_at INTEGER
		) STRICT;
		CREATE UNIQUE INDEX stripe_open_instance ON stripe_checkout(activation_id) WHERE closed_at IS NULL;
		CREATE UNIQUE INDEX stripe_open_number ON stripe_checkout(number) WHERE closed_at IS NULL;
		CREATE INDEX stripe_instance_history ON stripe_checkout(activation_id, created_at);
		CREATE TABLE stripe_paid_invoice (
			id TEXT PRIMARY KEY NOT NULL,
			checkout_id TEXT NOT NULL REFERENCES stripe_checkout(id),
			paid_through INTEGER NOT NULL
		) STRICT;
	`);
}

export function activationV4(db: DatabaseSync) {
	db.exec(`
		ALTER TABLE stripe_checkout ADD COLUMN cancel_at INTEGER;
		ALTER TABLE stripe_checkout ADD COLUMN canceled INTEGER NOT NULL DEFAULT 0 CHECK (canceled IN (0,1));
		CREATE INDEX stripe_canceled ON stripe_checkout(activation_id) WHERE canceled = 1;
	`);
}
