import { mkdirSync, openSync, closeSync, chmodSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { AutomationGrant } from '../Automate/store';
import { hash } from '../OwnerMCP/store';
import type {
	TenantAction,
	TenantAgent,
	TenantChatMessage,
	TenantSavedConversation,
} from '../TenantActivation/dashboard-contracts';

export const token = () => randomBytes(32).toString('base64url');
const day = 86_400_000;
type Client = { name: string; redirects: string[] };
export type Agent = TenantAgent & AutomationGrant & { clientId: string };
type StoredAction = TenantAction & { payload: string; origin: string };
type Decision = Pick<TenantAction, 'status' | 'detail'>;

export function createTenantAiStore(
	file = path.resolve('.runtime/tenant-activation/assistant.sqlite'),
	now = Date.now
) {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	closeSync(openSync(file, 'a', 0o600));
	chmodSync(file, 0o600);
	const db = new DatabaseSync(file);
	db.exec(`
		PRAGMA foreign_keys=ON;
		PRAGMA busy_timeout=5000;
		PRAGMA journal_mode=WAL;
		CREATE TABLE IF NOT EXISTS mcp_clients (
			id TEXT PRIMARY KEY, metadata TEXT NOT NULL, created INTEGER NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS mcp_agents (
			id TEXT PRIMARY KEY, client TEXT NOT NULL REFERENCES mcp_clients(id), account TEXT NOT NULL,
			activation TEXT NOT NULL, name TEXT NOT NULL, callback TEXT NOT NULL, writes INTEGER NOT NULL,
			created INTEGER NOT NULL, expires INTEGER NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS mcp_agents_instance ON mcp_agents (account, activation, expires);
		CREATE TABLE IF NOT EXISTS mcp_tokens (
			digest TEXT PRIMARY KEY, agent TEXT NOT NULL REFERENCES mcp_agents(id) ON DELETE CASCADE,
			kind TEXT NOT NULL, expires INTEGER NOT NULL
		) STRICT;
		CREATE TABLE IF NOT EXISTS actions (
			id TEXT PRIMARY KEY, account TEXT NOT NULL, activation TEXT NOT NULL, origin TEXT NOT NULL,
			source TEXT NOT NULL, kind TEXT NOT NULL, chat_id TEXT NOT NULL, preview TEXT NOT NULL,
			payload TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, detail TEXT, chat_name TEXT, hidden_at INTEGER
		) STRICT;
		CREATE INDEX IF NOT EXISTS actions_instance ON actions (account, activation, created);
		CREATE TABLE IF NOT EXISTS saved_conversations (
			id TEXT PRIMARY KEY, account TEXT NOT NULL, activation TEXT NOT NULL,
			title TEXT NOT NULL, updated INTEGER NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS saved_conversations_instance ON saved_conversations (account, activation, updated);
		CREATE TABLE IF NOT EXISTS saved_messages (
			sequence INTEGER PRIMARY KEY, conversation TEXT NOT NULL REFERENCES saved_conversations(id),
			role TEXT NOT NULL CHECK (role IN ('user', 'assistant')), content TEXT NOT NULL
		) STRICT;
		CREATE INDEX IF NOT EXISTS saved_messages_conversation ON saved_messages (conversation, sequence);
	`);
	transaction(() => {
		const columns = db.prepare('PRAGMA table_info(actions)').all();
		if (!columns.some(column => column.name === 'chat_name'))
			db.exec('ALTER TABLE actions ADD COLUMN chat_name TEXT');
		if (!columns.some(column => column.name === 'hidden_at'))
			db.exec('ALTER TABLE actions ADD COLUMN hidden_at INTEGER');
	});
	const statement = (sql: string) => db.prepare(sql);
	const addClient = statement('INSERT INTO mcp_clients VALUES (?, ?, ?)');
	const findClient = statement('SELECT metadata FROM mcp_clients WHERE id=?');
	const expireClients = statement(
		'DELETE FROM mcp_clients WHERE created <= ? AND NOT EXISTS (SELECT 1 FROM mcp_agents WHERE client=mcp_clients.id)'
	);
	const countClients = statement('SELECT COUNT(*) AS count FROM mcp_clients');
	const agentColumns =
		'id, client AS clientId, account AS accountId, activation AS activationId, name, callback, writes, created AS createdAt, expires AS expiresAt';
	const getAgent = statement(
		`SELECT ${agentColumns} FROM mcp_agents WHERE id=? AND expires>?`
	);
	const listAgents = statement(
		`SELECT ${agentColumns} FROM mcp_agents WHERE account=? AND activation=? AND expires>? ORDER BY created DESC`
	);
	const createAgent = statement(
		'INSERT INTO mcp_agents VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
	);
	const deleteAgent = statement(
		'DELETE FROM mcp_agents WHERE id=? AND account=? AND activation=?'
	);
	const addToken = statement('INSERT INTO mcp_tokens VALUES (?, ?, ?, ?)');
	const findToken = statement(
		'SELECT agent FROM mcp_tokens WHERE digest=? AND kind=? AND expires>?'
	);
	const presentedToken = statement('SELECT agent FROM mcp_tokens WHERE digest=?');
	const deleteToken = statement('DELETE FROM mcp_tokens WHERE digest=?');
	const actionColumns =
		'id, source, origin, kind, chat_id AS chatId, chat_name AS chatName, preview, payload, status, created AS createdAt, detail';
	const addAction = statement(
		`INSERT INTO actions (id, account, activation, origin, source, kind, chat_id, preview, payload, status, created, chat_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`
	);
	const pending = statement(
		`SELECT count(*) AS count FROM actions WHERE account=? AND activation=? AND status='pending' AND created>?`
	);
	const listActions = statement(
		`SELECT ${actionColumns} FROM actions WHERE account=? AND activation=? AND hidden_at IS NULL AND (origin NOT LIKE 'session:%' OR origin=?) ORDER BY (status='running' OR (status='pending' AND created>?)) DESC, created DESC, rowid DESC LIMIT 30`
	);
	const getAction = statement(
		`SELECT ${actionColumns} FROM actions WHERE account=? AND activation=? AND id=?`
	);
	const claim = statement(
		`UPDATE actions SET status=?, payload=CASE WHEN ?='cancelled' THEN '' ELSE payload END WHERE account=? AND activation=? AND id=? AND hidden_at IS NULL AND status='pending' AND created>?`
	);
	const hideAction = statement(`
		UPDATE actions SET hidden_at = COALESCE(hidden_at, ?),
			status = CASE WHEN status='pending' AND created>? THEN 'cancelled' ELSE status END,
			payload = CASE WHEN status='pending' THEN '' ELSE payload END
		WHERE account=? AND activation=? AND id=? AND status<>'running'
			AND (origin NOT LIKE 'session:%' OR origin=?)
	`);
	const addConversation = statement(
		'INSERT INTO saved_conversations VALUES (?, ?, ?, ?, ?)'
	);
	const listConversations = statement(`
		SELECT id, title, updated AS updatedAt FROM saved_conversations
		WHERE account=? AND activation=? ORDER BY updated DESC, rowid DESC
	`);
	const hasConversation = statement(
		'SELECT 1 FROM saved_conversations WHERE id=? AND account=? AND activation=?'
	);
	const updateConversation = statement(
		'UPDATE saved_conversations SET updated=? WHERE id=? AND account=? AND activation=?'
	);
	const addMessage = statement(
		'INSERT INTO saved_messages (conversation, role, content) VALUES (?, ?, ?)'
	);
	const readMessages = statement(
		'SELECT role, content FROM saved_messages WHERE conversation=? ORDER BY sequence'
	);
	const finish = statement(
		`UPDATE actions SET status=?, detail=?, payload='' WHERE account=? AND activation=? AND id=? AND status='running'`
	);
	const cancelAgentActions = statement(
		`UPDATE actions SET status='cancelled', payload='' WHERE account=? AND activation=? AND origin=? AND status='pending'`
	);
	const staleActions = statement(
		`UPDATE actions SET status='uncertain', payload='', detail='Execução interrompida. Confira a conversa antes de repetir.' WHERE status='running' AND created <= ?`
	);
	const sweepActions = statement('DELETE FROM actions WHERE created <= ?');
	const sweepTokens = statement('DELETE FROM mcp_tokens WHERE expires <= ?');
	const sweepAgents = statement('DELETE FROM mcp_agents WHERE expires <= ?');

	function transaction<T>(perform: () => T) {
		db.exec('BEGIN IMMEDIATE');
		try {
			const result = perform();
			db.exec('COMMIT');
			return result;
		} catch (error) {
			db.exec('ROLLBACK');
			throw error;
		}
	}
	function agent(row?: Record<string, unknown>) {
		if (!row) return undefined;
		const { writes, ...rest } = row;
		return { ...rest, canRequestActions: Number(writes) === 1 } as Agent;
	}
	const byAgent = (id: string) => agent(getAgent.get(id, now()));
	function issue(grant: Agent) {
		const access = token(),
			refresh = token();
		const expires = Math.min(now() + 60 * 60_000, grant.expiresAt);
		addToken.run(hash(access), grant.id, 'access', expires);
		addToken.run(hash(refresh), grant.id, 'refresh', grant.expiresAt);
		return {
			access_token: access,
			refresh_token: refresh,
			token_type: 'Bearer',
			expires_in: Math.max(1, Math.floor((expires - now()) / 1000)),
			scope: grant.canRequestActions
				? 'whatsapp.read whatsapp.actions'
				: 'whatsapp.read',
		};
	}
	const visible = ({ payload, origin, ...action }: StoredAction): TenantAction => ({
		...action,
		status:
			action.status === 'pending' && action.createdAt <= now() - 10 * 60_000
				? 'expired'
				: action.status,
	});
	return {
		register(client: Client) {
			expireClients.run(now() - day);
			if (Number(countClients.get()?.count) >= 2000) return null;
			const id = token();
			addClient.run(id, JSON.stringify(client), now());
			return id;
		},
		client(id: string): Client | undefined {
			const row = findClient.get(id);
			return row && JSON.parse(String(row.metadata));
		},
		authorize(
			grant: AutomationGrant,
			clientId: string,
			name: string,
			callback: string,
			writes: boolean,
			expiresAt: number
		) {
			const id = token();
			createAgent.run(
				id,
				clientId,
				grant.accountId,
				grant.activationId,
				name,
				callback,
				Number(writes),
				now(),
				expiresAt
			);
			return id;
		},
		agent: byAgent,
		list(grant: AutomationGrant): TenantAgent[] {
			return listAgents.all(grant.accountId, grant.activationId, now()).map(row => {
				const { accountId, activationId, clientId, ...details } = agent(row)!;
				return details;
			});
		},
		revoke(grant: AutomationGrant, id: string) {
			return transaction(() => {
				const result = deleteAgent.run(id, grant.accountId, grant.activationId);
				if (result.changes)
					cancelAgentActions.run(grant.accountId, grant.activationId, id);
				return Boolean(result.changes);
			});
		},
		issue: (grant: Agent) => transaction(() => issue(grant)),
		access(secret: string) {
			const row = findToken.get(hash(secret), 'access', now());
			return row ? byAgent(String(row.agent)) : undefined;
		},
		refresh(secret: string, clientId: string, check: (grant: Agent) => void) {
			return transaction(() => {
				const row = findToken.get(hash(secret), 'refresh', now());
				const grant = row && byAgent(String(row.agent));
				if (!grant || grant.clientId !== clientId) return null;
				check(grant);
				deleteToken.run(hash(secret));
				return issue(grant);
			});
		},
		revokeToken(secret: string, clientId: string) {
			const row = presentedToken.get(hash(secret));
			const grant = row && byAgent(String(row.agent));
			if (grant?.clientId === clientId) deleteToken.run(hash(secret));
		},
		savedConversations(grant: AutomationGrant) {
			return listConversations.all(
				grant.accountId,
				grant.activationId
			) as TenantSavedConversation[];
		},
		saveConversation(grant: AutomationGrant, messages: TenantChatMessage[]) {
			return transaction(() => {
				const title =
					messages
						.find(message => message.role === 'user')
						?.content.replace(/\s+/g, ' ')
						.trim()
						.slice(0, 80) || 'Conversa com a IA';
				const id = token();
				addConversation.run(id, grant.accountId, grant.activationId, title, now());
				for (const message of messages)
					addMessage.run(id, message.role, message.content);
				return id;
			});
		},
		conversationMessages(grant: AutomationGrant, id: string) {
			if (!hasConversation.get(id, grant.accountId, grant.activationId)) return null;
			return readMessages.all(id) as TenantChatMessage[];
		},
		appendMessages(
			grant: AutomationGrant,
			id: string,
			messages: TenantChatMessage[]
		) {
			return transaction(() => {
				if (
					!updateConversation.run(now(), id, grant.accountId, grant.activationId)
						.changes
				)
					return false;
				for (const message of messages)
					addMessage.run(id, message.role, message.content);
				return true;
			});
		},
		dismiss(grant: AutomationGrant, id: string, sessionOrigin: string) {
			const at = now();
			return Boolean(
				hideAction.run(
					at,
					at - 600_000,
					grant.accountId,
					grant.activationId,
					id,
					'session:' + sessionOrigin
				).changes
			);
		},
		queue(
			grant: AutomationGrant,
			origin: string,
			source: string,
			draft: Pick<TenantAction, 'kind' | 'chatId' | 'chatName' | 'preview'>,
			payload: object
		) {
			return transaction(() => {
				if (
					Number(
						pending.get(grant.accountId, grant.activationId, now() - 600_000)?.count
					) >= 12
				)
					return null;
				const id = token();
				addAction.run(
					id,
					grant.accountId,
					grant.activationId,
					origin,
					source,
					draft.kind,
					draft.chatId,
					draft.preview,
					JSON.stringify(payload),
					now(),
					draft.chatName ?? null
				);
				return visible(
					getAction.get(grant.accountId, grant.activationId, id) as StoredAction
				);
			});
		},
		actions: (grant: AutomationGrant, sessionOrigin: string) =>
			listActions
				.all(
					grant.accountId,
					grant.activationId,
					'session:' + sessionOrigin,
					now() - 600_000
				)
				.map(row => visible(row as StoredAction)),
		action(grant: AutomationGrant, id: string, origin: string) {
			const row = getAction.get(grant.accountId, grant.activationId, id) as
				StoredAction | undefined;
			return row?.origin === origin ? visible(row) : null;
		},
		decide(
			grant: AutomationGrant,
			id: string,
			accept: boolean,
			sessionOrigin: string
		) {
			return transaction(() => {
				const row = getAction.get(grant.accountId, grant.activationId, id) as
					StoredAction | undefined;
				if (
					!row ||
					(row.origin.startsWith('session:') &&
						row.origin !== 'session:' + sessionOrigin)
				)
					return null;
				const status = accept ? 'running' : 'cancelled';
				return claim.run(
					status,
					status,
					grant.accountId,
					grant.activationId,
					id,
					now() - 600_000
				).changes
					? { ...row, status }
					: null;
			});
		},
		finish(grant: AutomationGrant, id: string, result: Decision) {
			finish.run(
				result.status,
				result.detail ?? null,
				grant.accountId,
				grant.activationId,
				id
			);
		},
		sweep() {
			staleActions.run(now() - 16 * 60_000);
			sweepActions.run(now() - day);
			sweepTokens.run(now());
			sweepAgents.run(now());
		},
	};
}
