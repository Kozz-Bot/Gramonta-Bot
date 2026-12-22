import path from 'node:path';
import { channel } from 'node:diagnostics_channel';
import { DatabaseSync } from 'node:sqlite';

export function absolute(value: string) {
	if (
		!path.isAbsolute(value) ||
		path.normalize(value) !== value ||
		value.includes('\0')
	)
		throw new Error('Caminho absoluto normalizado obrigatório.');
	return value;
}

// Linux sockaddr_un has 108 bytes including the trailing NUL. Preserve the
// configured directory and shorten only the address passed to the socket API.
export function unixAddress(file: string) {
	absolute(file);
	if (Buffer.byteLength(file) <= 107) return file;
	const relative = path.relative(process.cwd(), file);
	if (!relative || Buffer.byteLength(relative) > 107)
		throw new Error('Caminho do socket local muito longo.');
	return relative;
}

export function connectRoot(env = process.env) {
	if (env.KOZZ_CONNECT_DATA_DIR !== undefined)
		return absolute(env.KOZZ_CONNECT_DATA_DIR);
	if (env.KOZZ_TENANT_ID)
		throw new Error('KOZZ_CONNECT_DATA_DIR ausente no worker.');
	return path.resolve('.runtime/tenant-activation');
}

const timing = channel('kozz.connect.sqlite');
function measured<T>(operation: string, run: () => T): T {
	const start = performance.now();
	let ok = false;
	try {
		const result = run();
		ok = true;
		return result;
	} finally {
		timing.publish({ operation, ok, durationMs: performance.now() - start });
	}
}

export function beginWrite(db: DatabaseSync) {
	measured('begin', () => db.exec('BEGIN IMMEDIATE'));
}

// Each file has its own version. Recheck under the write lock on concurrent opens.
export function migrate(
	db: DatabaseSync,
	migrations: Array<(db: DatabaseSync) => void>,
	wal = false
) {
	const version = () =>
		Number(db.prepare('PRAGMA user_version').get()!.user_version);
	try {
		db.exec('PRAGMA busy_timeout=5000');
		if (version() > migrations.length)
			throw new Error('Versão SQLite incompatível.');
		if (wal) db.exec('PRAGMA journal_mode=WAL');
		if (version() !== migrations.length)
			measured('migration', () => {
				db.exec('PRAGMA foreign_keys=OFF');
				beginWrite(db);
				try {
					let current = version();
					if (current < 0 || current > migrations.length)
						throw new Error('Versão SQLite incompatível.');
					while (current < migrations.length) {
						migrations[current](db);
						db.exec('PRAGMA user_version=' + ++current);
					}
					if (db.prepare('PRAGMA foreign_key_check').get())
						throw new Error('Vínculos SQLite inválidos.');
					db.exec('COMMIT');
				} catch (error) {
					db.exec('ROLLBACK');
					throw error;
				}
			});
		db.exec('PRAGMA foreign_keys=ON');
	} catch (error) {
		db.close();
		throw error;
	}
}
