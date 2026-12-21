import { createMethod, createModule } from 'kozz-module-maker';
import { tagMember } from 'kozz-module-maker/dist/InlineCommands';
import { useJsonDB } from 'src/Utils/StaticJsonDb';
import { randomUUID } from 'crypto';
import { MonthlyRanking, RankingMessage, Total } from './messages';
import { ContactPayload } from 'kozz-types';

const __POOP_GROUP_ID__ = '120363421366397068@g.us';

export type Poop = {
	id: string;
	contactId: string;
	timestamp: number;
};

const poopDB = useJsonDB<Poop, 'poops'>('poops', './src/Handlers/Poop/poopDB.json');

const groupStore = (chatId: string) => {
	if (!process.env.KOZZ_TENANT_ID)
		return chatId === __POOP_GROUP_ID__ ? poopDB : null;
	if (!/^\d+(?:-\d+)?@g\.us$/.test(chatId)) return null;
	return useJsonDB<Poop, 'poops'>('poops', `.runtime/poop/${chatId}.json`);
};

const defaultMethod = createMethod('default', requester => {
	const poopDB = groupStore(requester.message.chatId);
	if (!poopDB) return;

	poopDB.addEntity({
		id: randomUUID(),
		contactId: requester.message.contact.id,
		timestamp: new Date().getTime(),
	});

	return requester.reply('Cagada confirmada!');
});

const total = createMethod('total', requester => {
	const poopDB = groupStore(requester.message.chatId);
	if (!poopDB) return;

	const poops = poopDB
		.getAllEntities()
		.filter(poop => poop.contactId === requester.message.contact.id);

	if (poops.length === 0) {
		return requester.reply('Você não cagou ainda???');
	}

	return requester.reply(<Total total={poops.length} />);
});

const history = createMethod('history', requester => {
	const poopDB = groupStore(requester.message.chatId);
	if (!poopDB) return;

	const poops = poopDB
		.getAllEntities()
		.filter(poop => poop.contactId === requester.message.contact.id);

	if (poops.length === 0) {
		return requester.reply('Você não cagou ainda???');
	}

	return requester.reply(
		`*Histórico de cagadas de ${requester.message.contact.publicName}*\n` +
			poops
				.map((poop, index) => {
					return `- Cagada ${index + 1}: ${new Date(poop.timestamp).toLocaleString(
						'pt-BR'
					)}`;
				})
				.join('\n\n')
	);
});

const ranking = createMethod('ranking', async requester => {
	const poopDB = groupStore(requester.message.chatId);
	if (!poopDB) return;

	const ranking: Record<string, number> = {};

	poopDB.getAllEntities().forEach(poop => {
		ranking[poop.contactId] = ranking[poop.contactId]
			? ranking[poop.contactId] + 1
			: 1;
	});

	const rankingArray = await Promise.all(
		Object.entries(ranking)
			.sort((a, b) => b[1] - a[1])
			.map(async ([id, count]) => {
				const contactInfo = await requester.ask.boundary(
					requester.message.boundaryId,
					'contact_info',
					{ id }
				);
				const publicName =
					(contactInfo.response as ContactPayload | null)?.publicName || id;

				return [process.env.KOZZ_TENANT_ID ? tagMember(id) : publicName, count] as [
					string,
					number,
				];
			})
	);

	return requester.reply(<RankingMessage ranking={rankingArray} />);
});

const monthly = createMethod('monthly', async requester => {
	const poopDB = groupStore(requester.message.chatId);
	if (!poopDB) return;

	const ranking: Record<string, number> = {};

	const startOfMonth = new Date();
	startOfMonth.setDate(1);
	startOfMonth.setHours(0, 0, 0, 0);

	poopDB.getAllEntities().forEach(poop => {
		if (new Date(poop.timestamp) >= startOfMonth) {
			ranking[poop.contactId] = ranking[poop.contactId]
				? ranking[poop.contactId] + 1
				: 1;
		}
	});

	const rankingArray = await Promise.all(
		Object.entries(ranking)
			.sort((a, b) => b[1] - a[1])
			.map(async ([id, count]) => {
				const contactInfo = await requester.ask.boundary(
					requester.message.boundaryId,
					'contact_info',
					{ id }
				);
				const publicName =
					(contactInfo.response as ContactPayload | null)?.publicName || id;

				return [process.env.KOZZ_TENANT_ID ? tagMember(id) : publicName, count] as [
					string,
					number,
				];
			})
	);

	return requester.reply(<MonthlyRanking ranking={rankingArray} />);
});

export const startPoopModule = () => {
	const instance = createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...defaultMethod,
				...total,
				...history,
				...ranking,
				...monthly,
			},
		},
		name: 'poop',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	});
	return instance;
};
