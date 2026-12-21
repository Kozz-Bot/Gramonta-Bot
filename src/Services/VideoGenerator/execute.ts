import { createHmac } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { MessageObj } from 'kozz-module-maker/dist/Message';
import type { Media } from 'kozz-types';
import FuelIXApi from '../../API/FuelIXApi';
import {
	ActionStatus,
	executeOnce,
	executionKey,
	generatedImage,
} from '../AiExecution';
import { sourceChatId } from '../ChatCommands/execute';
import { isPersonId } from '../../Handlers/Lembrete/store';
import { chatMediaIndex, resolveChatMedia } from '../MediaUnderstanding/context';
import { mediaBytes } from '../MediaUnderstanding/convert';
import { AiToolInputError } from '../OwnerAI/contracts';
import {
	Asset,
	AssetKind,
	Project,
	Revision,
	projectIdPattern,
	videoClient,
	videoConnection,
	videoGeneratorEnabled,
} from './client';

type Values = Record<string, unknown>;
type Visual = Values & { source?: string; imagePrompt?: string };
type Scene = Visual & { stack?: { top: Visual; bottom: Visual } };
type Client = ReturnType<typeof videoClient>;
type Plan = {
	timeline: Values;
	scenes: Scene[];
	audio: Values[];
	prompt: string;
};
const waiting = new Set<string>();
const renderRequested = new WeakSet<MessageObj>();
const preparingProject = new WeakMap<MessageObj, string>();
export const generatedVideoCaption = '[#CalvoGPT] Vídeo gerado · projeto ';
const busy = (revision: Revision | null) =>
	revision?.status === 'queued' || revision?.status === 'rendering';
const record = (value: unknown, message: string): Values => {
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new AiToolInputError(message);
	return value as Values;
};
const text = (value: unknown, max: number) =>
	typeof value === 'string' && value.length <= max ? value.trim() : '';
const response = (body: Values) => ({
	terminal: false as const,
	content: JSON.stringify(body),
});
class VideoPlanError extends AiToolInputError {}
class VideoSpeechError extends Error {}
const presentFields = (values: Values, keys: string[]) =>
	Object.fromEntries(
		keys
			.filter(key => values[key] != null && values[key] !== '')
			.map(key => [key, values[key]])
	);

function parseVisual(
	raw: Values,
	label: string,
	required = false,
	previous?: Visual
): Visual {
	const { source, asset, messageId, imageRef, imagePrompt } = raw;
	const ids = [source, asset, messageId, imageRef].filter(
		value => value != null && value !== ''
	);
	if (ids.some(id => typeof id !== 'string' || id.trim().length > 200))
		throw new VideoPlanError(`${label}: informe o ID da mídia em source.`);
	const references = new Set(
		ids.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
	);
	const reference = references.values().next().value;
	const prompt = typeof imagePrompt === 'string' ? imagePrompt.trim() : '';
	if (references.size > 1 || (reference && prompt))
		throw new VideoPlanError(
			`${label}: escolha uma única mídia em source ou descreva uma ilustração em imagePrompt.`
		);
	if (
		prompt.length > 2500 ||
		(imagePrompt != null && typeof imagePrompt !== 'string')
	)
		throw new VideoPlanError(
			`${label}: a descrição da ilustração precisa ter até 2500 caracteres.`
		);
	const options = presentFields(raw, [
		'start',
		'fit',
		'motion',
		'sourceVolume',
		'cropBlackBars',
	]);
	if (!reference && !prompt && previous) return { ...previous, ...options };
	if (required && !reference && !prompt)
		throw new VideoPlanError(
			`${label}: informe em source o ID da mensagem que contém o clipe.`
		);
	return {
		...options,
		...(reference ? { source: reference } : {}),
		...(prompt ? { imagePrompt: prompt } : {}),
	};
}

function parsePanel(value: unknown, label: string, previous?: Visual) {
	if (value == null || typeof value === 'string')
		return parseVisual({ source: value }, label, true, previous);
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new VideoPlanError(
			`${label}: informe em source o ID da mensagem que contém o clipe.`
		);
	return parseVisual(value as Values, label, true, previous);
}

