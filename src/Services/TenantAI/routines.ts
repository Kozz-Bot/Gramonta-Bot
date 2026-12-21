import { mkdirSync, openSync, closeSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CronTime } from 'cron';
import { randomUUID } from 'node:crypto';

export type Config = {
	prompt: string;
	time: string;
	zone: string;
	day: number | null;
	actions: string[];
};
export function next(c: Config, now: number) {
	const [h, m] = c.time.split(':').map(Number);
	const cron = new CronTime(m + ' ' + h + ' * * ' + (c.day ?? '*'), c.zone);
	const date = cron.getNextDateFrom(new Date(now), c.zone);
	// One occurrence per local date even when clocks move back.
	if (
		date.toISODate() ===
			new Intl.DateTimeFormat('sv-SE', { timeZone: c.zone }).format(now) &&
		date.toFormat('HH:mm') <=
			new Intl.DateTimeFormat('sv-SE', {
				timeZone: c.zone,
				hour: '2-digit',
				minute: '2-digit',
			}).format(now)
	)
		return cron.getNextDateFrom(date.endOf('day'), c.zone).toMillis();
	return date.toMillis();
}
export function createRoutines(
	file: string,
	execute: (
		key: string,
		c: Config,
		id: string,
		chats: string[],
		actions: string[]
	) => Promise<string>,
	now = Date.now
) {
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	closeSync(openSync(file, 'a', 0o600));
	const db = new DatabaseSync(file);
	db.exec(`PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS routines (owner TEXT PRIMARY KEY, config TEXT, due INTEGER, running TEXT);
 CREATE INDEX IF NOT EXISTS scheduled ON routines(due);
 CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, owner TEXT, started INTEGER, status TEXT, result TEXT, chats TEXT);
 CREATE INDEX IF NOT EXISTS recent ON runs(owner,started);`);
	const get = (key: string) =>
		db.prepare('SELECT * FROM routines WHERE owner=?').get(key);
	function transaction<T>(fn: () => T) {
		db.exec('BEGIN IMMEDIATE');
		try {
			const value = fn();
			db.exec('COMMIT');
			return value;
		} catch (e) {
			db.exec('ROLLBACK');
			throw e;
		}
	}
	// The panel listener has a single owner. Never replay uncertain side effects.
	function recover() {
		transaction(() =>
			db.exec(
				"UPDATE runs SET status='falha',result='Execução interrompida. Confira as ações antes de repetir.' WHERE status='executando'; UPDATE routines SET running=NULL"
			)
		);
	}
	function save(key: string, c: Config, paused = false) {
		if (
			!Array.isArray(c.actions) ||
			c.actions.length > 3 ||
			c.actions.some(
				a =>
					![
						'whatsapp_send_message',
						'whatsapp_send_poll',
						'whatsapp_run_command',
					].includes(a)
			) ||
			typeof c.prompt !== 'string' ||
			!c.prompt.trim() ||
			c.prompt.length > 6000 ||
			typeof c.time !== 'string' ||
			!/^([01]\d|2[0-3]):[0-5]\d$/.test(c.time) ||
			typeof c.zone !== 'string' ||
			!c.zone ||
			!(c.day === null || (Number.isInteger(c.day) && c.day >= 0 && c.day <= 6))
		)
			throw Error('Configuração inválida');
		new Intl.DateTimeFormat('pt-BR', { timeZone: c.zone });
		const due = next(c, now());
		if (
			!db
				.prepare(
					'INSERT INTO routines VALUES(?,?,?,NULL) ON CONFLICT(owner) DO UPDATE SET config=excluded.config,due=excluded.due WHERE running IS NULL'
				)
				.run(key, JSON.stringify(c), paused ? null : due).changes
		)
			throw Error('Em execução');
	}
	function view(key: string) {
		const row = get(key);
		return {
			config: row ? JSON.parse(String(row.config)) : null,
			due: row?.due,
			running: !!row?.running,
			history: db
				.prepare(
					'SELECT started,status,result,chats FROM runs WHERE owner=? ORDER BY started DESC,rowid DESC LIMIT 30'
				)
				.all(key)
				.map(r => ({ ...r, chats: JSON.parse(String(r.chats)) })),
		};
	}
	async function run(key: string, manual = false) {
		const id = randomUUID(),
			start = now();
		const config = transaction(() => {
			const row = get(key);
			if (!row || row.running || (!manual && (!row.due || Number(row.due) > start)))
				return;
			const c: Config = JSON.parse(String(row.config));
			const due = row.due && Number(row.due) <= start ? next(c, start) : row.due;
			db.prepare('UPDATE routines SET running=?,due=? WHERE owner=?').run(
				id,
				due,
				key
			);
			db.prepare("INSERT INTO runs VALUES(?,?,?,'executando','','[]')").run(
				id,
				key,
				start
			);
			return c;
		});
		if (!config) return false;
		const chats: string[] = [],
			actions: string[] = [];
		let status = 'sucesso',
			result = '';
		try {
			result = await execute(key, config, id, chats, actions);
			if (!result.trim()) throw Error();
		} catch {
			status = 'falha';
			result =
				'Confira a autorização da instância e a disponibilidade da IA. Verifique possíveis ações já realizadas antes de repetir.';
		}
		transaction(() => {
			db.prepare('UPDATE runs SET status=?,result=?,chats=? WHERE id=?').run(
				status,
				[result, ...actions].join('\n').slice(0, 24000),
				JSON.stringify(chats),
				id
			);
			db.prepare('UPDATE routines SET running=NULL WHERE owner=? AND running=?').run(
				key,
				id
			);
			db.prepare(
				'DELETE FROM runs WHERE owner=? AND id NOT IN (SELECT id FROM runs WHERE owner=? ORDER BY started DESC,rowid DESC LIMIT 30)'
			).run(key, key);
		});
		return true;
	}
	async function tick() {
		for (const row of db
			.prepare('SELECT owner FROM routines WHERE due<=? AND running IS NULL')
			.all(now()))
			await run(String(row.owner));
	}
	return { save, view, run, tick, recover, close: () => db.close() };
}
