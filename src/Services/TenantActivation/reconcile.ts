import { findProcess, type Pm2Entry, type WorkerSpec } from './pm2';

export const currentRevision = (entry: Pm2Entry) =>
	entry.pm2_env.KOZZ_TENANT_REVISION ??
	entry.pm2_env.env?.KOZZ_TENANT_REVISION ??
	'0';
export const running = (entry: Pm2Entry) =>
	Boolean(entry.pid) || !['stopped', 'errored'].includes(entry.pm2_env.status);

export function planWorkers(
	entries: Pm2Entry[],
	services: WorkerSpec[],
	revision: number,
	pairing: Pick<WorkerSpec, 'name' | 'cwd' | 'script'>
) {
	const pair = findProcess(entries, pairing.name, pairing.cwd, pairing.script);
	if (pair && running(pair)) return [];
	return services.flatMap(service => {
		const entry = findProcess(entries, service.name, service.cwd, service.script);
		return !entry ||
			currentRevision(entry) !== String(revision) ||
			(service.env.KOZZ_CONNECT_DATA_DIR &&
				entry.pm2_env.env?.KOZZ_CONNECT_DATA_DIR !==
					service.env.KOZZ_CONNECT_DATA_DIR &&
				entry.pm2_env.KOZZ_CONNECT_DATA_DIR !== service.env.KOZZ_CONNECT_DATA_DIR)
			? [{ service, entry }]
			: [];
	});
}

// Preserve order within an activation, limit PM2 load across independent tenants.
export async function reconcile<T>(jobs: T[], perform: (job: T) => Promise<void>) {
	let next = 0;
	async function consume() {
		while (next < jobs.length) {
			const job = jobs[next++];
			try {
				await perform(job);
			} catch {
				console.warn(
					'[Kozz Connect] Falha isolada na reconciliação de uma instância.'
				);
			}
		}
	}
	await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, consume));
}