function parsePlan(args: Values): Plan {
	const prompt = text(args['prompt'], 4000);
	const timeline = record(
		args['timeline'],
		'Descreva a edição com uma sequência de cenas.'
	);
	const usedScenes = timeline['scenes'];
	const usedAudio = timeline['audio'] ?? [];
	if (
		!prompt ||
		!Array.isArray(usedScenes) ||
		usedScenes.length < 1 ||
		usedScenes.length > 8 ||
		!Array.isArray(usedAudio) ||
		usedAudio.length > 4
	)
		throw new AiToolInputError(
			'Informe um prompt, entre 1 e 8 cenas e até 4 faixas de áudio.'
		);
	const scenes: Scene[] = [];
	for (const [index, value] of usedScenes.entries()) {
		const { stack, ...scene } = record(
			value,
			'Cada cena precisa ser descrita separadamente.'
		);
		const label = `Cena ${index + 1}`;
		const edit = presentFields(scene, [
			'duration',
			'title',
			'caption',
			'transition',
		]);
		if (stack == null) {
			scenes.push({ ...edit, ...parseVisual(scene, label) });
			continue;
		}
		if (typeof stack !== 'object' || Array.isArray(stack))
			throw new VideoPlanError(
				`${label}: a tela dividida precisa dos painéis stack.top e stack.bottom.`
			);
		const panels = stack as Values;
		const previous = scenes.at(-1)?.stack;
		scenes.push({
			...edit,
			stack: {
				top: parsePanel(panels['top'], `${label}, painel de cima`, previous?.top),
				bottom: parsePanel(
					panels['bottom'],
					`${label}, painel de baixo`,
					previous?.bottom
				),
			},
		});
	}
	const audio = usedAudio.map(value =>
		presentFields(
			record(value, 'Cada faixa de áudio precisa ser descrita separadamente.'),
			[
				'asset',
				'messageId',
				'speech',
				'voice',
				'offset',
				'start',
				'volume',
				'fadeOut',
			]
		)
	);
	let frames = 0;
	for (const scene of scenes) {
		const duration = scene['duration'];
		if (
			typeof duration !== 'number' ||
			!Number.isFinite(duration) ||
			duration < 1 ||
			duration > 30
		)
			throw new AiToolInputError('Cada cena deve durar entre 1 e 30 segundos.');
		frames += Math.round(duration * 24);
	}
	if (frames > 45 * 24)
		throw new AiToolInputError('O vídeo pode durar até 45 segundos.');
	for (const track of audio) {
		if (
			['asset', 'messageId', 'speech'].filter(field => track[field] !== undefined)
				.length !== 1
		)
			throw new AiToolInputError(
				'Cada faixa deve ter um áudio do chat, um arquivo salvo ou um texto de narração.'
			);
	}
	const visuals = scenes.flatMap(scene =>
		scene.stack ? [scene.stack.top, scene.stack.bottom] : [scene]
	);
	const illustrations = visuals.filter(
		visual => visual['imagePrompt'] !== undefined
	);
	const narrations = audio.filter(track => track['speech'] !== undefined);
	if (
		illustrations.length > 3 ||
		narrations.length > 2 ||
		illustrations.some(scene => !text(scene['imagePrompt'], 2500)) ||
		narrations.some(track => !text(track['speech'], 1500))
	)
		throw new AiToolInputError(
			'Use até três ilustrações e duas narrações geradas por pedido, com instruções curtas.'
		);
	const messages = audio
		.filter(entry => entry['messageId'] !== undefined)
		.map(entry => entry['messageId']);
	if (new Set(messages).size > 6 || messages.some(message => !text(message, 200)))
		throw new AiToolInputError(
			'Use até seis anexos deste chat pelos IDs exibidos no histórico.'
		);
	return {
		timeline: presentFields(timeline, ['format', 'background', 'accent']),
		scenes,
		audio,
		prompt,
	};
}

function verifyVisualSources(requester: MessageObj, plan: Plan, project?: Project) {
	const assets = new Map(project?.assets.map(asset => [asset.id, asset.kind]));
	const known = new Map(chatMediaIndex(requester).map(media => [media.id, media]));
	const chatAttachments = new Set(
		plan.audio.map(track => track['messageId']).filter(Boolean)
	);
	for (const [index, scene] of plan.scenes.entries()) {
		const panels = scene.stack
			? [
					{ visual: scene.stack.top, label: 'painel de cima' },
					{ visual: scene.stack.bottom, label: 'painel de baixo' },
				]
			: [{ visual: scene, label: 'imagem ou clipe' }];
		for (const { visual, label } of panels) {
			const id = visual.source;
			if (!id) continue;
			if (assets.get(id) === 'image' || assets.get(id) === 'video') continue;
			const media = known.get(id);
			if (
				media &&
				media.messageType !== 'AUDIO' &&
				!media.mimeType?.startsWith('audio/')
			) {
				chatAttachments.add(id);
				continue;
			}
			if (id.startsWith('generated-image-')) {
				try {
					if (generatedImage(requester, id)) continue;
				} catch {
					// Report the slot together with the input sources available in this chat.
				}
			}
			throw new VideoPlanError(
				`Cena ${index + 1}, ${label}: use um ID de imagem ou vídeo deste chat em source.`
			);
		}
	}
	if (chatAttachments.size > 6)
		throw new VideoPlanError(
			'Escolha até seis anexos deste chat para o mesmo vídeo.'
		);
}

