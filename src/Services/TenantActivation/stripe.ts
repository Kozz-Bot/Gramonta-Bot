import { COMPLIMENTARY_ACCESS } from './subscription';
import express from 'express';
import { ActivationError, type Actor } from './lifecycle';
import type { createActivationStore } from './store';
import { stripeConfig, stripeId, stripeRequest, stripeUrl, validStripeSignature } from './stripe-api';

type Store = ReturnType<typeof createActivationStore>;
type StripeObject = { id: string; livemode: boolean };
type Checkout = StripeObject & {
	status: 'open' | 'complete' | 'expired'; mode: string; url: string | null;
	client_reference_id: string; customer: string | null; subscription: string | null;
};
type Subscription = StripeObject & {
	cancel_at?: number | null;
	cancel_at_period_end?: boolean;
	cancellation_details?: { reason?: string | null };
	customer: string; status: string; metadata: { kozz_attempt?: string } };
type Invoice = StripeObject & {
	status: string; billing_reason: string; collection_method: string; currency: string;
	amount_paid: number; customer: string;
	parent?: { subscription_details?: { subscription: string } };
	lines: { has_more: boolean; data: {
		currency: string; amount: number; quantity_decimal: string; quantity: number;
		period: { start: number; end: number };
		parent?: { subscription_item_details?: { subscription: string; proration: boolean } };
		pricing?: { price_details?: { price: string } };
	}[] };
};
type InvoicePayment = StripeObject & { status: string; currency: string; amount_paid: number; payment: { type: string } };
type Price = StripeObject & {
	active: boolean; currency: string; unit_amount: number; billing_scheme: string;
	recurring?: { interval: string; interval_count: number; usage_type: string };
};
type Portal = { url: string; livemode: boolean };
const attemptId = (value: unknown): value is string =>
	typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const terminal = (status: string) => ['canceled', 'incomplete_expired'].includes(status);
const fixedLifetime = 2 * 60 * 60;
// Keep this label stable across processes and retries of the same idempotent request.
const checkoutIntegration = 'kozz-connect-hosted-rvfhtkkf';
const conflict = () => new ActivationError('billing_conflict', 'O Stripe está confirmando a assinatura. Atualize a página em instantes.');

