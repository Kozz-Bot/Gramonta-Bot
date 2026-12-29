import * as handlers from './Handlers';
import * as proxies from './Proxies';
import { useBans } from './Middlewares/Bans';
import { useGroupCommands } from './Middlewares/GroupCommands';
import { useMute } from './Proxies/Mute/middleware/useMute';
import { registerAutomatedModule } from './Services/Automate/runtime';
import { registerOwnerAiModule } from './Services/OwnerAI/modules';
import { tenantAiAllowed } from './Services/TenantActivation/entitlements';
import { startReactionPayloadListener } from './Services/ReactionPayloadListener';
import { startGroupMembershipService } from './Services/GroupMembership';
import { startPeriodicStatus } from './Services/PeriodicStatus';
import { startBaguncinhaNews } from './Services/BaguncinhaNews';

const { startAIHandler, ...commandStarters } = handlers;
const modules = [
	...Object.values({ ...commandStarters, ...proxies }).map(start => start()),
	...(tenantAiAllowed() ? [startAIHandler(true)] : []),
	startReactionPayloadListener(),
	startGroupMembershipService(),
	// Scheduling on the new host must be explicitly enabled after state migration.
	...(process.env.GRAMONTA_PERIODIC_STATUS === 'true' ? [startPeriodicStatus('kozz-zapo', true)] : []),
	...(process.env.GRAMONTA_BAGUNCINHA_NEWS === 'true' && tenantAiAllowed() ? [startBaguncinhaNews()] : []),
].filter(module => module !== undefined);
const pending = new Set(modules.map(module => module.name));
let deadline: ReturnType<typeof setTimeout> | undefined = setTimeout(() => fail(), 20_000);
let failed = false;

function fail(name?: string) {
	if (failed) return;
	failed = true;
	clearTimeout(deadline);
	console.error('Gramonta: o gateway do Runtime não confirmou o registro de todos os comandos.', name || [...pending].join(', '));
	for (const module of modules) module.socket.disconnect();
	process.exit(1);
}

if (pending.size !== modules.length) fail('nomes duplicados');
for (const module of modules) {
	module.use(useBans);
	module.use(useGroupCommands);
	module.use(useMute);
	registerAutomatedModule(module);
	registerOwnerAiModule(module);
	module.socket.on('disconnect', (reason: string) => {
		if (failed) return;
		if (reason === 'io server disconnect') return fail(module.name);
		pending.add(module.name);
		deadline ??= setTimeout(() => fail(), 20_000);
	});
	module.socket.on('connect_error', () => {
		// A listener that rejected authentication will not automatically retry.
		if (!module.socket.active) fail(module.name);
	});
	module.socket.on('introduction_ack', (ack: { success?: boolean; protocol?: string }) => {
		if (ack?.success !== true || ack.protocol !== 'runtime-full-v1') return fail(module.name);
		if (pending.delete(module.name) && !pending.size) {
			clearTimeout(deadline);
			deadline = undefined;
			console.info(`Gramonta registrado no Runtime: ${modules.length} módulos confirmados.`);
		}
	});
}