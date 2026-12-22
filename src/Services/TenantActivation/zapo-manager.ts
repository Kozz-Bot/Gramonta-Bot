import { invokePm2, observe, type Inventory } from './pm2';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createModule } from 'kozz-module-maker';
import {
	ActivationError,
	type createActivationStore,
	type ManagedProcess,
} from './store';

const admin = { id: 'gramonta-owner', role: 'operator' } as const;
const definitions = {
	'kozz-zapo': { label: 'Gramonta', app: 'kozz-gramonta-bot' },
	'machine-ai-zapo': { label: 'Maquinário', app: 'machine-ai-chatbot' },
};
const processNames = Object.keys(definitions) as ManagedProcess[];
type Store = ReturnType<typeof createActivationStore>;
type Pm2Process = {
	name: string;
	pm2_env: {
		status?: string;
		pm_cwd: string;
		pm_exec_path: string;
		env?: Record<string, unknown>;
		[key: string]: unknown;
	};
};
type Instance = {
	online: boolean;
	database: string;
	session: string;
	namespace: string;
	boundary: string;
	address?: string;
	requiredHandlers?: string[];
};
type Telemetry = {
	connected?: unknown;
	registered?: unknown;
	hasQr?: unknown;
	ready?: unknown;
	botReady?: boolean;
};
type State =
	| 'online'
	| 'disconnected'
	| 'waiting_for_pairing'
	| 'unavailable'
	| 'number_mismatch';
export const labelState = (status: Telemetry): State => {
	if (
		status.connected === true &&
		status.registered === true &&
		status.hasQr === false &&
		status.ready === true
	)
		return 'online';
	if (status.hasQr === true) return 'waiting_for_pairing';
	return 'disconnected';
};

export function phoneNumber(database: string, session: string) {
	if (!existsSync(database)) return null;
	const db = new DatabaseSync(database, { readOnly: true });
	try {
		const row = db
			.prepare('SELECT me_jid FROM auth_credentials WHERE session_id = ?')
			.get(session);
		const match =
			typeof row?.me_jid === 'string' &&
			row.me_jid.match(/^(\d+)(?::\d+)?@s\.whatsapp\.net$/);
		return match ? '+' + match[1] : null;
	} finally {
		db.close();
	}
}

export async function probe(
	instance: Pick<Instance, 'namespace' | 'boundary' | 'address' | 'requiredHandlers'>
): Promise<Telemetry> {
	const address = instance.address ?? process.env.GATEWAY_URL;
	if (!address) throw new Error('Gateway do Kozz indisponível.');
	const module = createModule({
		name: 'tenant-zapo-monitor-' + process.pid + '-' + randomUUID(),
		address,
		customSocketPath: instance.address ? undefined : process.env.SOCKET_PATH,
		namespace: instance.namespace,
	});
	const { socket } = module;
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			new Promise<Telemetry>((resolve, reject) => {
				socket.once('introduction_ack', ack => {
					if (!ack?.success) return reject(new Error('Registro indisponível.'));
					const status = module.ask.boundary(instance.boundary, 'chat_status');
					const handlers = instance.requiredHandlers
						? module.ask.gateway('all_modules')
						: undefined;
					Promise.all([status, handlers]).then(([result, registered]) => {
						const modules = registered?.response;
						resolve({
							...(result.response as Telemetry),
							botReady: instance.requiredHandlers?.every(
								name =>
									Array.isArray(modules) &&
									modules.some(module => module.name === name)
							),
						});
					}, reject);
				});
				socket.once('connect_error', () =>
					reject(new Error('Gateway indisponível.'))
				);
			}),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() => reject(new Error('Tempo de consulta excedido.')),
					3500
				);
			}),
		]);
	} finally {
		clearTimeout(timer);
		socket.disconnect();
		socket.removeAllListeners();
	}
}

