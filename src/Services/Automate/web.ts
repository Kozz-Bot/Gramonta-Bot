import { readHistoryPage } from './history-page';
import express from 'express';
import type { Server } from 'node:http';
import { attachAutomationEvents, type BridgeEntry } from './events';
import type { createActivationStore } from '../TenantActivation/store';
import type { createInstanceManager } from '../TenantActivation/instance-manager';
import type { createZapoManager } from '../TenantActivation/zapo-manager';
import { commandIntegrations } from '../TenantActivation/command-integrations';
import { hasPaidAi } from '../TenantActivation/entitlements';
import {
	tenantCommands,
	tenantIntegrationRequirement,
} from '../TenantActivation/tenant-catalogue';
import type { AutomateSettings } from '../TenantActivation/dashboard-contracts';
import {
	AutomationError,
	automationEvents,
	createAutomationBridge,
	publicStatus,
	type AutomationTarget,
} from './bridge';
import {
	parseCommandInput,
	readMessage,
	runCommand,
	validChat,
	validLimit,
	validMessage,
} from './operations';
import { runtimeCatalog } from './runtime';
import { createAutomationStore, type AutomationGrant } from './store';
import { createCommandMedia } from './command-media';

type Dependencies = {
	activations: () => ReturnType<typeof createActivationStore>;
	instances: () => ReturnType<typeof createInstanceManager>;
	zapo: () => ReturnType<typeof createZapoManager>;
};
const noConnection = () =>
	new AutomationError(
		503,
		'Vincule o WhatsApp da instância para usar a integração.',
		'instance_unavailable'
	);
const notFound = () =>
	new AutomationError(404, 'Instância não encontrada.', 'not_found');
const invalidKey = () =>
	new AutomationError(401, 'Chave de API inválida ou revogada.', 'invalid_key');
const paymentRequired = () =>
	new AutomationError(
		403,
		'A instância precisa de uma assinatura em vigência.',
		'instance_inactive'
	);

export type AutomationPortal = ReturnType<typeof createAutomationPortal>;

