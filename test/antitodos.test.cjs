const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const maker = require('kozz-module-maker');
const { onCommand } = require('kozz-module-maker/dist/Socket/Events/Handle/Command');
const { createMessageObject } = require('kozz-module-maker/dist/Message');
const { registerOwnerAiModule } = require('../dist/Services/OwnerAI/modules');
const { executeChatTool } = require('../dist/Services/ChatCommands/execute');

test('antitodos: owner/group toggle, persistence, native mentions, stickers and AI confinement', async () => {
	const cwd = process.cwd();
	const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'antitodos-test-'));
	const socket = new EventEmitter();
	const replies = [],
		stickers = [];
	socket.connected = true;
	socket.on('reply_with_text', payload => replies.push(payload));
	socket.on('reply_with_sticker', payload => stickers.push(payload));
	socket.on('reply_with_media', () => assert.fail('expected a sticker, not media'));
	let runtime, options;
	const originalLoad = Module._load;
	Module._load = function (request, parent, main) {
		if (request === 'kozz-module-maker')
			return {
				...maker,
				createModule: config => {
					options = config;
					runtime = {
						name: config.name,
						socket,
						commandMethods: config.commands.methods,
						executeCommand: onCommand(
							socket,
							config.commands.methods,
							[],
							config.name,
							'',
							['*']
						),
						resources: { upsertResource: () => runtime },
					};
					return runtime;
				},
			};
		return originalLoad.call(this, request, parent, main);
	};
	try {
		registerOwnerAiModule(
			require('../dist/Handlers/AntiTodos').startAntiTodosHandler()
		);
	} finally {
		Module._load = originalLoad;
	}
	const message = {
		id: 'toggle',
		from: '333@lid',
		to: '111@g.us',
		chatId: '111@g.us',
		boundaryId: 'boundary-id',
		boundaryName: 'kozz-zapo',
		namespace: 'default',
		body: '!antitodos',
		fromHostAccount: true,
		taggedContacts: [],
		contact: { id: '333@lid', isHostAccount: true },
	};
	const run = (changes = {}) =>
		runtime.executeCommand({
			module: 'antitodos',
			method: 'default',
			query: '',
			immediateArg: '',
			namedArgs: {},
			message: { ...message, ...changes },
			boundaryId: message.boundaryId,
			boundaryName: message.boundaryName,
			namespace: 'default',
		});
	const reads = [];
	const receive = async (changes = {}, failRead = false) => {
		const requester = createMessageObject(
			socket,
			{
				...message,
				id: 'mention',
				body: 'Oi @todos!',
				fromHostAccount: false,
				...changes,
			},
			'antitodos'
		);
		requester.ask.boundary = async (...args) => {
			reads.push(args);
			if (failRead) throw new Error('offline');
			return { response: true };
		};
		await options.proxy.onMessage(requester);
	};
	try {
		process.chdir(temp);
		await run({ fromHostAccount: false });
		assert.match(replies.at(-1).body, /Apenas o dono/);
		await run({ chatId: 'private@lid', to: 'private@lid' });
		assert.match(replies.at(-1).body, /dentro do grupo/);
		await run();
		assert.match(replies.at(-1).body, /!save tagged/);
		fs.mkdirSync('media/saved', { recursive: true });
		fs.writeFileSync('media/saved/tagged.webp', 'sticker-fixture');
		await receive();
		assert.equal(reads.length, 0);
		await run();
		assert.match(replies.at(-1).body, /ativado/);
		assert.deepEqual(JSON.parse(fs.readFileSync('.runtime/antitodos/groups.json')), [
			'111@g.us',
		]);
		for (const changes of [
			{ chatId: '222@g.us', to: '222@g.us' },
			{ chatId: 'private@lid', to: 'private@lid' },
			{ fromHostAccount: true },
			{ body: 'resposta', quotedMessage: { body: '@todos' } },
			{ body: 'resposta', quotedMessage: { body: '@all', mentionsEveryone: true } },
			{ body: '@all' },
			{ body: '@todosabc' },
			{ body: '@todoss' },
		])
			await receive(changes);
		assert.equal(reads.length, 0);
		await receive({ body: '@all', mentionsEveryone: true });
		assert.deepEqual(reads.at(-1), [
			'boundary-id',
			'chat_read',
			{ chatId: '111@g.us', messageIds: ['mention'] },
		]);
		assert.equal(stickers.at(-1).chatId, '111@g.us');
		assert.equal(stickers.at(-1).quoteId, 'mention');
		assert.equal(stickers.at(-1).boundaryId, 'boundary-id');
		assert.equal(stickers.at(-1).media.mimeType, 'image/webp');
		assert.equal(
			Buffer.from(stickers.at(-1).media.data, 'base64').toString(),
			'sticker-fixture'
		);
		await receive({ body: '@TODOS, olá!' }, true);
		assert.equal(stickers.length, 2, 'read failure still permits sticker response');
		fs.unlinkSync('media/saved/tagged.webp');
		await receive();
		assert.equal(reads.length, 3, 'missing sticker does not prevent read');
		await run();
		assert.match(replies.at(-1).body, /desativado/);
		await receive();
		assert.equal(reads.length, 3);
		fs.writeFileSync('media/saved/tagged.webp', 'sticker-fixture');
		const args = {
			module: 'antitodos',
			method: 'default',
			immediateArg: '',
			namedArgs: '{}',
			recipientIds: [],
		};
		await assert.rejects(
			executeChatTool(
				{ message: { ...message, fromHostAccount: false } },
				'chat_execute_command',
				args
			)
		);
		await assert.rejects(
			executeChatTool({ message }, 'chat_execute_command', {
				...args,
				chatId: '222@g.us',
			})
		);
		const result = JSON.parse(
			(
				await executeChatTool(
					{
						message,
						ask: { boundary: async () => ({ response: { matches: [] } }) },
					},
					'chat_execute_command',
					args
				)
			).content
		);
		assert.equal(result.success, true);
		assert.equal(result.status, 'completed');
		// Reloading the store keeps only the source group's setting.
		delete require.cache[require.resolve('../dist/Handlers/AntiTodos/store')];
		const store = require('../dist/Handlers/AntiTodos/store');
		assert.equal(store.antiTodosEnabled('111@g.us'), true);
		assert.equal(store.antiTodosEnabled('222@g.us'), false);
		await receive({ chatId: '222@g.us', to: '222@g.us' });
		assert.equal(reads.length, 3);
		await receive();
		assert.equal(reads.length, 4);
	} finally {
		process.chdir(cwd);
		fs.rmSync(temp, { recursive: true, force: true });
	}
});
