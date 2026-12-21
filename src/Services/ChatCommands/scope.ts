import { AsyncLocalStorage } from 'node:async_hooks';
import { AiToolInputError } from '../OwnerAI/contracts';

export type CommandOutput = {
	type: 'text' | 'media' | 'sticker';
	text?: string;
	media?: {
		mimeType?: string;
		sizeInBytes?: number;
		duration?: number;
		asVoiceNote?: boolean;
	};
};
export type ChatScope = {
	updateGroupsControl?: boolean;
	chatId: string;
	boundaryId: string;
	boundaryName: string;
	messageIds: Set<string>;
	personIds: Set<string>;
	violation?: string;
	replies?: string[];
	outputs?: CommandOutput[];
};
const storage = new AsyncLocalStorage<ChatScope>();
export const currentChatScope = () => storage.getStore();
export const inChatScope = <T>(scope: ChatScope, fn: () => T) =>
	storage.run(scope, fn);
const automation = new AsyncLocalStorage<{ boundaryId: string; boundaryName: string }>();
export const inAutomationScope = <T>(
	scope: { boundaryId: string; boundaryName: string }, fn: () => T
) => automation.run(scope, fn);
const guarded = new WeakSet<object>();

function automationAllows(scope: { boundaryId: string; boundaryName: string }, event: string, data: any) {
	const sameBoundary = (value: unknown) => value === scope.boundaryId || value === scope.boundaryName;
	if (event === 'ask_resource') {
		if (data?.responder?.type === 'Boundary') return sameBoundary(data.responder.id);
		if (data?.responder?.type === 'Handler') return data.request?.resource === 'help';
		return data?.responder?.type === 'Gateway' && data.request?.resource === 'all_modules';
	}
	if (event === 'request_proxy' || event === 'revoke_proxy') return sameBoundary(data?.source?.boundary);
	// Handlers may use delayed replies. Keep the boundary check attached to their async context.
	return sameBoundary(data?.boundaryId || data?.boundaryName);
}
const fail = (scope: ChatScope, reason: string): never => {
	scope.violation = reason;
	throw new AiToolInputError(reason);
};
const sameBoundary = (scope: ChatScope, id: unknown) =>
	id === scope.boundaryId || id === scope.boundaryName;
const checkChat = (scope: ChatScope, id: unknown) => {
	if (id !== scope.chatId)
		fail(scope, 'A IA só pode executar ações no chat em que o pedido foi feito.');
};

