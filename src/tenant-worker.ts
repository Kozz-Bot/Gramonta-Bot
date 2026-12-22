import { createMessageObject } from 'kozz-module-maker/dist/Message';
import {
	registerAutomatedModule,
	startAutomationWorker,
} from './Services/Automate/runtime';
import {
	startWorkerAccess,
	tenantAiAllowed,
} from './Services/TenantActivation/entitlements';
import {
	tenantBoundaryName,
	tenantCatalogue,
	tenantIntegrationRequirement,
} from './Services/TenantActivation/tenant-catalogue';
import { registerOwnerAiModule } from './Services/OwnerAI/modules';
import { useGroupCommands } from './Middlewares/GroupCommands';
import { useMute } from './Proxies/Mute/middleware/useMute';
import { useBans } from './Middlewares/Bans';
import { startPeriodicStatus } from './Services/PeriodicStatus';
import { workerCommandIntegrations } from './Services/TenantActivation/command-integrations';

process.umask(0o077);
const id = process.env.KOZZ_TENANT_ID;
const access = startWorkerAccess();
if (!id || !access.allowed(Date.now())) process.exit(0);

Object.assign(process.env, workerCommandIntegrations());

setInterval(() => {
	if (!access.allowed(Date.now())) process.exit(0);
}, 1000).unref();

const starters = Object.values(tenantCatalogue);
if (tenantAiAllowed())
	starters.push(() => require('./Handlers/AI').startAIHandler(true));
for (const start of starters) {
	const module = start();
	if (!module) continue;
	module.use(command => {
		if (!access.allowed(Date.now(), module.name === 'ai'))
			command.namedArgs = { ...command.namedArgs, abort: true };
		return command;
	});
	module.use(useBans);
	module.use(useGroupCommands);
	module.use(useMute);
	registerAutomatedModule(module);
	module.use(command => {
		if (command.namedArgs?.abort || command.method === 'help') return command;
		const message = tenantIntegrationRequirement(
			module.name,
			command.method,
			process.env
		);
		if (!message) return command;
		const requester = createMessageObject(
			module.socket,
			command.message,
			module.name
		);
		void Promise.resolve(requester.reply(message)).catch(() => {});
		command.namedArgs = { ...command.namedArgs, abort: true };
		return command;
	});
	registerOwnerAiModule(module);
}

startPeriodicStatus(tenantBoundaryName(id), true);
startAutomationWorker();
