import { connectRoot, absolute } from './storage';
import {
	createHash,
	randomBytes,
	randomUUID,
	scrypt,
	timingSafeEqual,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const sessionMs = 7 * 86400_000;
const dummySalt = randomBytes(16).toString('hex');
type Account = { id: string; email: string };
type Credentials = Account & { salt: string; password_hash: string };
type AccountSession = Account & { expiresAt: number; sessionId: string };

export const configuredOwnerAccountId = () =>
	process.env.WPP_OWNER_ACCOUNT_ID?.trim() || undefined;

export const accountEmail = (value: unknown) => {
	if (typeof value !== 'string') return null;
	const email = value.trim().toLowerCase();
	return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
		? email
		: null;
};

export const accountPassword = (value: unknown): value is string =>
	typeof value === 'string' && value.length >= 12 && value.length <= 128;

export const createAccountStore = (
	file = path.join(connectRoot(), 'accounts.sqlite'),
	now = Date.now
) => {
	absolute(file);
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	fs.closeSync(fs.openSync(file, 'a', 0o600));
	fs.chmodSync(file, 0o600);
	const db = new DatabaseSync(file);
	try {
		db.exec(`
			PRAGMA busy_timeout=5000;
			PRAGMA foreign_keys=ON;
			CREATE TABLE IF NOT EXISTS customer_accounts (
				id TEXT PRIMARY KEY NOT NULL,
				email TEXT NOT NULL UNIQUE,
				salt TEXT NOT NULL,
				password_hash TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS customer_sessions (
				hash TEXT PRIMARY KEY NOT NULL,
				account_id TEXT NOT NULL REFERENCES customer_accounts(id),
				expires_at INTEGER NOT NULL
			) STRICT;
			CREATE INDEX IF NOT EXISTS customer_session_expiry ON customer_sessions(expires_at);
		`);
	} catch (error) {
		db.close();
		throw error;
	}

	const find = db.prepare(
		'SELECT id, email, salt, password_hash FROM customer_accounts WHERE email = ?'
	);
	const add = db.prepare(`
		INSERT INTO customer_accounts (id, email, salt, password_hash) VALUES (?, ?, ?, ?)
		ON CONFLICT(email) DO NOTHING
	`);
	const byId = db.prepare('SELECT id, email FROM customer_accounts WHERE id = ?');
	const idByEmail = db.prepare('SELECT id FROM customer_accounts WHERE email = ?');
	const idsMatchingEmail = db.prepare('SELECT id FROM customer_accounts WHERE instr(email, ?) > 0');
	const findSession = db.prepare(`
		SELECT a.id, a.email, s.expires_at AS expiresAt, s.hash AS sessionId
		FROM customer_sessions s JOIN customer_accounts a ON a.id = s.account_id
		WHERE s.hash = ? AND s.expires_at > ?
	`);
	const expire = db.prepare('DELETE FROM customer_sessions WHERE expires_at <= ?');
	const addSession = db.prepare('INSERT INTO customer_sessions VALUES (?, ?, ?)');
	const deleteSession = db.prepare('DELETE FROM customer_sessions WHERE hash = ?');
	const deleteAccountSessions = db.prepare('DELETE FROM customer_sessions WHERE account_id = ?');
	const validToken = (token: string) => /^[a-f0-9]{64}$/.test(token);

	return {
		async create(email: string, password: string) {
			const id = randomUUID();
			const salt = randomBytes(16).toString('hex');
			const hash = ((await derive(password, salt, 64)) as Buffer).toString('hex');
			return add.run(id, email, salt, hash).changes ? { id, email } : null;
		},
		async login(email: string, password: string) {
			const account = find.get(email) as Credentials | undefined;
			const hash = (await derive(
				password,
				account?.salt ?? dummySalt,
				64
			)) as Buffer;
			const expected = account
				? Buffer.from(account.password_hash, 'hex')
				: Buffer.alloc(64);
			return timingSafeEqual(hash, expected) && account
				? { id: account.id, email }
				: null;
		},
		emailFor(id: string) {
			return (byId.get(id) as Account | undefined)?.email ?? null;
		},
		idForEmail(email: string) {
			return (idByEmail.get(email) as { id: string } | undefined)?.id;
		},
		idsForEmailSearch(query: string) {
			return (idsMatchingEmail.all(query) as { id: string }[]).map(account => account.id);
		},
		session(account: Account) {
			const at = now();
			const token = randomBytes(32).toString('hex');
			const expiresAt = at + sessionMs;
			expire.run(at);
			addSession.run(digest(token), account.id, expiresAt);
			return { token, expiresAt };
		},
		getSession(token: string) {
			return validToken(token)
				? (findSession.get(digest(token), now()) as AccountSession | undefined)
				: undefined;
		},
		sessionActive(sessionId: string, accountId: string) {
			return (findSession.get(sessionId, now()) as AccountSession | undefined)?.id === accountId;
		},
		revokeAccountSessions(accountId: string) {
			deleteAccountSessions.run(accountId);
		},
		revoke(token: string) {
			if (validToken(token)) deleteSession.run(digest(token));
		},
		close: () => db.close(),
	};
};
