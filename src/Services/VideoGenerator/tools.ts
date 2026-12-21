import FuelIXApi, { type ResponseTool } from '../../API/FuelIXApi';

const string = { type: 'string' };
const number = { type: 'number' };
const choice = (...values: string[]) => ({ type: 'string', enum: values });
const projectId = {
	type: 'string',
	pattern:
		'^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$',
};
const visual = {
	source: {
		type: 'string',
		description:
			'ID da mensagem de imagem/vídeo deste chat, ID de um arquivo já salvo no projeto ou imageRef gerada no pedido.',
	},
	imagePrompt: string,
	start: number,
	fit: choice('contain', 'cover'),
	motion: choice('static', 'zoom-in', 'zoom-out', 'pan-left', 'pan-right'),
	sourceVolume: number,
	cropBlackBars: {
		type: 'boolean',
		description: 'Recorta as faixas pretas detectadas nas bordas do vídeo.',
	},
};
const panel = {
	type: 'object',
	properties: visual,
	anyOf: [{ required: ['source'] }, { required: ['imagePrompt'] }],
	additionalProperties: false,
};
const scene = {
	type: 'object',
	properties: {
		...visual,
		title: string,
		caption: string,
		duration: number,
		transition: choice('cut', 'fade', 'slide', 'wipe'),
		stack: {
			type: 'object',
			description:
				'Tela dividida em dois painéis simultâneos, um em cima e outro embaixo.',
			properties: { top: panel, bottom: panel },
			required: ['top', 'bottom'],
			additionalProperties: false,
		},
	},
	required: ['duration'],
	additionalProperties: false,
};
const track = {
	type: 'object',
	properties: {
		asset: string,
		messageId: string,
		speech: string,
		voice: choice(...FuelIXApi.speechVoicesForModel()),
		offset: number,
		start: number,
		volume: number,
		fadeOut: number,
	},
	additionalProperties: false,
};
const timeline = {
	type: 'object',
	properties: {
		format: choice('vertical', 'horizontal', 'square'),
		background: string,
		accent: string,
		scenes: { type: 'array', items: scene, minItems: 1, maxItems: 8 },
		audio: { type: 'array', items: track, maxItems: 4 },
	},
	required: ['scenes'],
	additionalProperties: false,
};
const renderProperties = {
	prompt: string,
	timeline,
	allowCaptionFallback: {
		type: 'boolean',
		description:
			'Autoriza concluir com as falas em legendas e o áudio original se a voz sintética estiver indisponível.',
	},
};
export const videoTools: ResponseTool[] = [
	{
		type: 'function',
		function: {
			name: 'get_video_project',
			description:
				'Consulta o projeto de vídeo deste solicitante neste chat, com os arquivos, a timeline, a última revisão pronta e o estado atual. Sem código, busca o mais recente. send=true envia o MP4 da última revisão pronta se o usuário pedir reenvio ou entrega.',
			parameters: {
				type: 'object',
				properties: { projectId, send: { type: 'boolean' } },
				additionalProperties: false,
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'render_video',
			description:
				'Cria um novo vídeo MP4 a partir de um prompt com timeline. Aceita imagens, vídeos e áudios do chat, ilustrações e narração geradas pela IA e cenas animadas. Entrega o MP4 no chat com código gerado automaticamente.',
			parameters: {
				type: 'object',
				properties: renderProperties,
				required: ['prompt', 'timeline'],
				additionalProperties: false,
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'revise_video',
			description:
				'Renderiza uma nova versão de um projeto existente. Use o código real retornado por get_video_project e mande a timeline completa com os mesmos assets nas partes que serão preservadas.',
			parameters: {
				type: 'object',
				properties: { ...renderProperties, projectId },
				required: ['prompt', 'timeline', 'projectId'],
				additionalProperties: false,
			},
		},
	},
];

export const videoSystemPrompt = `
## render_video, revise_video e get_video_project — criar e editar vídeos
Quando o usuário pedir um novo vídeo, uma montagem ou edição de clipes que enviou, use render_video com prompt e timeline. O serviço abre o projeto automaticamente. Só procure um projeto existente quando o usuário solicitar mudanças em um vídeo já criado pelo bot. Downloads de vídeos existentes continuam pelos comandos de download. Formatos: vertical (padrão), horizontal, square. De 1 a 8 cenas, cada uma de 1 a 30 segundos, total de até 45 segundos. background e accent aceitam cores #RRGGBB.
Em cada cena use source com o ID de uma mensagem de imagem/vídeo anexada, citada ou do histórico deste chat, o ID do asset salvo no projeto ou a imageRef gerada neste pedido. Use imagePrompt quando quiser gerar e incorporar uma ilustração. Cenas sem origem usam grafismo animado. Até três novas ilustrações por pedido. Use os IDs das mensagens exibidos no contexto ou por get_chat_context.
Quando pedirem um clipe em cima e outro embaixo, use stack.top.source e stack.bottom.source com os IDs correspondentes. Cada painel pode ter start, fit, sourceVolume e cropBlackBars, de forma independente. Para mostrar primeiro uma ação e depois outra, monte duas cenas com os mesmos IDs em cada painel e os inícios próprios de cada trecho. Consulte get_chat_media para localizar os trechos quando necessário. Para tirar as faixas pretas de um clipe, use cropBlackBars: true nesse painel.
title tem até 100 caracteres e caption até 220. start é o início do recorte de um vídeo em segundos. fit é contain ou cover, motion é estático, zoom ou panorâmica, e transition define a entrada da cena. sourceVolume controla o áudio original do clipe, de 0 a 2.
Use audio para música ou áudio enviado (messageId), faixa já guardada (asset) ou narração (speech com texto a pronunciar e voice opcional). Permite até quatro faixas, das quais até duas narrações geradas. offset inicia a faixa na timeline, start recorta a fonte, volume vai de 0 a 2 e fadeOut vai até 5 segundos. Não invente que o serviço gerou música ou filmagem.
Quando o usuário aceitar as falas em legenda caso a voz falhe, use allowCaptionFallback=true. Se a voz falhar antes de iniciar uma renderização, o resultado informa o código salvo e uma fallbackTimeline com os arquivos já importados. Use revise_video com esse mesmo projeto para concluir a versão com legendas quando apropriado. Se captionsIncludeSpeech=false, distribua as falas nas legendas antes de solicitar a edição. Informe quando narrationOmitted=true no resultado.
Quando pedirem alterações a um projeto existente, consulte get_video_project pelo código explícito ou citado na mensagem do MP4. Se o usuário só disser "o último", omita o código. Chame revise_video com o projectId retornado e a timeline completa da edição, reaproveitando os assets nas partes que não mudaram. Use como base a última versão pronta ou, se nenhuma estiver pronta, o rascunho salvo. Nunca use IDs de projetos de outros participantes. Se o original expirou, explique e peça os arquivos para refazer.
Para concluir uma tentativa interrompida antes da renderização, consulte get_video_project e use draft.timeline como base quando disponível.
Se o resultado trouxer inputCorrectionAllowed=true, nenhuma renderização foi iniciada. Use availableSources e, se necessário, get_chat_context para identificar as mídias e corrigir os argumentos antes que o pedido termine. Só use IDs que você verificou no chat e conserve a ordem de cima e de baixo pedida pelo usuário. Com doNotRepeat=true, preserve o resultado da chamada existente.
Se o resultado vier como submitted, o bot já submeteu o MP4 ao WhatsApp. Se vier scheduled, a versão ainda está na fila ou renderizando. Informe o código e como pedir a entrega quando estiver pronta. Para reenviar um projeto já pronto use get_video_project com send=true.
`;
