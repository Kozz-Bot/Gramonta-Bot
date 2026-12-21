import type { AutomationTarget, AutomationBridge } from './bridge';
import { AutomationError } from './error';
import type { AutomationGrant } from './store';

export type BridgeEntry = {
	connection: { target: AutomationTarget; bridge: AutomationBridge };
	usedAt: number;
	clients: number;
};

export function createConnectionRegistry(
	resolve: (
		grant: AutomationGrant
	) => AutomationTarget | null | Promise<AutomationTarget | null>,
	connect: (target: AutomationTarget) => AutomationBridge
) {
	const bridges = new Map<string, BridgeEntry>();
	const targets = new Map<
		string,
		{ until: number; value: Promise<AutomationTarget | null> }
	>();
	function targetFor(grant: AutomationGrant) {
		const id = grant.activationId;
		const now = Date.now();
		const cached = targets.get(id);
		if (cached && cached.until > now) return cached.value;
		const value = Promise.resolve(resolve(grant));
		targets.set(id, { until: now + 5000, value });
		return value;
	}
	return {
		targetFor,
		async connectionFor(grant: AutomationGrant) {
			const target = await targetFor(grant);
			if (!target?.address)
				throw new AutomationError(
					503,
					'Vincule o WhatsApp da instância para usar a integração.',
					'instance_unavailable'
				);
			const current = bridges.get(grant.activationId);
			if (
				current &&
				JSON.stringify(current.connection.target) === JSON.stringify(target)
			) {
				current.usedAt = Date.now();
				return current;
			}
			current?.connection.bridge.close();
			const entry = {
				connection: { target, bridge: connect(target) },
				usedAt: Date.now(),
				clients: 0,
			};
			bridges.set(grant.activationId, entry);
			return entry;
		},
		sweep() {
			const now = Date.now();
			for (const [id, entry] of bridges)
				if (!entry.clients && entry.usedAt + 120_000 < now) {
					entry.connection.bridge.close();
					bridges.delete(id);
				}
			for (const [id, entry] of targets) if (entry.until < now) targets.delete(id);
		},
		dispose() {
			for (const entry of bridges.values()) entry.connection.bridge.close();
		},
	};
}
