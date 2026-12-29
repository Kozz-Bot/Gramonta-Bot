import dotenv from 'dotenv';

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