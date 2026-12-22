import { randomUUID } from 'node:crypto';
import type {
	Command,
	ContactPayload,
	MessageReceived,
	MessageReceivedByGateway,
} from 'kozz-types';
import {
	AutomationError,
	type AutomationBridge,
	type AutomationTarget,
} from './bridge';
import { assertChatMethod } from '../ChatCommands/policy';
import type { Execution } from '../OwnerPanel/execution';
import type { AutomationGrant } from './store';
import { executeOnTenant } from './runtime';

type Boundaries = { id: string; boundary: { name: string } }[];
type RoutedCommand = Pick<
	Command,
	'module' | 'method' | 'immediateArg' | 'namedArgs' | 'query'
>;
const invalid = (message: string): never => {
	throw new AutomationError(400, message, 'invalid_input');
};
export const validChat = (value: unknown): string =>
	typeof value === 'string' &&
	/^\d{1,30}(?:-\d{1,30})?@(g\.us|lid|s\.whatsapp\.net)$/.test(value)
		? value
		: invalid('Informe um chatId válido.');
export const validMessage = (value: unknown): string =>
	typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value)
		? value
		: invalid('Informe um messageId válido.');
export function validLimit(value: unknown, fallback: number, max: number) {
	if (value === undefined) return fallback;
	if (
		typeof value !== 'string' ||
		!/^\d{1,3}$/.test(value) ||
		Number(value) < 1 ||
		Number(value) > max
	)
		return invalid(`Informe um limite entre 1 e ${max}.`);
	return Number(value);
}

export async function readMessage(
	bridge: AutomationBridge,
	chatId: string,
	messageId: string
) {
	const value = await bridge.ask<MessageReceived | undefined>(
		'Boundary',
		'message_by_id',
		{ chatId, messageId },
		105_000
	);
	if (!value || value.chatId !== chatId || value.id !== messageId)
		throw new AutomationError(
			404,
			'Mensagem não encontrada neste chat.',
			'message_not_found'
		);
	return value;
}

function validMentions(value: unknown) {
	if (value === undefined) return [];
	if (
		!Array.isArray(value) ||
		value.length > 20 ||
		value.some(
			id => typeof id !== 'string' || !/^\d{1,30}@(lid|s\.whatsapp\.net)$/.test(id)
		)
	)
		return invalid('Informe até 20 identificadores de contato válidos.');
	return [...new Set(value as string[])];
}

export function parseCommandInput(input: any) {
	const body = typeof input?.command === 'string' ? input.command.trim() : '';
	if (!/^[!/][\p{L}\p{N}_-]/u.test(body) || body.length > 16_384)
		return invalid('Informe um comando como !ping.');
	return {
		body,
		chatId: validChat(input.chatId),
		messageId:
			input.messageId === undefined ? undefined : validMessage(input.messageId),
		mentions: validMentions(input.mentionedContactIds),
	};
}

export async function runCommand(
	grant: AutomationGrant,
	execution: Execution,
	target: AutomationTarget,
	bridge: AutomationBridge,
	input: ReturnType<typeof parseCommandInput>,
	isEnabled: (module: string, method: string) => boolean,
	chatOnly = false
) {
	const { body, chatId, messageId, mentions } = input;
	const sanitized = body
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '');
	const [routing, boundaries] = await Promise.all([
		bridge.ask<RoutedCommand | null>('Gateway', 'resolve_command', {
			body: sanitized,
		}),
		bridge.ask<Boundaries>('Gateway', 'all_boundaries'),
	]);
	const boundary = boundaries?.find(item => item.boundary.name === target.boundary);
	if (!boundary)
		throw new AutomationError(
			503,
			'WhatsApp da instância desconectado.',
			'boundary_unavailable'
		);
	if (!routing?.module) return invalid('Comando inválido.');
	const requireEnabled = () => {
		if (chatOnly) {
			try {
				assertChatMethod(routing.module!, routing.method, body);
			} catch (error) {
				throw new AutomationError(403, (error as Error).message, 'command_scope');
			}
		}
		if (!isEnabled(routing.module!, routing.method))
			throw new AutomationError(
				409,
				'Este comando está desligado na instância.',
				'command_disabled'
			);
	};
	requireEnabled();
	const boundaryInfo = {
		boundaryId: boundary.id,
		boundaryName: target.boundary,
		namespace: target.namespace,
	};
	const hydrate = (value: MessageReceived, depth = 0): MessageReceivedByGateway => ({
		...value,
		...boundaryInfo,
		timestamp: value.timestamp || Date.now(),
		quotedMessage:
			value.quotedMessage?.chatId === chatId && depth < 4
				? hydrate(value.quotedMessage, depth + 1)
				: undefined,
	});
	const [source, contacts] = await Promise.all([
		messageId ? readMessage(bridge, chatId, messageId) : undefined,
		Promise.all(
			mentions.map(id =>
				bridge.ask<ContactPayload | null>('Boundary', 'contact_info', { id })
			)
		),
	]);
	const reference = source ? hydrate(source) : undefined;
	const taggedContacts = contacts.filter((contact): contact is ContactPayload =>
		Boolean(contact?.id)
	);
	requireEnabled();
	// The API credential is distinct from any WhatsApp contact, including the host.
	const contact: ContactPayload = {
		id: 'kozz-automate',
		publicName: 'Kozz Automate',
		privateName: 'Kozz Automate',
		isBlocked: false,
		hostAdded: false,
		isGroup: false,
		isHostAccount: false,
	};
	const command: Command = {
		...routing,
		...boundaryInfo,
		taggedContacts,
		message: {
			...boundaryInfo,
			platform: 'other',
			chatId,
			id: reference?.id || randomUUID(),
			from: contact.id,
			to: chatId,
			contact,
			body,
			santizedBody: sanitized,
			taggedConctactFriendlyBody: body,
			fromHostAccount: false,
			timestamp: Date.now(),
			quotedMessage: reference,
			messageType: 'TEXT',
			isViewOnce: false,
			taggedContacts,
		},
	};
	const result = await (
		target.legacy
			? execution.run(grant, command, chatOnly)
			: executeOnTenant(grant.activationId, command, chatOnly)
	).catch(() => {
		throw new AutomationError(
			504,
			'O executor não confirmou o resultado.',
			'executor_unavailable',
			true
		);
	});
	if (result.status === 'unavailable')
		throw new AutomationError(
			503,
			'Comando não disponível na instância.',
			'command_unavailable'
		);
	if (result.status === 'rejected')
		throw new AutomationError(
			422,
			'O comando foi recusado pelas regras da instância.',
			'command_rejected'
		);
	if (result.status === 'failed')
		throw new AutomationError(
			502,
			'O comando terminou com erro.',
			'command_failed',
			true
		);
	return { command: routing.module, method: routing.method, ...result };
}
