import { createMethod, createModule } from 'kozz-module-maker';
import mime from 'mime-types';
import fs from 'fs/promises';
import path from 'node:path';
import { periodicMediaCatalog } from '../../Services/PeriodicStatus/mediaCatalog';
import { savedMediaWriteDirectory } from '../../Utils/savedMedia';

const saveFile = createMethod('fallback', async requester => {
	const managed = process.env.KOZZ_TENANT_ID || process.env.KOZZ_TOKEN;
	if (managed && !requester.message.fromHostAccount)
		return requester.reply(
			'Apenas a conta conectada pode salvar arquivos nesta instância.'
		);
	const media = requester.message.quotedMessage?.media;
	if (!media || media.transportType !== 'b64')
		return requester.reply('Responda a uma mensagem com mídia disponível.');
	if (media.data.length > 86 * 1024 * 1024)
		return requester.reply('O arquivo deve ter até 64 MB.');
	const query = requester.rawCommand?.query?.trim() ?? '';
	const periodic = managed && query.startsWith('periodic ');
	const fileName = periodic ? query.slice('periodic '.length).trim() : query;
	if (!/^[\p{L}\p{N}][\p{L}\p{N}_ -]{0,79}$/u.test(fileName))
		return requester.reply(
			'Use !save NOME com letras, números, espaços, hífen ou _.'
		);
	const extension = mime.extension(media.mimeType);
	if (!extension)
		return requester.reply('Não consegui reconhecer o tipo deste arquivo.');
	let destination = fileName + '.' + extension;
	if (periodic) {
		const slot = periodicMediaCatalog.find(item => {
			const media = path.parse(item.filename);
			return (
				media.name.toLowerCase() === fileName.toLowerCase() &&
				mime.lookup(item.filename) === mime.lookup(destination)
			);
		});
		if (!slot)
			return requester.reply(
				'Informe o nome da mídia e o tipo indicados em !autostatus agenda.'
			);
		destination = slot.filename;
	}
	try {
		const directory = path.join(savedMediaWriteDirectory(), periodic ? 'periodic' : '');
		await fs.mkdir(directory, { recursive: true, mode: 0o700 });
		await fs.writeFile(path.join(directory, destination), media.data, {
			encoding: 'base64url',
			mode: 0o600,
		});
		return requester.reply('Arquivo salvo.');
	} catch {
		return requester.reply('Não foi possível salvar o arquivo.');
	}
});

export const createSaveModule = () => {
	const instance = createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...saveFile,
			},
		},
		name: 'save',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	});

	return instance;
};
