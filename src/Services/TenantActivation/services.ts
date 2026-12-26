import type { Execution } from '../OwnerPanel/execution';
import { observe } from './pm2';
import { createTenantAiPortal } from '../TenantAI/web';
import { createAutomationPortal } from '../Automate/web';
import { createZapoManager } from './zapo-manager';
import { createPairingManager } from './pairing';
import { createInstanceManager } from './instance-manager';
import { createAccountStore } from './accounts';
import { createActivationStore } from './store';
import type { InstanceDetails } from './dashboard-contracts';

type Activation = NonNullable<
	ReturnType<ReturnType<typeof createActivationStore>['customerStatus']>
>;
export function createConnectServices(
	instanceDetails: (record: Activation, now: number) => InstanceDetails, execution?: Execution
) {
	let accountStore: ReturnType<typeof createAccountStore> | undefined;
	let activationStore: ReturnType<typeof createActivationStore> | undefined;
	let zapoManager: ReturnType<typeof createZapoManager> | undefined;
	let pairingManager: ReturnType<typeof createPairingManager> | undefined;
	let instanceManager: ReturnType<typeof createInstanceManager> | undefined;
	const accounts = () => (accountStore ??= createAccountStore());
	const activations = () => (activationStore ??= createActivationStore());
	const zapo = () => (zapoManager ??= createZapoManager(activations()));
	const pairing = () => (pairingManager ??= createPairingManager(activations()));
	const instances = () => (instanceManager ??= createInstanceManager(activations()));
	const connectionFor = async (accountId: string, id?: string) =>
		(await zapo().customer(accountId, id)) ??
		(await instances().customer(accountId, id)) ??
		pairing().customerState(accountId, id);
	const automation = createAutomationPortal({ activations, instances, zapo, execution });
	const listInstances = (accountId: string) => {
		const now = Date.now();
		return activations()
			.customerActivations({ id: accountId, role: 'customer' })
			.map(activation => instanceDetails(activation, now));
	};
	const assistant = createTenantAiPortal({
		automation,
		listInstances,
		activeSession: (token, accountId) =>
			accounts().getSession(token)?.id === accountId,
	});

	return {
		accounts,
		activations,
		connectionFor,
		automation,
		listInstances,
		assistant,
		retry: (accountId: string, id: string) => pairing().retry(accountId, id),
		async listProcesses(systemOnly: boolean) {
			const snapshot = observe();
			if (systemOnly) return zapo().list(snapshot);
			const lists = await Promise.all([
				zapo().list(snapshot),
				instances().list(snapshot),
			]);
			return lists.flat();
		},
		restart(id: string) {
			return ['kozz-zapo', 'machine-ai-zapo'].includes(id)
				? zapo().restart(id)
				: instances().restart(id);
		},
		async processPairingQueue() {
			activations().archiveEndedSubscriptions();
			const snapshot = observe();
			await Promise.all([
				pairing().provision(snapshot),
				instances().provision(snapshot),
			]);
		},
	};
}
