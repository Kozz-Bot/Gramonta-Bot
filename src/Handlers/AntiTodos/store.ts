import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const configFile = () => path.resolve('.runtime/antitodos/groups.json');

const groups = (): string[] => {
	try {
		return JSON.parse(readFileSync(configFile(), 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
		throw error;
	}
};

export const antiTodosEnabled = (chatId: string) => groups().includes(chatId);

export const toggleAntiTodos = (chatId: string) => {
	const current = groups();
	const enabled = !current.includes(chatId);
	const file = configFile();
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(
		file,
		JSON.stringify(
			enabled ? [...current, chatId] : current.filter(id => id !== chatId)
		)
	);
	return enabled;
};
