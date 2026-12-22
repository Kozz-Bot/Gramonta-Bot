import 'dotenv/config';
import { schedule } from './Services/OwnerPanel/server';
import { remote } from './Services/OwnerPanel/execution';
import { createTenantPortal } from './Services/TenantActivation/web';

process.umask(0o077);
if (process.env.KOZZ_SCHEDULER !== 'standalone')
	throw Error('Agendador independente desativado.');
const stop = schedule(createTenantPortal(remote));
let draining = false;
async function shutdown() {
	if (draining) return;
	draining = true;
	await stop();
	process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
