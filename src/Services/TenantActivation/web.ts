import type { Execution } from '../OwnerPanel/execution';
import { createConnectServices } from './services';
import { COMPLIMENTARY_ACCESS, rights } from './subscription';
import express from 'express';
import { accountEmail, accountPassword, configuredOwnerAccountId } from './accounts';
import { ActivationError, createActivationStore, type OperatorFilter } from './store';
import { accountAiStatus } from './entitlements';
import { createStripeBilling } from './stripe';
import type {
	AccountRole,
	InstanceDetails,
	Overview,
	PaymentDetails,
	Session,
} from './dashboard-contracts';

const cookie = '__Secure-kozz_account';
const legacyCookie = '__Secure-kozz_customer';
const cookieOptions = {
	httpOnly: true,
	secure: true,
	sameSite: 'strict' as const,
	path: '/wpp/',
};
const legacyCookieOptions = { ...cookieOptions, path: '/wpp/conta/' };
const sessionToken = (header = '') =>
	header.match(/(?:^|;\s*)__Secure-kozz_account=([a-f0-9]{64})(?=;|$)/)?.[1] ?? '';
const legacySessionToken = (header = '') =>
	header.match(/(?:^|;\s*)__Secure-kozz_customer=([a-f0-9]{64})(?=;|$)/)?.[1] ?? '';

const planPrice = (aiEnabled: boolean) =>
	new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(
		aiEnabled ? 49.90 : 20
	);
type CustomerActivation = ReturnType<
	ReturnType<typeof createActivationStore>['customerStatus']
>;
const activationState = (activation: CustomerActivation) => ({
	activation,
	aiStatus: accountAiStatus(activation),
	price: activation?.paidThrough === COMPLIMENTARY_ACCESS ? 'Sem cobrança' : planPrice(activation?.aiEnabled ?? true),
});
const instanceDetails = (
	activation: NonNullable<CustomerActivation>,
	now: number
): InstanceDetails => ({
	activation,
	aiStatus: accountAiStatus(activation, now),
	price: activation.paidThrough === COMPLIMENTARY_ACCESS ? 'Sem cobrança' : planPrice(activation.aiEnabled),
	...(activation.paidThrough === COMPLIMENTARY_ACCESS && { complimentary: true }),
	billingStatus:
		activation.status === 'pending'
			? 'pending'
			: rights(activation, now).whatsapp
				? 'current'
				: 'expired',
});

const activationError = (error: unknown, res: express.Response) => {
	if (!(error instanceof ActivationError))
		return res
			.status(500)
			.json({ error: 'Não foi possível concluir a solicitação. Tente novamente.' });
	const status =
		error.code === 'not_found'
			? 404
			: error.code === 'forbidden'
				? 403
				: error.code.startsWith('invalid_')
					? 400
					: 409;
	return res.status(status).json({ error: error.message });
};

