module.exports = target => ({
	async ready() {},
	close() {},
	listen() {
		return () => {};
	},
	async ask(_, name) {
		if (name === 'all_boundaries') return [{ boundary: { name: target.boundary } }];
		if (name === 'chat_status')
			return { connected: true, registered: true, ready: true };
		throw Error(name);
	},
});
