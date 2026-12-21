import { createMethod, createModule } from 'kozz-module-maker';
import { registerPlayer } from 'src/API/MineRegister';

const register = createMethod('register', async requester => {
	const username = /^[!\/]mine\s+register\s+([a-z0-9_]{3,16})\s*$/i.exec(
		requester.message.body || ''
	)?.[1];
	if (!username) {
		return requester.reply(
			'Informe seu nome no Minecraft. Exemplo: `!mine register steve156`'
		);
	}

	const { message, success } = await registerPlayer(username);

	return requester.reply(`${success ? 'Sucesso!' : 'Erro:'} ${message}`);
});

export const startMineHandler = () => {
	const instance = createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...register,
			},
		},
		name: 'mine',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	});

	return instance;
};
