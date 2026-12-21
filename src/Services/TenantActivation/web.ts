import express from 'express';
import { createTenantAiPortal } from '../TenantAI/web';
import { createAutomationPortal } from '../Automate/web';
import { accountEmail, accountPassword, configuredOwnerAccountId, createAccountStore } from './accounts';
import { ActivationError, createActivationStore, type OperatorFilter } from './store';
import { accountAiStatus } from './entitlements';
import { createZapoManager } from './zapo-manager';
import { createPairingManager } from './pairing';
import { createInstanceManager } from './instance-manager';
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
		aiEnabled ? 35 : 20
	);
const paymentInstructions = () => {
	const key = process.env.WPP_SUBSCRIPTION_PIX_KEY?.trim();
	const number = process.env.WPP_SUBSCRIPTION_WHATSAPP?.trim();
	if (!key || !number || !/^\+[1-9]\d{7,14}$/.test(number)) return null;
	return {
		key,
		whatsappUrl: `https://wa.me/${number.slice(1)}`,
	};
};

type CustomerActivation = ReturnType<
	ReturnType<typeof createActivationStore>['customerStatus']
>;
const activationState = (activation: CustomerActivation) => ({
	activation,
	aiStatus: accountAiStatus(activation),
	price: planPrice(activation?.aiEnabled ?? false),
	payment: activation?.status === 'pending' ? paymentInstructions() : null,
});
const instanceDetails = (
	activation: NonNullable<CustomerActivation>,
	now: number
): InstanceDetails => ({
	activation,
	aiStatus: accountAiStatus(activation, now),
	price: planPrice(activation.aiEnabled),
	billingStatus:
		activation.status === 'pending'
			? 'pending'
			: (activation.paidThrough ?? 0) > now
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

export const createTenantPortal = () => {
	let accountStore: ReturnType<typeof createAccountStore> | undefined;
	let activationStore: ReturnType<typeof createActivationStore> | undefined;
	let zapoManager: ReturnType<typeof createZapoManager> | undefined;
	let pairingManager: ReturnType<typeof createPairingManager> | undefined;
	let instanceManager: ReturnType<typeof createInstanceManager> | undefined;
	const accounts = () => (accountStore ??= createAccountStore());
	const activations = () => (activationStore ??= createActivationStore());
	const accountRole = (id: string): AccountRole =>
		id === configuredOwnerAccountId() ? 'owner' : 'customer';
	const browserAccount = (req: express.Request) => {
		const token = sessionToken(req.get('cookie'));
		const account = token ? accounts().getSession(token) : undefined;
		return account && { ...account, role: accountRole(account.id) };
	};
	const zapo = () => (zapoManager ??= createZapoManager(activations()));
	const pairing = () => (pairingManager ??= createPairingManager(activations()));
	const instances = () => (instanceManager ??= createInstanceManager(activations()));
	const connectionFor = async (accountId: string, id?: string) =>
		(await zapo().customer(accountId, id)) ??
		(await instances().customer(accountId, id)) ??
		pairing().customerState(accountId, id);
	const automation = createAutomationPortal({ activations, instances, zapo });
	const listInstances = (accountId: string) => {
		const now = Date.now();
		return activations().customerActivations({ id: accountId, role: 'customer' })
			.map(activation => instanceDetails(activation, now));
	};
	const assistant = createTenantAiPortal({
		automation,
		listInstances,
		activeSession: (token, accountId) => accounts().getSession(token)?.id === accountId,
	});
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
			res.json(instanceDetails(activation, Date.now()));
		} catch (error) {
			activationError(error, res);
		}
	});
	customer.get('/payments', (_req, res) => {
		try {
			const instructions = paymentInstructions();
			const payments: PaymentDetails[] = customerInstances(res).map(item => ({
				...item,
				payment: item.billingStatus === 'pending' ? instructions : null,
			}));
			res.json({ payments });
		} catch (error) {
			activationError(error, res);
		}
	});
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
					instance: await pairing().retry(customerActor(res).id, req.params.id),
				});
			} catch (error) {
				activationError(error, res);
			}
		}
	);
	customer.post(['/activation', '/activations/:id'], (req, res) => {
		try {
			const activation = activations().submit(
				customerActor(res),
				req.body?.number,
				req.body?.aiEnabled === true,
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
				req.body?.aiEnabled === true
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
		status: record.approvedAt === null ? 'pending' : (record.paidThrough ?? 0) > Date.now() ? 'current' : 'expired',
		managed: system.has(record.id),
		revision: record.revision,
	});
	operator.get('/records', (req, res) => {
		try {
			const filter = req.query.filter ?? 'all';
			const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
			const query = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase().slice(0, 254) : '';
			if (typeof filter !== 'string' || !['all', 'pending', 'current', 'expired', 'archived'].includes(filter) ||
				!Number.isSafeInteger(offset) || offset < 0)
				throw new ActivationError('invalid_filter', 'Filtro ou página inválida.');
			const phone = /^[+\d ().-]+$/.test(query) ? query.replace(/\D/g, '') : '';
			const { requests, nextOffset } = activations().operatorInstances(admin, {
				query, phone, matchingAccounts: query ? accounts().idsForEmailSearch(query) : [],
				filter: filter as OperatorFilter, offset,
			});
			const system = managedInstances();
			res.json({ records: requests.map(record => operatorView(record, system)), nextOffset });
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
			res.json({ record: { ...view, connection: connection?.state ?? null, restartId } });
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
	operator.post('/approve', (req, res) => {
		try {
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
			if (req.query.scope === 'system') return res.json({ instances: await zapo().list() });
			const lists = await Promise.all([zapo().list(), instances().list()]);
			res.json({ instances: lists.flat() });
		} catch (error) {
			activationError(error, res);
		}
	});
	operator.post('/instances/:id/restart', async (req, res) => {
		try {
			if (['kozz-zapo', 'machine-ai-zapo'].includes(req.params.id))
				await zapo().restart(req.params.id);
			else await instances().restart(req.params.id);
			res.status(202).json({ status: 'restarting' });
		} catch (error) {
			activationError(error, res);
		}
	});
	return {
		customer,
		browserAccount,
		endBrowserSession,
		ownerSessionActive(sessionId: string, accountId: string) {
			return accounts().sessionActive(sessionId, accountId) && accountRole(accountId) === 'owner';
		},
		operator,
		automation,
		assistant,
		async processPairingQueue() {
			await pairing().provision();
			await instances().provision();
		},
	};
};
