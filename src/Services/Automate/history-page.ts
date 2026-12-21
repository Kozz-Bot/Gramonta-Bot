import { AutomationError, type AutomationBridge } from './bridge';
import { validChat } from './operations';
export async function readHistoryPage(
	bridge: Pick<AutomationBridge, 'ask'>,
	chatId: string,
	limit: number,
	before?: string
) {
	const page = await bridge.ask<{
		messages: Array<{ chatId: string; id: string }>;
		partial: boolean;
		nextCursor: string | null;
	}>(
		'Boundary',
		'chat_history_page',
		{ chatId: validChat(chatId), limit, before },
		18000
	);

	if (
		!Array.isArray(page?.messages) ||
		page.messages.length > limit ||
		page.messages.some(m => m.chatId !== chatId || !m.id) ||
		new Set(page.messages.map(m => m.id)).size !== page.messages.length ||
		page.messages.some(m => m.id === before) ||
		(page.nextCursor !== null &&
			(!page.nextCursor || page.nextCursor !== page.messages.at(-1)?.id))
	)
		throw new AutomationError(
			502,
			'Página de histórico inválida.',
			'history_invalid'
		);
	return page;
}
