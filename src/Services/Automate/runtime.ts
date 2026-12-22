import { connectRoot, unixAddress } from '../TenantActivation/storage';
import http from 'node:http';
import { lstatSync, unlinkSync } from 'node:fs';
import { connect } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { Command } from 'kozz-types';
import type { createModule } from 'kozz-module-maker';
import {
	inAutomationScope,
	inChatScope,
	type ChatScope,
} from '../ChatCommands/scope';
import { commandOutcome } from '../OwnerAI/contracts';
import { createAutomationStore } from './store';

type Runtime = ReturnType<typeof createModule>;
const modules = new Map<string, Runtime>();
const tenantId = process.env.KOZZ_TENANT_ID;
let legacy: DatabaseSync | undefined;
let store: ReturnType<typeof createAutomationStore> | undefined;
let lastLookup = 0;
let legacyId: string | undefined;

function activationId() {
	if (tenantId) return tenantId;
	if (Date.now() < lastLookup + 2000) return legacyId;
	try {
		legacy ??= new DatabaseSync(path.join(connectRoot(), 'activations.sqlite'), {
			readOnly: true,
		});
		const row = legacy
			.prepare('SELECT activation_id FROM managed_zapo WHERE process_name = ?')
			.get('kozz-zapo');
		legacyId =
			typeof row?.activation_id === 'string' ? row.activation_id : undefined;
	} catch (error) {
		if (legacyId) throw error;
	}
	lastLookup = Date.now();
	return legacyId;
}

export const registerAutomatedModule = (runtime: Runtime) => {
	if (!Object.keys(runtime.commandMethods).length) return;
	modules.set(runtime.name, runtime);
	runtime.use(command => {
		if (!tenantId && command.boundaryName !== 'kozz-zapo') return command;
		const id = activationId();
		if (id && !(store ??= createAutomationStore()).isEnabled(id, runtime.name)) {
			command.namedArgs ??= {};
			command.namedArgs.abort = true;
		}
		return command;
	});
};

export const runtimeCatalog = () =>
	Array.from(modules, ([name, runtime]) => ({
		name,
		methods: Object.keys(runtime.commandMethods),
	}));

export async function executeAutomatedCommand(command: Command, chatOnly = false) {
	const runtime = modules.get(command.module || '');
	if (!runtime?.socket.connected) return { status: 'unavailable' } as const;
	try {
		const message = command.message;
		const execute = () => runtime.executeCommand(command);
		const scope: ChatScope = {
			chatId: message.chatId,
			boundaryId: command.boundaryId,
			boundaryName: command.boundaryName,
			messageIds: new Set([message.id]),
			personIds: new Set([
				message.from,
				...message.taggedContacts.map(contact => contact.id),
			]),
		};
		for (
			let quote = message.quotedMessage;
			quote?.chatId === scope.chatId;
			quote = quote.quotedMessage
		) {
			scope.messageIds.add(quote.id);
			scope.personIds.add(quote.from);
		}
		const result = await inAutomationScope(command, () =>
			chatOnly ? inChatScope(scope, execute) : execute()
		);
		if (chatOnly && scope.violation) return { status: 'rejected' } as const;
		const outcome = commandOutcome(command);
		return {
			status: result?.executed ? 'handled' : 'rejected',
			...(outcome ? { outcome } : {}),
		} as const;
	} catch {
		return { status: 'failed' } as const;
	}
}

const workerSocket = '.automate.sock';

export function startAutomationWorker() {
	const server = http.createServer({ requestTimeout: 15_000 }, async (req, res) => {
		if (req.method !== 'POST' || (req.url !== '/' && req.url !== '/chat')) {
			res.writeHead(404).end();
			return;
		}
		try {
			const chunks: Buffer[] = [];
			let size = 0;
			for await (const chunk of req) {
				size += chunk.length;
				if (size > 48 * 1024 * 1024) {
					res.writeHead(413).end();
					return;
				}
				chunks.push(chunk);
			}
			const command = JSON.parse(Buffer.concat(chunks).toString()) as Command;
			if (
				command.namespace !== `tenant-${tenantId}` ||
				command.boundaryName !== `kozz-zapo-${tenantId}`
			) {
				res.writeHead(403).end();
				return;
			}
			const result = await executeAutomatedCommand(command, req.url === '/chat');
			res
				.writeHead(200, { 'Content-Type': 'application/json' })
				.end(JSON.stringify(result));
		} catch {
			res.writeHead(400).end();
		}
	});
	const onListenError = (error: NodeJS.ErrnoException) => {
		if (error.code !== 'EADDRINUSE') {
			console.warn('[Kozz Automate] Não foi possível iniciar o executor local.');
			return;
		}
		const probe = connect(workerSocket);
		probe.once('connect', () => probe.destroy());
		probe.once('error', (failure: NodeJS.ErrnoException) => {
			if (failure.code !== 'ECONNREFUSED') return;
			try {
				if (lstatSync(workerSocket).isSocket()) unlinkSync(workerSocket);
				server.listen(workerSocket);
			} catch {
				console.warn('[Kozz Automate] Não foi possível recuperar o executor local.');
			}
		});
	};
	server.once('error', onListenError);
	server.listen(workerSocket);
	return server;
}

export function executeOnTenant(id: string, command: Command, chatOnly = false) {
	const socketPath = unixAddress(
		path.join(connectRoot(), 'pairing', id, 'bot', workerSocket)
	);
	const body = JSON.stringify(command);
	return new Promise<Awaited<ReturnType<typeof executeAutomatedCommand>>>(
		(resolve, reject) => {
			const req = http.request(
				{
					socketPath,
					method: 'POST',
					path: chatOnly ? '/chat' : '/',
					headers: {
						'Content-Type': 'application/json',
						'Content-Length': Buffer.byteLength(body),
					},
				},
				async res => {
					try {
						const chunks: Buffer[] = [];
						for await (const chunk of res) chunks.push(chunk);
						if (res.statusCode !== 200) throw new Error('Executor indisponível');
						resolve(JSON.parse(Buffer.concat(chunks).toString()));
					} catch (error) {
						reject(error);
					}
				}
			);
			req.once('error', reject);
			req.setTimeout(110_000, () =>
				req.destroy(new Error('Tempo do executor excedido'))
			);
			req.end(body);
		}
	);
}
