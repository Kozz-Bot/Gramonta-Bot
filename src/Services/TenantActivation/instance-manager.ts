import { observe, applyWorker, type WorkerSpec as Service } from './pm2';
import { currentRevision, planWorkers, reconcile, running } from './reconcile';
import { absolute, connectRoot } from './storage';
import { rights } from './subscription';
import { mkdirSync, readlinkSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import {
	hasPaired,
	pairingProcessName,
	pairingRoot,
	pairingScript,
} from './pairing';
import { findProcess, invokePm2, type Pm2Entry } from './pm2';
import { ActivationError, type createActivationStore } from './store';
import {
	tenantBoundaryName,
	tenantCommandEnvironment,
	tenantCommands,
	tenantNamespace,
} from './tenant-catalogue';
import { labelState, phoneNumber, probe } from './zapo-manager';

type Store = ReturnType<typeof createActivationStore>;
type Job = ReturnType<Store['listProvisioningQueue']>[number];
const operator = { id: 'instance-worker', role: 'operator' } as const;
const gatewayAddress = () =>
	`ws://127.0.0.1:${process.env.KOZZ_CONNECT_PORT || 4523}`;

type State =
	| ReturnType<typeof labelState>
	| 'paired'
	| 'activating'
	| 'activation_failed'
	| 'relink_required'
	| 'expired';

export const createInstanceManager = (
	store: Store,
	{
		root = pairingRoot(),
		dataDir = connectRoot(),
		clock = Date.now,
		pairScript = pairingScript(),
		botScript = path.resolve('dist/tenant-worker.js'),
		zapoScript = path.resolve('../../framework/kozz-zapo/dist/tenant-boundary.js'),
		key = path.resolve('keys/privatekey.pem'),
		runPm2 = invokePm2,
		readStatus = probe,
	} = {}
) => {
	absolute(root);
	absolute(dataDir);
	const directory = (id: string) => {
		if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Ativação inválida.');
		return path.join(root, id);
	};
	const jobs = () =>
		store
			.listProvisioningQueue(operator)
			.filter(job => hasPaired(directory(job.activationId)));
	const processes = () => observe(runPm2)();
	const inspect = (entries: Pm2Entry[], service: Service) =>
		findProcess(entries, service.name, service.cwd, service.script);

	const services = ({
		activationId: id,
		aiEnabled,
		paidThrough,
		whatsappNumber,
		revision,
	}: Job): [Service, Service] => {
		const cwd = directory(id);
		const common = {
			GATEWAY_URL: gatewayAddress(),
			KOZZ_TENANT_PAID_THROUGH: String(paidThrough),
			KOZZ_TENANT_REVISION: String(revision),
		};
		const aiEnv = Object.fromEntries(
			[
				'FUELIX_API_KEY',
				'FUELIX_BASE_URL',
				'LLM_MODEL',
				'IMAGE_GENERATION_MODEL',
				'SPEECH_MODEL',
				'TRANSCRIPTION_MODEL',
			].map(name => [name, aiEnabled ? process.env[name] : ''])
		);
		return [
			{
				name: `kozz-bot-${id}`,
				cwd: path.join(cwd, 'bot'),
				script: botScript,
				env: {
					...common,
					...tenantCommandEnvironment(),
					...aiEnv,
					KOZZ_NAMESPACE: tenantNamespace(id),
					KOZZ_TENANT_ID: id,
					KOZZ_CONNECT_DATA_DIR: dataDir,
					KOZZ_TENANT_NUMBER: whatsappNumber,
					KOZZ_TENANT_AI_ENABLED: String(aiEnabled),
				},
			},
			{
				name: tenantBoundaryName(id),
				cwd,
				script: zapoScript,
				env: {
					...common,
					BOUNDARY_NAMESPACE: tenantNamespace(id),
					BOUNDARY_NAME: tenantBoundaryName(id),
					ZAPO_SESSION_ID: 'default',
					ZAPO_AUTH_DB: 'zapo-auth.sqlite',
					ZAPO_MEDIA_DIR: 'media',
					KOZZ_TENANT_NUMBER: whatsappNumber,
				},
			},
		];
	};

	function prepare({ cwd }: Service) {
		mkdirSync(path.join(cwd, 'keys'), { recursive: true, mode: 0o700 });
		const target = path.join(cwd, 'keys/privatekey.pem');
		try {
			symlinkSync(key, target);
		} catch (error) {
			if (
				(error as NodeJS.ErrnoException).code !== 'EEXIST' ||
				readlinkSync(target) !== key
			)
				throw error;
		}
	}

	const verified = (job: Job) =>
		phoneNumber(
			path.join(directory(job.activationId), 'zapo-auth.sqlite'),
			'default'
		) === job.whatsappNumber;

	const workersToSync = (job: Job, entries: Pm2Entry[]) =>
		planWorkers(entries, services(job), job.revision, {
			name: pairingProcessName(job.activationId),
			cwd: directory(job.activationId),
			script: pairScript,
		});

	async function provisionJob(job: Job, entries: Pm2Entry[]) {
		if (
			restarting.has(job.activationId) ||
			!workersToSync(job, entries).length ||
			!verified(job)
		)
			return;
		const claim = store.claimPairing(operator, job.activationId, true);
		if (!claim) return;
		const { job: desired, lease } = claim;
		const current = () =>
			store.ownsPairing(operator, desired.activationId, lease) &&
			store.customerPairing(
				{ id: desired.accountId, role: 'customer' },
				desired.activationId
			)?.revision === desired.revision;
		for (const planned of workersToSync(desired, entries)) {
			const fresh = workersToSync(desired, await processes()).find(
				item => item.service.name === planned.service.name
			);
			if (!current() || !verified(desired) || restarting.has(job.activationId))
				return;
			if (!fresh) continue;
			prepare(fresh.service);
			await applyWorker(runPm2, fresh.service, fresh.entry);
		}
		if (current()) store.markPairingStarted(operator, desired.activationId, lease);
		samples.delete(desired.activationId);
	}

	const workersFor = (job: Job, entries: Pm2Entry[]) => [
		...services(job).map(service => inspect(entries, service)),
		findProcess(
			entries,
			pairingProcessName(job.activationId),
			directory(job.activationId),
			pairScript
		),
	];

	async function stopInactive(job: Job, entries: Pm2Entry[]) {
		for (const entry of workersFor(job, entries)) {
			if (!entry || !running(entry)) continue;
			const fresh = workersFor(job, await processes()).find(
				candidate => candidate?.name === entry.name
			);
			if (!fresh || !running(fresh) || fresh.pid !== entry.pid) continue;
			if (
				store.customerPairing(
					{ id: job.accountId, role: 'customer' },
					job.activationId
				)
			)
				return;
			await runPm2(['stop', entry.name]);
		}
		samples.delete(job.activationId);
	}

	let scanning = false;
	const samples = new Map<
		string,
		{ revision: number; until: number; value: Promise<State> }
	>();
	const restarting = new Set<string>();

	function status(job: Job, snapshot?: Pm2Entry[]) {
		if (!rights(job, clock()).whatsapp) return Promise.resolve('expired' as const);
		const id = job.activationId;
		if (restarting.has(id)) return Promise.resolve('activating' as const);
		const sample = samples.get(id);
		if (sample?.revision === job.revision && sample.until > Date.now())
			return sample.value;
		const value = (async (): Promise<State> => {
			try {
				const entries = snapshot ?? (await processes());
				const [bot, zapo] = services(job).map(service => inspect(entries, service));
				if (!verified(job)) return 'relink_required';
				if (!bot && !zapo) return 'paired';
				if ([bot, zapo].some(entry => entry?.pm2_env.status === 'errored'))
					return 'activation_failed';
				if (
					[bot, zapo].some(
						entry => entry && currentRevision(entry) !== String(job.revision)
					)
				)
					return 'activating';
				if (zapo?.pm2_env.status === 'stopped') return 'disconnected';
				if (bot?.pm2_env.status !== 'online' || zapo?.pm2_env.status !== 'online')
					return 'activating';
				const result = await readStatus({
					address: gatewayAddress(),
					namespace: tenantNamespace(id),
					boundary: tenantBoundaryName(id),
					requiredHandlers: job.aiEnabled
						? [...tenantCommands, 'ai']
						: tenantCommands,
				});
				const state = labelState(result);
				if (state === 'online') return result.botReady ? 'online' : 'activating';
				return state === 'waiting_for_pairing' ? 'relink_required' : state;
			} catch {
				return 'activation_failed';
			}
		})();
		samples.set(id, { revision: job.revision, until: Date.now() + 5000, value });
		return value;
	}

	return {
		automationTarget(accountId: string, id: string) {
			const job = store.customerPairing({ id: accountId, role: 'customer' }, id);
			if (!job || !hasPaired(directory(id)) || !verified(job)) return null;
			return {
				namespace: tenantNamespace(id),
				boundary: tenantBoundaryName(id),
				address: gatewayAddress(),
				legacy: false,
			};
		},
		async provision(snapshot = observe(runPm2)) {
			if (scanning) return;
			scanning = true;
			try {
				const registered = store.listProvisioningQueue(operator);
				const at = clock();
				const active = registered.filter(job => rights(job, at).whatsapp);
				const inactive = [
					...store.listArchivedProvisioning(operator),
					...registered.filter(job => !rights(job, at).whatsapp),
				];
				const paired = active.filter(job => hasPaired(directory(job.activationId)));
				if (!paired.length && !inactive.length) return;
				const entries = await snapshot();
				const tasks = [
					...inactive.map(job => () => stopInactive(job, entries)),
					...paired.map(job => () => provisionJob(job, entries)),
				];
				await reconcile(tasks, perform => perform());
			} finally {
				scanning = false;
			}
		},
		async customer(accountId: string, activationId?: string) {
			const job = store.customerPairing(
				{ id: accountId, role: 'customer' },
				activationId
			);
			return job && hasPaired(directory(job.activationId))
				? { state: await status(job) }
				: null;
		},
		async list(snapshot = observe(runPm2)) {
			const paired = jobs();
			if (!paired.length) return [];
			const entries = await snapshot();
			return Promise.all(
				paired.map(async job => ({
					id: tenantBoundaryName(job.activationId),
					label: job.whatsappNumber,
					linked: true,
					state: await status(job, entries),
				}))
			);
		},
		async restart(id: string) {
			const job = jobs().find(job => tenantBoundaryName(job.activationId) === id);
			if (!job) throw new ActivationError('not_found', 'Instância não gerenciada.');
			if (
				!rights(job, clock()).whatsapp ||
				!verified(job) ||
				restarting.has(job.activationId)
			)
				throw new ActivationError(
					'already_approved',
					'A instância não pode ser reiniciada agora.'
				);
			restarting.add(job.activationId);
			samples.delete(job.activationId);
			try {
				const entries = await processes();
				const registered = services(job).map(service => inspect(entries, service));
				if (!registered.every(Boolean))
					throw new ActivationError(
						'not_found',
						'Aguarde a preparação da instância.'
					);
				for (const entry of registered) {
					const inventory = await processes();
					const fresh = services(job)
						.map(service => inspect(inventory, service))
						.find(item => item?.name === entry!.name);
					if (!fresh || fresh.pid !== entry!.pid || !verified(job))
						throw new ActivationError(
							'stale_instance',
							'A instância mudou. Atualize os detalhes.'
						);
					if (
						store.customerPairing(
							{ id: job.accountId, role: 'customer' },
							job.activationId
						)?.revision !== job.revision
					)
						throw new ActivationError(
							'stale_instance',
							'A instância mudou. Atualize os detalhes.'
						);
					await runPm2(['restart', entry!.name]);
				}
			} finally {
				restarting.delete(job.activationId);
			}
		},
	};
};
