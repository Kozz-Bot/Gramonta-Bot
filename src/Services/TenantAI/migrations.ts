import type { DatabaseSync } from 'node:sqlite';
export function assistantV1(db: DatabaseSync) {
	db.exec(`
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

	const columns = db.prepare('PRAGMA table_info(actions)').all();
	if (!columns.some(column => column.name === 'chat_name'))
		db.exec('ALTER TABLE actions ADD COLUMN chat_name TEXT');
	if (!columns.some(column => column.name === 'hidden_at'))
		db.exec('ALTER TABLE actions ADD COLUMN hidden_at INTEGER');
}
