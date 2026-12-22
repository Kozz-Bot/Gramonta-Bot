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
