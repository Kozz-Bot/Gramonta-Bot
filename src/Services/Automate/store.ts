import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createRequestRepository } from './request-repository';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export type AutomationGrant = { activationId: string; accountId: string };
export const automationFile = () =>
	process.env.KOZZ_TENANT_ID
		? path.resolve('../../../automate.sqlite')
		: path.resolve('.runtime/tenant-activation/automate.sqlite');

export function createAutomationStore(file = automationFile(), clock = Date.now) {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	closeSync(openSync(file, 'a', 0o600));
	chmodSync(file, 0o600);
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA busy_timeout=5000;
		PRAGMA journal_mode=WAL;
		CREATE TABLE IF NOT EXISTS command_overrides (
			activation_id TEXT NOT NULL, module TEXT NOT NULL,
			PRIMARY KEY (activation_id, module)
		) STRICT;
		CREATE TABLE IF NOT EXISTS api_keys (
			activation_id TEXT PRIMARY KEY, account_id TEXT NOT NULL,
			digest TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS automation_requests (
			activation_id TEXT NOT NULL, request_key TEXT NOT NULL,
			digest TEXT NOT NULL, created_at INTEGER NOT NULL,
			status INTEGER, response TEXT, PRIMARY KEY (activation_id, request_key)
		) STRICT;
	`);
	const disabled = db.prepare(
		'SELECT module FROM command_overrides WHERE activation_id = ?'
	);
	const flag = db.prepare(
		'SELECT 1 FROM command_overrides WHERE activation_id = ? AND module = ?'
	);
	const enable = db.prepare(
		'DELETE FROM command_overrides WHERE activation_id = ? AND module = ?'
	);
	const disable = db.prepare(
		'INSERT OR IGNORE INTO command_overrides VALUES (?, ?)'
	);
	const key = db.prepare(
		'SELECT created_at AS createdAt FROM api_keys WHERE activation_id = ? AND account_id = ?'
	);
	const rotate = db.prepare(`INSERT INTO api_keys VALUES (?, ?, ?, ?)
		ON CONFLICT(activation_id) DO UPDATE SET account_id=excluded.account_id,
		digest=excluded.digest, created_at=excluded.created_at`);
	const revoke = db.prepare(
		'DELETE FROM api_keys WHERE activation_id = ? AND account_id = ?'
	);
	const byKey = db.prepare(
		'SELECT activation_id AS activationId, account_id AS accountId FROM api_keys WHERE digest = ?'
	);
	return {
		disabled: (id: string) =>
			new Set(disabled.all(id).map(row => String(row.module))),
		isEnabled: (id: string, module: string) => !flag.get(id, module),
		setEnabled(id: string, module: string, enabled: boolean) {
			(enabled ? enable : disable).run(id, module);
		},
		key: ({ activationId, accountId }: AutomationGrant) =>
			key.get(activationId, accountId) as { createdAt: number } | undefined,
		rotate({ activationId, accountId }: AutomationGrant) {
			const token = 'kza_' + randomBytes(32).toString('base64url');
			const createdAt = Date.now();
			rotate.run(activationId, accountId, hash(token), createdAt);
			return { token, createdAt };
		},
		revoke: ({ activationId, accountId }: AutomationGrant) =>
			revoke.run(activationId, accountId),
		authenticate(header?: string) {
			const token = header?.match(/^Bearer (kza_[A-Za-z0-9_-]{43})$/i)?.[1];
			return token
				? (byKey.get(hash(token)) as AutomationGrant | undefined)
				: undefined;
		},
		...createRequestRepository(db, clock),
		close: () => db.close(),
	};
}
