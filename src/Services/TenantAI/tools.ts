import type { TenantAction } from '../TenantActivation/dashboard-contracts';
import { AutomationError } from '../Automate/bridge';
import { parseCommandInput, validChat } from '../Automate/operations';

type Schema = { type: string; [key: string]: unknown };
const text = (description: string, maxLength = 4000): Schema => ({
	type: 'string',
	description,
	maxLength,
});
const chatId = text('JID exato da conversa na instância selecionada.', 100);
const limit = (maximum: number): Schema => ({
	type: 'integer',
	minimum: 1,
	maximum,
});
function tool(
	name: string,
	description: string,
	properties: Record<string, Schema> = {},
	required: string[] = [],
	writes = false
) {
	return {
		name,
		description,
		inputSchema: {
			type: 'object',
			properties,
			required,
			additionalProperties: false,
		},
		annotations: { readOnlyHint: !writes },
		writes,
	};
}

const tools = [
	tool(
		'whatsapp_find_chats',
		'Pesquisa conversas conhecidas pelo nome ou identificador, com a data da última mensagem local. Use um termo distintivo e desambigue homônimos.',
		{
			query: text('Filtra pelo nome ou pelo identificador da conversa.', 100),
			limit: limit(40),
		}
	),
	tool(
		'whatsapp_chat_history',
		'Lê as mensagens recentes do chat indicado no histórico local. Use para responder sobre o assunto atual de uma conversa.',
		{ chatId, limit: limit(30) },
		['chatId']
	),
	tool(
		'whatsapp_list_commands',
		'Lista os comandos do plano, seus métodos e estados.'
	),
	tool(
		'whatsapp_action_status',
		'Consulta o estado de uma ação deste agente.',
		{ id: text('ID retornado pela prévia da ação.', 43) },
		['id']
	),
	tool(
		'whatsapp_send_message',
		'Prepara a prévia de uma mensagem de texto. O cliente precisa aprovar antes do envio.',
		{ chatId, text: text('Texto exato que será enviado.') },
		['chatId', 'text'],
		true
	),
	tool(
		'whatsapp_send_poll',
		'Prepara a prévia de uma enquete. O cliente precisa aprovar antes do envio.',
		{
			chatId,
			question: text('Título da enquete.', 256),
			options: {
				type: 'array',
				items: text('Opção da enquete.', 100),
				minItems: 2,
				maxItems: 12,
			},
		},
		['chatId', 'question', 'options'],
		true
	),
	tool(
		'whatsapp_run_command',
		'Prepara a execução de um comando habilitado. O cliente aprova a prévia. Use messageId para citar uma mensagem do mesmo chat.',
		{
			chatId,
			command: text('Comando na sintaxe do WhatsApp, por exemplo !ping.', 4000),
			messageId: text('Identificador da mensagem citada.', 160),
			mentionedContactIds: {
				type: 'array',
				items: text('JID do contato mencionado.', 100),
				maxItems: 20,
			},
		},
		['chatId', 'command'],
		true
	),
];

export const definitions = (writes: boolean) =>
	tools
		.filter(tool => writes || !tool.writes)
		.map(({ writes, ...exposed }) => exposed);

export const invalid = (message = 'Argumentos inválidos.') =>
	new AutomationError(400, message, 'invalid_arguments');
export function argumentsFor(
	name: string,
	value: unknown,
	writes: boolean
): Record<string, unknown> {
	const definition = tools.find(
		tool => tool.name === name && (!tool.writes || writes)
	);
	if (!definition)
		throw new AutomationError(
			403,
			'O agente não tem acesso a essa ferramenta.',
			'tool_forbidden'
		);
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
	const args = value as Record<string, unknown>;
	const { properties, required } = definition.inputSchema;
	if (
		Object.keys(args).some(key => !Object.hasOwn(properties, key)) ||
		required.some(key => !Object.hasOwn(args, key))
	)
		throw invalid();
	const valid = (value: unknown, schema: Schema): boolean => {
		if (schema.type === 'string')
			return (
				typeof value === 'string' &&
				value.trim().length > 0 &&
				value.length <= Number(schema.maxLength)
			);
		if (schema.type === 'integer')
			return (
				typeof value === 'number' &&
				Number.isInteger(value) &&
				value >= Number(schema.minimum) &&
				value <= Number(schema.maximum)
			);
		return (
			Array.isArray(value) &&
			value.length >= Number(schema.minItems ?? 0) &&
			value.length <= Number(schema.maxItems) &&
			value.every(entry => valid(entry, schema.items as Schema))
		);
	};
	if (Object.entries(args).some(([key, value]) => !valid(value, properties[key])))
		throw invalid();
	return args;
}

export type ProposedAction =
	| { kind: 'text'; chatId: string; body: string }
	| { kind: 'poll'; chatId: string; name: string; options: string[] }
	| { kind: 'command'; input: ReturnType<typeof parseCommandInput> };

export function proposal(name: string, args: Record<string, unknown>) {
	const chatId = validChat(args.chatId);
	if (name === 'whatsapp_send_message') {
		const body = String(args.text);
		return { action: { kind: 'text', chatId, body } as const, preview: body };
	}
	if (name === 'whatsapp_send_poll') {
		const options = (args.options as string[]).map(value => value.trim());
		if (new Set(options).size !== options.length)
			throw invalid('Use opções diferentes na enquete.');
		const name = String(args.question).trim();
		return {
			action: { kind: 'poll', chatId, name, options } as const,
			preview: [name, ...options].join('\n'),
		};
	}
	const input = parseCommandInput(args);
	const preview = [
		input.body,
		...(input.messageId ? ['Mensagem citada ' + input.messageId] : []),
		...(input.mentions.length ? ['Menções ' + input.mentions.join(', ')] : []),
	].join('\n');
	return { action: { kind: 'command', input } as const, preview };
}

export function resultStatus(
	result: unknown,
	action: ProposedAction
): Pick<TenantAction, 'status' | 'detail'> {
	if (action.kind === 'command') {
		const outcome = (result as { outcome?: { success: boolean; status?: string } })
			?.outcome;
		if (outcome?.status === 'uncertain')
			return {
				status: 'uncertain',
				detail: 'O comando não teve resultado confirmado.',
			};
		if (outcome?.success === false)
			return {
				status: 'failed',
				detail: 'O comando informou que a operação falhou.',
			};
		return {
			status: 'completed',
			detail: 'Comando executado. A resposta pode aparecer na conversa.',
		};
	}
	if (!(result as { submitted?: boolean })?.submitted)
		return { status: 'uncertain', detail: 'O WhatsApp não confirmou a submissão.' };
	return {
		status: 'completed',
		detail: 'Submetido ao WhatsApp. Consulte a conversa para verificar a entrega.',
	};
}
