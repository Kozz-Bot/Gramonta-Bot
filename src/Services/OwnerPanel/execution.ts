import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import { connectRoot } from '../TenantActivation/storage';
import { createActivationStore } from '../TenantActivation/store';
import { rights } from '../TenantActivation/subscription';
import { runtimeCatalog, executeAutomatedCommand } from '../Automate/runtime';
import type { AutomationGrant } from '../Automate/store';
import type { Command } from 'kozz-types';
import { acquire, ownerRoute, socketPath } from './local';

type Result = Awaited<ReturnType<typeof executeAutomatedCommand>>;
export interface Execution {
	catalog: typeof runtimeCatalog;
	run(grant: AutomationGrant, command: Command, chatOnly: boolean): Promise<Result>;
}
export const embedded: Execution = {
	catalog: runtimeCatalog,
	run: (_grant, command, chatOnly) => executeAutomatedCommand(command, chatOnly),
};
const catalogFile = () => path.join(connectRoot(), 'bot-catalog.json');
export const remote: Execution = {
	catalog() {
		try {
			return JSON.parse(fs.readFileSync(catalogFile(), 'utf8'));
		} catch {
			return [];
		}
	},
	run(grant, command, chatOnly) {
		return new Promise((resolve, reject) => {
			const req = http.request(
				{
					socketPath: socketPath('bot'),
					path: '/execute',
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
				},
				async res => {
					try {
						if (res.statusCode !== 200) {
							res.resume();
							throw Error('Executor indisponível');
						}
						const chunks: Buffer[] = [];
						for await (const chunk of res) chunks.push(chunk);
						const result = JSON.parse(Buffer.concat(chunks).toString());
						if (
							!['handled', 'failed', 'unavailable', 'rejected'].includes(
								result?.status
							)
						)
							throw Error('Resultado inválido');
						resolve(result);
					} catch (error) {
						reject(error);
					}
				}
			);
			req.setTimeout(110000, () => req.destroy(Error('Timeout')));
			req.once('error', reject);
			req.end(JSON.stringify({ grant, command, chatOnly }));
		});
	},
};

export function serveBot(owner: express.Express, execution = embedded) {
	const release = acquire('bot');
	let store: ReturnType<typeof createActivationStore> | undefined;
	const app = express();
	app.post('/execute', express.json({ limit: '48mb' }), async (req, res) => {
		try {
			const { grant, command, chatOnly } = req.body;
			const actor = { id: grant.accountId, role: 'customer' } as const;
			store ??= createActivationStore();
			const link = store.customerZapo(actor, grant.activationId);
			const plan = store.customerStatus(actor, grant.activationId);
			const access = rights(plan, Date.now());
			if (
				!grant.activationId ||
				link?.processName !== 'kozz-zapo' ||
				!access.automate ||
				(command.module === 'ai' && !access.ai) ||
				typeof chatOnly !== 'boolean' ||
				command.namespace !== (process.env.KOZZ_NAMESPACE || 'default') ||
				command.boundaryName !== 'kozz-zapo' ||
				command.message.boundaryName !== command.boundaryName ||
				command.message.namespace !== command.namespace ||
				command.message.boundaryId !== command.boundaryId ||
				command.message.from !== 'kozz-automate' ||
				command.message.fromHostAccount !== false ||
				command.message.contact?.isHostAccount !== false ||
				command.message.to !== command.message.chatId
			)
				return res.status(403).end();
			res.json(await execution.run(grant, command, chatOnly));
		} catch {
			res.status(503).end();
		}
	});
	app.use((req, res, next) => (ownerRoute(req.path) ? next() : res.sendStatus(404)));
	app.use(owner);
	const server = app.listen(socketPath('bot'));
	let previous = '';
	const publish = () => {
		const value = JSON.stringify(execution.catalog());
		if (value === previous) return;
		const file = catalogFile();
		fs.writeFileSync(file + '.tmp', value, { mode: 0o600 });
		fs.renameSync(file + '.tmp', file);
		previous = value;
	};
	publish();
	const timer = setInterval(() => {
		try {
			publish();
		} catch {
			console.warn('[Connect] Falha ao atualizar o catálogo do bot.');
		}
	}, 2000);
	server.once('close', () => {
		clearInterval(timer);
		store?.close();
		release();
	});
	return server;
}