const checkEmission = (
	scope: ChatScope,
	event: string,
	payload: any,
	socket: any
) => {
	if (event === 'ask_resource') {
		const target = payload?.responder,
			request = payload?.request;
		const name = request?.resource,
			data = request?.data || {};
		if (target?.type === 'Handler' && name === 'help') return;
		if (target?.type === 'Gateway' && name === 'all_modules') return;
		if (target?.type !== 'Boundary' || !sameBoundary(scope, target.id))
			fail(scope, 'Consulta fora do chat ou da conexão de origem bloqueada.');
		if (
			[
				'group_chat_info',
				'group_admin_list',
				'message_count',
				'recent_chat_messages',
				'recent_chat_messages_with_media',
				'chat_read',
				'group_event',
				'send_reminder',
				'group_members',
			].includes(name)
		) {
			checkChat(scope, data.chatId);
			if (
				name === 'chat_read' &&
				(data.messageIds || []).some((id: string) => !scope.messageIds.has(id))
			)
				fail(scope, 'Só é possível acessar mensagens deste pedido e suas citações.');
			if (
				['message_count', 'group_members', 'group_chat_info'].includes(name) &&
				socket.once
			)
				socket.once(`reply_resource/${request.id}`, (result: any) => {
					const entries = Array.isArray(result?.response)
						? result.response
						: result?.response?.matches || result?.response?.participants || [];
					for (const entry of entries)
						for (const id of [entry.id, entry.contactId, ...(entry.aliases || [])])
							if (typeof id === 'string') scope.personIds.add(id);
				});
			return;
		}
		if (
			['cached_message_by_id', 'message_by_id', 'chat_media_message'].includes(name)
		) {
			checkChat(scope, data.chatId);
			if (!scope.messageIds.has(data.messageId || data.id))
				fail(scope, 'A mídia precisa vir de uma mensagem deste chat.');
			return;
		}
		if (
			[
				'contact_info',
				'contact_profile_pic',
				'jid_from_lid',
				'lid_from_jid',
			].includes(name)
		) {
			const id = data.id || data.contactId || data.jid || data.lid;
			if (!scope.personIds.has(id))
				fail(scope, 'Só é possível consultar participantes deste chat.');
			if (socket.once)
				socket.once(`reply_resource/${request.id}`, (result: any) => {
					for (const alias of [
						result?.response?.id,
						result?.response?.jid,
						result?.response?.lid,
					])
						if (typeof alias === 'string') scope.personIds.add(alias);
				});
			return;
		}
		if (name === 'chat_status') return;
		// Only the reviewed owner-only updates handler receives this capability.
		// It can discover destinations, but all message emissions stay in the source chat.
		if (scope.updateGroupsControl && name === 'all_groups') return;
		fail(
			scope,
			'Esse recurso não está disponível no atalho da IA restrito ao chat.'
		);
	}
	if (
		[
			'reply_with_text',
			'reply_with_media',
			'reply_with_sticker',
			'send_message',
		].includes(event)
	) {
		checkChat(scope, payload?.chatId);
		if (!sameBoundary(scope, payload.boundaryId))
			fail(scope, 'Envio para outra conexão bloqueado.');
		if (payload.quoteId && !scope.messageIds.has(payload.quoteId))
			fail(scope, 'Citação fora do chat de origem bloqueada.');
		const text = typeof payload.body === 'string' ? payload.body.slice(0, 2000) : '';
		if (scope.replies && text) {
			if (scope.replies.length >= 8) scope.replies.shift();
			scope.replies.push(text);
		}
		if (scope.outputs) {
			if (scope.outputs.length >= 8) scope.outputs.shift();
			scope.outputs.push({
				type:
					event === 'reply_with_sticker'
						? 'sticker'
						: payload.media
							? 'media'
							: 'text',
				...(text ? { text } : {}),
				...(payload.media
					? {
							media: {
								mimeType:
									typeof payload.media.mimeType === 'string'
										? payload.media.mimeType.slice(0, 100)
										: undefined,
								sizeInBytes: Number.isFinite(payload.media.sizeInBytes)
									? payload.media.sizeInBytes
									: undefined,
								duration: Number.isFinite(payload.media.duration)
									? payload.media.duration
									: undefined,
								asVoiceNote: payload.media.asVoiceNote === true,
							},
						}
					: {}),
			});
		}
		return;
	}
	if (['react_message', 'delete_message', 'edit_message'].includes(event)) {
		if (
			!sameBoundary(scope, payload?.boundaryId || payload?.boundaryName) ||
			!scope.messageIds.has(payload?.messageId)
		)
			fail(scope, 'Só é possível alterar mensagens deste pedido e suas citações.');
		return;
	}
	if (
		['request_proxy', 'revoke_proxy'].includes(event) &&
		payload?.subscriber === 'mute'
	) {
		if (
			!sameBoundary(scope, payload.source?.boundary) ||
			!Array.isArray(payload.source?.chats) ||
			!payload.source.chats.length ||
			payload.source.chats.some((id: string) => id !== scope.chatId)
		)
			fail(scope, 'Uma inscrição de outro chat foi bloqueada.');
		return;
	}
	fail(
		scope,
		'Essa operação pode afetar outros chats e não está disponível pelo atalho da IA.'
	);
};

// Per-async-call context: concurrent commands in other chats keep their own
// destinations. Timers created by a command inherit the restriction too.
export const guardModuleSocket = (socket: any) => {
	if (!socket || typeof socket.emit !== 'function' || guarded.has(socket)) return;
	guarded.add(socket);
	const emit = socket.emit;
	socket.emit = function (event: string, payload: unknown, ...args: unknown[]) {
		const integration = automation.getStore();
		if (integration && !automationAllows(integration, event, payload)) {
			if (event === 'ask_resource') throw new AiToolInputError('Recurso fora desta instância.');
			return false;
		}
		const scope = currentChatScope();
		if (scope) {
			try {
				checkEmission(scope, event, payload, socket);
			} catch (error) {
				if (event === 'ask_resource') throw error;
				// A delayed fire-and-forget send must be blocked without crashing PM2.
				return false;
			}
		}
		return emit.call(this, event, payload, ...args);
	};
};
