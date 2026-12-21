import { readFile } from 'node:fs/promises';
import { AiToolInputError } from '../OwnerAI/contracts';

export type AssetKind = 'audio' | 'image' | 'video';
export type Asset = { id: string; kind: AssetKind; name: string };
export type Revision = {
	id: string;
	number: number;
	status: 'queued' | 'rendering' | 'ready' | 'failed';
	timeline: Record<string, unknown>;
	error: string | null;
};
export type Project = {
	projectId: string;
	expiresAt: string;
	assets: Asset[];
	revision: Revision | null;
	latestReady: Revision | null;
	draft?: { prompt: string; timeline: Record<string, unknown> } | null;
};
export const projectIdPattern =
	/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const protocol = '2025-11-25';
const MAX_VIDEO_BYTES = 8 * 1024 * 1024;
let rpcId = 0;
let initialized: Promise<unknown> | undefined;

export const videoGeneratorEnabled = () =>
	Boolean(
		process.env['VIDEO_MCP_URL'] &&
		process.env['VIDEO_MCP_TOKEN_FILE'] &&
		!process.env.KOZZ_TENANT_ID
	);

export async function videoConnection() {
	const endpoint = new URL(process.env['VIDEO_MCP_URL'] || '');
	const token = (
		await readFile(process.env['VIDEO_MCP_TOKEN_FILE'] || '', 'utf8')
	).trim();
	if (
		endpoint.protocol !== 'http:' ||
		endpoint.hostname !== '127.0.0.1' ||
		endpoint.pathname !== '/mcp' ||
		endpoint.search ||
		endpoint.hash ||
		endpoint.username ||
		endpoint.password ||
		!/^[a-f0-9]{64}$/.test(token)
	)
		throw new Error('Invalid video service configuration');
	return { endpoint, token };
}
type Connection = Awaited<ReturnType<typeof videoConnection>>;

export function videoClient({ endpoint, token }: Connection, scope: string) {
	const headers = { Authorization: 'Bearer ' + token };
	async function rpc(method: string, params: unknown, notify = false) {
		const response = await fetch(endpoint, {
			method: 'POST',
			headers: {
				...headers,
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream',
				'MCP-Protocol-Version': protocol,
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				...(!notify ? { id: ++rpcId } : {}),
				method,
				params,
			}),
			signal: AbortSignal.timeout(12_000),
		});
		if (!response.ok) throw new Error('Video MCP HTTP ' + response.status);
		if (notify) return;
		const result = await response.json();
		if (result.error) throw new Error('Video MCP RPC error');
		return result.result;
	}
	async function call(
		name: string,
		args: Record<string, unknown>
	): Promise<Project> {
		if (!initialized) {
			initialized = rpc('initialize', {
				protocolVersion: protocol,
				capabilities: {},
				clientInfo: { name: 'kozz-bot', version: '1.0.0' },
			})
				.then(() => rpc('notifications/initialized', {}, true))
				.catch(error => {
					initialized = undefined;
					throw error;
				});
		}
		await initialized;
		const result = await rpc('tools/call', { name, arguments: { ...args, scope } });
		if (result?.isError) {
			const error = result.structuredContent?.error;
			throw new AiToolInputError(
				typeof error === 'string'
					? error
					: 'A edição tem valores inválidos. Confira a duração, o formato e os arquivos usados.'
			);
		}
		const project = result?.structuredContent as Project | undefined;
		if (
			!project ||
			!projectIdPattern.test(project.projectId) ||
			!Array.isArray(project.assets)
		)
			throw new Error('Missing project in MCP response');
		return project;
	}
	return {
		call,
		async upload(
			projectId: string,
			kind: AssetKind,
			name: string,
			bytes: Buffer
		): Promise<Asset> {
			const response = await fetch(new URL('/assets/' + projectId, endpoint), {
				method: 'POST',
				headers: {
					...headers,
					'Content-Type': 'application/octet-stream',
					'X-Video-Scope': scope,
					'X-Video-Kind': kind,
					'X-Video-Name': encodeURIComponent(
						[...name].slice(0, 60).join('').toWellFormed()
					),
				},
				body: new Uint8Array(bytes),
				signal: AbortSignal.timeout(40_000),
			});
			const result = await response.json();
			if (!response.ok)
				throw new AiToolInputError(result.error || 'Não consegui importar a mídia.');
			return result;
		},
		async download(projectId: string, revisionId: string) {
			const response = await fetch(
				new URL(`/videos/${projectId}/${revisionId}`, endpoint),
				{
					headers: { ...headers, 'X-Video-Scope': scope },
					signal: AbortSignal.timeout(30_000),
				}
			);
			const size = Number(response.headers.get('content-length'));
			if (
				!response.ok ||
				size <= 0 ||
				size > MAX_VIDEO_BYTES ||
				response.headers.get('content-type') !== 'video/mp4'
			) {
				await response.body?.cancel();
				throw new AiToolInputError(
					'Não consegui baixar o MP4. O projeto pode ter expirado.'
				);
			}
			const bytes = Buffer.from(await response.arrayBuffer());
			if (bytes.length !== size) throw new Error('Incomplete MP4');
			return bytes;
		},
	};
}
