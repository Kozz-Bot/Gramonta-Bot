import type { MessageObj } from 'kozz-module-maker/dist/Message';

// Match the gateway's routing spelling without normalizing the arguments.
const commandName = (value: string) =>
	value
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '');

// The gateway normalizes command/query for routing. Preserve opaque URL paths,
// IDs and signatures from the original body only for the expected command.
// Synthetic invocations without that body retain their structured arguments.
export const originalCommandQuery = (
	requester: Pick<MessageObj, 'message' | 'rawCommand'>,
	command: string,
	method?: string
): string => {
	const fallback = method
		? requester.rawCommand?.immediateArg
		: requester.rawCommand?.query;
	const original = requester.message.body?.match(
		/^\s*[!/]([^\s]+)(?:\s+([\s\S]*))?$/
	);
	if (!original || commandName(original[1]) !== commandName(command))
		return fallback?.trim() || '';
	const query = (original[2] || '').trim();
	if (!method) return query;
	const subcommand = query.match(/^(\S+)(?:\s+([\s\S]*))?$/);
	if (!subcommand || commandName(subcommand[1]) !== commandName(method))
		return fallback?.trim() || '';
	return (subcommand[2] || '').trim();
};
