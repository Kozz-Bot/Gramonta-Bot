import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';

// Runtime injects the environment before launch. A local .env is optional.
dotenv.config();

// Existing handlers use GATEWAY_URL; the Runtime and SDK use KOZZ_GATEWAY_URL.
const gateway = process.env.KOZZ_TOKEN
	? process.env.KOZZ_GATEWAY_URL
	: process.env.GATEWAY_URL || process.env.KOZZ_GATEWAY_URL;
if (!gateway) {
	throw new Error(
		process.env.KOZZ_TOKEN
			? 'Configure KOZZ_GATEWAY_URL para iniciar o Gramonta com KOZZ_TOKEN.'
			: 'Configure GATEWAY_URL ou KOZZ_GATEWAY_URL para iniciar o Gramonta.'
	);
}
process.env.GATEWAY_URL = gateway;

if (process.env.KOZZ_TOKEN && process.env.KOZZ_MODULE_STATE_DIR) {
	const state = process.env.KOZZ_MODULE_STATE_DIR;
	if (!path.isAbsolute(state) || path.normalize(state) !== state)
		throw new Error('KOZZ_MODULE_STATE_DIR deve ser um caminho absoluto normalizado.');
	fs.mkdirSync(state, { recursive: true, mode: 0o700 });
	const link = path.resolve('.runtime');
	try {
		fs.symlinkSync(state, link, 'dir');
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
			!fs.lstatSync(link).isSymbolicLink() || fs.realpathSync(link) !== fs.realpathSync(state)) throw error;
	}
}