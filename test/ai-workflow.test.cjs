const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const maker = require('kozz-module-maker');
const { onCommand } = require('kozz-module-maker/dist/Socket/Events/Handle/Command');
const {
	createAskResource,
} = require('kozz-module-maker/dist/Message/RoutineCreation/AskResource');
const { registerOwnerAiModule } = require('../dist/Services/OwnerAI/modules');
const { createReminderStore } = require('../dist/Handlers/Lembrete/store');
const { closeMemoryStores } = require('../dist/Services/AiMemory/store');
const Fuel = require('../dist/API/FuelIXApi').default;
const { executeChatTool } = require('../dist/Services/ChatCommands/execute');
const { generatedImage } = require('../dist/Services/AiExecution');
const call = (id, name, args) => ({
	id,
	function: { name, arguments: JSON.stringify(args) },
});
const fixture = t => {
	const cwd = process.cwd(),
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-workflow-'));
	process.chdir(dir);
	const store = createReminderStore(path.join(dir, 'reminders')),
		socket = new EventEmitter(),
		incoming = socket.emit.bind(socket),
		outgoing = new Set();
	socket.connected = true;
	socket.onAnyOutgoing = fn => outgoing.add(fn);
	socket.offAnyOutgoing = fn => outgoing.delete(fn);
	socket.emit = (name, payload) => {
		outgoing.forEach(fn => fn(name, payload));
		return incoming(name, payload);
	};
	const state = { nativeSubmitted: true, events: [], texts: [], media: [] };
	const resource = (name, data = {}) =>
		state.resources?.(name, data) ??
		(name === 'group_members'
			? {
					matches: [
						{ id: '11@lid', name: 'Ana', aliases: ['11@lid', '111@s.whatsapp.net'] },
					],
				}
			: name === 'group_chat_info'
				? { participants: [{ id: '11@lid' }] }
				: name === 'lid_from_jid'
					? { lid: '11@lid' }
					: name === 'jid_from_lid'
						? { jid: '111@s.whatsapp.net' }
						: name === 'group_event'
							? (state.events.push(data), { submitted: state.nativeSubmitted })
							: []);
	socket.on('ask_resource', payload =>
		queueMicrotask(() =>
			incoming(`reply_resource/${payload.request.id}`, {
				...payload,
				response: resource(payload.request.resource, payload.request.data),
			})
		)
	);
	socket.on('reply_with_text', p => state.texts.push(p.body));
	const original = Module._load,
		interval = global.setInterval,
		restored = [];
	const files = ['Role', 'Lembrete', 'AI'].map(name =>
		require.resolve('../dist/Handlers/' + name)
	);
	for (const file of files) {
		restored.push([file, require.cache[file]]);
		delete require.cache[file];
	}
	global.setInterval = () => ({ unref() {} });
	const mockLoad = function (request, parent, main) {
		if (request === 'kozz-module-maker')
			return {
				...maker,
				createModule: options => {
					const runtime = {
						name: options.name,
						socket,
						commandMethods: options.commands.methods,
						executeCommand: onCommand(
							socket,
							options.commands.methods,
							[],
							options.name,
							'',
							['kozz-zapo']
						),
						ask: createAskResource(socket, {
							requester: { id: options.name, type: 'Handler', namespace: 'default' },
						}),
						resources: { upsertResource: () => runtime },
					};
					return runtime;
				},
			};
		if (request === './store' && parent.filename.endsWith('/Lembrete/index.js'))
			return {
				...require('../dist/Handlers/Lembrete/store'),
				createReminderStore: () => store,
			};
		return original.call(this, request, parent, main);
	};
	Module._load = mockLoad;
	let ai;
	try {
		registerOwnerAiModule(require(files[0]).startRoleHandler());
		registerOwnerAiModule(require(files[1]).startLembreteHandler());
		ai = require(files[2]).startAIHandler();
		registerOwnerAiModule(ai);
	} finally {
		Module._load = original;
		global.setInterval = interval;
		for (const [file, cached] of restored) {
			if (cached) require.cache[file] = cached;
			else delete require.cache[file];
		}
	}
	const reply = text => state.texts.push(text);
	reply.withButtons = () => assert.fail('No extra WhatsApp confirmations');
	reply.withMedia = (media, caption) => state.media.push({ media, caption });
	reply.withMedia.fromB64 = (data, type) => state.media.push({ data, type });
	reply.withMedia.fromUrl = (data, type) => state.media.push({ data, type });
	const r = {
		message: {
			id: 'request',
			chatId: '123@g.us',
			to: '123@g.us',
			from: '111@s.whatsapp.net',
			contact: { id: '111@s.whatsapp.net', publicName: 'Ana' },
			boundaryId: 'b',
			boundaryName: 'kozz-zapo',
			namespace: 'default',
			fromHostAccount: false,
			taggedContacts: [],
			body: '!ai gere uma arte, crie um evento e me lembre depois',
			timestamp: Date.now(),
		},
		rawCommand: { query: 'gere uma arte, crie um evento e me lembre depois' },
		reply,
		react() {},
		ask: {
			boundary: async (_b, name, data) => ({ response: resource(name, data) }),
		},
	};
	const day = new Date(Date.now() + 3 * 86400000),
		dateTime = `${String(day.getUTCDate()).padStart(2, '0')}/${String(day.getUTCMonth() + 1).padStart(2, '0')}/${day.getUTCFullYear()} 19:00`;
	const event = { title: 'Futebol', dateTime, location: 'Quadra' },
		reminder = { duration: '2h', text: 'Conferir o futebol', recipientIds: [] };
	const provider = Fuel.createToolResponseCompletion,
		image = Fuel.generateImage,
		audio = Fuel.generateSpeech;
	t.after(() => {
		Fuel.createToolResponseCompletion = provider;
		Fuel.generateImage = image;
		Fuel.generateSpeech = audio;
		closeMemoryStores();
		process.chdir(cwd);
		fs.rmSync(dir, { recursive: true, force: true });
	});
	return {
		state,
		r,
		store,
		event,
		reminder,
		loadHandler: (modulePath, starter) => {
			Module._load = mockLoad;
			try {
				registerOwnerAiModule(require(modulePath)[starter]());
			} finally {
				Module._load = original;
			}
		},
		run: () => ai.commandMethods.fallback.func(r),
		runFresh: () => ai.commandMethods.fallback.func({ ...r }),
	};
};
test('the authenticated Runtime can use local chat tools without exposing legacy Tia tools', async t => {
	const f = fixture(t);
	const previous = Object.fromEntries(['KOZZ_TOKEN', 'KOZZ_TENANT_AI_ENABLED', 'KOZZ_TENANT_PAID_THROUGH'].map(key => [key, process.env[key]]));
	process.env.KOZZ_TOKEN = require('node:crypto').randomUUID();
	process.env.KOZZ_TENANT_AI_ENABLED = 'true';
	process.env.KOZZ_TENANT_PAID_THROUGH = String(Date.now() + 60_000);
	t.after(() => {
		for (const [key, value] of Object.entries(previous)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	let rounds = 0;
	Fuel.createToolResponseCompletion = async options => {
		assert.ok(!options.tools.some(tool => tool.function?.name === 'get_tia_message'));
		if (++rounds === 1) return { responseId: 'runtime', tool_calls: [call('reminder', 'chat_create_reminder', f.reminder)] };
		const result = JSON.parse(options.messages.find(message => message.role === 'tool').content);
		assert.equal(result.status, 'scheduled');
		return { content: 'Lembrete agendado.', tool_calls: [] };
	};
	await f.run();
	assert.equal(rounds, 2);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
});

test('one request generates image+audio, feeds generated artwork to a real event and schedules a real reminder; retries/aliases do not duplicate', async t => {
	const f = fixture(t);
	const bytes = await require('sharp')({
		create: { width: 8, height: 8, channels: 3, background: 'red' },
	})
		.png()
		.toBuffer();
	let generated = 0,
		spoken = 0,
		round = 0;
	Fuel.generateImage = async () => {
		generated++;
		return { b64_json: bytes.toString('base64') };
	};
	Fuel.generateSpeech = async () => {
		spoken++;
		return 'YXVkaW8=';
	};
	Fuel.createToolResponseCompletion = async options => {
		round++;
		if (round === 1)
			return {
				responseId: 'r1',
				tool_calls: [
					call('image', 'generate_image', { prompt: 'Arte de futebol' }),
					call('audio', 'generate_speech', { input: 'Vai ter futebol' }),
				],
			};
		const results = options.messages
			.filter(m => m.role === 'tool')
			.map(m => JSON.parse(m.content));
		if (round === 2) {
			assert.equal(results.length, 2);
			assert.ok(results.every(r => r.success));
			return {
				responseId: 'r2',
				tool_calls: [
					call('event', 'chat_create_event', {
						...f.event,
						imageRef: results[0].imageRef,
					}),
					call('reminder', 'chat_create_reminder', f.reminder),
				],
			};
		}
		if (round === 3) {
			assert.deepEqual(
				results.map(r => r.status),
				['submitted', 'scheduled']
			);
			assert.match(results[0].outcome.eventId, /^[a-f0-9]+$/);
			assert.match(results[1].outcome.reminderId, /^[a-f0-9]+$/);
			return {
				responseId: 'r3',
				tool_calls: [
					call('event-retry', 'chat_execute_command', {
						module: 'evento',
						method: 'criar',
						immediateArg: Object.values(f.event).join(' | '),
						namedArgs: '{}',
						recipientIds: [],
					}),
					call('reminder-retry', 'chat_execute_command', {
						module: 'lembrete',
						method: 'criar',
						immediateArg: '2h Conferir o futebol',
						namedArgs: '{}',
						recipientIds: [],
					}),
					call('image-retry', 'generate_image', { prompt: 'Arte de futebol' }),
				],
			};
		}
		assert.ok(results.every(r => r.reused === true));
		return {
			content: 'Arte e áudio enviados, evento publicado e lembrete agendado.',
			tool_calls: [],
		};
	};
	await f.run();
	assert.equal(round, 4);
	assert.equal(generated, 1);
	assert.equal(spoken, 1);
	assert.equal(f.state.events.length, 1);
	assert.equal(f.state.events[0].chatId, '123@g.us');
	assert.equal(f.state.events[0].artwork.data, bytes.toString('base64'));
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
	assert.equal(f.state.media.length, 2);
	assert.match(f.state.texts.at(-1), /lembrete agendado/);
	await assert.rejects(
		executeChatTool({ ...f.r }, 'chat_create_event', {
			...f.event,
			imageRef: 'generated-image-1',
		}),
		/neste mesmo pedido/
	);
	assert.throws(() => generatedImage({}, 'generated-image-1'));
});
test('uncertain event does not repeat; independent reminder continues and provider outage produces an accurate partial summary', async t => {
	const f = fixture(t);
	f.state.nativeSubmitted = false;
	let round = 0;
	Fuel.createToolResponseCompletion = async options => {
		if (!round++)
			return {
				responseId: 'partial',
				tool_calls: [
					call('event', 'chat_create_event', f.event),
					call('reminder', 'chat_create_reminder', f.reminder),
				],
			};
		const results = options.messages
			.filter(m => m.role === 'tool')
			.map(m => JSON.parse(m.content));
		if (round === 2) {
			assert.equal(results[0].status, 'uncertain');
			assert.equal(results[1].status, 'scheduled');
			return {
				responseId: 'retry',
				tool_calls: [call('again', 'chat_create_event', f.event)],
			};
		}
		assert.equal(results[0].reused, true);
		throw Error('Provider unavailable');
	};
	await f.run();
	assert.equal(f.state.events.length, 1);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
	assert.match(f.state.texts.at(-1), /resultado incerto/);
	assert.match(f.state.texts.at(-1), /agendado/);
});
test('round limit reports completed work rather than claiming nothing happened, and preserves context if provider omits response IDs', async t => {
	const f = fixture(t);
	let calls = 0;
	Fuel.createToolResponseCompletion = async options => {
		calls++;
		if (calls > 1) {
			assert.equal(options.previousResponseId, undefined);
			assert.ok(options.messages.some(m => m.role === 'system'));
			assert.ok(options.messages.some(m => m.type === 'function_call'));
		}
		return {
			tool_calls: [call('call-' + calls, 'chat_create_reminder', f.reminder)],
		};
	};
	await f.run();
	assert.equal(calls, 10);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
	assert.match(f.state.texts.at(-1), /limite de etapas/);
	assert.match(f.state.texts.at(-1), /agendado/);
});

test('validation failure does not skip the remaining batch and submitted reminders are not repeated after it', async t => {
	const f = fixture(t);
	let round = 0;
	Fuel.createToolResponseCompletion = async options => {
		if (!round++)
			return {
				responseId: 'validation',
				tool_calls: [
					call('bad-event', 'chat_create_event', {
						...f.event,
						dateTime: 'data inválida',
					}),
					call('ok-reminder', 'chat_create_reminder', f.reminder),
				],
			};
		const outputs = options.messages.filter(m => m.role === 'tool');
		assert.equal(outputs.length, 2);
		assert.match(outputs[0].content, /data|formato|DD\/MM/i);
		assert.equal(JSON.parse(outputs[1].content).status, 'scheduled');
		return {
			content: 'O lembrete foi agendado. Preciso de uma data válida para o evento.',
			tool_calls: [],
		};
	};
	await f.run();
	assert.equal(f.state.events.length, 0);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
	assert.match(f.state.texts.at(-1), /data válida/);
});

test('read commands stay fresh between writes while identical mutations are coalesced concurrently', async t => {
	const f = fixture(t),
		listing = {
			module: 'lembrete',
			method: 'lista',
			immediateArg: '',
			namedArgs: '{}',
			recipientIds: [],
		};
	await executeChatTool(f.r, 'chat_execute_command', listing);
	const first = f.state.texts.at(-1);
	const [a, b] = await Promise.all([
		executeChatTool(f.r, 'chat_create_reminder', f.reminder),
		executeChatTool(f.r, 'chat_create_reminder', f.reminder),
	]);
	assert.equal(
		JSON.parse(a.content).outcome.reminderId,
		JSON.parse(b.content).outcome.reminderId
	);
	assert.ok(
		[JSON.parse(a.content).reused, JSON.parse(b.content).reused].includes(true)
	);
	await executeChatTool(f.r, 'chat_execute_command', listing);
	assert.notEqual(f.state.texts.at(-1), first);
	assert.match(f.state.texts.at(-1), /Conferir o futebol/);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
});

test('tia message continues to the following action instead of ending the workflow', async t => {
	const f = fixture(t),
		tia = require('../dist/Handlers/AI/talk/tiaHandler'),
		original = tia.getTiaMessage;
	let requests = 0,
		round = 0;
	tia.getTiaMessage = async () => {
		requests++;
		return { title: 'Bom dia', text: 'Tenha um bom dia!', url: '' };
	};
	t.after(() => {
		tia.getTiaMessage = original;
	});
	Fuel.createToolResponseCompletion = async options => {
		if (!round++)
			return {
				responseId: 'tia',
				tool_calls: [
					call('tia', 'get_tia_message', { query: 'bom dia' }),
					call('reminder', 'chat_create_reminder', f.reminder),
				],
			};
		const results = options.messages
			.filter(m => m.role === 'tool')
			.map(m => JSON.parse(m.content));
		assert.deepEqual(
			results.map(r => r.status),
			['submitted', 'scheduled']
		);
		return { content: 'Mensagem enviada e lembrete agendado.', tool_calls: [] };
	};
	await f.run();
	assert.equal(requests, 1);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
	assert.match(f.state.texts.at(-1), /Mensagem enviada e lembrete/);
});

test('AI discovers old media from text context, requests only relevant IDs and receives actual multimodal evidence for the next round', async t => {
	const f = fixture(t),
		interpret = require('../dist/Services/MediaUnderstanding/interpret'),
		original = interpret.interpretMedia;
	t.after(() => (interpret.interpretMedia = original));
	let interpreted = 0,
		reads = 0,
		round = 0;
	interpret.interpretMedia = async () => {
		interpreted++;
		return {
			summary: { transcript: 'O encontro será às sete.' },
			parts: [{ type: 'image_url', image_url: 'https://example.invalid/frame.jpg' }],
		};
	};
	const pic = {
		id: 'old-photo',
		chatId: '123@g.us',
		from: '11@lid',
		contact: { publicName: 'Ana' },
		body: 'O cartaz',
		hasMedia: true,
		messageType: 'IMAGE',
		replyTo: { id: 'question', body: 'Qual horário?' },
	};
	f.state.resources = (name, data) => {
		if (name === 'chat_media_message') {
			reads++;
			assert.deepEqual(data, { chatId: '123@g.us', messageId: 'old-photo' });
			return { ...pic, media: { data: 'mock', mimeType: 'image/png' } };
		}
		if (name === 'recent_chat_messages') return round ? [pic] : [];
	};
	Fuel.createToolResponseCompletion = async options => {
		round++;
		assert.ok(
			options.tools.some(
				t => t.type === 'function' && t.function.name === 'get_chat_media'
			)
		);
		if (round === 1) {
			assert.equal(reads, 0);
			return {
				responseId: 'first',
				tool_calls: [call('context', 'get_chat_context', { limit: 50 })],
			};
		}
		if (round === 2) {
			assert.match(
				options.messages.find(m => m.role === 'tool').content,
				/old-photo/
			);
			assert.equal(reads, 0);
			return {
				responseId: 'second',
				tool_calls: [call('media', 'get_chat_media', { messageIds: ['old-photo'] })],
			};
		}
		assert.equal(options.previousResponseId, 'second');
		assert.equal(JSON.parse(options.messages[0].content).results[0].success, true);
		const evidence = options.messages.find(m => Array.isArray(m.content));
		assert.equal(evidence.content[1].type, 'image_url');
		assert.match(evidence.content[0].text, /Ana/);
		assert.match(evidence.content[0].text, /question/);
		assert.match(evidence.content[0].text, /sete/);
		return { content: 'O encontro é às sete, conforme o cartaz.', tool_calls: [] };
	};
	await f.run();
	assert.equal(round, 3);
	assert.equal(reads, 1);
	assert.equal(interpreted, 1);
	assert.match(f.state.texts.at(-1), /sete/);
});
test('direct quoted video is interpreted before provider call and replay retains media when response IDs are absent', async t => {
	const f = fixture(t),
		interpret = require('../dist/Services/MediaUnderstanding/interpret'),
		original = interpret.interpretMedia;
	t.after(() => (interpret.interpretMedia = original));
	let round = 0,
		interpreted = 0;
	interpret.interpretMedia = async () => {
		interpreted++;
		return {
			summary: { kind: 'video', transcript: 'Olá do vídeo' },
			parts: [{ type: 'image_url', image_url: 'https://example.invalid/video.jpg' }],
		};
	};
	f.r.message.quotedMessage = {
		id: 'video',
		chatId: '123@g.us',
		to: '123@g.us',
		from: '11@lid',
		contact: { publicName: 'Ana' },
		messageType: 'VIDEO',
		hasMedia: true,
		media: { data: 'mock', mimeType: 'video/mp4' },
	};
	Fuel.createToolResponseCompletion = async options => {
		round++;
		assert.ok(
			options.messages.some(
				m => Array.isArray(m.content) && m.content.some(p => p.type === 'image_url')
			)
		);
		if (round === 1)
			return {
				tool_calls: [call('again', 'get_chat_media', { messageIds: ['video'] })],
			};
		assert.ok(
			options.messages.some(
				m => m.type === 'function_call' && m.name === 'get_chat_media'
			)
		);
		return { content: 'O vídeo diz olá.', tool_calls: [] };
	};
	await f.run();
	assert.equal(interpreted, 1);
	assert.equal(round, 2);
});

test('one AI request waits for a real owner command, inspects its reply, runs two downloads, checks media results and schedules a reminder', async t => {
	const f = fixture(t);
	const coins = require('../dist/API/CoinsApi');
	const downloads = require('../dist/Services/MediaDownload/download');
	const previous = {
		assert: coins.assertUserExists,
		add: coins.addCoinsToUser,
		get: coins.getUserData,
		download: downloads.downloadMedia,
	};
	t.after(() => {
		coins.assertUserExists = previous.assert;
		coins.addCoinsToUser = previous.add;
		coins.getUserData = previous.get;
		downloads.downloadMedia = previous.download;
	});
	let releaseCoins, releaseDownload, coinsStarted, downloadStarted;
	const coinGate = new Promise(resolve => {
		releaseCoins = resolve;
	});
	const downloadGate = new Promise(resolve => {
		releaseDownload = resolve;
	});
	const coinStart = new Promise(resolve => {
		coinsStarted = resolve;
	});
	const downloadStart = new Promise(resolve => {
		downloadStarted = resolve;
	});
	coins.assertUserExists = async () => ({ userExists: true });
	coins.addCoinsToUser = async () => {
		coinsStarted();
		await coinGate;
	};
	coins.getUserData = async () => ({ coins: 37 });
	const modes = [];
	downloads.downloadMedia = async (_url, mode) => {
		modes.push(mode);
		if (mode === 'video') {
			downloadStarted();
			await downloadGate;
		}
		return {
			data: Buffer.from('private-media-bytes'),
			duration: 3,
			mimeType: mode === 'video' ? 'video/mp4' : 'audio/ogg; codecs=opus',
		};
	};
	f.loadHandler('../dist/Handlers/CalvoCoins', 'startCoinsHandler');
	f.loadHandler('../dist/Handlers/MediaDownload', 'startVideoDownloadHandler');
	f.loadHandler('../dist/Handlers/MediaDownload', 'startAudioDownloadHandler');
	f.r.message.fromHostAccount = true;
	f.state.resources = (name, data) =>
		name === 'contact_info'
			? { id: data.id, publicName: 'Ana', isHostAccount: false }
			: undefined;
	let round = 0;
	const command = (module, immediateArg, method = 'default') => ({
		module,
		method,
		immediateArg,
		namedArgs: '{}',
		recipientIds: module === 'coins' ? ['11@lid'] : [],
	});
	Fuel.createToolResponseCompletion = async options => {
		round++;
		if (round === 1)
			return {
				responseId: 'wait-owner',
				tool_calls: [
					call(
						'owner-command',
						'chat_execute_command',
						command('coins', '5', 'add')
					),
				],
			};
		const results = options.messages
			.filter(m => m.role === 'tool')
			.map(m => JSON.parse(m.content));
		if (round === 2) {
			assert.equal(results[0].handlerCompleted, true);
			assert.match(results[0].replies.join(''), /37/);
			assert.equal(results[0].outputs.at(-1).type, 'text');
			return {
				responseId: 'wait-media',
				tool_calls: [
					call(
						'video',
						'chat_execute_command',
						command('video', 'https://example.com/VideoAbC')
					),
					call(
						'audio',
						'chat_execute_command',
						command('audio', 'https://example.com/VideoAbC')
					),
				],
			};
		}
		if (round === 3) {
			assert.equal(results.length, 2);
			assert.ok(
				results.every(
					r => r.handlerCompleted && r.status === 'submitted' && r.outcome.success
				)
			);
			assert.deepEqual(
				results.map(r => r.outputs.at(-1).media.mimeType),
				['video/mp4', 'audio/ogg; codecs=opus']
			);
			assert.doesNotMatch(
				JSON.stringify(results),
				/private-media-bytes|cHJpdmF0ZS1tZWRpYS1ieXRlcw/
			);
			assert.ok(results.every(r => !Object.hasOwn(r.outputs.at(-1).media, 'data')));
			return {
				responseId: 'reminder',
				tool_calls: [
					call('next', 'chat_create_reminder', {
						...f.reminder,
						text: 'Conferir os arquivos baixados',
					}),
				],
			};
		}
		assert.equal(results[0].status, 'scheduled');
		return {
			content:
				'Saldo conferido, vídeo e áudio enviados para envio e lembrete agendado.',
			tool_calls: [],
		};
	};
	let finished = false;
	const running = f.run().then(() => {
		finished = true;
	});
	await Promise.race([
		coinStart,
		running.then(() => {
			throw new Error('AI ended before the owner command started');
		}),
	]);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(round, 1);
	assert.equal(finished, false);
	releaseCoins();
	await Promise.race([
		downloadStart,
		running.then(() => {
			throw new Error('AI ended before the download started');
		}),
	]);
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(round, 2);
	assert.deepEqual(modes, ['video']);
	releaseDownload();
	await running;
	assert.equal(round, 4);
	assert.deepEqual(modes, ['video', 'audio']);
	assert.equal(f.store.list('kozz-zapo', '123@g.us').length, 1);
});

test(
	'!ai repairs split-screen inputs and resumes the same project after narration fails',
	{
		skip: process.env.VIDEO_BOT_E2E !== '1',
		timeout: 180_000,
	},
	async t => {
		const f = fixture(t);
		const { spawn, execFileSync } = require('node:child_process');
		const { setTimeout: sleep } = require('node:timers/promises');
		const generator = path.resolve(__dirname, '../../../../video-mcp-generator');
		const data = fs.mkdtempSync(path.join(os.tmpdir(), 'kozz-video-e2e-'));
		const base = 'http://127.0.0.1:4898';
		const tokenFile = path.join(data, 'client.key');
		const env = ['VIDEO_MCP_URL', 'VIDEO_MCP_TOKEN_FILE'];
		const previous = env.map(name => process.env[name]);
		process.env.VIDEO_MCP_URL = base + '/mcp';
		process.env.VIDEO_MCP_TOKEN_FILE = tokenFile;
		const server = spawn(process.execPath, ['src/server.mjs'], {
			cwd: generator,
			stdio: 'inherit',
			env: { ...process.env, VIDEO_PORT: '4898', VIDEO_DATA_DIR: data },
		});
		t.after(async () => {
			for (const [index, name] of env.entries()) {
				if (previous[index] === undefined) delete process.env[name];
				else process.env[name] = previous[index];
			}
			if (server.exitCode === null) {
				server.kill();
				await new Promise(resolve => server.once('exit', resolve));
			}
			fs.rmSync(data, { recursive: true, force: true });
		});
		let ready = false;
		for (let attempt = 0; attempt < 60; attempt++) {
			if ((await fetch(base + '/health').catch(() => undefined))?.ok) {
				ready = true;
				break;
			}
			await sleep(500);
		}
		assert.ok(ready, 'video service is listening');
		const sharp = require('sharp');
		const image = color =>
			sharp({ create: { width: 96, height: 96, channels: 3, background: color } })
				.png()
				.toBuffer();
		const generated = await image('blue');
		const clip = (color, filters = []) =>
			execFileSync('ffmpeg', [
				'-v',
				'error',
				'-filter_threads',
				'1',
				'-f',
				'lavfi',
				'-i',
				`color=${color}:s=180x160:d=3:r=24`,
				...filters,
				'-threads',
				'1',
				'-c:v',
				'libx264',
				'-movflags',
				'frag_keyframe+empty_moov',
				'-f',
				'mp4',
				'pipe:1',
			]);
		const top = clip('red', ['-vf', 'pad=180:480:0:160:black']);
		const bottom = clip('lime');
		let images = 0;
		let speech = 0;
		Fuel.generateImage = async () => {
			images++;
			return { b64_json: generated.toString('base64') };
		};
		Fuel.generateSpeech = async (_text, voice) => {
			speech++;
			if (speech === 2) assert.equal(voice, 'alloy');
			if (speech > 1) throw new Error('Provider rejected speech');
			return execFileSync('ffmpeg', [
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'sine=frequency=440:duration=1',
				'-f',
				'mp3',
				'pipe:1',
			]).toString('base64');
		};
		f.state.resources = name =>
			name === 'recent_chat_messages'
				? [
						['clip-top', top],
						['clip-bottom', bottom],
					].map(([id, bytes]) => ({
						id,
						chatId: f.r.message.chatId,
						messageType: 'VIDEO',
						media: {
							data: bytes.toString('base64'),
							mimeType: 'video/mp4',
							transportType: 'b64',
							fileName: id + '.mp4',
							sizeInBytes: bytes.length,
						},
					}))
				: undefined;
		let projectId;
		let savedTimeline;
		let stage = 'create';
		let turn = 0;
		Fuel.createToolResponseCompletion = async options => {
			const phase = turn++;
			const createTool = options.tools.find(
				tool => tool.function?.name === 'render_video'
			);
			assert.ok(createTool);
			assert.ok(!('projectId' in createTool.function.parameters.properties));
			assert.ok(
				options.tools
					.find(tool => tool.function?.name === 'revise_video')
					.function.parameters.required.includes('projectId')
			);
			const tool = (name, args) => ({
				responseId: 'response-' + phase,
				tool_calls: [call('tool-' + phase, name, args)],
			});
			const output = options.messages.find(message => message.role === 'tool');
			const result = output && JSON.parse(output.content);
			if (stage === 'create' && phase === 0)
				return tool('render_video', {
					prompt: 'Tela dividida com dois clipes',
					timeline: {
						scenes: [
							{
								duration: 1,
								stack: {
									top: { source: 'clip-top' },
									bottom: { source: 'outside-chat' },
								},
							},
						],
					},
				});
			if (stage === 'create' && phase === 1) {
				assert.equal(result.inputCorrectionAllowed, true);
				assert.equal(result.doNotRepeat, false);
				assert.match(result.error, /painel de baixo/);
				assert.deepEqual(
					result.availableSources.map(source => source.id),
					['clip-top', 'clip-bottom']
				);
				assert.equal(f.state.texts.length, 0);
				return tool('render_video', {
					prompt: 'Tela dividida com dois clipes',
					timeline: {
						scenes: [
							{
								duration: 1,
								stack: {
									top: { source: 'clip-top' },
									bottom: { source: null },
								},
							},
						],
					},
				});
			}
			if (stage === 'create' && phase === 2) {
				assert.equal(result.inputCorrectionAllowed, true);
				assert.equal(result.doNotRepeat, false);
				assert.match(result.error, /painel de baixo/);
				assert.equal(f.state.texts.length, 0);
				return tool('render_video', {
					projectId: 'novo',
					prompt:
						'Monte uma tela dividida com os dois clipes, gere outro desenho e adicione narração',
					timeline: {
						format: 'vertical',
						scenes: [
							{
								duration: 1,
								messageId: 'clip-top',
								stack: {
									top: {
										source: 'clip-top',
										asset: '',
										messageId: null,
										imagePrompt: '',
										cropBlackBars: true,
										fit: 'contain',
									},
									bottom: {
										source: 'clip-bottom',
										messageId: 'clip-bottom',
										start: 0.5,
									},
									metadata: null,
								},
							},
							{
								duration: 1,
								stack: {
									top: { start: 1.5 },
									bottom: 'clip-bottom',
								},
							},
							{
								duration: 1,
								imagePrompt: 'Uma estrela azul em gravura',
								title: 'Ilustração',
							},
						],
						audio: [
							{ speech: 'Olá!', voice: 'onyx', volume: 0.8 },
							{ speech: 'Saudações!', voice: 'cedar', offset: 1, volume: 0.8 },
						],
					},
				});
			}
			if (stage === 'create' && phase === 3) {
				assert.equal(result.inputCorrectionAllowed, true);
				assert.equal(result.renderStarted, false);
				assert.equal(result.draftSaved, true);
				assert.equal(result.doNotRepeat, false);
				assert.equal(result.captionsIncludeSpeech, true);
				assert.equal(result.fallbackTimeline.scenes[0].caption, 'Olá!');
				assert.equal(result.fallbackTimeline.scenes[1].caption, 'Saudações!');
				assert.equal(result.fallbackTimeline.audio.length, 0);
				assert.equal(f.state.media.length, 0);
				projectId = result.projectId;
				return tool('get_video_project', { projectId });
			}
			if (stage === 'create' && phase === 4) {
				assert.equal(result.revision, null);
				assert.equal(result.assets.length, 4);
				assert.equal(result.draft.timeline.scenes[1].caption, 'Saudações!');
				return tool('revise_video', {
					projectId,
					prompt: 'Conclua com legendas usando os arquivos guardados',
					timeline: result.draft.timeline,
				});
			}
			if (stage === 'create') {
				assert.equal(result.status, 'submitted', JSON.stringify(result));
				assert.equal(result.projectId, projectId);
				assert.equal(result.version, 1);
			}
			if (stage === 'edit' && phase === 0) return tool('get_video_project', {});
			if (stage === 'edit' && phase === 1) {
				assert.equal(result.projectId, projectId);
				assert.equal(result.assets.length, 4);
				savedTimeline = result.latestReady.timeline;
				assert.equal(savedTimeline.scenes[0].stack.top.cropBlackBars, true);
				assert.equal(savedTimeline.scenes[0].stack.bottom.start, 0.5);
				assert.equal(
					savedTimeline.scenes[1].stack.top.asset,
					savedTimeline.scenes[0].stack.top.asset
				);
				assert.equal(savedTimeline.scenes[1].stack.top.cropBlackBars, true);
				assert.equal(savedTimeline.scenes[1].stack.top.start, 1.5);
				return tool('revise_video', {
					projectId,
					prompt: 'Troque o título',
					allowCaptionFallback: true,
					timeline: {
						...savedTimeline,
						audio: [{ speech: 'A voz falhou nesta revisão.', offset: 2 }],
						scenes: [
							{ ...savedTimeline.scenes[0], title: 'Novo título' },
							...savedTimeline.scenes.slice(1),
						],
					},
				});
			}
			if (stage === 'edit') {
				assert.equal(result.status, 'submitted', JSON.stringify(result));
				assert.equal(result.version, 2);
				assert.equal(result.narrationOmitted, true);
			}
			if (stage === 'resend' && phase === 0)
				return tool('get_video_project', { projectId, send: true });
			if (stage === 'resend')
				assert.equal(result.status, 'submitted', JSON.stringify(result));
			if (stage === 'foreign' && phase === 0)
				return tool('get_video_project', { projectId, send: true });
			if (stage === 'foreign')
				assert.equal(result.status, 'failed', JSON.stringify(result));
			return { content: '[#CalvoGPT]: Final do pedido.', tool_calls: [] };
		};
		const original = f.r.message;
		function next(stageName, newMessage) {
			// Each WhatsApp invocation gets its own MessageObj and workflow receipts.
			stage = stageName;
			turn = 0;
			f.r.message = { ...original, ...newMessage };
			return f.runFresh();
		}
		await next('create', {
			id: 'video-create',
			body: '!ai faça o vídeo com o anexo',
		});
		assert.equal(f.state.media[0].media.mimeType, 'video/mp4');
		assert.ok(f.state.media[0].caption.includes(projectId));
		assert.equal(f.state.media.length, 1);
		const mp4 = path.join(data, 'rendered.mp4');
		fs.writeFileSync(mp4, Buffer.from(f.state.media[0].media.data, 'base64'));
		const frame = execFileSync(
			'ffmpeg',
			[
				'-v',
				'error',
				'-ss',
				'0.5',
				'-i',
				mp4,
				'-frames:v',
				'1',
				'-threads',
				'1',
				'-pix_fmt',
				'rgb24',
				'-f',
				'rawvideo',
				'pipe:1',
			],
			{ maxBuffer: 4 * 1024 * 1024 }
		);
		const pixel = (x, y) => [
			...frame.subarray((y * 720 + x) * 3, (y * 720 + x) * 3 + 3),
		];
		const [red, upperGreen, upperBlue] = pixel(360, 35);
		const [lowerRed, green, lowerBlue] = pixel(360, 680);
		assert.ok(
			red > 200 && upperGreen < 40 && upperBlue < 40,
			'top clip fills the bar area after cropping'
		);
		assert.ok(
			green > 120 && lowerRed < 40 && lowerBlue < 40,
			`bottom clip plays behind the subtitle gradient, pixel RGB ${lowerRed},${green},${lowerBlue}`
		);
		await next('edit', {
			id: 'video-edit',
			body: '!ai troque o título do último vídeo',
		});
		assert.ok(f.state.media[1].caption.includes('versão 2'));
		assert.equal(images, 1);
		assert.equal(speech, 3);
		await next('resend', {
			id: 'video-resend',
			body: '!ai me mande o último vídeo',
		});
		assert.equal(f.state.media[2].media.data, f.state.media[1].media.data);
		await next('foreign', {
			id: 'video-other-chat',
			chatId: '456@g.us',
			to: '456@g.us',
		});
		await next('foreign', {
			id: 'video-other-person',
			from: '222@lid',
			contact: { id: '222@lid' },
		});
		assert.equal(f.state.media.length, 3);
	}
);
