import { createMethod, createModule } from 'kozz-module-maker';
import { tagMember } from 'kozz-module-maker/dist/InlineCommands';
import { useJsonDB } from 'src/Utils/StaticJsonDb';
import { randomUUID } from 'crypto';
import { ContactPayload } from 'kozz-types';
import {
	AddWater,
	History,
	InvalidUnit,
	NoHistory,
	NoWaterAmount,
	RankingMessage,
	Total,
	MonthlyRanking,
	WeeklyRanking,
} from './messages';
import { formatWeekDates, getMonthName } from 'src/Utils/date';

const __WATER_GROUP_ID__ = '120363420040249939@g.us';

export type Water = {
	id: string;
	contactId: string;
	timestamp: number;
	amount: number;
};

const waterDb = useJsonDB<Water, 'water'>(
	'water',
	'./src/Handlers/Water/waterDB.json'
);

const groupStore = (chatId: string) => {
	if (!process.env.KOZZ_TENANT_ID)
		return chatId === __WATER_GROUP_ID__ ? waterDb : null;
	if (!/^\d+(?:-\d+)?@g\.us$/.test(chatId)) return null;
	return useJsonDB<Water, 'water'>('water', `.runtime/water/${chatId}.json`);
};

const defaultMethod = createMethod('fallback', requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const parseableAmount = requester.rawCommand!.query;
	if (!parseableAmount) {
		return requester.reply(<NoWaterAmount />);
	}

	let amount = parseFloat(
		parseableAmount
			.replace(',', '.')
			.replace(/[^\d.]/g, '')
			.trim()
	);
	const unit = parseableAmount
		.replace(/[\d.,\s]/g, '')
		.toLowerCase()
		.trim();

	if (unit !== 'ml' && unit !== 'l') {
		return requester.reply(<InvalidUnit unit={unit} />);
	}

	if (!Number.isFinite(amount) || amount <= 0)
		return requester.reply(<NoWaterAmount />);

	if (unit === 'l') {
		amount = amount * 1000;
	}

	waterDb.addEntity({
		id: randomUUID(),
		contactId: requester.message.contact.id,
		timestamp: new Date().getTime(),
		amount,
	});

	return requester.reply(<AddWater amount={amount} />);
});

const total = createMethod('total', requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const drinks = waterDb
		.getAllEntities()
		.filter(drink => drink.contactId === requester.message.contact.id)
		.reduce((acc, drink) => acc + drink.amount, 0);
	if (drinks === 0) {
		return requester.reply(
			<NoHistory name={requester.message.contact.publicName} />
		);
	}

	return requester.reply(<Total total={drinks} />);
});

const history = createMethod('history', requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const drinks = waterDb
		.getAllEntities()
		.filter(poop => poop.contactId === requester.message.contact.id);

	if (drinks.length === 0) {
		return requester.reply(
			<NoHistory name={requester.message.contact.publicName} />
		);
	}

	return requester.reply(
		<History drinks={drinks} name={requester.message.contact.publicName} />
	);
});

const ranking = createMethod('ranking', async requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const ranking: Record<string, number> = {};

	waterDb.getAllEntities().forEach(drink => {
		ranking[drink.contactId] = ranking[drink.contactId]
			? ranking[drink.contactId] + drink.amount
			: drink.amount;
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
				return [
					process.env.KOZZ_TENANT_ID ? tagMember(id) : publicName.split(' ')[0],
					count,
				] as [string, number];
			})
	);

	return requester.reply(<RankingMessage ranking={rankingArray} />);
});

const monthly = createMethod('monthly', async requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const ranking: Record<string, number> = {};

	const startOfMonth = new Date();
	startOfMonth.setDate(1);
	startOfMonth.setHours(0, 0, 0, 0);

	waterDb.getAllEntities().forEach(drink => {
		if (new Date(drink.timestamp) >= startOfMonth) {
			ranking[drink.contactId] = ranking[drink.contactId]
				? ranking[drink.contactId] + drink.amount
				: drink.amount;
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

				return [
					process.env.KOZZ_TENANT_ID ? tagMember(id) : publicName.split(' ')[0],
					count,
				] as [string, number];
			})
	);

	const currentMonth = getMonthName(new Date().getMonth());

	return requester.reply(
		<MonthlyRanking ranking={rankingArray} period={currentMonth} />
	);
});

const weekly = createMethod('weekly', async requester => {
	const waterDb = groupStore(requester.message.chatId);
	if (!waterDb) return;

	const ranking: Record<string, number> = {};

	const startOfWeek = new Date();
	const day = startOfWeek.getDay();
	const diff = startOfWeek.getDate() - day + (day === 0 ? -6 : 1);
	startOfWeek.setDate(diff);
	startOfWeek.setHours(0, 0, 0, 0);

	const endOfWeek = new Date(startOfWeek);
	endOfWeek.setDate(endOfWeek.getDate() + 6);
	endOfWeek.setHours(23, 59, 59, 999);

	waterDb.getAllEntities().forEach(drink => {
		if (new Date(drink.timestamp) >= startOfWeek) {
			ranking[drink.contactId] = ranking[drink.contactId]
				? ranking[drink.contactId] + drink.amount
				: drink.amount;
		}
	});

	const period = formatWeekDates({ firstDay: startOfWeek, lastDay: endOfWeek });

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

				return [
					process.env.KOZZ_TENANT_ID ? tagMember(id) : publicName.split(' ')[0],
					count,
				] as [string, number];
			})
	);

	return requester.reply(<WeeklyRanking ranking={rankingArray} period={period} />);
});

export const startWaterModule = () => {
	const instance = createModule({
		commands: {
			boundariesToHandle: ['*'],
			methods: {
				...defaultMethod,
				...total,
				...history,
				...ranking,
				...monthly,
				...weekly,
			},
		},
		name: 'water',
		address: `${process.env.GATEWAY_URL}`,
		customSocketPath: process.env.SOCKET_PATH,
	});
	return instance;
};
