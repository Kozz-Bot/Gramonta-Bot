import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { RequestRepository } from './execute';

export function createRequestRepository(
	db: DatabaseSync,
	clock = Date.now
): RequestRepository {
	const claim = db.prepare(
		'INSERT OR IGNORE INTO automation_requests VALUES (?, ?, ?, ?, NULL, NULL)'
	);
	const previous = db.prepare(
		'SELECT digest, status, response FROM automation_requests WHERE activation_id = ? AND request_key = ?'
	);
	const result = db.prepare(
		'UPDATE automation_requests SET status = ?, response = ? WHERE activation_id = ? AND request_key = ? AND status IS NULL'
	);
	// Clearing an unresolved key would let a retry send the same operation again.
	const cleanup = db.prepare(`DELETE FROM automation_requests WHERE created_at < ?
		AND status IS NOT NULL AND COALESCE(json_extract(response, '$.uncertain'), 0) != 1`);
	let cleanupAt = 0;
	return {
		claim(id, requestKey, fingerprint) {
			const now = clock();
			if (now >= cleanupAt) {
				cleanup.run(now - 86_400_000);
				cleanupAt = now + 60_000;
			}
			const digest = createHash('sha256').update(fingerprint).digest('hex');
			if (claim.run(id, requestKey, digest, now).changes) return { state: 'new' };
			const row = previous.get(id, requestKey);
			if (row?.digest !== digest) return { state: 'conflict' };
			if (row.status === null) return { state: 'unresolved' };
			return {
				state: 'done',
				status: Number(row.status),
				body: JSON.parse(String(row.response)),
			};
		},
		finish(id, requestKey, status, body) {
			if (!result.run(status, JSON.stringify(body), id, requestKey).changes)
				throw new Error('The Automate request claim is no longer open.');
		},
	};
}