export function createStripeBilling(store: () => Store, env = process.env, transport = fetch) {
	const config = stripeConfig(env);
	const paused = env.KOZZ_STRIPE_CHECKOUT_PAUSED === 'true';
	const api = config && stripeRequest(config, transport);
	const webhook = express.Router();
	const offerFor = (ai: boolean) => {
		const priceId = ai ? config?.aiPrice : config?.basePrice;
		return config && priceId ? { priceId, amount: ai ? 4990 : 2000, live: config.live } : null;
	};
	const returnUrl = (id: string) => `${config!.origin}/wpp/conta/pagamentos/${encodeURIComponent(id)}/`;

	async function reconcileSubscription(subscription: Subscription, paid?: Invoice) {
		const id = subscription.metadata?.kozz_attempt;
		if (!attemptId(id) || !stripeId(subscription.id, 'sub_') || !stripeId(subscription.customer, 'cus_')) return;
		const stripe = store().stripe;
		const entry = stripe.attempt(id);
		if (!entry || Boolean(entry.live) !== subscription.livemode) return;
		const update = {
			live: subscription.livemode, subscriptionId: subscription.id, customerId: subscription.customer,
			cancelAt: subscription.cancel_at ? subscription.cancel_at * 1000 :
				subscription.cancel_at_period_end ? stripe.deadline(entry.activationId) : null,
		};
		async function record(invoice: Invoice) {
			if (invoice.status !== 'paid' || invoice.livemode !== subscription.livemode ||
				invoice.customer !== subscription.customer || invoice.parent?.subscription_details?.subscription !== subscription.id ||
				invoice.currency !== 'brl' || invoice.amount_paid < entry!.amount ||
				invoice.collection_method !== 'charge_automatically' ||
				!['subscription_create', 'subscription_cycle'].includes(invoice.billing_reason)) return;
			if (invoice.lines.has_more) throw new Error('A fatura Stripe tem itens além do esperado.');
			const lines = invoice.lines.data.filter(line => {
				const item = line.parent?.subscription_item_details;
				return item?.subscription === subscription.id && item.proration === false &&
					line.pricing?.price_details?.price === entry!.priceId && line.currency === 'brl' && line.amount === entry!.amount &&
					(line.quantity_decimal ? Number(line.quantity_decimal) === 1 : line.quantity === 1);
			});
			if (lines.length !== 1) throw new Error('A fatura Stripe não corresponde à oferta da instância.');
			const { start, end } = lines[0].period;
			if (!Number.isSafeInteger(start * 1000) || !Number.isSafeInteger(end * 1000) || end <= start)
				throw new Error('Período Stripe inválido.');
			// `invoice.paid` also fires for out-of-band payments. Require an actual Stripe payment.
			const payments = await api!<{ data: InvoicePayment[] }>(`/invoice_payments?invoice=${invoice.id}&status=paid&limit=100`);
			const total = payments.data.filter(payment => payment.status === 'paid' && payment.currency === 'brl' &&
				payment.livemode === subscription.livemode && ['payment_intent', 'charge'].includes(payment.payment.type))
				.reduce((sum, payment) => sum + payment.amount_paid, 0);
			if (total < entry!.amount) return;
			stripe.observe(id!, { ...update, invoice: { id: invoice.id, from: start * 1000, through: end * 1000 } });
		}
		if (paid) await record(paid);
		if (terminal(subscription.status)) {
			// Before releasing the reservation, recover the paid period even if the deletion arrived first.
			const invoices = await api!<{ data: Invoice[] }>(`/invoices?subscription=${subscription.id}&status=paid&limit=10`);
			for (const invoice of invoices.data) if (stripeId(invoice.id, 'in_')) await record(invoice);
			stripe.observe(id, { ...update, closed: 'subscription',
				canceled: subscription.status === 'canceled' &&
					!['payment_failed', 'payment_disputed'].includes(subscription.cancellation_details?.reason ?? ''),
			});
			store().archiveEndedSubscriptions();
		} else {
			stripe.observe(id, update);
		}
	}

	function observeSession(entry: NonNullable<ReturnType<Store['stripe']['attempt']>>, session: Checkout) {
		if (!stripeId(session.id, 'cs_') || session.mode !== 'subscription' ||
			session.client_reference_id !== entry.id || session.livemode !== Boolean(entry.live))
			throw new Error('Checkout Stripe não corresponde à instância.');
		store().stripe.observe(entry.id, {
			live: session.livemode, sessionId: session.id,
			customerId: stripeId(session.customer, 'cus_') ? session.customer : undefined,
			subscriptionId: stripeId(session.subscription, 'sub_') ? session.subscription : undefined,
			closed: session.status === 'expired' ? 'expired' : undefined,
		});
	}

	webhook.post('/', express.raw({ type: 'application/json', limit: '256kb', inflate: false }), async (req, res) => {
		if (!config || !api) return res.sendStatus(503);
		const raw = req.body;
		if (!Buffer.isBuffer(raw) || !validStripeSignature(raw, req.get('stripe-signature') ?? '', config.secret))
			return res.sendStatus(400);
		try {
			const event = JSON.parse(raw.toString('utf8'));
			if (event.livemode !== config.live || event.account) return res.sendStatus(400);
			const object = event.data?.object;
			if (['checkout.session.completed', 'checkout.session.expired'].includes(event.type) && attemptId(object?.client_reference_id)) {
				const entry = store().stripe.attempt(object.client_reference_id);
				if (entry) observeSession(entry, object);
			} else if (['invoice.paid', 'invoice.payment_failed'].includes(event.type) && stripeId(object?.id, 'in_')) {
				const invoice = await api<Invoice>(`/invoices/${object.id}`);
				const subscription = invoice.parent?.subscription_details?.subscription;
				if (stripeId(subscription, 'sub_'))
					await reconcileSubscription(await api<Subscription>(`/subscriptions/${subscription}`),
						event.type === 'invoice.paid' ? invoice : undefined);
			} else if (['customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type) &&
				attemptId(object?.metadata?.kozz_attempt) && stripeId(object?.id, 'sub_')) {
				await reconcileSubscription(await api<Subscription>(`/subscriptions/${object.id}`));
			}
			return res.sendStatus(204);
		} catch {
			// Don't log the Stripe payload, IDs, credentials, or transport errors with request headers.
			console.error('[connect/stripe] Não foi possível processar o evento.');
			return res.sendStatus(503);
		}
	});

	return {
		enabled: Boolean(config), webhook,
		async cancelRenewal(actor: Actor, id: string, revision: number) {
			const entry = store().cancellationTarget(actor, id, revision);
			if (!api || !config || Boolean(entry.live) !== config.live || !stripeId(entry.subscriptionId, 'sub_'))
				throw conflict();
			const path = '/subscriptions/' + entry.subscriptionId;
			const verify = (sub: Subscription) => {
				if (sub.id !== entry.subscriptionId || sub.livemode !== config.live ||
					sub.customer !== entry.customerId || sub.metadata?.kozz_attempt !== entry.id)
					throw conflict();
			};
			let sub = await api<Subscription>(path);
			verify(sub);
			if (!sub.cancel_at_period_end && !sub.cancel_at && !terminal(sub.status)) {
				// The subscription target comes exclusively from this account's stored attempt.
				if (store().cancellationTarget(actor, id, revision).id !== entry.id) throw conflict();
				sub = await api<Subscription>(path, { cancel_at_period_end: 'true' });
				verify(sub);
			}
			if (!sub.cancel_at_period_end && !sub.cancel_at && sub.status !== 'canceled') throw conflict();
			await reconcileSubscription(sub);
			return { endsAt: sub.cancel_at ? sub.cancel_at * 1000 : store().stripe.deadline(id) };
		},
		action(id: string, ai: boolean, paidThrough: number | null) {
			if (!config || paidThrough === COMPLIMENTARY_ACCESS) return null;
			const stripe = store().stripe;
			if (stripe.isManaged(id)) return null;
			const entry = stripe.current(id);
			if (entry && Boolean(entry.live) !== config.live) return null;
			if (entry?.customerId && entry.subscriptionId && (entry.closedAt === null || (paidThrough ?? 0) > Date.now())) return 'portal';
			return !entry?.canceled && !paused && offerFor(ai) && (paidThrough ?? 0) <= Date.now() ? 'checkout' : null;
		},
		async start(actor: Actor, id: string, email: string, action: 'checkout' | 'portal') {
			const activation = store().customerStatus(actor, id);
			if (!activation) throw new ActivationError('not_found', 'Instância não encontrada.');
			const stripe = store().stripe;
			if (!config || !api || activation.paidThrough === COMPLIMENTARY_ACCESS || stripe.isManaged(id))
				throw new ActivationError('billing_conflict', 'A cobrança por Stripe está indisponível para esta instância.');
			if (action === 'portal') {
				const entry = stripe.current(id);
				if (!entry?.customerId || !entry.subscriptionId || Boolean(entry.live) !== config.live) throw conflict();
				const portal = await api<Portal>('/billing_portal/sessions', {
					customer: entry.customerId, configuration: config.portal, return_url: returnUrl(id), locale: 'pt-BR',
				});
				if (portal.livemode !== config.live) throw new Error('Portal em ambiente inesperado.');
				return stripeUrl(portal.url, 'billing.stripe.com');
			}
			const offer = offerFor(activation.aiEnabled);
			if (!offer || paused) throw new ActivationError('billing_conflict', 'Este plano ainda não está disponível para assinatura.');
			for (let i = 0; i < 2; i++) {
				const price = await api<Price>(`/prices/${offer.priceId}`);
				if (!price.active || price.livemode !== config.live || price.currency !== 'brl' || price.unit_amount !== offer.amount ||
					price.billing_scheme !== 'per_unit' || price.recurring?.interval !== 'month' ||
					price.recurring.interval_count !== 1 || price.recurring.usage_type !== 'licensed')
					throw new Error('Price Stripe incompatível com a oferta.');
				const entry = stripe.reserve(actor.id, id, offer);
				if (entry.subscriptionId) throw conflict();
				const created = Math.floor(entry.createdAt / 1000);
				const expires = created + fixedLifetime;
				const remaining = expires - Math.floor(Date.now() / 1000);
				let recovered: Checkout | undefined;
				if (!entry.sessionId && remaining < 31 * 60) {
					// The create response may have been lost. Never make a new chargeable session
					// until the first one is known to have failed or expired in Stripe.
					const query = new URLSearchParams({ 'created[gte]': String(created - 120), 'created[lte]': String(expires), limit: '100' });
					while (!recovered) {
						const list = await api<{ data: Checkout[]; has_more: boolean }>(`/checkout/sessions?${query}`);
						recovered = list.data.find(item => item.client_reference_id === entry.id);
						if (!list.has_more) break;
						const last = list.data.at(-1)?.id;
						if (!stripeId(last, 'cs_') || last === query.get('starting_after')) throw conflict();
						query.set('starting_after', last);
					}
					if (!recovered) {
						if (remaining > -120) throw conflict();
						stripe.observe(entry.id, { live: config.live, closed: 'expired' });
						continue;
					}
				}
				const session = recovered ?? (entry.sessionId
					? await api<Checkout>(`/checkout/sessions/${entry.sessionId}`)
					: await api<Checkout>('/checkout/sessions', {
						mode: 'subscription', locale: 'pt-BR', customer_email: email,
						integration_identifier: checkoutIntegration, 'excluded_payment_method_types[0]': 'pix',
						client_reference_id: entry.id, 'subscription_data[metadata][kozz_attempt]': entry.id,
						'line_items[0][price]': entry.priceId, 'line_items[0][quantity]': '1',
						'adaptive_pricing[enabled]': 'false', payment_method_configuration: config.methods,
						expires_at: String(expires), success_url: `${returnUrl(id)}?stripe=retorno`, cancel_url: `${returnUrl(id)}?stripe=cancelado`,
					}, `kozz-connect-checkout-${entry.id}`));
				observeSession(entry, session);
				if (session.status === 'expired') continue;
				if (session.status !== 'open' || !session.url) throw conflict();
				return stripeUrl(session.url, 'checkout.stripe.com');
			}
			throw conflict();
		},
	};
}