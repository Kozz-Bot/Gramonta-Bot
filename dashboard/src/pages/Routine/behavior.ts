import { useEffect, useState, type FormEvent } from 'react';
import { activationApi, request } from '../../api';
type Config = {
	prompt: string;
	time: string;
	day: number | null;
	zone: string;
	actions: string[];
};
type State = {
	config: Config | null;
	due: number | null;
	running: boolean;
	history: { started: number; status: string; result: string; chats: string[] }[];
};
const defaults: Config = {
	prompt:
		'Mostre vendas explicitamente confirmadas ontem, negociações em aberto e orçamentos sem resposta. Avise se os dados forem insuficientes.',
	time: '08:00',
	zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	day: null,
	actions: [],
};
export function useRoutine({ id }: { id: string }) {
	const path = activationApi(id) + '/assistant/routine';
	const [data, set] = useState<State>();
	const [error, fail] = useState('');
	const [busy, lock] = useState(false);
	const [conversation, show] = useState('');
    useEffect(() => { if (conversation) document.getElementById("routine-chat")?.scrollIntoView?.({block:"nearest"}); }, [conversation]);
	const config = data?.config ?? defaults;
	useEffect(() => {
		if (data && !data.running) return;
		const controller = new AbortController();
		const timer = setTimeout(
			() =>
				request<State>(path, undefined, controller.signal)
					.then(set)
					.catch(e => {
						if (!controller.signal.aborted) fail(e.message);
					}),
			data ? 2500 : 0
		);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [path, data]);
	const update = async (body: object) => {
		lock(true);
		fail('');
		try {
			set(await request<State>(path, body));
		} catch (e) {
			fail((e as Error).message);
		} finally {
			lock(false);
		}
	};
	const save = (e: FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const values = new FormData(e.currentTarget);
		const actions = values.getAll('actions');
		if (
			actions.length &&
			!window.confirm(
				'Autorizar as ações marcadas sem nova confirmação nesta instância, inclusive ao rodar agora?'
			)
		)
			return;
		void update({
			op: 'save',
			prompt: values.get('prompt'),
			time: values.get('time'),
			zone: values.get('zone'),
			day: values.get('day') === '' ? null : Number(values.get('day')),
			actions,
		});
	};
	const [cursor, remember] = useState<{ chatId: string; before: string }>();
	const open = async (chatId: string, before?: string) => {
		show('Carregando…');
		fail('');
		lock(true);
		remember(undefined);
		try {
			const page = await request<{
				messages: { author?: string; body?: string; unavailable?: boolean }[];
				partial: boolean;
				nextCursor: string | null;
			}>(path + '/history', { chatId, before });
			if (page.nextCursor) remember({ chatId, before: page.nextCursor });
			show(
				[
					chatId,
					...page.messages.map(m =>
						m.unavailable
							? 'Mensagem indisponível'
							: (m.author || '') + ' · ' + (m.body || '[sem texto]')
					),
					page.partial ? 'Conteúdo parcial.' : '',
					page.nextCursor ? 'Há mensagens anteriores.' : 'Fim do histórico local.',
				]
					.filter(Boolean)
					.join('\n')
			);
		} catch (e) {
			show('');
			fail((e as Error).message);
		} finally {
			lock(false);
		}
	};
	const date = (t: number) =>
		new Date(t).toLocaleString('pt-BR', { timeZone: config.zone });
	return {
		data,
		config,
		error,
		save,
		busy: busy || data?.running,
		open,
		older: cursor ? () => open(cursor.chatId, cursor.before) : undefined,
		conversation,
		date,
		run: () => update({ op: 'run' }),
		toggle: () => update({ op: data?.due ? 'pause' : 'resume' }),
	};
}
