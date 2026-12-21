import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { verifySupervisor } from './pm2-supervisor';

const exec = promisify(execFile);
export const invokePm2 = async (args: string[], settings?: NodeJS.ProcessEnv) => {
	const pid = await verifySupervisor();
	const env = Object.fromEntries(
		['PATH', 'HOME', 'PM2_HOME', 'LANG'].map(key => [key, process.env[key]])
	);
	const result = await exec('pm2', args, {
		env: { ...settings, ...env },
		timeout: 8000,
		maxBuffer: 16 * 1024 * 1024,
	});
	if (args[0] === 'jlist') {
		assertConnectInventory(JSON.parse(result.stdout));
		if (pid !== (await verifySupervisor()))
			throw new Error('O supervisor PM2 mudou durante a consulta.');
	}
	return result;
};

export function assertConnectInventory(processes: Pm2Entry[]) {
	const names = processes.map(entry => entry.name);
	for (const name of ['kozz-bot', 'kozz-connect-gw']) {
		if (names.filter(item => item === name).length !== 1)
			throw new Error('Inventário PM2 do Connect incompleto ou ambíguo.');
	}
}

export type Pm2Entry = {
	name: string;
	pid: number;
	pm2_env: {
		pm_cwd: string;
		pm_exec_path: string;
		status: string;
		KOZZ_TENANT_REVISION?: string;
		env?: { KOZZ_TENANT_REVISION?: string };
	};
};

export function findProcess(
	processes: Pm2Entry[],
	name: string,
	cwd: string,
	script: string
) {
	const matches = processes.filter(process => process.name === name);
	const [entry] = matches;
	if (
		matches.length > 1 ||
		(entry &&
			(entry.pm2_env.pm_cwd !== cwd || entry.pm2_env.pm_exec_path !== script))
	)
		throw new Error('O processo no PM2 não corresponde à instância.');
	return entry;
}