export function createAutomationPortal({
	activations,
	instances,
	zapo,
}: Dependencies) {
	let storage: ReturnType<typeof createAutomationStore> | undefined;
	const store = () => (storage ??= createAutomationStore());
	const actor = (grant: AutomationGrant) =>
		({ id: grant.accountId, role: 'customer' }) as const;
	const activation = (grant: AutomationGrant) =>
		activations().customerStatus(actor(grant), grant.activationId);
	const active = (grant: AutomationGrant) =>
		(activation(grant)?.paidThrough ?? 0) > Date.now();
	const managed = (grant: AutomationGrant) =>
		activations().customerZapo(actor(grant), grant.activationId);
	const identify = (header?: string) => {
		const grant = store().authenticate(header);
		if (!grant) throw invalidKey();
		if (!active(grant)) throw paymentRequired();
		return grant;
	};
	const catalog = (
		grant: AutomationGrant,
		record: NonNullable<ReturnType<typeof activation>>
	) => {
		const aiEnabled = hasPaidAi(record.aiEnabled, record.paidThrough);
		const link = managed(grant);
		if (link?.processName === 'kozz-zapo') {
			// Keep the catalogue complete for the adopted bot and respect this plan's AI entitlement.
			return runtimeCatalog().filter(item => item.name !== 'ai' || aiEnabled);
		}
		if (link) return [];
		const legacyMethods = new Map(
			runtimeCatalog().map(item => [item.name, item.methods])
		);
		const commands = tenantCommands.map(name => ({
			name,
			methods: legacyMethods.get(name) ?? [],
		}));
		if (aiEnabled) commands.push({ name: 'ai', methods: ['fallback'] });
		return commands;
	};
	const settings = (grant: AutomationGrant): AutomateSettings => {
		const record = activation(grant);
		if (!record) throw notFound();
		const disabled = store().disabled(grant.activationId);
		const managedInstance = managed(grant);
		const integrationEnv = managedInstance
			? {}
			: commandIntegrations(grant.activationId);
		const supported = managedInstance?.processName !== 'machine-ai-zapo';
		return {
			commands: catalog(grant, record)
				.sort((a, b) => a.name.localeCompare(b.name))
				.map(item => ({
					...item,
					enabled: !disabled.has(item.name),
					requirement: managedInstance
						? undefined
						: tenantIntegrationRequirement(item.name, undefined, integrationEnv),
				})),
			keyCreatedAt: store().key(grant)?.createdAt ?? null,
			canIssueKey: supported && active(grant),
			supported,
			events: [...automationEvents],
		};
	};
	async function settingsWithRegisteredMethods(grant: AutomationGrant) {
		const configured = settings(grant);
		if (!configured.canIssueKey || managed(grant)) return configured;
		try {
			const { connection } = await connectionFor(grant);
			const entries = await connection.bridge.ask<
				{ name: string; handler: { methods: string[] } }[]
			>('Gateway', 'all_modules', undefined, 2_000);
			const methods = new Map(
				entries.map(entry => [entry.name, entry.handler.methods])
			);
			return {
				...configured,
				commands: configured.commands.map(item => ({
					...item,
					methods: methods.get(item.name) ?? item.methods,
				})),
			};
		} catch {
			return configured;
		}
	}

	const customer = express.Router({ mergeParams: true });
	customer.use((req, res, next) => {
		const grant = { activationId: req.params.id, accountId: res.locals.customer.id };
		if (!activation(grant)) return fail(res, notFound());
		res.locals.grant = grant;
		next();
	});
	customer.get('/', async (_req, res) => {
		try {
			res.json(await settingsWithRegisteredMethods(res.locals.grant));
		} catch (error) {
			fail(res, error);
		}
	});
	const authorizeMedia = (grant: AutomationGrant) => {
		if (!activation(grant) || managed(grant)) throw notFound();
	};
	customer.get('/media', async (_req, res) => {
		const grant: AutomationGrant = res.locals.grant;
		try {
			res.json({
				slots: managed(grant)
					? []
					: await createCommandMedia(grant.activationId).list(),
			});
		} catch (error) {
			fail(res, error);
		}
	});
	customer
		.route('/media/:slot')
		.get(async (req, res, next) => {
			const grant: AutomationGrant = res.locals.grant;
			try {
				authorizeMedia(grant);
				const file = await createCommandMedia(grant.activationId).preview(
					req.params.slot
				);
				res.sendFile(file, { cacheControl: false }, error => {
					if (error) next(error);
				});
			} catch (error) {
				next(error);
			}
		})
		.put(async (req, res, next) => {
			const grant: AutomationGrant = res.locals.grant;
			try {
				authorizeMedia(grant);
				const result = await createCommandMedia(grant.activationId).upload(
					req.params.slot,
					req,
					res,
					() => authorizeMedia(grant)
				);
				if (!res.destroyed) res.json(result);
			} catch (error) {
				if (!res.destroyed) next(error);
			}
		})
		.delete(async (req, res, next) => {
			const grant: AutomationGrant = res.locals.grant;
			try {
				authorizeMedia(grant);
				res.json(
					await createCommandMedia(grant.activationId).remove(req.params.slot)
				);
			} catch (error) {
				next(error);
			}
		});
	customer.post('/commands', async (req, res) => {
		const grant: AutomationGrant = res.locals.grant;
		const { name, enabled } = req.body ?? {};
		if (
			typeof enabled !== 'boolean' ||
			!settings(grant).commands.some(item => item.name === name)
		)
			return fail(
				res,
				new AutomationError(
					400,
					'Comando inválido para esta instância.',
					'invalid_command'
				)
			);
		store().setEnabled(grant.activationId, name, enabled);
		try {
			res.json(await settingsWithRegisteredMethods(grant));
		} catch (error) {
			fail(res, error);
		}
	});
	customer.post('/key', (req, res) => {
		const grant: AutomationGrant = res.locals.grant;
		if (req.body?.action === 'revoke') {
			store().revoke(grant);
			return res.json(settings(grant));
		}
		if (req.body?.action !== 'rotate')
			return fail(
				res,
				new AutomationError(400, 'Ação inválida para a chave.', 'invalid_action')
			);
		if (!settings(grant).canIssueKey) return fail(res, paymentRequired());
		const { token } = store().rotate(grant);
		res.json({ ...settings(grant), token });
	});
	customer.use(
		(
			error: unknown,
			_req: express.Request,
			res: express.Response,
			next: express.NextFunction
		) => (res.headersSent ? next(error) : fail(res, error))
	);

	const bridges = new Map<string, BridgeEntry>();
	const targets = new Map<
		string,
		{ until: number; value: Promise<AutomationTarget | null> }
	>();
	function targetFor(grant: AutomationGrant) {
		const id = grant.activationId;
		const cached = targets.get(id);
		if (cached && cached.until > Date.now()) return cached.value;
		const link = managed(grant);
		const value = Promise.resolve().then(() =>
			link
				? zapo().automationTarget(link)
				: instances().automationTarget(grant.accountId, id)
		);
		targets.set(id, { until: Date.now() + 5000, value });
		return value;
	}
	async function connectionFor(grant: AutomationGrant) {
		const target = await targetFor(grant);
		if (!target?.address) throw noConnection();
		const current = bridges.get(grant.activationId);
		if (
			current &&
			JSON.stringify(current.connection.target) === JSON.stringify(target)
		) {
			current.usedAt = Date.now();
			return current;
		}
		current?.connection.bridge.close();
		const entry = {
			connection: { target, bridge: createAutomationBridge(target) },
			usedAt: Date.now(),
			clients: 0,
		};
		bridges.set(grant.activationId, entry);
		return entry;
	}

	// All consumers bind a customer's activation before they can access commands or ZAPO.
	function tenantAccess(grant: AutomationGrant) {
		const getRecord = () => {
			const record = activation(grant);
			if (!record) throw notFound();
			if ((record.paidThrough ?? 0) <= Date.now()) throw paymentRequired();
			return record;
		};
		const commands = () => {
			const record = getRecord();
			const disabled = store().disabled(grant.activationId);
			return catalog(grant, record).map(item => ({
				...item,
				enabled: !disabled.has(item.name),
			}));
		};
		const connection = async () => {
			getRecord();
			const entry = await connectionFor(grant);
			getRecord();
			return entry.connection;
		};
		return {
			record: getRecord,
			commands,
			async chats(limit: number) {
				const { bridge } = await connection();
				return bridge.ask<unknown[]>('Boundary', 'chat_sidebar_list', { limit });
			},
			async searchChats(query: string, limit: number) {
				const { bridge } = await connection();
				return bridge.ask<
					{
						id: string;
						name: string;
						kind: 'group' | 'contact';
						lastMessageTimestamp: number | null;
					}[]
				>('Boundary', 'chat_search', { query, limit }, 10_000);
			},
			async historyPage(chatId: string, limit: number, before?: string) {
				const { bridge } = await connection();
				const page = await readHistoryPage(bridge, chatId, limit, before);
				getRecord();
				return page;
			},
			async history(chatId: string, limit: number) {
				const { bridge } = await connection();
				return bridge.ask<unknown[]>('Boundary', 'recent_chat_messages', {
					chatId,
					limit,
				});
			},
			async text(chatId: string, body: string, authorize = () => {}) {
				const { bridge } = await connection();
				authorize();
				return bridge.ask('Boundary', 'send_text', { chatId, body }, 40_000);
			},
			async poll(
				args: {
					chatId: string;
					name: string;
					options: string[];
					selectableCount?: number;
				},
				authorize = () => {}
			) {
				const { bridge } = await connection();
				authorize();
				return bridge.ask('Boundary', 'send_poll', args, 65_000);
			},
			async run(
				input: ReturnType<typeof parseCommandInput>,
				authorize: (module: string) => void = () => {},
				chatOnly = false
			) {
				const { target, bridge } = await connection();
				return runCommand(
					grant.activationId,
					target,
					bridge,
					input,
					(module, method) => {
						authorize(module);
						if (!commands().some(item => item.name === module))
							throw new AutomationError(
								404,
								'Comando indisponível neste plano ou instância.',
								'unknown_command'
							);
						const requirement =
							!target.legacy &&
							method !== 'help' &&
							tenantIntegrationRequirement(
								module,
								method,
								commandIntegrations(grant.activationId)
							);
						if (requirement)
							throw new AutomationError(
								503,
								requirement,
								'command_integration_required'
							);
						return store().isEnabled(grant.activationId, module);
					},
					chatOnly
				);
			},
		};
	}

	const rates = new Map<
		string,
		{ until: number; requests: number; running: number }
	>();
	function startRequest(grant: AutomationGrant) {
		const id = grant.activationId;
		let rate = rates.get(id);
		if (!rate || rate.until <= Date.now()) {
			rate = {
				until: Date.now() + 60_000,
				requests: 0,
				running: rate?.running ?? 0,
			};
			rates.set(id, rate);
		}
		if (rate.requests >= 120 || rate.running >= 4)
			throw new AutomationError(
				429,
				'Limite de requisições da instância atingido.',
				'rate_limit'
			);
		rate.requests++;
		rate.running++;
		return () => {
			const existing = rates.get(id);
			if (existing) existing.running--;
		};
	}

	type Endpoint = (
		req: express.Request,
		grant: AutomationGrant
	) => unknown | Promise<unknown>;
	const api = express.Router();
	api.use(express.json({ limit: '64kb', strict: true }));

	const endpoint =
		(handler: Endpoint, write = false): express.RequestHandler =>
		async (req, res) => {
			let finish: (() => void) | undefined;
			let claim: { id: string; key: string } | undefined;
			try {
				const grant = identify(req.get('authorization'));
				finish = startRequest(grant);
				if (write) {
					const requestKey = req.get('idempotency-key');
					if (!requestKey || !/^[A-Za-z0-9_.:-]{1,128}$/.test(requestKey))
						throw new AutomationError(
							400,
							'Informe um Idempotency-Key para esta operação.',
							'idempotency_required'
						);
					const previous = store().claim(
						grant.activationId,
						requestKey,
						JSON.stringify([req.path, req.body])
					);
					if (previous.state === 'conflict' || previous.state === 'pending')
						throw new AutomationError(
							409,
							'O identificador já está associado a uma operação.',
							'idempotency_' + previous.state,
							previous.state === 'pending'
						);
					if (previous.state === 'done')
						return res.status(previous.status).json(previous.body);
					claim = { id: grant.activationId, key: requestKey };
				}
				const result = await handler(req, grant);
				const body = { data: result ?? null };
				if (claim) store().finish(claim.id, claim.key, 200, body);
				res.json(body);
			} catch (error) {
				const { status, body } = errorResponse(error);
				if (claim) store().finish(claim.id, claim.key, status, body);
				res.status(status).json(body);
			} finally {
				finish?.();
			}
		};

	api.get(
		'/commands',
		endpoint(
			async (_req, grant) => (await settingsWithRegisteredMethods(grant)).commands
		)
	);
	api.get(
		'/status',
		endpoint(async (_req, grant) => {
			if (!(await targetFor(grant))) return publicStatus(null);
			const { connection } = await connectionFor(grant);
			const boundaries = await connection.bridge.ask<
				{ boundary: { name: string } }[]
			>('Gateway', 'all_boundaries');
			if (
				!boundaries.some(item => item.boundary.name === connection.target.boundary)
			)
				return publicStatus(null);
			return publicStatus(await connection.bridge.ask('Boundary', 'chat_status'));
		})
	);
	api.get(
		'/chats',
		endpoint(async (req, grant) => {
			const limit = validLimit(req.query.limit, 30, 100);
			return tenantAccess(grant).chats(limit);
		})
	);
	api.get(
		'/chats/:chatId/messages',
		endpoint(async (req, grant) => {
			const chatId = validChat(req.params.chatId);
			const limit = validLimit(req.query.limit, 20, 50);
			return tenantAccess(grant).history(chatId, limit);
		})
	);
	api.get(
		'/chats/:chatId/messages/:messageId',
		endpoint(async (req, grant) => {
			const chatId = validChat(req.params.chatId);
			const messageId = validMessage(req.params.messageId);
			const {
				connection: { bridge },
			} = await connectionFor(grant);
			return readMessage(bridge, chatId, messageId);
		})
	);
	api.post(
		'/commands/run',
		endpoint(async (req, grant) => {
			return tenantAccess(grant).run(parseCommandInput(req.body), () =>
				identify(req.get('authorization'))
			);
		}, true)
	);
	api.post(
		'/messages',
		endpoint(async (req, grant) => {
			const chatId = validChat(req.body?.chatId);
			const text = req.body?.text;
			if (typeof text !== 'string' || !text.trim() || text.length > 16384)
				throw new AutomationError(
					400,
					'Informe o texto da mensagem.',
					'invalid_text'
				);
			return tenantAccess(grant).text(chatId, text, () =>
				identify(req.get('authorization'))
			);
		}, true)
	);
	api.post(
		'/polls',
		endpoint(async (req, grant) => {
			const chatId = validChat(req.body?.chatId);
			const { name, options, selectableCount } = req.body;
			if (
				typeof name !== 'string' ||
				!name.trim() ||
				name.length > 256 ||
				!Array.isArray(options) ||
				options.length < 2 ||
				options.length > 12 ||
				options.some(
					value => typeof value !== 'string' || !value.trim() || value.length > 100
				) ||
				new Set(options).size !== options.length ||
				(selectableCount !== undefined &&
					(!Number.isInteger(selectableCount) ||
						selectableCount < 1 ||
						selectableCount > options.length))
			)
				throw new AutomationError(
					400,
					'Informe uma enquete válida com 2 a 12 opções.',
					'invalid_poll'
				);
			return tenantAccess(grant).poll(
				{ chatId, name, options, selectableCount },
				() => identify(req.get('authorization'))
			);
		}, true)
	);
	api.get('/events', (_req, res) =>
		fail(
			res,
			new AutomationError(426, 'Use uma conexão WebSocket.', 'upgrade_required')
		)
	);
	api.use((_req, res) =>
		fail(res, new AutomationError(404, 'Rota não encontrada.', 'not_found'))
	);
	api.use(
		(
			error: unknown,
			_req: express.Request,
			res: express.Response,
			_next: express.NextFunction
		) => fail(res, error)
	);

	const attach = (server: Server) =>
		attachAutomationEvents(server, {
			identify,
			connectionFor,
			targetFor,
			sweep() {
				const now = Date.now();
				for (const [id, entry] of bridges)
					if (!entry.clients && entry.usedAt + 120_000 < now) {
						entry.connection.bridge.close();
						bridges.delete(id);
					}
				for (const [id, entry] of targets) if (entry.until < now) targets.delete(id);
				for (const [id, entry] of rates)
					if (!entry.running && entry.until < now) rates.delete(id);
			},
			dispose() {
				for (const entry of bridges.values()) entry.connection.bridge.close();
				storage?.close();
			},
		});
	return { api, customer, attach, tenantAccess };
}

function errorResponse(error: unknown) {
	if (error instanceof AutomationError)
		return {
			status: error.status,
			body: {
				error: error.message,
				code: error.code,
				...(error.uncertain ? { uncertain: true } : {}),
				...(error.operationId ? { operationId: error.operationId } : {}),
			},
		};
	const status = (error as { status?: number } | null)?.status;
	if (status === 404)
		return {
			status,
			body: { error: 'Mídia não encontrada.', code: 'media_not_found' },
		};
	if (status === 416)
		return {
			status,
			body: { error: 'Intervalo de mídia inválido.', code: 'invalid_range' },
		};
	if (status === 400 || status === 413)
		return {
			status,
			body: { error: 'Corpo da requisição inválido.', code: 'invalid_body' },
		};
	return {
		status: 500,
		body: {
			error: 'Não foi possível concluir a solicitação.',
			code: 'internal_error',
		},
	};
}
function fail(res: express.Response, error: unknown) {
	const { status, body } = errorResponse(error);
	return res.status(status).json(body);
}
