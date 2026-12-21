import { createMethod, createModule } from 'kozz-module-maker';
import { MessageObj } from 'kozz-module-maker/dist/Message';
import MemeMakerApi from 'src/API/MemeMakerApi';
import { Help } from './messages';
import { renderLocalMeme } from './local';

const getMemeId = (requester: MessageObj) => {
	const whoRequestedTheMeme = requester.message.from;
	const chatId = requester.message.to;
	const datetime = new Date().toLocaleString('BR').replace(/[ \/]/g, '-');
	const id = `timestamp=${datetime}_userId=${whoRequestedTheMeme}_chatId=${chatId}`;
	return id;
};

const createMeme = createMethod(
	'create',
	async (requester, args) => {
		try {
			if (
				(!args['bottom-text'] && !args['top-text']) ||
				requester.message.quotedMessage?.messageType !== 'IMAGE'
			) {
				return requester.reply(Help());
			}

			requester.react('⏳');

			if (process.env.KOZZ_TENANT_ID) {
				const media = requester.message.quotedMessage.media;
				if (!media) return requester.reply('Reenvie a imagem e cite-a no comando.');
				const bytes = await renderLocalMeme(
					media,
					args['top-text'] ?? '',
					args['bottom-text'] ?? ''
				);
				requester.react('✅');
				return requester.reply.withMedia({
					mimeType: 'image/jpeg',
					data: bytes.toString('base64'),
					transportType: 'b64',
					sizeInBytes: bytes.length,
					fileName: 'meme.jpeg',
					stickerTags: [],
					duration: null,
				});
			}

			const memeUrl = await MemeMakerApi.createMemeFromImage(
				requester.message.quotedMessage.media!,
				args['top-text'] ?? '',
				args['bottom-text'] ?? '',
				getMemeId(requester)
			);

			requester.react('✅');

			console.log(memeUrl);

			return requester.reply.withMedia.fromUrl(
				memeUrl,
				'image',
				'Aqui está seu meme: ' + memeUrl
			);
		} catch (e) {
			if (process.env.KOZZ_TENANT_ID)
				return requester.reply(
					'Não consegui criar o meme. Confira a imagem e o texto.'
				);
			console.warn(e);
			return requester.reply(`Error: ${e}`);
		}
	},
	{
		['top-text']: 'string?',
		['bottom-text']: 'string?',
	}
);

const sendHelp = createMethod('fallback', requester => {
	requester.reply(Help());
});

export const startMemesModule = () => {
	const instance = createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...sendHelp,
				...createMeme,
			},
		},
		name: 'meme',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	}).resources.upsertResource('help', () => Help());

	return instance;
};
