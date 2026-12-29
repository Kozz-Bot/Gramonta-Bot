import { startEightBallHandler } from './Handlers/EightBall';
import { startPingHandler } from './Handlers/Ping';
import { useBans } from './Middlewares/Bans';
import { useGroupCommands } from './Middlewares/GroupCommands';
import { useMute } from './Proxies/Mute/middleware/useMute';

// The pilot supports command delivery and replies, but not aliases, resources
// or proxies. Only include commands whose execution needs none of those events.
const modules = [startPingHandler(), startEightBallHandler()];
const pending = new Set(modules.map(module => module.name));
const deadline = setTimeout(fail, 15_000);
let failed = false;

function fail() {
	if (failed) return;
	failed = true;
	clearTimeout(deadline);
	console.error('Gramonta: o gateway do Runtime não confirmou o registro de todos os comandos.');
	for (const module of modules) module.socket.disconnect();
	process.exitCode = 1;
}

for (const module of modules) {
	module.use(useBans);
	module.use(useGroupCommands);
	module.use(useMute);
	module.socket.on('connect_error', () => {
		// A listener that rejected authentication will not automatically retry.
		if (!module.socket.active) fail();
	});
	module.socket.on('introduction_ack', (ack: { success?: boolean }) => {
		if (ack?.success !== true) return fail();
		if (pending.delete(module.name) && !pending.size) {
			clearTimeout(deadline);
			console.info('Gramonta registrado no Runtime. Comandos disponíveis: !ping e !8ball.');
		}
	});
}