export const createTenantPortal = (execution?: Execution, stripeTransport?: typeof fetch) => {
	const { accounts, activations, connectionFor, automation, listInstances, assistant,
		retry, listProcesses, restart, processPairingQueue } = createConnectServices(instanceDetails, execution);
	const billing = createStripeBilling(activations, process.env, stripeTransport);
	const legacyBilling = !billing.enabled && process.env.KOZZ_LEGACY_MANUAL_BILLING === 'true';
	const accountRole = (id: string): AccountRole =>
		id === configuredOwnerAccountId() ? 'owner' : 'customer';
	const browserAccount = (req: express.Request) => {
		const token = sessionToken(req.get('cookie'));
		const account = token ? accounts().getSession(token) : undefined;
		return account && { ...account, role: accountRole(account.id) };
	};
	const snapshot = (account: { id: string; email: string }) => {
		const list = activations()
			.customerActivations({ id: account.id, role: 'customer' })
			.map(activationState);
		return {
			email: account.email,
			role: accountRole(account.id),
			...(list[0] ?? activationState(null)),
			activations: list,
		};
	};

	const customer = express.Router();
	const operator = express.Router();
	const admin = { id: 'gramonta-owner', role: 'operator' } as const;
	// Bound the work queued to scrypt even if repeated requests vary the e-mail.
	let authWindow = Date.now();
	let authAttempts = 0;
	let authRunning = 0;
	const byEmail = new Map<string, number>();
	const authenticate =
		(register: boolean): express.RequestHandler =>
		async (req, res) => {
			const email = accountEmail(req.body?.email);
			const password = req.body?.password;
			if (!email || !accountPassword(password))
				return res.status(400).json({
					error: 'Informe um e-mail válido e uma senha de 12 a 128 caracteres.',
				});
			if (Date.now() - authWindow >= 60_000) {
				authWindow = Date.now();
				authAttempts = 0;
				byEmail.clear();
			}
			const attempts = byEmail.get(email) ?? 0;
			if (authAttempts >= 80 || attempts >= 8 || authRunning >= 4)
				return res
					.status(429)
					.json({ error: 'Muitas tentativas. Aguarde e tente novamente.' });
			authAttempts++;
			byEmail.set(email, attempts + 1);
			authRunning++;
			try {
				const account = register
					? await accounts().create(email, password)
					: await accounts().login(email, password);
				if (!account)
					return res.status(register ? 409 : 401).json({
						error: register
							? 'Já existe uma conta com esse e-mail. Use a opção Entrar.'
							: 'E-mail ou senha incorretos.',
					});
				const state = snapshot(account);
				const grant = accounts().session(account);
				const header = req.get('cookie');
				for (const previousSession of [sessionToken(header), legacySessionToken(header)]) {
					if (!previousSession) continue;
					accounts().revoke(previousSession);
					assistant.forget(previousSession);
				}
				res.cookie(cookie, grant.token, {
					...cookieOptions,
					expires: new Date(grant.expiresAt),
				});
				if (legacySessionToken(header)) res.clearCookie(legacyCookie, legacyCookieOptions);
				res.status(register ? 201 : 200).json(state);
			} catch (error) {
				activationError(error, res);
			} finally {
				authRunning--;
			}
		};
	customer.post('/register', authenticate(true));
	customer.post('/login', authenticate(false));
	customer.use((req, res, next) => {
		const header = req.get('cookie');
		const currentToken = sessionToken(header);
		const token = currentToken || legacySessionToken(header);
		try {
			const account = token && accounts().getSession(token);
			if (!account)
				return res.status(401).json({ error: 'Entre na sua conta para continuar.' });
			res.locals.customer = account;
			res.locals.customerToken = token;
			if (!currentToken && req.path !== '/logout') {
				res.cookie(cookie, token, {
					...cookieOptions,
					expires: new Date(account.expiresAt),
				});
				res.clearCookie(legacyCookie, legacyCookieOptions);
			}
			next();
		} catch (error) {
			activationError(error, res);
		}
	});
	const customerActor = (res: express.Response) =>
		({ id: res.locals.customer.id as string, role: 'customer' }) as const;
	const customerInstances = (res: express.Response) => listInstances(customerActor(res).id);
	customer.use('/assistant', assistant.customer);
	customer.use('/activations/:id/assistant', assistant.instance);
	customer.get('/session', (_req, res) => {
		const { id, email } = res.locals.customer;
		const role = accountRole(id);
		res.json({ email, role } satisfies Session);
	});
	customer.get('/overview', (_req, res) => {
		try {
			const list = customerInstances(res);
			res.json({
				total: list.length,
				current: list.filter(item => item.billingStatus === 'current').length,
				pending: list.filter(item => item.billingStatus === 'pending').length,
				recent: list.slice(-5).reverse(),
			} satisfies Overview);
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.get('/activations', (_req, res) => {
		try {
			res.json({ instances: customerInstances(res) });
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.use('/activations/:id/automate', automation.customer);
	customer.get('/activations/:id', (req, res) => {
		try {
			const activation = activations().customerStatus(
				customerActor(res),
				req.params.id
			);
			if (!activation)
				throw new ActivationError('not_found', 'Instância não encontrada.');
			res.json({ ...instanceDetails(activation, Date.now()),
				controls: activations().controls(customerActor(res), activation.id) });
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.get('/payments', (_req, res) => {
		try {
			const payments: PaymentDetails[] = customerInstances(res).map(item => ({
				...item,
				stripeAction: billing.action(item.activation.id, item.activation.aiEnabled, item.activation.paidThrough),
			}));
			res.json({ payments });
		} catch (error) {
			activationError(error, res);
		}
	});
	for (const action of ['checkout', 'portal'] as const) {
		customer.post(`/activations/:id/stripe/${action}`, async (req, res) => {
			try {
				const url = await billing.start(customerActor(res), req.params.id, res.locals.customer.email, action);
				res.json({ url });
			} catch (error) {
				if (error instanceof ActivationError) return activationError(error, res);
				return res.status(503).json({ error: 'Não foi possível abrir o Stripe agora. Tente novamente em instantes.' });
			}
		});
	}
	customer.get('/state', (_req, res) => {
		try {
			res.json(snapshot(res.locals.customer));
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.get(['/instance', '/activations/:id/instance'], async (req, res) => {
		try {
			const actor = customerActor(res);
			const activationId = req.params.id;
			if (
				activationId !== undefined &&
				!activations().customerStatus(actor, activationId)
			)
				throw new ActivationError('not_found', 'Instância não encontrada.');
			res.json({
				instance: await connectionFor(actor.id, activationId),
			});
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.post(
		['/instance/pair', '/activations/:id/instance/pair'],
		async (req, res) => {
			try {
				res.json({
					instance: await retry(customerActor(res).id, req.params.id),
				});
			} catch (error) {
				activationError(error, res);
			}
		}
	);
	customer.post(['/activation', '/activations/:id'], (req, res) => {
		try {
			const activation = activations().submitWithCurrentPlan(
				customerActor(res),
				req.body?.number,
				req.params.id
			);
			res.json(activationState(activation));
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.post('/activations', (req, res) => {
		try {
			const activation = activations().create(
				customerActor(res),
				req.body?.number,
				true
			);
			res.json(activationState(activation));
		} catch (error) {
			activationError(error, res);
		}
	});
	const endBrowserSession = (req: express.Request, res: express.Response, accountId?: string) => {
		if (accountId) accounts().revokeAccountSessions(accountId);
		const header = req.get('cookie');
		for (const token of [sessionToken(header), legacySessionToken(header)]) {
			if (!token) continue;
			accounts().revoke(token);
			assistant.forget(token);
		}
		res.clearCookie(legacyCookie, legacyCookieOptions);
		res.clearCookie(cookie, cookieOptions);
	};
	customer.post('/logout', (req, res) => {
		try {
			endBrowserSession(req, res);
			res.json({ ok: true });
		} catch (error) {
			activationError(error, res);
		}
	});

	operator.get('/', (req, res) => {
		try {
			const pending = activations().findPending(admin, req.query.number as string);
			res.json({
				pending: pending.map(
					({ id, accountId, whatsappNumber, createdAt, aiEnabled }) => ({
						id,
						email: accounts().emailFor(accountId),
						whatsappNumber,
						createdAt,
						aiEnabled: Boolean(aiEnabled),
						price: planPrice(Boolean(aiEnabled)),
					})
				),
			});
		} catch (error) {
			activationError(error, res);
		}
	});
	const accountEmailRequired = (value: unknown) => {
		const email = accountEmail(value);
		if (!email) throw new ActivationError('invalid_account', 'Informe o e-mail da conta do cliente.');
		const id = accounts().idForEmail(email);
		if (!id) throw new ActivationError('not_found', 'Ainda não existe uma conta com esse e-mail.');
		return id;
	};
	const planFlag = (value: unknown) => {
		if (typeof value !== 'boolean')
			throw new ActivationError('invalid_plan', 'Selecione o plano da instância.');
		return value;
	};
	const recordRevision = (value: unknown) => {
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
			throw new ActivationError('invalid_revision', 'Abra os detalhes atualizados da instância.');
		return value;
	};
	// Both routers have already authenticated the caller. The operator router
	// additionally requires the configured owner account and its CSRF token.
	for (const router of [customer, operator]) {
		const base = router === customer ? '/activations/:id' : '/records/:id';
		for (const action of ['replace-number', 'cancel-renewal', 'remove'] as const) {
			router.post(base + '/' + action, async (req, res) => {
				try {
					const actor = router === customer ? customerActor(res) : admin;
					const id = req.params.id;
					const revision = recordRevision(req.body?.revision);
					if (action === 'replace-number') {
						const replacement = activations().replaceNumber(actor, id, revision, req.body?.number);
						return res.status(201).json({ id: replacement });
					}
					if (action === 'remove') {
						activations().removeInstance(actor, id, revision);
						return res.json({ removed: true });
					}
					return res.json(await billing.cancelRenewal(actor, id, revision));
				} catch (error) {
					if (action === 'cancel-renewal' && !(error instanceof ActivationError))
						return res.status(503).json({ error: 'Não foi possível confirmar o cancelamento. Atualize a página e confira a assinatura antes de tentar novamente.' });
					return activationError(error, res);
				}
			});
		}
	}
	const managedInstances = () => new Map(activations().managedZapo(admin)
		.map(item => [item.activationId, item.processName]));
	type OperatorActivation = ReturnType<ReturnType<typeof createActivationStore>['operatorInstance']>;
	const operatorView = (record: OperatorActivation, system = managedInstances()) => ({
		id: record.id,
		email: accounts().emailFor(record.accountId),
		whatsappNumber: record.whatsappNumber,
		aiEnabled: Boolean(record.aiEnabled),
		createdAt: record.createdAt,
		paidThrough: record.paidThrough,
		archived: record.archivedAt !== null,
		replaced: record.replacedBy !== null,
		status: record.approvedAt === null ? 'pending' : rights({paidThrough: record.paidThrough}, Date.now()).whatsapp ? 'current' : 'expired',
		managed: system.has(record.id),
		complimentary: record.paidThrough === COMPLIMENTARY_ACCESS,
		stripeManaged: activations().stripe.managesBilling(record.id),
		canActivateFree: record.approvedAt === null && record.archivedAt === null && !system.has(record.id)
			&& !activations().stripe.numberLocked(record.whatsappNumber) && !activations().stripe.managesBilling(record.id),
		revision: record.revision,
	});
	operator.get('/records', (req, res) => {
		try {
			const filter = req.query.filter ?? 'all';
			const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
			const after = req.query.after;
			const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 254) : '';
			if (typeof filter !== 'string' || !['all', 'pending', 'current', 'expired', 'archived'].includes(filter) ||
				!Number.isSafeInteger(offset) || offset < 0 ||
				(after !== undefined && (typeof after !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(after) || req.query.offset !== undefined)))
				throw new ActivationError('invalid_filter', 'Filtro ou página inválida.');
			const phone = /^[+\d ().-]+$/.test(query) ? query.replace(/\D/g, '') : '';
			const { requests, nextOffset, nextCursor } = activations().operatorInstances(admin, {
				query, phone, matchingAccounts: query ? accounts().idsForEmailSearch(query) : [],
				filter: filter as OperatorFilter, offset, after,
			});
			const system = managedInstances();
			res.json({ records: requests.map(record => operatorView(record, system)), nextOffset, nextCursor });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.get('/records/:id', async (req, res) => {
		try {
			const record = activations().operatorInstance(admin, req.params.id);
			const view = operatorView(record);
			const connection = !view.archived && view.status === 'current'
				? await connectionFor(record.accountId, record.id)
				: null;
			const restartId = connection && !view.managed && ['online', 'disconnected', 'relink_required', 'activation_failed'].includes(connection.state)
				? `kozz-zapo-${record.id}`
				: null;
			res.json({ record: { ...view, controls: view.archived ? undefined : activations().controls(admin, record.id),
				connection: connection?.state ?? null, restartId } });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.post('/records', (req, res) => {
		try {
			const id = accountEmailRequired(req.body?.email);
			const record = activations().operatorCreate(admin, id, req.body?.number, planFlag(req.body?.aiEnabled));
			res.status(201).json({ record: operatorView(record) });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.patch('/records/:id', (req, res) => {
		try {
			const { number, aiEnabled, paidThrough, replaceNumber, revision } = req.body ?? {};
			if (!legacyBilling && paidThrough !== undefined)
				throw new ActivationError('billing_conflict', 'A vigência é atualizada pelo Stripe.');
			const record = activations().operatorEdit(admin, req.params.id, recordRevision(revision), {
				number, aiEnabled: planFlag(aiEnabled), paidThrough, replaceNumber: replaceNumber === true,
			});
			res.json({ record: operatorView(record) });
		} catch (error) {
			activationError(error, res);
		}
	});
	function setArchive(archived: boolean): express.RequestHandler {
		return (req, res) => {
			try {
				const record = activations().operatorArchive(admin, req.params.id as string, recordRevision(req.body?.revision), archived);
				res.json({ record: operatorView(record) });
			} catch (error) {
				activationError(error, res);
			}
		};
	}
	operator.delete('/records/:id', setArchive(true));
	operator.post('/records/:id/restore', setArchive(false));
	operator.post('/records/:id/activate-free', (req, res) => {
		try {
			const record = activations().activateFree(admin, req.params.id, recordRevision(req.body?.revision));
			res.json({ record: operatorView(record) });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.post('/approve', (req, res) => {
		try {
			if (!legacyBilling)
				throw new ActivationError('billing_conflict', 'O pagamento é confirmado pelo Stripe.');
			const { id, number, paidThrough, aiEnabled, revision } = req.body ?? {};
			if (typeof id !== 'string' || id.length !== 36)
				return res.status(400).json({ error: 'Selecione um pedido válido.' });
			const { request } = activations().approve(
				admin,
				id,
				number,
				paidThrough,
				aiEnabled === true,
				revision === undefined ? undefined : recordRevision(revision)
			);
			res.json({ status: 'approved', paidThrough: request.paidThrough });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.get('/instances', async (req, res) => {
		try {
			res.json({ instances: await listProcesses(req.query.scope === 'system') });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.post('/instances/:id/restart', async (req, res) => {
		try {
			await restart(req.params.id);
			res.status(202).json({ status: 'restarting' });
		} catch (error) {
			activationError(error, res);
		}
	});
	return {
		customer,
		stripeWebhook: billing.webhook,
		browserAccount,
		endBrowserSession,
		ownerSessionActive(sessionId: string, accountId: string) {
			return accounts().sessionActive(sessionId, accountId) && accountRole(accountId) === 'owner';
		},
		operator,
		automation,
		assistant,
		processPairingQueue,
	};
};
