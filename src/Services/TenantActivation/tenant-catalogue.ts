import type { registerOwnerAiModule } from '../OwnerAI/modules';

type Starter = () => Parameters<typeof registerOwnerAiModule>[0] | undefined;
export const tenantNamespace = (id: string) => `tenant-${id}`;
export const tenantBoundaryName = (id: string) => `kozz-zapo-${id}`;
const workerBoundary = () => tenantBoundaryName(process.env.KOZZ_TENANT_ID!);

export const tenantCatalogue: Record<string, Starter> = {
	'8ball': () => require('../../Handlers/EightBall').startEightBallHandler(),
	all: () => require('../../Handlers/All').startAllHandler(),
	antitag: () => require('../../Handlers/AntiTag').createAntiTag(workerBoundary()),
	antitodos: () =>
		require('../../Handlers/AntiTodos').startAntiTodosHandler(workerBoundary()),
	ascii: () => require('../../Handlers/AsciiImage').startAsciiImageInstance(),
	audio: () => require('../../Handlers/MediaDownload').startAudioDownloadHandler(),
	autostatus: () =>
		require('../../Handlers/AutoStatus').startAutoStatusHandler(workerBoundary()),
	autotramonta: () =>
		require('../../Handlers/AutoTramonta').startAutoTramontaHandler(
			workerBoundary()
		),
	ban: () => require('../../Handlers/Ban').startBanHandler(),
	botoes: () => require('../../Handlers/Buttons').startButtonsHandler(),
	clima: () => require('../../Handlers/Weather').startWeatherHandler(),
	cnpj: () => require('../../Handlers/CNPJ').startCNPJInstance(workerBoundary()),
	coins: () => require('../../Handlers/CalvoCoins').startCoinsHandler(),
	copypasta: () => require('../../Handlers/Copypasta').startCopypastaHandler(),
	debug: () => require('../../Handlers/Debug').startDebugHandler(),
	del: () => require('../../Handlers/DeleteTest').startDeleteTestHandler(),
	faladores: () => require('../../Handlers/Faladores').startFaladoresHandler(),
	getstatus: () => require('../../Handlers/Getstatus').startGetStatusHandler(),
	group: () => require('../../Handlers/Group').startGroupHandler(),
	help: () => require('../../Handlers/Help').startHelpInstance(),
	horoscopo: () => require('../../Handlers/Horoscope').startHoroscopeHandler(),
	lembrete: () =>
		require('../../Handlers/Lembrete').startLembreteHandler(workerBoundary()),
	meme: () => require('../../Handlers/MemeMaker').startMemesModule(),
	mine: () => require('../../Handlers/MineRegister').startMineHandler(),
	mute: () => require('../../Proxies/Mute').startMuteHandler(),
	news: () => require('../../Handlers/News').startNewsHandler(workerBoundary()),
	ofenda: () => require('../../Handlers/Offend').startOffenseHandler(),
	ping: () => require('../../Handlers/Ping').startPingHandler(),
	poop: () => require('../../Handlers/Poop').startPoopModule(),
	reveal: () => require('../../Handlers/Reveal').startRevealHandler(),
	role: () => require('../../Handlers/Role').startRoleHandler(workerBoundary()),
	rpg: () => require('../../Handlers/ChatRPG').startChatRPGHandler(),
	s: () => require('../../Handlers/Sticker').startStickerHandler(),
	save: () => require('../../Handlers/SaveLocalFile').createSaveModule(),
	som: () => require('../../Handlers/Sound').startSoundHandler(),
	spotify: () => require('../../Handlers/Spotify').startSpotifyModule(),
	tags: () => require('../../Handlers/Tags').startTagsHandler(workerBoundary()),
	test: () => require('../../Handlers/Test').startTestHandler(),
	tia: () => require('../../Handlers/Tia').startTiaHandler(),
	toaudio: () => require('../../Handlers/ToAudio').startToAudioHandler(),
	todes: () => require('../../Handlers/Todes').startTodesHandler(),
	transmit: () => require('../../Handlers/Transmission').startTransmissionHandler(),
	updates: () =>
		require('../../Handlers/Updates').startUpdatesHandler(workerBoundary()),
	video: () => require('../../Handlers/MediaDownload').startVideoDownloadHandler(),
	water: () => require('../../Handlers/Water').startWaterModule(),
	wordle: () => require('../../Handlers/Wordle').startWordleModule(),
};
export const tenantCommands = Object.keys(tenantCatalogue);

// These integrations currently use a shared account or infrastructure service.
// Register their methods so they can be discovered, but keep their effects confined.
export const tenantIntegrationRequirement = (
	name: string,
	method?: string,
	env: NodeJS.ProcessEnv = {}
) => {
	const coins = env.COINS_API_BASE_URL && env.COINS_TOKEN;
	switch (name) {
		case 'coins':
			if (!coins)
				return 'Requer uma integração CalvoBank própria para esta instância.';
			break;
		case 'cnpj':
			if (!coins || !env.API_BRASIL_BEARER || !env.API_BRASIL_DEVICE_TOKEN)
				return 'Requer CalvoBank e API Brasil configurados para esta instância.';
			break;
		case 'news':
			if (!coins && (method === undefined || method === 'fallback'))
				return 'A busca de notícias requer CalvoBank. Use !news today para as manchetes.';
			break;
		case 'rpg':
			if (!env.CHAT_RPG_BASE_URL || !env.CHAT_RPG_TOKEN)
				return 'Requer um servidor de RPG configurado para esta instância.';
			break;
		case 'spotify':
			if (!env.SPOTIFY_REFRESH_TOKEN)
				return 'Requer uma conta Spotify vinculada a esta instância.';
			break;
		case 'updates':
			return 'A entrega de avisos de atualização é gerenciada na infraestrutura.';
	}
};

export const tenantCommandEnvironment = (): NodeJS.ProcessEnv =>
	Object.fromEntries(
		[
			'WEATHERAPI_KEY',
			'WEATHER_TOKEN',
			'YOUTUBE_API_BASE_URL',
			'YOUTUBE_API_TIMEOUT_MS',
			'YOUTUBE_API_SEARCH_PATH',
			'YOUTUBE_API_SEARCH_METHOD',
			'YOUTUBE_API_AUDIO_PATH',
			'YOUTUBE_API_VIDEO_PATH',
			'YOUTUBE_API_DOWNLOAD_METHOD',
			'YT_DLP_PATH',
			'COBALT_API_URL',
			'COBALT_API_KEY',
			'MYINSTANTS_API_TIMEOUT_MS',
			'NEWS_API_KEY',
		].map(name => [name, process.env[name]])
	);
