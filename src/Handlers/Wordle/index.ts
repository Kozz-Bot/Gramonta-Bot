import { createMethod, createModule } from 'kozz-module-maker';
import { getGameFromRequester, guessWord } from 'src/misc/Wordle';
import fs from 'fs/promises';
import path from 'node:path';
import {
	legacyWordleLoss,
	wordleLossSticker,
	wordleWinSticker,
} from 'src/Services/Automate/command-media-catalog';
import { savedMediaReadPath } from 'src/Utils/savedMedia';
import {
	EmptyQuery,
	GameOver,
	GuessResult,
	Help,
	InvalidGuess,
	Win,
} from './messages';

const resend = createMethod('resend', async requester => {
	const game = getGameFromRequester(requester);

	if (!game) {
		return requester.reply('Você nao tem um jogo ativo ainda.');
	}

	const prettyResult = game.guesses
		.map(guess => `${guess.guess.toUpperCase()}\n${guess.prettyResult}`)
		.join('\n');
	const tries = game.guesses.length;

	requester.reply(
		GuessResult({
			tries,
			history: prettyResult,
		})
	);
});

/**
 * Using try-catch as control-flow???? pls kill me :v
 */
const guess = createMethod('fallback', async requester => {
	try {
		const query = requester.rawCommand?.method;
		if (!query) {
			return requester.reply(EmptyQuery());
		}

		const game = guessWord(requester, query);

		const prettyResult = game.guesses
			.map(guess => `${guess.guess.toUpperCase()}\n${guess.prettyResult}`)
			.join('\n');
		const tries = game.guesses.length;

		if (game.win) {
			const recebaGnoseSticker = await fs
				.readFile(savedMediaReadPath(wordleWinSticker))
				.catch(() => null);

			if (recebaGnoseSticker)
				requester.reply.withSticker({
					data: recebaGnoseSticker.toString('base64'),
					fileName: path.basename(wordleWinSticker),
					mimeType: 'image/webp',
					sizeInBytes: recebaGnoseSticker.length,
					stickerTags: [],
					transportType: 'b64',
					duration: null,
				});

			return requester.reply(
				Win({
					tries,
					history: prettyResult,
				})
			);
		} else {
			requester.reply(
				GuessResult({
					tries,
					history: prettyResult,
				})
			);

			if (tries === 6) {
				requester.reply(`A palavra era ${game.word}`);
				const loss = await fs.readFile(savedMediaReadPath(wordleLossSticker)).catch(() => null);
				const sticker =
					loss ?? (await fs.readFile(savedMediaReadPath(legacyWordleLoss)).catch(() => null));

				if (sticker)
					requester.reply.withSticker({
						data: sticker.toString('base64'),
						fileName: path.basename(loss ? wordleLossSticker : legacyWordleLoss),
						mimeType: loss ? 'image/webp' : 'image/jpeg',
						sizeInBytes: sticker.length,
						stickerTags: [],
						transportType: 'b64',
						duration: null,
					});
			}
		}
	} catch (e) {
		if (e === 'INVALID_GUESS') {
			return requester.reply(InvalidGuess());
		}
		if (e === 'GAME_OVER') {
			return requester.reply(GameOver());
		}
		return requester.reply(`${e}`);
	}
});

const help = createMethod('help', requester => {
	requester.reply(Help());
});

export const startWordleModule = () => {
	const instance = createModule({
		name: 'wordle',
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...guess,
				...help,
				...resend,
			},
		},
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	}).resources.upsertResource('help', () => Help());

	return instance;
};
