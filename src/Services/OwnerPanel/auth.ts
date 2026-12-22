import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMessageObject, type MessageObj } from 'kozz-module-maker/dist/Message';
import type { MessageReceivedByGateway } from 'kozz-types';
import {
	approvalQueue,
	askOwnerResource,
	configuredOwnerPhone,
	ownerBoundary,
	verifyOwnerPhone,
} from '../OwnerAI/control';
import { ownerAiSocket } from '../OwnerAI/modules';
import { createAutoStore } from '../AutoTramonta/store';
import { isSelfControl } from '../AutoTramonta/engine';
import { clearAgentAccess } from '../OwnerMCP/oauth';
import { configuredOwnerAccountId, createAccountStore } from '../TenantActivation/accounts';

export type Delegation = { token: string; expiresAt: number };
type BrowserSession = { id: string; sessionId: string; expiresAt: number };
type RequesterFactory = (message: MessageReceivedByGateway) => MessageObj;

export type PanelSession = {
	id: string;
	accountId: string;
	csrf: string;
	expiresAt: number;
	selfChatId?: string;
	isActive: () => boolean;
	requester: () => MessageObj;
	boundaryToken: () => Promise<string>;
	revokeDelegation: (all: boolean) => Promise<unknown>;
	busy: boolean;
	history: Array<{ role: 'user' | 'assistant'; content: string }>;
};

const workspaces = new Map<string, PanelSession>();
const workspaceOrigin = (id: string) => 'web:' + id;

const createRequester: RequesterFactory = message => {
	const socket = ownerAiSocket();
	if (!socket?.connected) throw new Error('A IA ainda está iniciando.');
	return createMessageObject(socket, message, 'ai');
};

async function issueDelegation(requester: MessageObj, phone: string): Promise<Delegation> {
	const file = process.env.WPP_OWNER_PANEL_KEY_FILE ??
		path.resolve('.runtime/owner-panel/boundary.key');
	const key = readFileSync(file);
	if (key.length !== 32) throw new Error('Integração da central indisponível.');
	const issuedAt = Date.now();
	const nonce = randomBytes(16).toString('hex');
	const signature = createHmac('sha256', key)
		.update(['kozz-owner-panel/v1', phone, issuedAt, nonce].join('\n'))
		.digest('hex');
	const result = await askOwnerResource(
		requester, 'create_account_session', 'kozz-zapo', { phone, issuedAt, nonce, signature }, 5000
	);
	if (
		result.authorized !== true || !/^[a-f0-9]{64}$/.test(result.token) ||
		!Number.isSafeInteger(result.expiresAt) || result.expiresAt <= Date.now()
	)
		throw new Error('Não foi possível validar o WhatsApp do proprietário.');
	return { token: result.token, expiresAt: result.expiresAt };
}

export function forgetPanelSession(session: PanelSession) {
	workspaces.delete(session.id);
	approvalQueue.clear(workspaceOrigin(session.id));
}

export function clearPanelSessions(accountId: string) {
	for (const session of workspaces.values())
		if (session.accountId === accountId) forgetPanelSession(session);
	clearAgentAccess();
}

export function panelWorkspace(
	account: BrowserSession,
	origin: string,
	active: () => boolean,
	factory: RequesterFactory = createRequester
) {
	for (const session of workspaces.values())
		if (session.expiresAt <= Date.now()) forgetPanelSession(session);
	const id = createHash('sha256').update(account.sessionId + '\n' + origin).digest('hex');
	const existing = workspaces.get(id);
	if (existing) return existing;

	const phone = configuredOwnerPhone();
	const selfChatId = phone ? phone.slice(1) + '@s.whatsapp.net' : undefined;
	let delegation: Delegation | undefined;
	let pending: Promise<Delegation> | undefined;
	let requester: MessageObj | undefined;

	const getRequester = () => {
		if (!selfChatId) throw new Error('WhatsApp do Gramonta indisponível.');
		return (requester ??= factory({
			id: workspaceOrigin(id),
			chatId: selfChatId,
			from: selfChatId,
			to: selfChatId,
			boundaryName: 'kozz-zapo',
			boundaryId: 'kozz-zapo',
			namespace: 'default',
			timestamp: Date.now(),
			fromHostAccount: true,
			platform: 'Baileys',
			body: '',
			santizedBody: '',
			taggedConctactFriendlyBody: '',
			quotedMessage: undefined,
			contact: {
				id: selfChatId, publicName: '', privateName: '', isBlocked: false,
				hostAdded: false, isGroup: false, isHostAccount: true,
			},
			messageType: 'TEXT',
			isViewOnce: false,
			taggedContacts: [],
		}));
	};

	const session: PanelSession = {
		id,
		accountId: account.id,
		// Both HTTP and the private executor revalidate the same account session.
		csrf: createHmac('sha256', account.sessionId).update('panel-csrf/v1:'+origin).digest('hex'),
		expiresAt: account.expiresAt,
		selfChatId,
		busy: false,
		history: [],
		isActive: () => workspaces.get(id) === session && active(),
		requester: getRequester,
		async boundaryToken() {
			if (!phone || !session.isActive() || configuredOwnerPhone() !== phone)
				throw new Error('A sessão proprietária terminou.');
			if (delegation && delegation.expiresAt > Date.now() + 5000)
				return delegation.token;
			const result = await (pending ??= issueDelegation(getRequester(), phone)
				.finally(() => { pending = undefined; }));
			delegation = result;
			if (!session.isActive()) throw new Error('A sessão proprietária terminou.');
			return result.token;
		},
		async revokeDelegation(all) {
			if (delegation && delegation.expiresAt > Date.now())
				return askOwnerResource(getRequester(), 'revoke_session', 'kozz-zapo', {
					ownerSessionToken: delegation.token, all,
				}, 5000);
		},
	};
	workspaces.set(id, session);
	return session;
}

export async function managePanelFromDevice(command: string, requester: MessageObj) {
	if (!/^(sair|revogar)$/i.test(command))
		return '[#CalvoGPT]: Acesse /wpp com o e-mail e a senha da conta proprietária. Use !ai painel sair para encerrar todos os acessos.';
	try {
		if (
			!isSelfControl(requester.message, createAutoStore().load().ownerIds) ||
			!(await verifyOwnerPhone(requester))
		)
			return '[#CalvoGPT]: Encerre os acessos pelo WhatsApp somente no chat consigo mesmo.';
		const accountId = configuredOwnerAccountId();
		if (!accountId) throw new Error('Conta proprietária indisponível.');
		const accounts = createAccountStore();
		try {
			accounts.revokeAccountSessions(accountId);
		} finally {
			accounts.close();
		}
		clearPanelSessions(accountId);
		await ownerBoundary(requester, 'revoke_sessions_from_device').catch(() => {});
		return '[#CalvoGPT]: Todos os acessos ao painel e aos agentes externos foram encerrados.';
	} catch {
		return '[#CalvoGPT]: Não consegui encerrar os acessos ao painel. Tente novamente.';
	}
}