function kindOf(media: Media): AssetKind {
	const kind = media.mimeType.split('/')[0];
	if (kind !== 'image' && kind !== 'video' && kind !== 'audio')
		throw new AiToolInputError(
			'Posso usar fotos, vídeos e áudios como arquivos do projeto.'
		);
	return kind;
}

async function uploadTimeline(
	requester: MessageObj,
	client: Client,
	project: Project,
	plan: Plan
) {
	const saved = new Map(project.assets.map(asset => [asset.id, asset]));
	const uploaded = new Map<string, Asset>();
	const upload = async (
		key: string,
		allowed: AssetKind[],
		load: () => Promise<Media>
	) => {
		let asset = uploaded.get(key);
		if (!asset) {
			const media = await load();
			const kind = kindOf(media);
			if (!allowed.includes(kind))
				throw new AiToolInputError(
					'Esse anexo não serve para a cena ou faixa escolhida.'
				);
			asset = await client.upload(
				project.projectId,
				kind,
				media.fileName || kind,
				await mediaBytes(media)
			);
			uploaded.set(key, asset);
		}
		if (!allowed.includes(asset.kind))
			throw new AiToolInputError(
				'Esse arquivo não serve para a cena ou faixa escolhida.'
			);
		return asset.id;
	};
	const reference = async (
		asset: unknown,
		messageId: unknown,
		allowed: AssetKind[]
	) => {
		if (asset !== undefined) {
			const existing = typeof asset === 'string' ? saved.get(asset) : undefined;
			if (!existing || !allowed.includes(existing.kind))
				throw new AiToolInputError(
					'Use somente arquivos compatíveis que já estejam neste projeto.'
				);
			return existing.id;
		}
		if (messageId === undefined) return undefined;
		const id = text(messageId, 200);
		return upload(
			'message:' + id,
			allowed,
			async () => (await resolveChatMedia(requester, id)).media
		);
	};

	async function uploadVisual({ source: ref, imagePrompt, ...visual }: Visual) {
		let source: string | undefined;
		if (ref?.startsWith('generated-image-')) {
			source = await upload('image-ref:' + ref, ['image'], async () => {
				const media = generatedImage(requester, ref);
				if (!media)
					throw new AiToolInputError(
						'Use a referência de uma imagem gerada neste pedido.'
					);
				return media;
			});
		} else if (ref) {
			const asset = saved.has(ref);
			source = await reference(asset ? ref : undefined, asset ? undefined : ref, [
				'image',
				'video',
			]);
		}
		if (imagePrompt !== undefined) {
			const prompt = text(imagePrompt, 2500);
			source = await upload('image-prompt:' + prompt, ['image'], async () => {
				try {
					const image = await FuelIXApi.generateImage(prompt, [], 100_000);
					return {
						data: image.url || image.b64_json!,
						transportType: image.url ? 'url' : 'b64',
						mimeType: 'image/png',
						fileName: 'Ilustração gerada.png',
						duration: null,
						sizeInBytes: 0,
						stickerTags: [],
					};
				} catch {
					throw new AiToolInputError(
						'Não consegui gerar uma das ilustrações. Os arquivos já importados ficaram no projeto.'
					);
				}
			});
		}
		return { ...visual, ...(source ? { asset: source } : {}) };
	}

	const scenes: Scene[] = [];
	for (const { stack, ...scene } of plan.scenes) {
		scenes.push(
			stack
				? {
						...scene,
						stack: {
							top: await uploadVisual(stack.top),
							bottom: await uploadVisual(stack.bottom),
						},
					}
				: await uploadVisual(scene)
		);
	}

	const audio: Values[] = [];
	const narration: Values[] = [];
	let narrationFailed = false;
	for (const { asset, messageId, speech, voice, ...track } of plan.audio) {
		if (speech === undefined) {
			audio.push({ ...track, asset: await reference(asset, messageId, ['audio']) });
			continue;
		}
		if (narrationFailed) continue;
		const input = text(speech, 1500);
		const selectedVoice = FuelIXApi.normalizeSpeechVoice(voice);
		try {
			const source = await upload(
				'speech:' + selectedVoice + ':' + input,
				['audio'],
				async () => {
					try {
						const data = await FuelIXApi.generateSpeech(input, selectedVoice);
						if (!data) throw new Error('Empty speech response');
						return {
							data,
							transportType: 'b64',
							mimeType: 'audio/mpeg',
							fileName: 'Narração gerada.mp3',
							duration: null,
							sizeInBytes: 0,
							stickerTags: [],
						};
					} catch {
						throw new VideoSpeechError();
					}
				}
			);
			narration.push({ ...track, asset: source });
		} catch (error) {
			if (!(error instanceof VideoSpeechError)) throw error;
			narrationFailed = true;
		}
	}
	const timeline = {
		...plan.timeline,
		scenes,
		audio: narrationFailed ? audio : [...audio, ...narration],
	};
	if (!narrationFailed) return { timeline, narrationFailed };

	const captionedScenes = scenes.map(scene => ({ ...scene }));
	for (const track of plan.audio) {
		const speech = text(track['speech'], 1500);
		if (!speech) continue;
		const offset = Number(track['offset'] ?? 0);
		const frame = Math.round(offset * 24);
		let end = 0;
		const scene = captionedScenes.find(scene => {
			end += Math.round(Number(scene['duration']) * 24);
			return frame >= 0 && frame < end;
		});
		if (!scene) return { timeline, narrationFailed };
		const existing =
			typeof scene['caption'] === 'string' ? scene['caption'].trim() : '';
		if (existing.includes(speech)) continue;
		const caption = [existing, speech].filter(Boolean).join('\n');
		if (caption.length > 220) return { timeline, narrationFailed };
		scene['caption'] = caption;
	}
	return {
		timeline,
		narrationFailed,
		captionedTimeline: { ...timeline, scenes: captionedScenes },
	};
}

