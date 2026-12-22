// Real entrypoint and registries. Replace external starters with one test module.
const path = require('node:path');
const dist = path.resolve(__dirname, '../../dist');
function replace(name, exports) {
	const id = require.resolve(path.join(dist, name));
	require.cache[id] = {
		id,
		exports: Object.defineProperty(exports, '__esModule', { value: true }),
		loaded: true,
	};
}
replace('Handlers', {
	ping: () => ({
		name: 'ping',
		commandMethods: { fallback: {} },
		socket: { connected: true },
		use() {},
		async executeCommand(command) {
			const { reportCommandOutcome } = require(
				path.join(dist, 'Services/OwnerAI/contracts')
			);
			reportCommandOutcome(command, {
				success: false,
				error: 'synthetic rejection',
			});
			process.send({
				from: command.message.from,
				chat: command.message.chatId,
				namespace: command.namespace,
			});
			return { executed: true };
		},
	}),
});
replace('Proxies', {});
for (const name of [
	'ReactionPayloadListener',
	'PeriodicStatus',
	'BaguncinhaNews',
	'GroupMembership',
])
	replace('Services/' + name, {
		['start' + name + (name === 'GroupMembership' ? 'Service' : '')]: () => {},
	});
require(
	path.join(dist, 'Services/Automate/bridge')
).createAutomationBridge = require('./transport.cjs');
const panel = require(path.join(dist, 'Services/OwnerPanel/server'));
const start = panel.startOwnerPanel;
panel.startOwnerPanel = () => {
	const server = start();
	server.once('listening', () =>
		setTimeout(() => process.send({ port: server.address().port }), 100)
	);
	return server;
};
require(path.join(dist, 'index'));
