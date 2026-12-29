import { startOwnerPanel } from './Services/OwnerPanel/server';
import { registerAutomatedModule } from './Services/Automate/runtime';
import { registerOwnerAiModule } from './Services/OwnerAI/modules';

import * as handleStarters from './Handlers/';
import * as proxyStarters from './Proxies';
import { useGroupCommands } from './Middlewares/GroupCommands';
import { useBans } from './Middlewares/Bans';
import { useMute } from './Proxies/Mute/middleware/useMute';
import { startReactionPayloadListener } from './Services/ReactionPayloadListener';
import { startPeriodicStatus } from './Services/PeriodicStatus';
import { startBaguncinhaNews } from './Services/BaguncinhaNews';
import { startGroupMembershipService } from './Services/GroupMembership';

let delay = 0;
const delayIncrement = 1000;

// Stagger connections rather than starting all modules at once.
Object.values({ ...handleStarters, ...proxyStarters }).forEach(starter => {
	setTimeout(() => {
		const module = starter();

		if (module) {
			module.use(useBans);
			module.use(useGroupCommands);
			module.use(useMute);
			registerAutomatedModule(module);
			registerOwnerAiModule(module);
		}
	}, delay);
	delay += delayIncrement;
});
startReactionPayloadListener();
startPeriodicStatus();
startBaguncinhaNews();
startGroupMembershipService();

startOwnerPanel();