import { readFileSync } from 'node:fs';
import { createMethod, createModule } from 'kozz-module-maker';
import type { MessageObj } from 'kozz-module-maker/dist/Message';
import {
	AiToolInputError,
	registerAiContract,
	reportCommandOutcome,
} from '../../Services/OwnerAI/contracts';
import { Changed, Feedback, Help } from './messages';
import { antiTodosEnabled, toggleAntiTodos } from './store';

import { taggedSticker } from 'src/Services/Automate/command-media-catalog';
import { savedMediaReadPath } from 'src/Utils/savedMedia';

const sticker = () => readFileSync(savedMediaReadPath(taggedSticker));
const writtenMention = /(?:^|[^\p{L}\p{N}_@])@todos(?![\p{L}\p{N}_])/iu;

const toggle = createMethod('default', requester => {
	const reject = (error: string) => {
		reportCommandOutcome(requester.rawCommand, { success: false, error });
		return requester.reply(<Feedback text={error} />);
	};
	if (!requester.message.fromHostAccount)
		return reject('Apenas o dono do bot pode usar !antitodos.');
	const chatId = requester.message.chatId || requester.message.to;
	if (!chatId.endsWith('@g.us'))
		return reject('Use !antitodos dentro do grupo que deseja configurar.');
	try {
		if (!antiTodosEnabled(chatId)) {
			try {
				sticker();
			} catch {
				return reject(
					'Salve a figurinha em Kozz Automate → Mídias dos comandos ou responda a ela com !save tagged.'
				);
			}
		}
		const enabled = toggleAntiTodos(chatId);
		reportCommandOutcome(requester.rawCommand, {
			success: true,
			status: 'completed',
		});
		return requester.reply(<Changed enabled={enabled} />);
	} catch {
		return reject('Não foi possível salvar a configuração. Tente novamente.');
	}
});

const onMessage = async (requester: MessageObj) => {
	const { message } = requester;
	const chatId = message.chatId || message.to;
	if (
		!chatId.endsWith('@g.us') ||
		message.fromHostAccount ||
		!(message.mentionsEveryone || writtenMention.test(message.body || ''))
	)
		return;
	try {
		if (!antiTodosEnabled(chatId)) return;
		try {
			await requester.ask.boundary(message.boundaryId, 'chat_read', {
				chatId,
				messageIds: [message.id],
			});
		} catch {
			console.warn('[AntiTodos] Não foi possível marcar a mensagem como lida.');
		}
		const bytes = sticker();
		requester.reply.withSticker({
			data: bytes.toString('base64'),
			transportType: 'b64',
			mimeType: 'image/webp',
			fileName: 'tagged.webp',
			sizeInBytes: bytes.length,
			duration: 0,
			stickerTags: [],
		});
	} catch {
		console.warn('[AntiTodos] Não foi possível responder com a figurinha tagged.');
	}
};

export const startAntiTodosHandler = (boundary = 'kozz-zapo') => {
	registerAiContract('antitodos', {
		description:
			'Dono do bot: alterna a leitura automática de @todos e a resposta com a figurinha tagged somente neste grupo.',
		methods: {
			default: {
				syntax: '!antitodos',
				examples: ['!antitodos'],
				description: 'Sem argumentos. Executar novamente desativa.',
			},
			help: { syntax: '!antitodos help', examples: ['!antitodos help'] },
		},
		validate: (_method, input, chatId) => {
			if (!chatId.endsWith('@g.us'))
				throw new AiToolInputError('Use !antitodos dentro de um grupo.');
			if (input.trim()) throw new AiToolInputError('Use !antitodos sem argumentos.');
		},
	});
	return createModule({
		name: 'antitodos',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...toggle,
				...createMethod('help', requester => requester.reply(<Help />)),
				...createMethod('fallback', requester => requester.reply(<Help />)),
			},
		},
		proxy: { source: `${boundary}/*`, onMessage },
	}).resources.upsertResource('help', () => <Help />);
};
