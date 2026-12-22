import { rights } from '../TenantActivation/subscription';
import { AutomationError } from './error';
import type { AutomationGrant } from './store';

export const notFound = () =>
	new AutomationError(404, 'Instância não encontrada.', 'not_found');
export const paymentRequired = () =>
	new AutomationError(
		403,
		'A instância precisa de uma assinatura em vigência.',
		'instance_inactive'
	);

export function createAccessPolicy<T extends { paidThrough?: number | null }>(
	authenticate: (header?: string) => AutomationGrant | undefined,
	activation: (grant: AutomationGrant) => T | null | undefined,
	clock = Date.now
) {
	const isActive = (record: T | null | undefined) =>
		rights(record, clock()).automate;
	const active = (grant: AutomationGrant) => isActive(activation(grant));
	const rates = new Map<
		string,
		{ until: number; requests: number; running: number }
	>();
	return {
		active,
		identify(header?: string) {
			const grant = authenticate(header);
			if (!grant)
				throw new AutomationError(
					401,
					'Chave de API inválida ou revogada.',
					'invalid_key'
				);
			if (!active(grant)) throw paymentRequired();
			return grant;
		},
		requireActive(grant: AutomationGrant) {
			const record = activation(grant);
			if (!record) throw notFound();
			if (!isActive(record)) throw paymentRequired();
			return record;
		},
		startRequest({ activationId: id }: AutomationGrant) {
			const now = Date.now();
			let rate = rates.get(id);
			if (!rate || rate.until <= now) {
				rate = { until: now + 60_000, requests: 0, running: rate?.running ?? 0 };
				rates.set(id, rate);
			}
			if (rate.requests >= 120 || rate.running >= 4)
				throw new AutomationError(
					429,
					'Limite de requisições da instância atingido.',
					'rate_limit'
				);
			rate.requests++;
			rate.running++;
			return () => {
				const existing = rates.get(id);
				if (existing) existing.running--;
			};
		},
		sweep() {
			const now = Date.now();
			for (const [id, entry] of rates)
				if (!entry.running && entry.until < now) rates.delete(id);
		},
	};
}
