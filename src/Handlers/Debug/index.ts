import { createModule, createMethod } from 'kozz-module-maker';
import fs from 'fs/promises';
import path from 'node:path';
import { wordleWinSticker } from 'src/Services/Automate/command-media-catalog';
import { savedMediaReadPath } from 'src/Utils/savedMedia';

const messageInfo = createMethod('default', async requester => {
	if (process.env.KOZZ_TENANT_ID && !requester.message.fromHostAccount)
		return requester.reply(
			'Apenas a conta conectada pode consultar este diagnóstico.'
		);
	const {
		boundaryName,
		contact,
		from,
		id,
		messageType,
		groupName,
		fromHostAccount,
		to,
		media,
	} = requester.message.quotedMessage || requester.message;

	const response = [
		`Contact Info: \`\`\`${JSON.stringify(contact, undefined, '  ')}\`\`\``,
		``,
		`Boundary Name: ${boundaryName}`,
		`Message ID: ${id}`,
		`From (requester ID): ${from}`,
		`To (receiver ID): ${to}`,
		`From host account: ${fromHostAccount}`,
		``,
		`Message Type: ${messageType}`,
		`Group Name: ${groupName}`,
		`hasMedia: ${!!media?.data}`,
	].join('\n');

	requester.reply(response);

	const recebaGnoseSticker = await fs.readFile(savedMediaReadPath(wordleWinSticker)).catch(() => null);
	if (!recebaGnoseSticker) return;

	requester.reply.withSticker({
		data: recebaGnoseSticker.toString('base64'),
		fileName: path.basename(wordleWinSticker),
		mimeType: 'image/webp',
		sizeInBytes: recebaGnoseSticker.length,
		stickerTags: [],
		transportType: 'b64',
		duration: null,
	});
});

export const startDebugHandler = () =>
	createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...messageInfo,
			},
		},
		name: 'debug',
		customSocketPath: process.env.SOCKET_PATH,
		address: `${process.env.GATEWAY_URL}`,
	});
