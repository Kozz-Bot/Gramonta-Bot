import { createHmac, timingSafeEqual } from 'node:crypto';

export const stripeVersion = '2026-12-16.endive';
export const stripeId = (value: unknown, prefix: string): value is string =>
	typeof value === 'string' && value.startsWith(prefix) && /^[a-zA-Z0-9_]{6,128}$/.test(value);

export function stripeConfig(env = process.env) {
	if (env.KOZZ_STRIPE_ENABLED !== 'true') return null;
	const key = env.KOZZ_STRIPE_KEY?.trim();
	const secret = env.KOZZ_STRIPE_WEBHOOK_SECRET?.trim();
	const aiPrice = env.KOZZ_STRIPE_AI_PRICE?.trim();
	const basePrice = env.KOZZ_STRIPE_BASE_PRICE?.trim();
	const portal = env.KOZZ_STRIPE_PORTAL_CONFIG?.trim();
	const methods = env.KOZZ_STRIPE_METHOD_CONFIG?.trim();
	const origin = new URL(env.KOZZ_STRIPE_RETURN_ORIGIN ?? 'https://kozz-bot.com.br');
	const live = env.KOZZ_STRIPE_MODE === 'live';
	if ((!live && env.KOZZ_STRIPE_MODE !== 'test') ||
		!key?.match(live ? /^(sk|rk)_live_/ : /^(sk|rk)_test_/) || !secret?.startsWith('whsec_') ||
		!stripeId(aiPrice, 'price_') || (basePrice && (!stripeId(basePrice, 'price_') || basePrice === aiPrice)) ||
		!stripeId(portal, 'bpc_') || !stripeId(methods, 'pmc_') || origin.href !== `${origin.origin}/` ||
		(origin.protocol !== 'https:' && !(!live && origin.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(origin.hostname))))
		throw new Error('Configuração Stripe inválida.');
	return { key, secret, aiPrice, basePrice, portal, methods, origin: origin.origin, live };
}

export type StripeConfig = NonNullable<ReturnType<typeof stripeConfig>>;

export function stripeRequest(config: StripeConfig, transport = fetch) {
	return async <T>(path: string, form?: Record<string, string>, idempotencyKey?: string): Promise<T> => {
		const response = await transport(`https://api.stripe.com/v1${path}`, {
			method: form ? 'POST' : 'GET',
			headers: {
				Authorization: `Bearer ${config.key}`,
				'Stripe-Version': stripeVersion,
				...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
				...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
			},
			body: form && new URLSearchParams(form),
			redirect: 'error',
			signal: AbortSignal.timeout(8000),
		});
		if (!response.ok) throw new Error(`Stripe API: HTTP ${response.status}.`);
		return response.json() as Promise<T>;
	};
}

export function validStripeSignature(raw: Buffer, header: string, secret: string, now = Date.now()) {
	const parts = header.split(',').map(part => part.trim().split('=', 2));
	const timestamps = parts.filter(([key]) => key === 't');
	const stamp = timestamps[0]?.[1];
	if (timestamps.length !== 1 || !stamp || !/^\d{1,12}$/.test(stamp) ||
		Math.abs(now - Number(stamp) * 1000) > 300_000) return false;
	const digest = createHmac('sha256', secret).update(`${stamp}.`).update(raw).digest();
	return parts.some(([key, sig]) => key === 'v1' && /^[0-9a-f]{64}$/i.test(sig) &&
		timingSafeEqual(digest, Buffer.from(sig, 'hex')));
}

export function stripeUrl(value: string, host: 'checkout.stripe.com' | 'billing.stripe.com') {
	const url = new URL(value);
	if (url.origin !== `https://${host}` || url.username || url.password)
		throw new Error('Endereço de pagamento inesperado.');
	return url.href;
}