export const createZapoManager = (
	store: Store,
	root = path.resolve(process.cwd(), '../..'),
	runPm2 = invokePm2,
	readStatus = probe
) => {
	type Sample = { state: State; number: string | null };
	const statusCache = new Map<
		ManagedProcess,
		{
			expires: number;
			value: Promise<Sample>;
		}
	>();
	const restarting = new Set<ManagedProcess>();
	const getProcesses = async () =>
		JSON.parse((await runPm2(['jlist'])).stdout) as Pm2Process[];
	const inspect = (
		processName: ManagedProcess,
		processes: Pm2Process[]
	): Instance | null => {
		const spec = definitions[processName];
		if (!spec) return null;
		const matches = processes.filter(process => process.name === processName);
		if (matches.length !== 1) return null;
		const [app] = matches;
		const env = app?.pm2_env;
		const directory = path.join(root, 'instances', spec.app, '.runtime/whatsapp');
		if (
			env?.pm_cwd !== directory ||
			env.pm_exec_path !== path.join(root, 'framework/kozz-zapo/dist/index.js')
		)
			return null;
		const config = (key: string, fallback: string) => {
			const value = env[key] ?? env.env?.[key];
			return typeof value === 'string' && value ? value : fallback;
		};
		return {
			online: env.status === 'online',
			database: path.resolve(directory, config('ZAPO_AUTH_DB', 'zapo-auth.sqlite')),
			session: config('ZAPO_SESSION_ID', 'default'),
			namespace: config('BOUNDARY_NAMESPACE', 'default'),
			boundary: config('BOUNDARY_NAME', 'kozz-zapo'),
		};
	};
	const status = (processName: ManagedProcess, snapshot?:Inventory) => {
		const unavailable: Sample = { state: 'unavailable', number: null };
		if (restarting.has(processName)) return Promise.resolve(unavailable);
		const existing = statusCache.get(processName);
		if (existing && existing.expires > Date.now()) return existing.value;
		const value = (async (): Promise<Sample> => {
			try {
				const instance = inspect(processName, await (snapshot ?? getProcesses)());
				if (!instance) return unavailable;
				if (!instance.online) return { state: 'disconnected', number: null };
				const number = phoneNumber(instance.database, instance.session);
				return { state: labelState(await readStatus(instance)), number };
			} catch {
				return unavailable;
			}
		})();
		statusCache.set(processName, { expires: Date.now() + 5000, value });
		return value;
	};

	return {
		async automationTarget(link: NonNullable<ReturnType<typeof store.customerZapo>>) {
			if (link.processName !== 'kozz-zapo') return null;
			const instance = inspect(link.processName, await getProcesses());
			if (
				!instance?.online ||
				instance.boundary !== 'kozz-zapo' ||
				phoneNumber(instance.database, instance.session) !== link.whatsappNumber
			) return null;
			return {
				namespace: instance.namespace,
				boundary: instance.boundary,
				address: instance.address || process.env.GATEWAY_URL || '',
				socketPath: process.env.SOCKET_PATH,
				legacy: true,
			};
		},
		async adoptExisting() {
			const processes = await getProcesses();
			const primary = inspect('kozz-zapo', processes);
			const machinery = inspect('machine-ai-zapo', processes);
			if (!primary || !machinery)
				throw new Error('O PM2 não corresponde à configuração das instâncias.');
			const number = phoneNumber(primary.database, primary.session);
			if (!number)
				throw new Error('A sessão principal não tem um número verificável.');
			const gramonta = store.adoptZapo(admin, 'kozz-zapo', number);
			const machine = store.adoptZapo(admin, 'machine-ai-zapo');
			return [gramonta, machine].map(item => ({
				processName: item.processName,
				linked: Boolean(item.activationId),
			}));
		},
		async customer(accountId: string, activationId?: string) {
			const link = store.customerZapo(
				{ id: accountId, role: 'customer' },
				activationId
			);
			if (!link || link.paidThrough <= Date.now()) return null;
			const { state, number } = await status(link.processName);
			if (number && number !== link.whatsappNumber)
				return { state: 'number_mismatch' as const };
			return {
				state: state === 'online' && !number ? ('unavailable' as const) : state,
			};
		},
		async list(snapshot = observe(runPm2)) {
			return Promise.all(
				store
					.managedZapo(admin)
					.filter(item => processNames.includes(item.processName))
					.map(async item => ({
						id: item.processName,
						label: definitions[item.processName].label,
						linked: Boolean(item.activationId),
						state: (await status(item.processName, snapshot)).state,
					}))
			);
		},
		async restart(id: string) {
			const processName = processNames.find(name => name === id);
			if (
				!processName ||
				!store.managedZapo(admin).some(item => item.processName === processName)
			)
				throw new ActivationError('not_found', 'Instância não gerenciada.');
			if (restarting.has(processName))
				throw new ActivationError(
					'already_approved',
					'O reinício desta instância já está em andamento.'
				);
			restarting.add(processName);
			statusCache.delete(processName);
			try {
				if (!inspect(processName, await getProcesses()))
					throw new Error('O PM2 não corresponde à configuração da instância.');
				await runPm2(['restart', processName]);
			} finally {
				restarting.delete(processName);
			}
		},
	};
};
