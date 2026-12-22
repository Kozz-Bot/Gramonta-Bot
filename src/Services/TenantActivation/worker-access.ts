import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { connectRoot } from './storage';
import { rights } from './subscription';

// Keep the worker pinned to its launch revision. A new plan needs a fresh
// catalogue and environment, even when the activation ID stays the same.
export function workerAccess(env: NodeJS.ProcessEnv) {
	const id = env.KOZZ_TENANT_ID!;
	const revision = Number(env.KOZZ_TENANT_REVISION);
	const db = new DatabaseSync(path.join(connectRoot(env), 'activations.sqlite'), {
		readOnly: true,
	});
	db.exec('PRAGMA busy_timeout=100');
	const lookup =
		db.prepare(`SELECT paid_through AS paidThrough, ai_enabled AS aiEnabled,
		revision FROM activation_requests WHERE id=? AND whatsapp_number=?
		AND approved_at IS NOT NULL AND archived_at IS NULL
		AND NOT EXISTS (SELECT 1 FROM managed_zapo WHERE activation_id=activation_requests.id)`);
	return {
		close: () => db.close(),
		allowed(now: number, ai = false) {
			try {
				const row = lookup.get(id, env.KOZZ_TENANT_NUMBER!);
				if (
					!row ||
					!Number.isSafeInteger(revision) ||
					env.KOZZ_NAMESPACE !== 'tenant-' + id ||
					row.paidThrough !== Number(env.KOZZ_TENANT_PAID_THROUGH) ||
					Boolean(row.aiEnabled) !== (env.KOZZ_TENANT_AI_ENABLED === 'true')
				)
					return false;
				const access = rights(
					{
						paidThrough: Number(row.paidThrough),
						aiEnabled: Boolean(row.aiEnabled),
						revision: Number(row.revision),
					},
					now,
					revision
				);
				return ai ? access.ai : access.whatsapp;
			} catch {
				return false;
			}
		},
	};
}
