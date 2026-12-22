import { rights } from '../TenantActivation/subscription';
import { connectRoot } from '../TenantActivation/storage';
import path from 'node:path';
import { createRoutines, type Config } from './routines';
import { definitions } from './tools';
import express from 'express';
import type { AutomationPortal } from '../Automate/web';
import { AutomationError } from '../Automate/bridge';
import type { AutomationGrant } from '../Automate/store';
import { validChat } from '../Automate/operations';
import { chatMethodAllowed } from '../ChatCommands/policy';
import { hash } from '../OwnerMCP/store';
import type {
	InstanceDetails,
	TenantAiState,
	TenantChatMessage,
	TenantConsent,
} from '../TenantActivation/dashboard-contracts';
import { createTenantOAuth, identifier } from './oauth';
import { attachTenantMcp } from './mcp';
import { chatTurn, type Completion } from './chat';
import {
	argumentsFor,
	invalid,
	proposal,
	resultStatus,
	type ProposedAction,
} from './tools';
import { createTenantAiStore, type Agent } from './store';

type Dependencies = {
	automation: AutomationPortal;
	listInstances: (id: string) => InstanceDetails[];
	activeSession: (token: string, id: string) => boolean;
	clock?: () => number;
	complete?: Completion;
	modelAvailable?: () => boolean;
};
const cleanupWindow = 60_000;
const unauthorized = () =>
	new AutomationError(
		403,
		'Acesso a esta instância ou agente indisponível.',
		'access_unavailable'
	);
const missingAction = () =>
	new AutomationError(
		409,
		'Esta ação já foi decidida, expirou ou não pertence a esta sessão.',
		'action_unavailable'
	);

