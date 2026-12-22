import 'dotenv/config';
import { startStandalonePanel } from './Services/OwnerPanel/server';

process.umask(0o077);
const mode = process.env.KOZZ_PANEL_MODE ?? 'preview';
const port = process.env.KOZZ_PANEL_PORT ?? '4892';
if (
	!['preview', 'live'].includes(mode) ||
	!/^[1-9]\d{0,4}$/.test(port) ||
	[4890, 4891, 8000].includes(Number(port))
)
	throw Error('Configuração de painel inválida.');
const server = startStandalonePanel(Number(port), mode === 'preview');
server.once('listening', () =>
	console.log('[Connect] HTTP local ' + mode + ' em ' + port)
);
