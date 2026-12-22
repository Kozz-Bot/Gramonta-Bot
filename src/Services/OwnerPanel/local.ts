import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import http from 'node:http';
import type express from 'express';
import { connectRoot } from '../TenantActivation/storage';

type Role = 'scheduler' | 'bot';
export const socketPath = (role: Role) => {
	const file = path.join(connectRoot(), role + '.sock');
	if (Buffer.byteLength(file) > 106)
		throw new Error('Caminho do socket local muito longo.');
	return file;
};

// A dedicated SQLite file keeps the kernel lock separate from application writes.
// A crash releases the lock. Only its holder may remove an abandoned socket.
export function acquire(role: Role) {
	const dir = connectRoot();
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const info = fs.lstatSync(dir);
	if (!info.isDirectory() || info.uid !== process.getuid?.() || info.mode & 0o077)
		throw new Error('O diretório do Connect deve ser privado (0700).');
	const db = new DatabaseSync(path.join(dir, role + '.lock.sqlite'));
	try {
		db.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
		const file = socketPath(role);
		if (fs.existsSync(file)) {
			if (!fs.lstatSync(file).isSocket())
				throw new Error('Arquivo inesperado no caminho do socket.');
			fs.unlinkSync(file);
		}
		return () => db.close();
	} catch (error) {
		db.close();
		throw error;
	}
}

export function relay(role: Role, req: express.Request, res: express.Response) {
	const fail = () => {
		if (res.headersSent) return res.destroy();
		res
			.status(503)
			.json({
				error:
					'Executor indisponível ou resultado incerto. Confira antes de repetir.',
			});
	};
	const headers: http.OutgoingHttpHeaders = {};
	for (const name of [
		'host',
		'cookie',
		'authorization',
		'origin',
		'x-csrf-token',
		'content-type',
		'content-length',
		'sec-fetch-site',
		'accept',
		'mcp-protocol-version',
		'mcp-session-id',
	])
		if (req.headers[name] !== undefined) headers[name] = req.headers[name];
	const call = http.request(
		{
			socketPath: socketPath(role),
			path: req.originalUrl,
			method: req.method,
			headers,
		},
		reply => {
			res.writeHead(reply.statusCode ?? 503, reply.headers);
			reply.once('error', () => res.destroy());
			reply.pipe(res);
		}
	);
	call.once('error', fail);
	call.setTimeout(120000, () => call.destroy(new Error('Timeout')));
	req.once('aborted', () => call.destroy());
	req.pipe(call);
}

export const ownerRoute = (url: string) =>
	/^\/(?:api\/(?!auth(?:\/|$)|tenant-activations(?:\/|$))|(?:oauth|mcp)(?:\/|$)|\.well-known\/oauth-(?:protected-resource\/wpp\/mcp|authorization-server\/wpp\/oauth)\/?$)/i.test(
		url
	);
export const routineRoute = (req: express.Request) =>
	req.method === 'POST' &&
	/^\/conta\/api\/activations\/[^/]+\/assistant\/routine\/?$/i.test(req.path);
