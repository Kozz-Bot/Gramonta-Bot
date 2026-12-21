import { createHash } from 'node:crypto';
export const mediaTool = {
	type: 'function' as const,
	function: {
		name: 'owner_send_media',
		description:
			'Enviar imagem, vídeo, áudio ou documento em base64 puro (até 8 MiB). Use MIME sem parâmetros e nome de arquivo. URLs e caminhos locais não são aceitos. Áudio pode usar asVoiceNote=true para conversão em voz OGG/Opus.',
		parameters: {
			type: 'object',
			additionalProperties: false,
			properties: {
				chatId: {
					type: 'string',
					description: 'ID exato do contato ou grupo autorizado',
				},
				mediaBase64: {
					type: 'string',
					description: 'Arquivo em base64 puro, até 8 MiB; sem prefixo data:',
				},
				mimeType: {
					type: 'string',
					description:
						'MIME do arquivo, por exemplo image/jpeg, video/mp4, audio/mpeg ou application/pdf',
				},
				fileName: {
					type: 'string',
					description: 'Nome do arquivo com extensão, sem caminho',
				},
				caption: {
					type: 'string',
					description: 'Legenda opcional, até 4000 caracteres',
				},
				asVoiceNote: {
					type: 'boolean',
					description: 'Somente áudio: converter e enviar como mensagem de voz',
				},
			},
			required: ['chatId', 'mediaBase64', 'mimeType', 'fileName'],
		},
	},
};
export const prepareMedia = (args: Record<string, unknown>) => {
	const {
		mediaBase64,
		mimeType,
		fileName,
		caption = '',
		asVoiceNote = false,
	} = args;
	if (
		typeof mediaBase64 !== 'string' ||
		mediaBase64.length > 11184812 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(mediaBase64) ||
		typeof mimeType !== 'string' ||
		!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType) ||
		typeof fileName !== 'string' ||
		!fileName.trim() ||
		fileName.length > 180 ||
		/[\/\\\u0000-\u001f\u007f]/.test(fileName) ||
		typeof caption !== 'string' ||
		caption.length > 4000 ||
		typeof asVoiceNote !== 'boolean' ||
		(asVoiceNote && !mimeType.startsWith('audio/'))
	)
		throw new Error(
			'Informe mídia em base64 puro, MIME válido, nome sem caminho e legenda de até 4000 caracteres.'
		);
	const bytes = Buffer.from(mediaBase64, 'base64');
	if (
		!bytes.length ||
		bytes.length > 8 * 1024 * 1024 ||
		bytes.toString('base64') !== mediaBase64
	)
		throw new Error('Arquivo vazio, base64 inválido ou maior que 8 MiB.');
	return {
		mediaBase64,
		mimeType,
		fileName,
		caption,
		asVoiceNote,
		size: bytes.length,
		sha256: createHash('sha256').update(bytes).digest('hex'),
	};
};
