import { redirectDocument } from 'react-router';

export type {
	InstanceDetails,
	Overview,
	PaymentDetails,
	Session,
} from '../../src/Services/TenantActivation/dashboard-contracts';

export const instancePath = (id: string) => `/instancias/${encodeURIComponent(id)}/`;
export const paymentPath = (id: string) => `/pagamentos/${encodeURIComponent(id)}/`;
export const activationApi = (id: string) =>
	`/activations/${encodeURIComponent(id)}`;

function loginUrl(url: URL) {
	return `/wpp/?voltar=${encodeURIComponent(url.pathname + url.search)}`;
}

export function openLogin(returnToCurrentPage = true) {
	location.replace(returnToCurrentPage ? loginUrl(new URL(location.href)) : '/wpp/');
}

class ApiError extends Error {
	constructor(
		readonly status: number,
		message: string
	) {
		super(message);
	}
}

export const dashboardApiPath = (path: string) => '/wpp/conta/api' + path;

async function apiFetch<T>(path: string, options: RequestInit): Promise<T> {
	const response = await fetch(dashboardApiPath(path), {
		cache: 'no-store',
		...options,
	});
	const payload = await response.json().catch(() => null);
	if (!response.ok || payload === null)
		throw new ApiError(
			response.status,
			payload?.error ||
				(response.status === 413
					? 'O arquivo ultrapassa o limite de envio.'
					: 'Não foi possível concluir a solicitação. Tente novamente.')
		);
	return payload as T;
}

export async function request<T>(
	path: string,
	body?: object,
	signal?: AbortSignal
): Promise<T> {
	return customerRequest<T>(path, {
		method: body === undefined ? 'GET' : 'POST',
		headers:
			body === undefined
				? { Accept: 'application/json' }
				: { Accept: 'application/json', 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
		signal,
	});
}

export async function requestMedia(path: string, file?: File) {
	return customerRequest<{ configured: boolean }>(path, {
		method: file ? 'PUT' : 'DELETE',
		headers: file
			? { Accept: 'application/json', 'Content-Type': 'application/octet-stream' }
			: { Accept: 'application/json' },
		body: file,
	});
}

async function customerRequest<T>(path: string, options: RequestInit): Promise<T> {
	try {
		return await apiFetch<T>(path, options);
	} catch (error) {
		if (
			error instanceof ApiError &&
			error.status === 401 &&
			!options.signal?.aborted
		)
			openLogin();
		throw error;
	}
}

export async function loadPage<T>(path: string, incoming: Request): Promise<T> {
	try {
		return await apiFetch<T>(path, {
			headers: { Accept: 'application/json' },
			signal: incoming.signal,
		});
	} catch (error) {
		if (error instanceof ApiError && error.status === 401) {
			const url = new URL(incoming.url);
			throw redirectDocument(new URL(loginUrl(url), url.origin).href);
		}
		throw error;
	}
}
