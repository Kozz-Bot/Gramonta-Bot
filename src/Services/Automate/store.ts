import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export type AutomationGrant = { activationId: string; accountId: string };
export const automationFile = () =>
	process.env.KOZZ_TENANT_ID
		? path.resolve('../../../automate.sqlite')
		: path.resolve('.runtime/tenant-activation/automate.sqlite');

export function createAutomationStore(file = automationFile()) {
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
	const claim = db.prepare(
		'INSERT OR IGNORE INTO automation_requests VALUES (?, ?, ?, ?, NULL, NULL)'
	);
	const previous = db.prepare(
		'SELECT digest, status, response FROM automation_requests WHERE activation_id = ? AND request_key = ?'
	);
	const result = db.prepare(
		'UPDATE automation_requests SET status = ?, response = ? WHERE activation_id = ? AND request_key = ?'
	);
	const cleanup = db.prepare('DELETE FROM automation_requests WHERE created_at < ?');
	let cleanupAt = 0;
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
		claim(id: string, requestKey: string, fingerprint: string) {
			const now = Date.now();
			if (now >= cleanupAt) {
				cleanup.run(now - 86_400_000);
				cleanupAt = now + 60_000;
			}
			const digest = hash(fingerprint);
			if (claim.run(id, requestKey, digest, now).changes)
				return { state: 'new' } as const;
			const row = previous.get(id, requestKey);
			if (row?.digest !== digest) return { state: 'conflict' } as const;
			if (row.status === null) return { state: 'pending' } as const;
			return {
				state: 'done',
				status: Number(row.status),
				body: JSON.parse(String(row.response)),
			} as const;
		},
		finish(id: string, requestKey: string, status: number, body: object) {
			result.run(status, JSON.stringify(body), id, requestKey);
		},
		close: () => db.close(),
	};
}
