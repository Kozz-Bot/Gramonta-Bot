import { readFile, readdir, readlink, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createConnection } from 'node:net';

const unavailable = () =>
	new Error('Não foi possível confirmar um único supervisor PM2.');

export function assertSocketOwners(
	table: string,
	paths: string[],
	descriptors: Set<string>
) {
	const listeners = table.split('\n').map(line => line.trim().split(/\s+/));
	for (const file of paths) {
		const matches = listeners.filter(
			fields =>
				fields[3] === '00010000' &&
				fields[4] === '0001' &&
				fields[5] === '01' &&
				fields.slice(7).join(' ') === file
		);
		if (matches.length !== 1 || !descriptors.has(`socket:[${matches[0][6]}]`))
			throw unavailable();
	}
}

function checkConnection(socketPath: string) {
	return new Promise<void>((resolve, reject) => {
		const socket = createConnection(socketPath);
		socket.setTimeout(1000);
		socket.once('connect', () => {
			socket.destroy();
			resolve();
		});
		socket.once('timeout', () => socket.destroy(unavailable()));
		socket.once('error', reject);
	});
}

// The CLI can launch a new daemon even for jlist. Inspect Linux state first.
export async function verifySupervisor(
	home = process.env.PM2_HOME || path.join(homedir(), '.pm2')
) {
	try {
		const pidPath = path.join(home, 'pm2.pid');
		const pid = (await readFile(pidPath, 'utf8')).trim();
		if (!/^[1-9]\d*$/.test(pid)) throw unavailable();
		const base = '/proc/' + pid;
		const files = ['rpc.sock', 'pub.sock'].map(name => path.join(home, name));
		const [command, table, fds] = await Promise.all([
			readFile(base + '/cmdline', 'utf8'),
			readFile('/proc/net/unix', 'utf8'),
			readdir(base + '/fd'),
		]);
		if (!command.startsWith('PM2 v') || !command.includes('God Daemon'))
			throw unavailable();
		const descriptors = await Promise.all(
			fds.map(fd => readlink(base + '/fd/' + fd).catch(() => ''))
		);
		assertSocketOwners(table, files, new Set(descriptors));
		for (const file of files) {
			if (!(await lstat(file)).isSocket()) throw unavailable();
		}
		await checkConnection(files[0]);
		if ((await readFile(pidPath, 'utf8')).trim() !== pid) throw unavailable();
		return pid;
	} catch {
		throw unavailable();
	}
}
