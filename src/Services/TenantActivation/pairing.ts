import { reconcile } from './reconcile';
import { observe } from './pm2';
import { absolute, connectRoot } from './storage';
import { randomUUID } from 'node:crypto';
import {
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { ConnectionStatus } from './dashboard-contracts';
import { ActivationError, type createActivationStore } from './store';
import { findProcess, invokePm2 } from './pm2';

type Store = ReturnType<typeof createActivationStore>;
type Job = NonNullable<ReturnType<Store['customerPairing']>>;
const operator = { id: 'pairing-worker', role: 'operator' } as const;
const startupTimeoutMs = 45_000;
const rotationGraceMs = 4_000;
const retryable = (state: ConnectionStatus['state']): ConnectionStatus => ({
	state,
	canRetry: true,
});
function writePrivateJson(file: string, value: object) {
	const temporary = `${file}.${randomUUID()}.tmp`;
	writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
	renameSync(temporary, file);
}
export const pairingProcessName = (id: string) => `kozz-zapo-pair-${id}`;
export const pairingRoot = () => path.join(connectRoot(), 'pairing');
export const pairingScript = () =>
	path.resolve('../../framework/kozz-zapo/dist/pairing-worker.js');

export function hasPaired(directory: string) {
	try {
		return (
			JSON.parse(readFileSync(path.join(directory, 'pairing-state.json'), 'utf8'))
				.state === 'paired'
		);
	} catch {
		return false;
	}
}

export const createPairingManager = (
	store: Store,
	root = pairingRoot(),
	script = pairingScript(),
	runPm2 = invokePm2
) => {
	absolute(root);
	const instanceDirectory = (activationId: string) => {
		if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(activationId))
			throw new Error('Identificador de ativação inválido.');
		return path.join(root, activationId);
	};

	const stateFile = (activationId: string) =>
		path.join(instanceDirectory(activationId), 'pairing-state.json');

	const read = (job: Job): ConnectionStatus => {
		const file = stateFile(job.activationId);
		try {
			const state = JSON.parse(readFileSync(file, 'utf8'));
			const now = Date.now();
			if (state.state === 'qr') {
				if (
					typeof state.image !== 'string' ||
					state.image.length > 700_000 ||
					!/^[A-Za-z0-9+/=]+$/.test(state.image) ||
					!Number.isSafeInteger(state.expiresAt)
				)
					return retryable('unavailable');
				const expiresAt = Math.min(state.expiresAt, job.paidThrough);
				if (expiresAt <= now)
					return expiresAt + rotationGraceMs > now
						? { state: 'refreshing_qr' }
						: retryable('pairing_idle');
				return {
					state: 'waiting_for_pairing',
					qr: `data:image/svg+xml;base64,${state.image}`,
					expiresAt,
					expiresInMs: expiresAt - now,
				};
			}
			switch (state.state) {
				case 'paired':
					return { state: 'paired' };
				case 'number_mismatch':
				case 'identity_unverified':
				case 'passkey_required':
					return retryable(state.state);
				case 'starting':
					return now - statSync(file).mtimeMs < startupTimeoutMs
						? { state: 'starting' }
						: retryable('unavailable');
				case 'idle':
					return retryable('pairing_idle');
				default:
					return retryable('unavailable');
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT')
				return retryable('pairing_idle');
			return retryable('unavailable');
		}
	};

	async function start(
		activationId: string,
		retry: boolean,
		inventory = observe(runPm2)
	) {
		const claim = store.claimPairing(operator, activationId, retry);
		if (!claim) return;
		const { job, lease } = claim;
		const directory = instanceDirectory(activationId);
		const name = pairingProcessName(activationId);
		const current = () =>
			store.ownsPairing(operator, activationId, lease) &&
			store.customerPairing({ role: 'customer', id: job.accountId }, activationId)
				?.revision === job.revision;
		if (hasPaired(directory)) {
			if (current()) store.markPairingStarted(operator, activationId, lease);
			return;
		}
		const existing = findProcess(await inventory(), name, directory, script);
		if (!current()) return;
		const snapshot = read(job);
		const activeAttempt = [
			'starting',
			'waiting_for_pairing',
			'refreshing_qr',
		].includes(snapshot.state);
		if (
			snapshot.state === 'paired' ||
			(existing?.pm2_env.status === 'online' && activeAttempt) ||
			(existing &&
				!['online', 'stopped', 'errored'].includes(existing.pm2_env.status))
		) {
			store.markPairingStarted(operator, activationId, lease);
			return;
		}
		const fresh = findProcess(await observe(runPm2)(), name, directory, script);
		if (
			fresh?.pid !== existing?.pid ||
			fresh?.pm2_env.status !== existing?.pm2_env.status ||
			!current() ||
			hasPaired(directory)
		)
			return;
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		writePrivateJson(path.join(directory, 'pairing-config.json'), {
			number: job.whatsappNumber,
			paidThrough: job.paidThrough,
		});
		writePrivateJson(stateFile(activationId), { state: 'starting' });
		if (!existing) {
			await runPm2([
				'start',
				script,
				'--name',
				name,
				'--cwd',
				directory,
				'--force',
				'--no-autorestart',
				'--interpreter',
				process.execPath,
			]);
		} else {
			await runPm2(['restart', name]);
		}
		if (current()) store.markPairingStarted(operator, activationId, lease);
	}

	let scanning = false;
	async function provision(inventory = observe(runPm2)) {
		if (scanning) return;
		scanning = true;
		try {
			await reconcile(store.unstartedPairing(operator), ({ activationId }) =>
				start(activationId, false, inventory)
			);
		} finally {
			scanning = false;
		}
	}

	return {
		provision,
		customerState(accountId: string, activationId?: string) {
			const job = store.customerPairing(
				{ id: accountId, role: 'customer' },
				activationId
			);
			return job ? read(job) : null;
		},
		async retry(accountId: string, activationId?: string) {
			const job = store.customerPairing(
				{ id: accountId, role: 'customer' },
				activationId
			);
			if (!job)
				throw new ActivationError(
					'not_found',
					'Não há pareamento disponível para esta instância.'
				);
			await start(job.activationId, true);
			return read(job);
		},
	};
};
