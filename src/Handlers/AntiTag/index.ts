import { createMethod, createModule, createStateMachine } from 'kozz-module-maker';
import type { MessageObj } from 'kozz-module-maker/dist/Message';

const startTenantAntiTag = (boundary: string) => {
	let enabled = false;
	const setMode = (value: boolean) => (requester: MessageObj) => {
		if (!requester.message.fromHostAccount)
			return requester.reply('Apenas a conta conectada pode controlar o anti-tag.');
		enabled = value;
		return requester.reply(enabled ? 'Anti-tag ativado.' : 'Anti-tag desativado.');
	};
	const help = () => 'Use !antitag para ativar e !antitag cancel para desativar.';
	return createModule({
		name: 'antitag',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
		commands: {
			boundariesToHandle: [boundary],
			methods: {
				...createMethod('default', setMode(true)),
				...createMethod('cancel', setMode(false)),
				...createMethod('help', requester => requester.reply(help())),
			},
		},
		proxy: {
			source: `${boundary}/*`,
			onMessage: (requester: MessageObj) => {
				const message = requester.message;
				if (
					enabled &&
					!message.fromHostAccount &&
					(message.taggedContacts?.some(contact => contact.isHostAccount) ||
						message.quotedMessage?.contact?.isHostAccount)
				)
					return requester.reply(
						'O anti-tag está ativo. Se precisar falar comigo, chame no privado.'
					);
			},
		},
	}).resources.upsertResource('help', help);
};

export const createAntiTag = (boundary?: string) => {
	if (boundary) return startTenantAntiTag(boundary);
	const instance = createModule({
		name: 'anti-tag',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
		proxy: {
			source: 'Gramonta-Wa/*',
			onMessage: createStateMachine({
				initialState: 'not-tagging',
				states: {
					['not-tagging']: {
						onMessage: ({ message }, stateMachine) => {
							if (message.fromHostAccount && message.santizedBody === '!antitag') {
								stateMachine.setState('anti-tag');
							}
						},
					},
					['anti-tag']: {
						onMessage: (requester, stateMachine) => {
							const respodingMyMessage =
								!!requester.message.quotedMessage?.contact.isHostAccount;
							const taggedMe = requester.message.taggedContacts.some(
								c => c.isHostAccount
							);
							const imTheAuthor = requester.message.contact.isHostAccount;
							const isGroup = requester.message.contact.isGroup;

							if (taggedMe || (!imTheAuthor && respodingMyMessage)) {
								requester.reply(
									'O anti-tag está ativo. Se precisar mesmo de uma resposta minha, favor me chamar no privado'
								);
							}

							if (
								requester.message.fromHostAccount &&
								requester.message.body === '!antitag cancel'
							) {
								stateMachine.setState('not-tagging');
							}
						},
						onStateEnable: requester => {
							requester.reply('Iniciando modo anti-tag');
						},
					},
				},
			}),
		},
	});

	return instance;
};
