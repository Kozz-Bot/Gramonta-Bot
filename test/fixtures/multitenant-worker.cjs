const { createRequire } = require('node:module');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const boot = performance.now();
const { KOZZ_TEST_APP_BUILD, KOZZ_TEST_ZAPO_BUILD, KOZZ_NAMESPACE } = process.env;
const adapterFile = path.join(KOZZ_TEST_ZAPO_BUILD, 'adapter.js');
const { ZapoAdapter } = require(adapterFile);
const { proto } = createRequire(adapterFile)('zapo-js');
const { createReminderStore } = require(
	path.join(KOZZ_TEST_APP_BUILD, 'Handlers/Lembrete/store')
);
const { memoryStore } = require(
	path.join(KOZZ_TEST_APP_BUILD, 'Services/AiMemory/store')
);
const { createAccountStore } = require(
	path.join(KOZZ_TEST_APP_BUILD, 'Services/TenantActivation/accounts')
);
const accounts = createAccountStore();

const zapo = new ZapoAdapter();
const reminders = createReminderStore();
const memory = memoryStore();
const startupMs = performance.now() - boot;
const chatId = '123@g.us';
const authorId = '11@lid';
const id = 'shared-message-id';
const boundary = 'kozz-zapo';
const scope = { namespace: KOZZ_NAMESPACE, boundary, chatId };

async function seed() {
	const now = Date.now();
	await zapo.session.messages.upsert({
		id,
		threadJid: chatId,
		senderJid: authorId,
		fromMe: false,
		timestampMs: now,
		messageBytes: proto.Message.encode({ conversation: KOZZ_NAMESPACE }).finish(),
	});
	await zapo.mediaCache.write(id, {
		transportType: 'b64',
		data: Buffer.from(KOZZ_NAMESPACE).toString('base64'),
		mimetype: 'image/png',
	});
	reminders.create({
		boundary,
		chatId,
		chatName: 'Grupo de teste',
		text: KOZZ_NAMESPACE,
		created: now,
		due: now + 600_000,
		owner: { id: authorId, aliases: [authorId] },
		recipients: [{ id: authorId, aliases: [authorId] }],
		private: false,
	});
	memory.create(
		scope,
		{ id: chatId, aliases: [chatId], name: 'Grupo de teste', type: 'group' },
		'pilot',
		KOZZ_NAMESPACE,
		{ messageId: id, authorId, excerpt: KOZZ_NAMESPACE, sentAt: now },
		{ id: authorId, aliases: [authorId], host: false }
	);
	const account = await accounts.create('customer@example.invalid', 'synthetic customer password');
	return accounts.session(account).token;
}

async function inspect(tokens) {
	const cached = await zapo.mediaCache.read(id);
	return {
		history: (await zapo.getMessage(id))?.body ?? null,
		media: cached ? Buffer.from(cached.media.data, 'base64').toString() : null,
		reminders: reminders.list(boundary, chatId).map(r => r.text),
		memories: memory.search(scope).memories.map(entry => entry.text),
		sessions: tokens.map(token => Boolean(accounts.getSession(token))),
		startupMs: Math.round(startupMs),
		rssMiB: Math.round(process.memoryUsage().rss / 2 ** 20),
		cpuMs: Math.round((process.cpuUsage().user + process.cpuUsage().system) / 1000),
	};
}

process.on('message', async ({ action, tokens }) => {
	try {
		const result = await (action === 'seed' ? seed() : inspect(tokens));
		process.send({ result });
	} catch (error) {
		process.send({ error: error.message });
	}
});
