import { createMessageObject } from 'kozz-module-maker/dist/Message';
import {
	registerAutomatedModule,
	startAutomationWorker,
} from './Services/Automate/runtime';
import { tenantAiAllowed } from './Services/TenantActivation/entitlements';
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
const paidThrough = Number(process.env.KOZZ_TENANT_PAID_THROUGH);
if (!id || !Number.isSafeInteger(paidThrough) || paidThrough <= Date.now())
	process.exit(0);

Object.assign(process.env, workerCommandIntegrations());

setInterval(() => {
	if (Date.now() >= paidThrough) process.exit(0);
}, 1000).unref();

const starters = Object.values(tenantCatalogue);
if (tenantAiAllowed())
	starters.push(() => require('./Handlers/AI').startAIHandler(true));
for (const start of starters) {
	const module = start();
	if (!module) continue;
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