export function createTenantAiPortal({
	automation,
	listInstances,
	activeSession,
	complete,
	clock = Date.now,
	modelAvailable = () => Boolean(process.env.FUELIX_API_KEY),
}: Dependencies) {
	let database: ReturnType<typeof createTenantAiStore> | undefined;
	let lastSweep = 0;
	const store = () => {
		database ??= createTenantAiStore();
		if (lastSweep + cleanupWindow <= Date.now()) {
			database.sweep();
			lastSweep = Date.now();
		}
		return database;
	};
	const bind = (grant: AutomationGrant) => {
		const access = automation.tenantAccess(grant);
		const record = access.record();
		if (!rights(record, clock()).assistant)
			throw new AutomationError(
				403,
				'O adicional de IA precisa estar ativo nesta instância.',
				'ai_required'
			);
		return { access, record };
	};
	const oauth = createTenantOAuth(store, grant => bind(grant).record);

	type Caller = {
		grant: AutomationGrant;
		origin: string;
		label: string;
		writes: boolean;
		routine?: Config;
		pages?: Map<string, { cursor: string | null; partial: boolean; count: number }>;
		check: () => void;
	};
	async function tool(caller: Caller, name: string, value: unknown) {
		caller.check();
		const { access } = bind(caller.grant);
		const args = argumentsFor(name, value, caller.writes);
		if (name === 'whatsapp_list_commands')
			return access
				.commands()
				.map(command => ({
					...command,
					methods: command.methods.filter(method =>
						chatMethodAllowed(command.name, method)
					),
				}))
				.filter(command => command.methods.length > 0);
		if (name === 'whatsapp_find_chats') {
			const matches = await access.searchChats(
				typeof args.query === 'string' ? args.query : '',
				Number(args.limit ?? 20)
			);
			caller.check();
			return matches;
		}
		if (name === 'whatsapp_chat_history') {
			const chatId = validChat(args.chatId);
			if (caller.pages) {
				const previous = caller.pages.get(chatId);
				if (previous?.cursor === null)
					return { messages: [], end: true, partial: previous.partial };
				const page = await access.historyPage(
					chatId,
					Number(args.limit ?? 15),
					previous?.cursor
				);
				caller.check();
				const partial = Boolean(page.partial || previous?.partial);
				caller.pages.set(chatId, {
					cursor: page.nextCursor,
					partial,
					count: (previous?.count ?? 0) + page.messages.length,
				});
				return { messages: page.messages, end: page.nextCursor === null, partial };
			}
			const messages = (await access.history(
				chatId,
				Number(args.limit ?? 15)
			)) as Summary[];
			caller.check();
			return (messages ?? [])
				.filter(message => message.chatId === chatId)
				.map(message => ({
					id: message.id,
					author: message.contact?.publicName || message.from,
					body: typeof message.body === 'string' ? message.body.slice(0, 1500) : '',
					timestamp: message.timestamp,
					fromMe: message.fromHostAccount === true,
					hasMedia: message.hasMedia === true,
					replyToId: message.replyTo?.id,
				}));
		}
		if (name === 'whatsapp_action_status') {
			const action =
				identifier(args.id) && store().action(caller.grant, args.id, caller.origin);
			if (!action) throw missingAction();
			return action;
		}
		const { action, preview } = proposal(name, args);
		if (
			action.kind === 'command' &&
			/^[!/](?:ai|ia)(?:\s|$)/i.test(action.input.body)
		)
			throw invalid('Use o chat para conversar com a IA.');
		const chatId = action.kind === 'command' ? action.input.chatId : action.chatId;
		if (caller.routine) {
			if (
				!caller.routine.actions.includes(name) ||
				writing.has(caller.grant.activationId) ||
				runningActions >= 16
			)
				throw unauthorized();
			writing.add(caller.grant.activationId);
			runningActions++;
			try {
				caller.check();
				const result =
					action.kind === 'command'
						? await access.run(action.input, caller.check, true)
						: action.kind === 'text'
							? await access.text(action.chatId, action.body, caller.check)
							: await access.poll(action, caller.check);
				const outcome = resultStatus(result, action);
				if (outcome.status !== 'completed') throw Error();
				return outcome;
			} finally {
				runningActions--;
				writing.delete(caller.grant.activationId);
			}
		}
		const matches = await access.searchChats(chatId, 1).catch(() => []);
		const chatName = matches
			.find(item => item.id === chatId)
			?.name.replace(/[\p{Cc}\p{Cf}]/gu, ' ')
			.trim()
			.slice(0, 200);
		caller.check();
		const queued = store().queue(
			caller.grant,
			caller.origin,
			caller.label,
			{ kind: action.kind, chatId, chatName, preview },
			action
		);
		if (!queued)
			throw new AutomationError(
				429,
				'Revise as ações pendentes antes de pedir outras.',
				'pending_limit'
			);
		return queued;
	}

	async function runAgentTool(agent: Agent, name: string, args: unknown) {
		const sessions = agentRunning.get(agent.id) ?? 0;
		if (sessions >= 4)
			throw new AutomationError(429, 'Aguarde as consultas deste agente.', 'busy');
		agentRunning.set(agent.id, sessions + 1);
		try {
			return await tool(
				{
					grant: agent,
					origin: agent.id,
					label: 'Agente externo · ' + agent.name,
					writes: agent.canRequestActions,
					check: () => {
						if (!store().agent(agent.id)) throw unauthorized();
						bind(agent);
					},
				},
				name,
				args
			);
		} finally {
			const remaining = (agentRunning.get(agent.id) ?? 1) - 1;
			if (remaining) agentRunning.set(agent.id, remaining);
			else agentRunning.delete(agent.id);
		}
	}
	const agentRunning = new Map<string, number>();
	attachTenantMcp(oauth, bind, runAgentTool);
	const endpoint =
		(handler: express.RequestHandler): express.RequestHandler =>
		(req, res, next) => {
			Promise.resolve()
				.then(() => handler(req, res, next))
				.catch(error => {
					const status = error instanceof AutomationError ? error.status : 502;
					const message =
						error instanceof AutomationError
							? error.message
							: 'Não foi possível concluir esta solicitação.';
					res.status(status).json({ error: message });
				});
		};

	const customer = express.Router({ mergeParams: true });
	customer.get(
		'/authorize/:ticket',
		endpoint((req, res) => {
			const info = oauth.request(req.params.ticket);
			if (!info)
				throw new AutomationError(
					404,
					'O pedido de autorização expirou. Abra a conexão novamente no agente.',
					'consent_expired'
				);
			res.json({
				name: info.name,
				callback: info.redirect,
				canRequestActions: info.canRequestActions,
				instances: listInstances(res.locals.customer.id).filter(
					item => item.aiStatus === 'active'
				),
			} satisfies TenantConsent);
		})
	);
	customer.post(
		'/authorize/:ticket',
		endpoint((req, res) => {
			const { activationId, accept, writes } = req.body ?? {};
			if (
				typeof activationId !== 'string' ||
				typeof accept !== 'boolean' ||
				typeof writes !== 'boolean' ||
				(accept && !activationId)
			)
				throw invalid();
			const redirect = oauth.consent(
				req.params.ticket,
				{ accountId: res.locals.customer.id, activationId },
				{ accept, writes }
			);
			if (!redirect)
				throw new AutomationError(
					410,
					'O pedido de autorização expirou.',
					'consent_expired'
				);
			res.json({ redirect });
		})
	);

	type Conversation = {
		savedId?: string;
		messages: TenantChatMessage[];
		touched: number;
		busy: boolean;
	};
	const conversations = new Map<string, Conversation>();
	let busy = 0;
	let runningActions = 0;
	const writing = new Set<string>();
	const conversationKey = (grant: AutomationGrant, session: string) =>
		session + ':' + grant.activationId;
	const conversation = (grant: AutomationGrant, session: string, create = false) => {
		const key = conversationKey(grant, session);
		const now = Date.now();
		for (const [id, entry] of conversations)
			if (!entry.busy && entry.touched + 3600_000 < now) conversations.delete(id);
		let entry = conversations.get(key);
		if (!entry && create) {
			if (conversations.size >= 500) {
				for (const [id, value] of conversations)
					if (!value.busy) {
						conversations.delete(id);
						break;
					}
			}
			entry = { messages: [], touched: now, busy: false };
			conversations.set(key, entry);
		}
		if (entry) entry.touched = now;
		return entry;
	};
	const forget = (session: string) => {
		const prefix = hash(session) + ':';
		for (const key of conversations.keys())
			if (key.startsWith(prefix)) conversations.delete(key);
	};
	const conversationMissing = () =>
		new AutomationError(
			404,
			'Conversa salva não encontrada nesta instância.',
			'conversation_not_found'
		);
	const conversationBusy = () =>
		new AutomationError(409, 'Aguarde a resposta do assistente.', 'busy');
	const messagesFor = (grant: AutomationGrant, entry?: Conversation) =>
		entry?.savedId
			? (store().conversationMessages(grant, entry.savedId) ?? [])
			: (entry?.messages ?? []);
	const activity = (grant: AutomationGrant, session: string) => ({
		actions: store().actions(grant, session),
		agents: store().list(grant),
		savedConversations: store().savedConversations(grant),
	});
	const state = (grant: AutomationGrant, session: string): TenantAiState => {
		const entry = conversation(grant, session);
		return {
			messages: messagesFor(grant, entry),
			conversationId: entry?.savedId ?? null,
			...activity(grant, session),
			mcpUrl: oauth.resourceUrl(),
			assistantAvailable: modelAvailable(),
		};
	};

	const instance = express.Router({ mergeParams: true });
	instance.use(
		endpoint((req, res, next) => {
			const grant: AutomationGrant = {
				accountId: res.locals.customer.id,
				activationId: req.params.id,
			};
			bind(grant);
			res.locals.tenantGrant = grant;
			res.locals.assistantSession = hash(res.locals.customerToken);
			next();
		})
	);

	const manual = new Set<Promise<boolean>>();
	const routineKey = (g: AutomationGrant) =>
		JSON.stringify([g.accountId, g.activationId]);
	let scheduler: ReturnType<typeof createRoutines> | undefined;
	const routines = () =>
		(scheduler ??= createRoutines(
			path.join(connectRoot(), 'routines.sqlite'),
			async (key, c, id, chats, actions) => {
				const [accountId, activationId] = JSON.parse(key);
				const grant = { accountId, activationId };
				const check = () => {
					bind(grant);
					if (!modelAvailable()) throw unauthorized();
				};
				check();
				const pages = new Map<
					string,
					{ cursor: string | null; partial: boolean; count: number }
				>();
				const caller = {
					pages,
					grant,
					origin: 'routine:' + id,
					label: 'Rotina de IA',
					writes: c.actions.length > 0,
					check,
					routine: c,
				};
				const answer = await chatTurn(
					[],
					c.prompt,
					async (name, args) => {
						if (
							!definitions(false).some(d => d.name === name) &&
							!c.actions.includes(name)
						)
							throw unauthorized();
						const result = await tool(caller, name, args);
						const chat = (args as { chatId?: string }).chatId;
						if (
							chat &&
							(name === 'whatsapp_chat_history' || c.actions.includes(name)) &&
							!chats.includes(chat)
						)
							chats.push(chat);
						if (c.actions.includes(name))
							actions.push(
								name + ' · ' + chat + ' · ' + (result as { detail: string }).detail
							);
						return result;
					},
					complete,
					c
				);
				const coverage = Array.from(
					pages,
					([chat, p]) =>
						chat +
						' · ' +
						p.count +
						' mensagens · ' +
						(p.cursor
							? 'histórico parcial, há mensagens anteriores'
							: 'fim do histórico local') +
						(p.partial ? ' · conteúdo incompleto' : '')
				);
				return [answer, ...coverage].join('\n');
			}
		));
	instance.get(
		'/routine',
		endpoint((_req, res) =>
			res.json(routines().view(routineKey(res.locals.tenantGrant)))
		)
	);
	instance.post(
		'/routine',
		endpoint(async (req, res) => {
			const key = routineKey(res.locals.tenantGrant);
			const db = routines();
			const current = db.view(key);
			if (current.running) throw invalid('Rotina em execução.');
			const op = req.body?.op;
			if (op === 'run') {
				if (!current.config) throw invalid('Rotina indisponível.');
				// The reservation is synchronous. Long history scans outlive the HTTP request.
				const task = db.run(key, true);
				const claimed = db.view(key);
				if (!claimed.running) {
					await task;
					throw invalid('Rotina indisponível.');
				}
				manual.add(task);
				void task.finally(()=>manual.delete(task)).catch(() =>
					console.warn('[Kozz] Falha ao persistir execução manual.')
				);
				res.status(202).json(claimed);
				return;
			} else if (op === 'save') {
				const { prompt, zone, time, day, actions } = req.body;
				try {
					db.save(
						key,
						{ prompt, zone, time, day, actions },
						!!current.config && !current.due
					);
				} catch {
					throw invalid('Confira o prompt, as ações, o dia, a hora e o fuso.');
				}
			} else if (current.config && (op === 'pause' || op === 'resume'))
				db.save(key, current.config, op === 'pause');
			else throw invalid();
			res.json(db.view(key));
		})
	);
	instance.post(
		'/routine/history',
		endpoint(async (req, res) => {
			const grant = res.locals.tenantGrant;
			const chatId = validChat(req.body?.chatId);
			if (
				!routines()
					.view(routineKey(grant))
					.history.some(h => h.chats.includes(chatId))
			)
				throw unauthorized();
			const before = req.body?.before;
			if (
				before !== undefined &&
				(typeof before !== 'string' || !before || before.length > 512)
			)
				throw invalid();
			const page = await bind(grant).access.historyPage(chatId, 30, before);
			bind(grant);
			res.json(page);
		})
	);
	instance.get(
		'/',
		endpoint((_req, res) =>
			res.json(state(res.locals.tenantGrant, res.locals.assistantSession))
		)
	);
	instance.get(
		'/activity',
		endpoint((_req, res) =>
			res.json(activity(res.locals.tenantGrant, res.locals.assistantSession))
		)
	);
	instance.post(
		'/chat',
		endpoint(async (req, res) => {
			const {
				tenantGrant: grant,
				assistantSession: session,
				customerToken,
			} = res.locals;
			const input = typeof req.body?.input === 'string' ? req.body.input.trim() : '';
			if (!input || input.length > 6000)
				throw invalid('Escreva uma mensagem com até 6 mil caracteres.');
			const confirming = /^(?:eu\s+)?confirmo[.!\s]*$/i.test(input);
			if (!confirming && !modelAvailable())
				throw new AutomationError(
					503,
					'O assistente está indisponível no momento.',
					'model_unavailable'
				);
			const entry = conversation(grant, session, true)!;
			if (entry.busy || busy >= 12)
				throw new AutomationError(429, 'Aguarde a conclusão da conversa.', 'busy');
			entry.busy = true;
			busy++;
			const check = () => {
				if (!activeSession(customerToken, grant.accountId)) throw unauthorized();
				bind(grant);
			};
			try {
				const caller = {
					grant,
					origin: 'session:' + session,
					label: 'Assistente do Kozz',
					writes: true,
					check,
				};
				const answer = confirming
					? store()
							.actions(grant, session)
							.some(action => action.status === 'pending')
						? 'Confira a prévia em “Confirmações do WhatsApp” no painel e use o botão da ação.'
						: 'Não há nenhuma ação aguardando aprovação nesta instância. Peça para preparar uma nova prévia.'
					: await chatTurn(
							messagesFor(grant, entry).slice(-12),
							input,
							(name, args) => tool(caller, name, args),
							complete
						);
				check();
				const turn: TenantChatMessage[] = [
					{ role: 'user', content: input },
					{ role: 'assistant', content: answer },
				];
				if (entry.savedId) {
					if (!store().appendMessages(grant, entry.savedId, turn))
						throw conversationMissing();
				} else {
					entry.messages.push(...turn);
				}
				res.json(state(grant, session));
			} finally {
				busy--;
				entry.busy = false;
			}
		})
	);
	instance.post(
		'/conversations/save',
		endpoint((_req, res) => {
			const { tenantGrant: grant, assistantSession: session } = res.locals;
			const entry = conversation(grant, session);
			if (entry?.busy) throw conversationBusy();
			if (!entry || (!entry.savedId && !entry.messages.length))
				throw invalid('Escreva uma mensagem antes de salvar a conversa.');
			if (!entry.savedId) {
				entry.savedId = store().saveConversation(grant, entry.messages);
				entry.messages = [];
			}
			res.json(state(grant, session));
		})
	);
	instance.post(
		'/conversations/:conversationId/open',
		endpoint((req, res) => {
			const { tenantGrant: grant, assistantSession: session } = res.locals;
			if (
				!identifier(req.params.conversationId) ||
				!store().conversationMessages(grant, req.params.conversationId)
			)
				throw conversationMissing();
			const entry = conversation(grant, session, true)!;
			if (entry.busy) throw conversationBusy();
			entry.savedId = req.params.conversationId;
			entry.messages = [];
			res.json(state(grant, session));
		})
	);
	instance.post(
		'/actions/:action/dismiss',
		endpoint((req, res) => {
			const { tenantGrant: grant, assistantSession: session } = res.locals;
			if (
				!identifier(req.params.action) ||
				!store().dismiss(grant, req.params.action, session)
			)
				throw missingAction();
			res.json(state(grant, session));
		})
	);
	instance.post(
		'/reset',
		endpoint((_req, res) => {
			const { tenantGrant: grant, assistantSession: session } = res.locals;
			const entry = conversation(grant, session);
			if (entry?.busy) throw conversationBusy();
			conversations.delete(conversationKey(grant, session));
			res.json(state(grant, session));
		})
	);
	instance.post(
		'/agents/:agent/revoke',
		endpoint((req, res) => {
			const { tenantGrant: grant, assistantSession: session } = res.locals;
			if (!identifier(req.params.agent) || !store().revoke(grant, req.params.agent))
				throw new AutomationError(
					404,
					'Conexão não encontrada nesta instância.',
					'not_found'
				);
			res.json(state(grant, session));
		})
	);
	instance.post(
		'/actions/:action',
		endpoint((req, res) => {
			const {
				tenantGrant: grant,
				assistantSession: session,
				customerToken,
			} = res.locals;
			const accept = req.body?.accept;
			if (!identifier(req.params.action) || typeof accept !== 'boolean')
				throw invalid();
			if (accept && (writing.has(grant.activationId) || runningActions >= 16))
				throw new AutomationError(
					429,
					'Aguarde a execução da ação anterior.',
					'busy'
				);
			const action = store().decide(grant, req.params.action, accept, session);
			if (!action) throw missingAction();
			if (accept) {
				runningActions++;
				writing.add(grant.activationId);
				void (async () => {
					try {
						const { access } = bind(grant);
						const check = () => {
							if (!activeSession(customerToken, grant.accountId))
								throw unauthorized();
							if (!action.origin.startsWith('session:')) {
								const agent = store().agent(action.origin);
								if (
									!agent?.canRequestActions ||
									agent.accountId !== grant.accountId ||
									agent.activationId !== grant.activationId
								)
									throw unauthorized();
							}
							bind(grant);
						};
						check();
						const payload = JSON.parse(action.payload) as ProposedAction;
						const result =
							payload.kind === 'command'
								? await access.run(payload.input, check, true)
								: payload.kind === 'text'
									? await access.text(payload.chatId, payload.body, check)
									: await access.poll(payload, check);
						store().finish(grant, action.id, resultStatus(result, payload));
					} catch (error) {
						store().finish(grant, action.id, {
							status:
								error instanceof AutomationError && !error.uncertain
									? 'failed'
									: 'uncertain',
							detail:
								error instanceof AutomationError
									? error.message
									: 'O resultado não foi confirmado. Confira a conversa.',
						});
					} finally {
						writing.delete(grant.activationId);
						runningActions--;
					}
				})().catch(() =>
					console.warn('[Kozz Connect] Resultado da ação não pôde ser registrado.')
				);
			}
			res.status(accept ? 202 : 200).json(state(grant, session));
		})
	);
	return {
		drainManual: () => Promise.allSettled(manual),
		recoverRoutines: () => routines().recover(),
		tickRoutines: () => routines().tick(),
		customer,
		instance,
		mcp: oauth.router,
		forget,
	};
}

type Summary = {
	id: string;
	chatId: string;
	from: string;
	fromHostAccount: boolean;
	timestamp: number;
	body: string;
	hasMedia: boolean;
	contact?: { publicName?: string };
	replyTo?: { id: string };
};
