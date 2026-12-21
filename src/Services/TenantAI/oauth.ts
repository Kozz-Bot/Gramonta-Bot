import express from 'express';
import { createHash } from 'node:crypto';
import { mcpOrigin } from '../OwnerMCP/oauth';
import { hash, validRedirect } from '../OwnerMCP/store';
import type { AutomationGrant } from '../Automate/store';
import { type Agent, type createTenantAiStore, token } from './store';

export const mcpPath = '/connect/mcp';
const oauthPath = '/connect/oauth';
export const metadataPath = '/.well-known/oauth-protected-resource/wpp' + mcpPath;
const issuerMetadata = '/.well-known/oauth-authorization-server/wpp' + oauthPath;
const readScope = 'whatsapp.read';
const writeScope = 'whatsapp.actions';
const scopes = [readScope, writeScope];
export const identifier = (value: unknown): value is string =>
	typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

type Context = {
	origin: string;
	resource: string;
	issuer: string;
};
type Consent = {
	name: string;
	clientId: string;
	redirect: string;
	challenge: string;
	state?: string;
	resource: string;
	canRequestActions: boolean;
	expiresAt: number;
};

export function createTenantOAuth(
	store: () => ReturnType<typeof createTenantAiStore>,
	check: (grant: AutomationGrant) => {
		paidThrough: number | null;
		aiEnabled: boolean;
	}
) {
	const requests = new Map<string, Consent>();
	const codes = new Map<string, Consent & { agentId: string }>();
	const windows = new Map<string, { until: number; count: number }>();
	function limited(key: string, max: number) {
		const now = Date.now();
		for (const [id, value] of windows) if (value.until <= now) windows.delete(id);
		const window = windows.get(key) ?? { until: now + 60_000, count: 0 };
		window.count++;
		windows.set(key, window);
		return window.count > max;
	}
	const sweep = () => {
		for (const map of [requests, codes])
			for (const [key, row] of map) if (row.expiresAt <= Date.now()) map.delete(key);
	};
	const request = (id: string) => {
		sweep();
		return identifier(id) ? requests.get(hash(id)) : undefined;
	};
	const resourceUrl = () => {
		const origin = mcpOrigin();
		return origin ? origin + '/wpp' + mcpPath : null;
	};
	const error = (res: express.Response, code: string, status = 400) =>
		res.status(status).json({ error: code });
	const router = express.Router();
	router.use(
		[mcpPath, oauthPath, metadataPath, issuerMetadata],
		(req, res, next) => {
			try {
				const origin = mcpOrigin();
				if (!origin) return error(res, 'server_configuration_error', 503);
				if (
					req.get('host') !== new URL(origin).host ||
					(req.get('origin') && req.get('origin') !== origin)
				)
					return error(res, 'invalid_origin', 403);
				res.locals.tenantOAuth = {
					origin,
					resource: origin + '/wpp' + mcpPath,
					issuer: origin + '/wpp' + oauthPath,
				} satisfies Context;
				res.vary('Origin');
				next();
			} catch {
				error(res, 'server_configuration_error', 503);
			}
		}
	);
	const context = (res: express.Response) => res.locals.tenantOAuth as Context;
	router.get(metadataPath, (_req, res) => {
		const { issuer, resource } = context(res);
		res.json({
			resource,
			authorization_servers: [issuer],
			scopes_supported: scopes,
			bearer_methods_supported: ['header'],
		});
	});
	router.get(
		[issuerMetadata, oauthPath + '/.well-known/oauth-authorization-server'],
		(_req, res) => {
			const { issuer } = context(res);
			res.json({
				issuer,
				authorization_endpoint: issuer + '/authorize',
				registration_endpoint: issuer + '/register',
				token_endpoint: issuer + '/token',
				revocation_endpoint: issuer + '/revoke',
				token_endpoint_auth_methods_supported: ['none'],
				code_challenge_methods_supported: ['S256'],
				response_types_supported: ['code'],
				grant_types_supported: ['authorization_code', 'refresh_token'],
				scopes_supported: [...scopes, 'offline_access'],
			});
		}
	);
	router.use(
		oauthPath,
		express.json({ limit: '32kb' }),
		express.urlencoded({ extended: false, limit: '32kb' })
	);
	router.post(oauthPath + '/register', (req, res) => {
		if (limited('registration', 24))
			return error(res, 'temporarily_unavailable', 429);
		const {
			client_name: input,
			redirect_uris: redirects,
			token_endpoint_auth_method: auth,
		} = req.body ?? {};
		const name =
			input === undefined
				? 'Agente MCP'
				: typeof input === 'string'
					? input.trim()
					: '';
		if (
			!name ||
			name.length > 100 ||
			/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(name) ||
			!Array.isArray(redirects) ||
			!redirects.length ||
			redirects.length > 10 ||
			!redirects.every(validRedirect) ||
			(auth !== undefined && auth !== 'none')
		)
			return error(res, 'invalid_client_metadata');
		const id = store().register({ name, redirects });
		if (!id) return error(res, 'temporarily_unavailable', 503);
		res.status(201).json({
			client_id: id,
			client_name: name,
			redirect_uris: redirects,
			token_endpoint_auth_method: 'none',
			response_types: ['code'],
			grant_types: ['authorization_code', 'refresh_token'],
		});
	});
	router.get(oauthPath + '/authorize', (req, res) => {
		if (limited('authorization', 60))
			return error(res, 'temporarily_unavailable', 429);
		sweep();
		const { origin, resource } = context(res);
		const {
			client_id: id,
			redirect_uri: redirect,
			code_challenge: challenge,
			state,
			scope,
		} = req.query;
		const client = identifier(id) ? store().client(id) : undefined;
		const requested =
			scope === undefined
				? scopes
				: typeof scope === 'string'
					? scope.trim().split(/ +/)
					: [];
		if (
			!client ||
			!identifier(id) ||
			typeof redirect !== 'string' ||
			!client.redirects.includes(redirect) ||
			req.query.response_type !== 'code' ||
			req.query.code_challenge_method !== 'S256' ||
			!identifier(challenge) ||
			(req.query.resource !== undefined && req.query.resource !== resource) ||
			(state !== undefined && (typeof state !== 'string' || state.length > 2048)) ||
			!requested.includes(readScope) ||
			requested.some(scope => ![...scopes, 'offline_access'].includes(scope))
		)
			return error(res, 'invalid_request');
		if (requests.size >= 300) return error(res, 'temporarily_unavailable', 503);
		const ticket = token();
		requests.set(hash(ticket), {
			name: client.name,
			clientId: id,
			redirect,
			challenge,
			state: state as string | undefined,
			resource,
			canRequestActions: requested.includes(writeScope),
			expiresAt: Date.now() + 600_000,
		});
		res.redirect(303, origin + '/wpp/conta/conectar-ia/?pedido=' + ticket);
	});
	router.post(oauthPath + '/token', (req, res) => {
		sweep();
		const { resource } = context(res);
		const body = req.body ?? {};
		const clientId = body.client_id;
		if (
			!identifier(clientId) ||
			(body.resource !== undefined && body.resource !== resource)
		)
			return error(res, 'invalid_grant');
		try {
			if (body.grant_type === 'refresh_token') {
				if (!identifier(body.refresh_token)) return error(res, 'invalid_grant');
				const refreshed = store().refresh(body.refresh_token, clientId, check);
				return refreshed ? res.json(refreshed) : error(res, 'invalid_grant');
			}
			if (body.grant_type !== 'authorization_code')
				return error(res, 'unsupported_grant_type');
			if (
				!identifier(body.code) ||
				typeof body.code_verifier !== 'string' ||
				!/^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier)
			)
				return error(res, 'invalid_grant');
			const digest = hash(body.code);
			const record = codes.get(digest);
			const challenge = createHash('sha256')
				.update(body.code_verifier)
				.digest('base64url');
			if (
				!record ||
				record.clientId !== clientId ||
				record.resource !== resource ||
				record.redirect !== body.redirect_uri ||
				record.challenge !== challenge
			)
				return error(res, 'invalid_grant');
			codes.delete(digest);
			const agent = store().agent(record.agentId);
			if (!agent) return error(res, 'invalid_grant');
			check(agent);
			return res.json(store().issue(agent));
		} catch {
			return error(res, 'invalid_grant');
		}
	});
	router.post(oauthPath + '/revoke', (req, res) => {
		if (identifier(req.body?.token) && identifier(req.body?.client_id))
			store().revokeToken(req.body.token, req.body.client_id);
		res.status(200).end();
	});
	return {
		router,
		request,
		resourceUrl,
		limited,
		context,
		access(header?: string): Agent | undefined {
			const secret = header?.match(/^Bearer ([A-Za-z0-9_-]{43})$/i)?.[1];
			return secret ? store().access(secret) : undefined;
		},
		consent(
			ticket: string,
			grant: AutomationGrant,
			decision: { accept: boolean; writes: boolean }
		) {
			const pending = request(ticket);
			if (!pending) return null;
			const url = new URL(pending.redirect);
			url.searchParams.delete('code');
			url.searchParams.delete('error');
			url.searchParams.delete('state');
			if (pending.state !== undefined) url.searchParams.set('state', pending.state);
			if (decision.accept) {
				const record = check(grant);
				const expiry = Math.min(record.paidThrough!, Date.now() + 7 * 86_400_000);
				const agentId = store().authorize(
					grant,
					pending.clientId,
					pending.name,
					pending.redirect,
					pending.canRequestActions && decision.writes,
					expiry
				);
				const code = token();
				codes.set(hash(code), {
					...pending,
					agentId,
					expiresAt: Date.now() + 90_000,
				});
				url.searchParams.set('code', code);
			} else {
				url.searchParams.set('error', 'access_denied');
			}
			requests.delete(hash(ticket));
			return url.href;
		},
	};
}
