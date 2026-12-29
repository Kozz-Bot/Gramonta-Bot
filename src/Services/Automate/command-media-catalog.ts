import path from 'node:path';
import type { CommandMediaSlot } from '../TenantActivation/dashboard-contracts';
import { periodicMediaCatalog } from '../PeriodicStatus/mediaCatalog';
import { savedMediaDirectory as directory } from '../../Utils/savedMedia';

export const taggedSticker = path.join(directory, 'tagged.webp');
export const wordleWinSticker = path.join(directory, 'receba-gnose.webp');
export const wordleLossSticker = path.join(directory, 'entregue_a_gnose.webp');
export const legacyWordleLoss = path.join(directory, 'entregue_a_gnose.jpeg');

const MiB = 1024 * 1024;
const weekdays = [
	'Domingo',
	'Segunda',
	'Terça',
	'Quarta',
	'Quinta',
	'Sexta',
	'Sábado',
];

export type MediaSlot = Omit<CommandMediaSlot, 'configured'> & {
	filename: string;
	legacy?: string;
};

export const commandMediaSlots: MediaSlot[] = [
	{
		id: 'antitodos-tagged',
		command: 'antitodos',
		label: 'Resposta a marcações',
		kind: 'sticker',
		maxBytes: 8 * MiB,
		filename: taggedSticker,
	},
	{
		id: 'wordle-win',
		command: 'wordle',
		label: 'Vitória',
		kind: 'sticker',
		maxBytes: 8 * MiB,
		filename: wordleWinSticker,
	},
	{
		id: 'wordle-loss',
		command: 'wordle',
		label: 'Derrota',
		kind: 'sticker',
		maxBytes: 8 * MiB,
		filename: wordleLossSticker,
		legacy: legacyWordleLoss,
	},
	...periodicMediaCatalog.map((media): MediaSlot => ({
		id: media.statusId,
		command: 'autostatus',
		label: `${media.weekdays.length === 7 ? 'Todos os dias' : weekdays[media.weekdays[0]]} · ${media.time}`,
		kind: media.duration === null ? 'image' : 'video',
		maxBytes: (media.duration === null ? 16 : 64) * MiB,
		filename: path.join(directory, 'periodic', media.filename),
		...('trimToSeconds' in media ? { trimToSeconds: media.trimToSeconds } : {}),
	})),
];
