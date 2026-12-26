import { ownerRoute, routineRoute, relay, socketPath } from './local';
import { remote, serveBot } from './execution';
import { startScheduler } from './scheduler';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { MessageObj } from 'kozz-module-maker/dist/Message';
import {
	clearPanelSessions,
	forgetPanelSession,
	panelWorkspace,
	type PanelSession,
} from './auth';
import { runPanelAi } from './bridge';
import {
	approvalQueue,
	bindPanelOrigin,
	ownerOrigin,
	ownerBoundary,
} from '../OwnerAI/control';
import { executeOwnerTool } from '../OwnerAI/execute';
import { moduleCatalog, ownerAiSocket } from '../OwnerAI/modules';
import { periodicGroups } from '../PeriodicStatus/groups';
import { summarizeAiUsage } from '../../API/AiObservability';
import {
	createMcpRouter,
	publicAgents,
	revokeAgent,
	listAgentActions,
	decideAgentAction,
	updateAgentPolicy,
} from '../OwnerMCP/server';
import { mcpOrigin } from '../OwnerMCP/oauth';
import { createTenantPortal } from '../TenantActivation/web';

const safeOrigin = (host: string | undefined) => {
	if (!host || !/^[a-z0-9.:[\]-]+$/i.test(host)) throw new Error('Host inválido.');
	return new URL(`https://${host}`).origin;
};
const resultText = (result: unknown) => {
	const value = result as any;
	return value?.submitted
		? 'Mensagem enviada ao WhatsApp. Entrega e leitura ainda não confirmadas.'
		: value?.updated
			? 'Configuração atualizada.'
			: value?.invoked
				? 'Módulo executado. Confira o resultado no chat de destino.'
				: 'O módulo não executou o comando. Confira suas restrições e os argumentos.';
};
export const createPanelRequester = (
	session: PanelSession,
	input = '',
	active = session.isActive
) => {
	const output: string[] = [];
	const reply = Object.assign(
		(value: unknown) => {
			output.push(String(value));
		},
		{
			withButtons: () => {
				output.push('Preparei uma ação para você revisar e confirmar.');
			},
		}
	);
	const transport = session.requester();
	const requester = {
		...transport,
		reply,
		react: () => {},
		rawCommand: {
			...transport.rawCommand,
			query: input,
			immediateArg: input,
		},
		message: {
			...transport.message,
			body: `!ai ${input}`,
			santizedBody: `!ai ${input}`,
			quotedMessage: undefined,
			media: undefined,
		},
	} as unknown as MessageObj;
	bindPanelOrigin(requester, session.id, undefined, active, session.boundaryToken);
	return { requester, output };
};
const recentAudit = () => {
	const file = path.resolve('.runtime/owner-ai/audit.jsonl');
	if (!fs.existsSync(file)) return [];
	const size = fs.statSync(file).size,
		length = Math.min(size, 64 * 1024),
		buffer = Buffer.alloc(length);
	const fd = fs.openSync(file, 'r');
	try {
		fs.readSync(fd, buffer, 0, length, size - length);
	} finally {
		fs.closeSync(fd);
	}
	const lines = buffer.toString('utf8').split('\n');
	if (size > length) lines.shift();
	return lines
		.filter(Boolean)
		.slice(-80)
		.reverse()
		.flatMap(line => {
			try {
				const { at, operation, status, targetHash } = JSON.parse(line);
				return [{ at, operation, status, targetHash }];
			} catch {
				return [];
			}
		});
};
export const createOwnerPanelApp = (
	tenantPortal = createTenantPortal(),
	requesterFactory?: Parameters<typeof panelWorkspace>[3],
	options: { remoteOwner?: boolean; remoteRoutines?: boolean; preview?: boolean } = {}
) => {
	const app = express();
	const ownerAccount = (req: express.Request) => {
		const account = tenantPortal.browserAccount(req);
		return account?.role === 'owner' ? account : undefined;
	};
	const protectedSession = (req: express.Request, origin: string) => {
		const account = ownerAccount(req);
		if (!account) return undefined;
		return panelWorkspace(account, origin, () =>
			tenantPortal.ownerSessionActive(account.sessionId, account.id), requesterFactory
		);
	};
	app.disable('x-powered-by');
	app.use((_req, res, next) => {
		res.set({
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
			'Referrer-Policy': 'no-referrer',
			'Content-Security-Policy':
				"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
			'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
		});
		next();
	});
	app.use((req,res,next) => {
		if (options.preview && (req.method !== 'GET' || !/^\/(?:$|conta\/$|cliente\.html$|login\.(?:css|js)$|assinaturas\.css$|painel-assets\/)/.test(req.path)))
			return res.status(503).json({error:'Painel em validação.'});
		if(options.remoteOwner && ownerRoute(req.path)) return relay('bot',req,res);
		if(options.remoteRoutines && routineRoute(req)) return relay('scheduler',req,res);
		next();
	});
	app.use('/automate/v1', tenantPortal.automation.api);
	app.use(tenantPortal.assistant.mcp);
	app.use(createMcpRouter(async (req, origin) => protectedSession(req, origin)));
	// Stripe signs the exact HTTP body and does not use a browser cookie or Origin.
	app.use('/conta/api/stripe/webhook', tenantPortal.stripeWebhook);
	const apiPaths = ['/api', '/conta/api'];
	app.use(apiPaths, express.json({ limit: '64kb', strict: true }));
	app.use(apiPaths, (req, res, next) => {
		try {
			const origin = safeOrigin(req.get('host'));
			if (req.method !== 'GET' && req.get('origin') !== origin)
				return res.status(403).json({
					error:
						'Origem recusada. Acesse o painel pelo endereço HTTPS da infraestrutura.',
				});
			if (req.get('sec-fetch-site') === 'cross-site')
				return res
					.status(403)
					.json({ error: 'Solicitação de outro site recusada.' });
			res.locals.origin = origin;
			next();
		} catch {
			res.status(400).json({ error: 'Endereço inválido.' });
		}
	});
	app.use('/conta/api', tenantPortal.customer);
	app.get('/api/auth', (req, res) => {
		try {
			const session = protectedSession(req, res.locals.origin);
			res.json(
				session
					? { authenticated: true, csrf: session.csrf, expiresAt: session.expiresAt }
					: { authenticated: false }
			);
		} catch {
			res.status(503).json({ error: 'Acesso do proprietário indisponível.' });
		}
	});
	app.use('/api', (req, res, next) => {
		try {
			const session = protectedSession(req, res.locals.origin);
			if (!session)
				return res
					.status(401)
					.json({ error: 'Entre com a conta proprietária do Kozz Connect.' });
			if (req.method !== 'GET' && req.get('x-csrf-token') !== session.csrf)
				return res.status(403).json({
					error: 'Proteção da sessão recusou a solicitação. Atualize a página.',
				});
			res.locals.session = session;
			next();
		} catch {
			res.status(503).json({ error: 'Acesso do proprietário indisponível.' });
		}
	});
	app.use('/api/tenant-activations', tenantPortal.operator);
	app.post(['/api/logout', '/api/logout-all'], (req, res) => {
		try {
			const session: PanelSession = res.locals.session;
			const all = req.path === '/api/logout-all';
			tenantPortal.endBrowserSession(req, res, all ? session.accountId : undefined);
			void session.revokeDelegation(all).catch(() => {});
			if (all) clearPanelSessions(session.accountId);
			else forgetPanelSession(session);
			res.json({ ok: true });
		} catch {
			res
				.status(503)
				.json({ error: 'Não foi possível concluir a revogação. Tente novamente.' });
		}
	});
	app.get('/api/state', async (_req, res) => {
		try {
			const session: PanelSession = res.locals.session;
			const usage = await summarizeAiUsage(100);
			res.json({
				expiresAt: session.expiresAt,
				modules: moduleCatalog(),
				posts: periodicGroups.load(),
				pending: approvalQueue.list(`web:${session.id}`),
				activity: recentAudit(),
				usage: {
					calls: usage.totals.count,
					errors: usage.totals.errors,
					tokens: usage.totals.totalTokens,
				},
				selfChatId: session.selfChatId,
				history: session.history,
			});
		} catch {
			res
				.status(503)
				.json({ error: 'Não foi possível carregar o painel. Tente novamente.' });
		}
	});
	app.get('/api/agents', async (_req, res) => {
		try {
			const { requester } = createPanelRequester(res.locals.session);
			await ownerBoundary(requester, 'authorize');
			res.json({
				endpoint: mcpOrigin() ? `${mcpOrigin()}/wpp/mcp` : null,
				agents: publicAgents(),
				pending: listAgentActions(),
			});
		} catch {
			res.status(503).json({ error: 'Não foi possível consultar os agentes.' });
		}
	});
	app.post('/api/agents/revoke', async (req, res) => {
		try {
			await ownerBoundary(
				createPanelRequester(res.locals.session).requester,
				'authorize'
			);
			if (typeof req.body.id !== 'string') throw new Error();
			await revokeAgent(req.body.id);
			res.json({ ok: true });
		} catch {
			res.status(400).json({ error: 'Não foi possível revogar o agente.' });
		}
	});
	app.post('/api/agents/policy', async (req, res) => {
		const session: PanelSession = res.locals.session;
		if (session.busy)
			return res.status(409).json({ error: 'Aguarde a operação atual.' });
		session.busy = true;
		try {
			const b = req.body;
			const current = publicAgents().find(a => a.id === b.id);
			if (
				typeof b.id !== 'string' ||
				!Number.isSafeInteger(b.expectedVersion) ||
				!['manual', 'automatic'].includes(b.approvalMode) ||
				typeof b.allCommands !== 'boolean' ||
				((b.approvalMode === 'automatic' ||
					(b.allCommands && !current?.permissions.commands.includes('*'))) &&
					(b.confirmation !== 'AUTORIZAR' || b.understood !== true))
			)
				return res.status(400).json({
					error: 'Revise o agente e confirme expressamente a autorização.',
				});
			const { requester } = createPanelRequester(session);
			await ownerBoundary(requester, 'authorize');
			res.json(
				await updateAgentPolicy(
					requester,
					b.id,
					b.expectedVersion,
					b.approvalMode,
					b.allCommands,
					b.commands
				)
			);
		} catch {
			res.status(409).json({
				error:
					'Não foi possível confirmar a mudança. Atualize o painel; se a política ficar divergente, revogue e reconecte o agente.',
			});
		} finally {
			session.busy = false;
		}
	});
	app.post('/api/agents/approve', async (req, res) => {
		const session: PanelSession = res.locals.session;
		if (session.busy)
			return res.status(409).json({ error: 'Aguarde a operação atual.' });
		session.busy = true;
		try {
			await ownerBoundary(createPanelRequester(session).requester, 'authorize');
			if (typeof req.body.id !== 'string' || typeof req.body.accept !== 'boolean')
				throw new Error();
			res.json(await decideAgentAction(req.body.id, req.body.accept));
		} catch {
			res.status(400).json({
				error:
					'Ação indisponível ou resultado incerto. Confira o WhatsApp antes de repetir.',
			});
		} finally {
			session.busy = false;
		}
	});
	app.get('/api/whatsapp', async (_req, res) => {
		const socket = ownerAiSocket();
		let eventName: string | undefined;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const capture = (event: string, payload: { request?: { id?: string } }) => {
			if (event === 'ask_resource' && payload.request?.id)
				eventName = `reply_resource/${payload.request.id}`;
		};
		try {
			if (socket && !socket.connected) throw new Error();
			const session: PanelSession = res.locals.session;
			socket?.onAnyOutgoing(capture);
			const requester = session.requester();
			const request = requester.ask.boundary(requester.message.boundaryId, 'chat_status');
			socket?.offAnyOutgoing(capture);
			const { response } = await Promise.race([
				request,
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error()), 10_000);
				}),
			]);
			// Only booleans are returned, never QR/session keys.
			res.json({
				connected: response?.connected === true,
				registered: response?.registered === true,
				hasQr: response?.hasQr === true,
				ready: response?.ready === true,
			});
		} catch {
			res.status(503).json({ error: 'WhatsApp indisponível no momento.' });
		} finally {
			if (timer) clearTimeout(timer);
			socket?.offAnyOutgoing(capture);
			if (eventName) socket?.removeAllListeners(eventName);
		}
	});
	app.post('/api/search', async (req, res) => {
		try {
			const { requester } = createPanelRequester(res.locals.session);
			const query = typeof req.body.query === 'string' ? req.body.query : '';
			const kind = ['contact', 'group', 'all'].includes(String(req.body.kind))
				? String(req.body.kind)
				: 'all';
			res.json(await ownerBoundary(requester, 'search', { query, kind }));
		} catch {
			res
				.status(400)
				.json({ error: 'Não foi possível pesquisar. Confira o nome e sua sessão.' });
		}
	});
	app.post('/api/history', async (req, res) => {
		try {
			const { requester } = createPanelRequester(res.locals.session);
			const { chatId, start, end, offset, limit } = req.body;
			res.json(
				await ownerBoundary(requester, 'history', {
					chatId,
					start,
					end,
					offset,
					limit,
				})
			);
		} catch {
			res.status(400).json({
				error:
					'Não foi possível consultar. Use um chat válido e um intervalo de até sete dias.',
			});
		}
	});
	app.post(['/api/chat', '/api/tool', '/api/approve'], async (req, res) => {
		const session: PanelSession = res.locals.session;
		if (session.busy)
			return res.status(409).json({
				error: 'Uma operação ainda está em andamento. Aguarde a conclusão.',
			});
		session.busy = true;
		try {
			const input = typeof req.body.input === 'string' ? req.body.input.trim() : '';
			const { requester, output } = createPanelRequester(session, input);
			if (req.path === '/api/chat') {
				if (!input || input.length > 12000)
					return res
						.status(400)
						.json({ error: 'Escreva uma mensagem com até 12 mil caracteres.' });
				await runPanelAi(requester, session.history);
				const answer =
					output.join('\n') || 'Não consegui concluir esta solicitação.';
				session.history = [
					...session.history,
					{ role: 'user' as const, content: input },
					{ role: 'assistant' as const, content: answer.slice(0, 16000) },
				].slice(-12);
			} else if (req.path === '/api/tool') {
				const allowed = [
					'owner_send_message',
					'owner_execute_command',
					'owner_set_periodic_posts',
				];
				if (
					!allowed.includes(req.body.name) ||
					!req.body.args ||
					typeof req.body.args !== 'object'
				)
					return res.status(400).json({ error: 'Ação inválida.' });
				await executeOwnerTool(requester, req.body.name, req.body.args);
			} else {
				if (
					typeof req.body.id !== 'string' ||
					!/^[a-f0-9]{16}$/.test(req.body.id) ||
					typeof req.body.accept !== 'boolean'
				)
					return res.status(400).json({ error: 'Confirmação inválida.' });
				// Revalidate the original WhatsApp delegation even for web approval clicks.
				await ownerBoundary(requester, 'authorize');
				const result = await approvalQueue.take(
					req.body.id,
					ownerOrigin(requester),
					req.body.accept,
					requester
				);
				if (!result.found)
					return res
						.status(409)
						.json({ error: 'Ação vencida ou já utilizada. Faça um novo pedido.' });
				output.push(result.cancelled ? 'Ação recusada.' : resultText(result.result));
			}
			if (!session.isActive())
				return res.status(401).json({ error: 'Sua sessão terminou.' });
			res.json({
				text: output.join('\n').replace(/^\[#CalvoGpt?\]:\s*/i, ''),
				pending: approvalQueue.list(ownerOrigin(requester)),
			});
		} catch {
			res.status(400).json({
				error:
					'Não foi possível comprovar a conclusão. Confira sua sessão e o destino antes de repetir.',
			});
		} finally {
			session.busy = false;
		}
	});
	const publicDirectory = path.join(__dirname, 'public');
	app.get('/', (_req, res) => {
		res.sendFile(path.join(publicDirectory, 'cliente.html'));
	});
	const ownerPage =
		(destination?: string): express.RequestHandler =>
		(req, res, next) => {
			try {
				const account = tenantPortal.browserAccount(req);
				if (!account)
					return res.redirect(303, `/wpp/?voltar=${encodeURIComponent(destination ?? '/wpp' + req.originalUrl.replace(/^\/wpp(?=\/)/, ''))}`);
				if (account.role !== 'owner')
					return res.status(403).send('Esta área é exclusiva da conta proprietária.');
				if (destination) return res.redirect(303, destination);
				next();
			} catch {
				res.status(503).send('Acesso do proprietário indisponível.');
			}
		};
	app.get('/proprietario', ownerPage('/wpp/conta/?modo=proprietario'));
	app.get('/gestao', ownerPage('/wpp/conta/gestao/'));
	app.get(/^\/conta\/(gestao|conversas|atividade)(?:\/|$)/i, ownerPage());
	app.get(/^\/conta(?:\/(?!api(?:\/|$)).*)?$/, (_req, res) => {
		res.sendFile(path.join(publicDirectory, 'painel-assets', 'index.html'));
	});
	app.get(
		[
			'/cliente.html',
			'/login.css',
			'/login.js',
			'/assinaturas.css',
		],
		(req, res) => res.sendFile(path.join(publicDirectory, path.basename(req.path)))
	);
	app.use(
		'/painel-assets',
		express.static(path.join(publicDirectory, 'painel-assets'), {
			index: false,
			dotfiles: 'deny',
		})
	);
	app.use((_req, res) => {
		res.status(404).json({ error: 'Página não encontrada.' });
	});
	app.use(
		(
			_error: unknown,
			_req: express.Request,
			res: express.Response,
			_next: express.NextFunction
		) => {
			res.status(400).json({ error: 'Solicitação inválida.' });
		}
	);
	return app;
};

type Portal = ReturnType<typeof createTenantPortal>;

export function listenPanel(
	port: number,
	portal: Portal,
	standalone: boolean,
	preview = false
) {
	if (!Number.isInteger(port) || port < 0 || port > 65535)
		throw Error('Porta de painel inválida.');
	const app = createOwnerPanelApp(portal, undefined, {
		remoteOwner: standalone,
		remoteRoutines: true,
		preview,
	});
	const server = app.listen(port, '127.0.0.1');
	if (!preview) portal.automation.attach(server);
	return server;
}

export function schedule(portal: Portal) {
	const app = express();
	app.use((req, res, next) => (routineRoute(req) ? next() : res.sendStatus(404)));
	app.use(createOwnerPanelApp(portal));
	const stop = startScheduler(portal);
	const server = app.listen(socketPath('scheduler'));
	return () =>
		stop(
			new Promise<void>(resolve => server.close(() => resolve())).then(() =>
				portal.assistant.drainManual()
			)
		);
}

export function startOwnerPanel() {
	const mode = process.env.KOZZ_BOT_PANEL ?? 'embedded';
	if (!['embedded', 'bridge', 'executor'].includes(mode))
		throw Error('KOZZ_BOT_PANEL inválido.');
	const scheduler =
		process.env.KOZZ_SCHEDULER ?? (mode === 'executor' ? 'off' : 'embedded');
	if (!['embedded', 'off'].includes(scheduler))
		throw Error('KOZZ_SCHEDULER inválido.');
	const portal = createTenantPortal();
	const executor =
		mode === 'embedded' ? undefined : serveBot(createOwnerPanelApp(portal));
	const http =
		mode === 'executor'
			? undefined
			: listenPanel(Number(process.env.WPP_PANEL_PORT || 4890), portal, false);
	const listener = http ?? executor!;
	if (scheduler === 'embedded') {
		listener.once('listening', () => {
			const stop = schedule(portal);
			let draining: Promise<void> | undefined;
			const shutdown = () => {
				draining ??= stop();
				return draining;
			};
			listener.once('close', () => void shutdown());
			const terminate = () => void shutdown().then(() => process.exit(0));
			process.once('SIGTERM', terminate);
			process.once('SIGINT', terminate);
		});
	}
	return listener;
}

export function startStandalonePanel(port: number, preview = true) {
	return listenPanel(port, createTenantPortal(remote), true, preview);
}
