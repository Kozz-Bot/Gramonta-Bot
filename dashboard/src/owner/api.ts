import { openLogin } from '../api';

export type Target = { id: string; name: string };
export type Pending = { id: string; expiresAt: number; preview: string };
export type OwnerState = {
	modules: { name: string; methods: { method: string; args: Record<string, string> }[] }[];
	posts: { enabled: boolean; groups: Target[] };
	pending: Pending[];
	activity: { at: number; operation: string; status: string; targetHash?: string }[];
	usage: { calls: number; errors: number; tokens: number };
	selfChatId?: string;
	history: { role: 'user' | 'assistant'; content: string }[];
};
export type ToolReply = { text: string; pending: Pending[] };

async function json<T>(path: string, options?: RequestInit) {
	const response = await fetch('/wpp/api/' + path, { cache: 'no-store', ...options });
	const payload = await response.json().catch(() => null);
	if (response.status === 401) openLogin();
	if (!response.ok || payload === null)
		throw new Error(payload?.error || 'Não foi possível concluir a solicitação.');
	return payload as T;
}

export async function ownerRequest<T>(path: string, body?: object, method = 'POST') {
	if (body === undefined) return json<T>(path);
	const auth = await json<{ authenticated: boolean; csrf?: string }>('auth');
	if (!auth.authenticated || !auth.csrf) throw new Error('Acesso exclusivo da conta proprietária.');
	return json<T>(path, {
		method,
		headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': auth.csrf },
		body: JSON.stringify(body),
	});
}

export const errorText = (error: unknown) =>
	error instanceof Error ? error.message : 'Não foi possível concluir a solicitação.';
export const when = (value: number) => new Date(value).toLocaleString('pt-BR');