async function sendVideo(
	requester: MessageObj,
	client: Client,
	project: Project,
	revision: Revision,
	narrationOmitted = false
) {
	const key = { videoProject: project.projectId, revision: revision.id };
	await executeOnce(requester, key, async () => {
		const bytes = await client.download(project.projectId, revision.id);
		requester.reply.withMedia(
			{
				data: bytes.toString('base64'),
				duration: null,
				mimeType: 'video/mp4',
				fileName: `video-v${revision.number}.mp4`,
				sizeInBytes: bytes.length,
				stickerTags: [],
				transportType: 'b64',
			},
			`${generatedVideoCaption}${project.projectId} · versão ${revision.number}${narrationOmitted ? ' · falas em legendas' : ''}`
		);
	});
	return {
		success: true,
		status: 'submitted',
		projectId: project.projectId,
		version: revision.number,
		expiresAt: project.expiresAt,
		...(narrationOmitted ? { narrationOmitted } : {}),
	};
}

export async function executeVideoTool(
	requester: MessageObj,
	name: string,
	args: Values
) {
	let projectId: string | undefined;
	let accepted: Project | undefined;
	try {
		if (!videoGeneratorEnabled())
			throw new AiToolInputError(
				'O gerador de vídeo está indisponível neste canal.'
			);
		const chatId = sourceChatId(requester);
		const sender = requester.message.contact?.id || requester.message.from;
		if (!isPersonId(sender))
			throw new AiToolInputError(
				'Não consegui verificar a identidade de quem pediu o vídeo.'
			);
		const config = await videoConnection();
		const scope = createHmac('sha256', config.token)
			.update(JSON.stringify([requester.message.boundaryName, chatId, sender]))
			.digest('hex');
		const client = videoClient(config, scope);
		const revising = name === 'revise_video';
		if (revising || name === 'get_video_project') {
			const code = args['projectId'];
			const omitted = code == null || (typeof code === 'string' && !code.trim());
			if (!omitted || revising) {
				const candidate = typeof code === 'string' ? code.trim().toLowerCase() : '';
				if (!projectIdPattern.test(candidate))
					throw new AiToolInputError(
						'Use o código completo da legenda do vídeo ou consulte o último projeto com get_video_project.'
					);
				projectId = candidate;
			}
		}
		if (name === 'get_video_project') {
			const found = await client.call('video_project', { projectId });
			projectId = found.projectId;
			if (args['send'] === true) {
				if (found.latestReady)
					return response(
						await sendVideo(requester, client, found, found.latestReady)
					);
				if (busy(found.revision))
					return response({ success: true, status: 'scheduled', ...found });
				throw new AiToolInputError(
					found.revision?.error ||
						'Este projeto ainda não tem uma versão pronta para envio.'
				);
			}
			return response({
				success: true,
				status: busy(found.revision) ? 'scheduled' : 'completed',
				...found,
			});
		}
		const plan = parsePlan(args);
		if (renderRequested.has(requester) || waiting.has(scope) || waiting.size >= 3)
			throw new AiToolInputError(
				'Já há um pedido de vídeo em andamento. Consulte o projeto antes de tentar outra renderização.'
			);
		waiting.add(scope);

		try {
			if (!revising) projectId = preparingProject.get(requester);
			const previous = projectId
				? await client.call('video_project', { projectId })
				: undefined;
			verifyVisualSources(requester, plan, previous);
			const allowCaptionFallback = args['allowCaptionFallback'] === true;
			const operation = {
				messageId: requester.message.id,
				name,
				projectId,
				plan,
				allowCaptionFallback,
			};
			const project =
				previous ||
				(await client.call('video_create', {
					requestKey: executionKey(operation),
					prompt: plan.prompt,
				}));
			projectId = project.projectId;
			preparingProject.set(requester, projectId);
			if (busy(project.revision))
				return response({ success: true, status: 'scheduled', ...project });
			if (!revising && project.revision)
				return response({
					success: false,
					status: 'uncertain',
					projectId,
					error:
						'Este pedido já foi processado. Consulte o projeto para confirmar a versão e reenviar se necessário.',
				});
			if (!previous)
				requester.reply(
					`[#CalvoGPT] Estou preparando o vídeo. Projeto ${projectId}`
				);
			const prepared = await uploadTimeline(requester, client, project, plan);
			const captionFallback =
				prepared.narrationFailed && allowCaptionFallback
					? prepared.captionedTimeline
					: undefined;
			if (prepared.narrationFailed && !captionFallback) {
				const fallbackTimeline = prepared.captionedTimeline || prepared.timeline;
				const draft = await client
					.call('video_save_draft', {
						projectId,
						prompt: plan.prompt,
						timeline: fallbackTimeline,
					})
					.catch(() => undefined);
				return response({
					success: false,
					status: 'failed',
					projectId,
					inputCorrectionAllowed: true,
					renderStarted: false,
					error:
						'O serviço de voz falhou. Os arquivos estão salvos e nenhuma renderização começou.',
					fallbackTimeline,
					draftSaved: Boolean(draft?.draft),
					captionsIncludeSpeech: Boolean(prepared.captionedTimeline),
				});
			}
			renderRequested.add(requester);
			accepted = await client.call('video_render', {
				projectId,
				prompt: plan.prompt,
				timeline: captionFallback || prepared.timeline,
				requestKey: executionKey(operation),
			});
			const revisionId = accepted.revision?.id;
			const deadline = Date.now() + 25 * 60_000;
			let interruptions = 0;
			while (busy(accepted.revision) && Date.now() < deadline) {
				await delay(4000);
				try {
					accepted = await client.call('video_project', { projectId, revisionId });
					interruptions = 0;
				} catch (error) {
					if (error instanceof AiToolInputError || ++interruptions >= 6) throw error;
				}
			}
			const revision = accepted.revision;
			const details = {
				projectId,
				expiresAt: accepted.expiresAt,
				version: revision?.number,
				...(captionFallback ? { narrationOmitted: true } : {}),
			};
			if (revision?.status === 'ready')
				return response(
					await sendVideo(
						requester,
						client,
						accepted,
						revision,
						Boolean(captionFallback)
					)
				);
			if (revision?.status === 'failed')
				return response({
					success: false,
					status: 'failed',
					...details,
					error: revision.error,
				});
			return response({ success: true, status: 'scheduled', ...details });
		} finally {
			waiting.delete(scope);
		}
	} catch (error) {
		if (error instanceof VideoPlanError)
			return response({
				success: false,
				status: 'failed',
				inputCorrectionAllowed: true,
				error: error.message,
				availableSources: chatMediaIndex(requester)
					.filter(
						media =>
							media.messageType !== 'AUDIO' && !media.mimeType?.startsWith('audio/')
					)
					.slice(0, 16),
			});
		const known = error instanceof AiToolInputError;
		const status: ActionStatus = known
			? 'failed'
			: busy(accepted?.revision ?? null)
				? 'scheduled'
				: 'uncertain';
		return response({
			success: status === 'scheduled',
			status,
			projectId,
			error: known
				? error.message
				: projectId
					? 'Não consegui confirmar o andamento ou o envio. Consulte o projeto pelo código.'
					: 'O gerador de vídeo não respondeu agora. Tente novamente em instantes.',
		});
	}
}
