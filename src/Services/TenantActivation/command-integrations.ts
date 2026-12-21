import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'dotenv';
import { pairingRoot } from './pairing';

const integrationKeys = [
	'COINS_API_BASE_URL',
	'COINS_TOKEN',
	'API_BRASIL_BEARER',
	'API_BRASIL_DEVICE_TOKEN',
	'CHAT_RPG_BASE_URL',
	'CHAT_RPG_TOKEN',
	'SPOTIFY_REFRESH_TOKEN',
] as const;

export function workerCommandIntegrations(
	directory = process.cwd()
): NodeJS.ProcessEnv {
	try {
		const values = parse(readFileSync(path.join(directory, '.integrations.env')));
		return Object.fromEntries(
			integrationKeys.filter(key => values[key]).map(key => [key, values[key]])
		);
	} catch {
		return {};
	}
}

export function commandIntegrations(id: string): NodeJS.ProcessEnv {
	if (!/^[a-f0-9-]{1,36}$/.test(id)) return {};
	return workerCommandIntegrations(path.join(pairingRoot(), id, 'bot'));
}
