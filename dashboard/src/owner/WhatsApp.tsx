import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { MessageCircle } from 'lucide-react';
import { Button, Card, Header } from '../ui';
import { ConversationComposer, ConversationThread } from '../AssistantConversation';
import { OwnerApprovals, OwnerFeedback, useOwner } from './Workspace';
import { errorText, ownerRequest, when, type Target } from './api';

export function McpAddress({ endpoint }: { endpoint: string | null }) {
	const [feedback, setFeedback] = useState('');
	async function copy() {
		if (!endpoint) return;
		try {
			await navigator.clipboard.writeText(endpoint);
			setFeedback('Endereço MCP copiado.');
		} catch {
			setFeedback('Selecione o endereço para copiar.');
		}
	}
	return endpoint ? (
		<>
			<div className="assistant-endpoint">
				<input aria-label="Endereço MCP" readOnly value={endpoint} onFocus={event => event.currentTarget.select()} />
				<Button onClick={() => void copy()} aria-label="Copiar endereço MCP">Copiar</Button>
			</div>
			{feedback && <p role="status">{feedback}</p>}
		</>
	) : <p className="muted">Endereço MCP indisponível.</p>;
}

export function OwnerAssistant() {
	const owner = useOwner();
	const [input, setInput] = useState('');
	const [sending, setSending] = useState(false);
	const [endpoint, setEndpoint] = useState<string | null>(null);
	const history = owner?.state?.history;
	useEffect(() => {
		let active = true;
		void ownerRequest<{ endpoint: string | null }>('agents').then(value => {
			if (active) setEndpoint(value.endpoint);
		}).catch(() => {});
		return () => { active = false; };
	}, []);
	async function send(event: FormEvent) {
		event.preventDefault();
		if (!owner || !input.trim() || owner.busy) return;
		setSending(true);
		if (await owner.execute('chat', { input: input.trim() })) setInput('');
		setSending(false);
	}
	return (
		<>
			<OwnerFeedback />
			<div className="assistant-layout">
				<Card className="assistant-card assistant-chat">
					<h3><MessageCircle size={20} aria-hidden="true" /> Chat com a IA</h3>
					<ConversationThread messages={history} busy={sending} owner />
					<ConversationComposer draft={input} change={setInput} send={event => void send(event)} maxLength={12000} busy={owner?.busy} />
				</Card>
				<div className="assistant-side">
					<OwnerApprovals />
					<Card className="assistant-card">
						<h3>Agentes externos</h3>
						<p className="muted">Conecte um cliente com suporte a MCP remoto e OAuth.</p>
						<McpAddress endpoint={endpoint} />
						<Link to="/atividade/?aba=agentes">Gerenciar autorizações</Link>
					</Card>
				</div>
			</div>
		</>
	);
}

export function ChatSearch({ groups = false, select }: { groups?: boolean; select: (target: Target) => void }) {
	const [results, setResults] = useState<Target[]>();
	const [truncated, setTruncated] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function search(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		setBusy(true);
		setError('');
		try {
			const data = await ownerRequest<{ matches: Target[]; truncated: boolean }>('search', {
				query: String(fields.get('query')).trim(), kind: groups ? 'group' : fields.get('kind'),
			});
			setResults(data.matches);
			setTruncated(data.truncated);
		} catch (error) {
			setError(errorText(error));
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			<form className="owner-form" onSubmit={event => void search(event)}>
				<label>{groups ? 'Nome do grupo' : 'Nome ou número do WhatsApp'}<input name="query" required maxLength={120} /></label>
				{!groups && <label>Tipo de conversa<select name="kind"><option value="all">Todas</option><option value="group">Grupos</option><option value="contact">Contatos</option></select></label>}
				<div><Button variant="primary" type="submit" disabled={busy}>Buscar</Button></div>
			</form>
			{error && <p className="error" role="alert">{error}</p>}
			{results && (
				<ul className="owner-list">
					{results.map(item => <li className="owner-entry" key={item.id}><strong>{item.name}</strong><small className="muted">{item.id}</small><Button onClick={() => select(item)}>{groups ? 'Adicionar e ativar' : 'Selecionar'}</Button></li>)}
					{!results.length && <li className="muted">Nenhuma conversa encontrada.</li>}
				</ul>
			)}
			{truncated && <p className="muted">Refine a busca para encontrar outros resultados.</p>}
		</>
	);
}

type History = {
	messages: { id: string; author: string; timestamp: number; body: string; bodyTruncated: boolean; messageType: string }[];
	totalStored: number;
	nextOffset: number | null;
};
const localDate = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

function ChatDetail({ target }: { target: Target }) {
	const owner = useOwner();
	const [query, setQuery] = useState<{ start: string; end: string }>();
	const [history, setHistory] = useState<History>();
	const [error, setError] = useState('');
	const [loading, setLoading] = useState(false);
	const [body, setBody] = useState('');
	async function load(period: NonNullable<typeof query>, offset = 0) {
		setLoading(true);
		setError('');
		try {
			const page = await ownerRequest<History>('history', { chatId: target.id, ...period, offset, limit: 100 });
			setHistory(previous => offset && previous ? { ...page, messages: [...previous.messages, ...page.messages] } : page);
			setQuery(period);
		} catch (error) {
			setError(errorText(error));
		} finally {
			setLoading(false);
		}
	}
	function search(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		const start = new Date(String(fields.get('start')));
		const end = new Date(String(fields.get('end')));
		if (!(end.getTime() > start.getTime()) || end.getTime() - start.getTime() > 7 * 86400000) {
			setError('Escolha um intervalo de até sete dias.');
			return;
		}
		void load({ start: start.toISOString(), end: end.toISOString() });
	}
	const now = new Date();
	return (
		<Card className="owner-card">
			<h2>{target.name}</h2>
			<p className="muted">{target.id}</p>
			<Link to="/kozz-automate/?aba=gramonta" state={{ target }}>Usar nos comandos</Link>
			<form className="owner-form" onSubmit={search}>
				<label>A partir de<input type="datetime-local" name="start" defaultValue={localDate(new Date(now.getTime() - 86400000))} required /></label>
				<label>Até<input type="datetime-local" name="end" defaultValue={localDate(now)} required /></label>
				<div><Button type="submit" disabled={loading}>Consultar histórico</Button></div>
			</form>
			{error && <p className="error" role="alert">{error}</p>}
			{history && <>
				<h3>Histórico armazenado</h3>
				<p className="muted">{history.messages.length} de {history.totalStored} mensagens disponíveis no banco local.</p>
				<ul className="owner-list">{history.messages.map(message => <li className="owner-entry" key={message.id}><strong>{message.author}</strong><time className="muted">{when(message.timestamp)}</time><pre>{message.body || '[' + message.messageType + ']'}{message.bodyTruncated ? ' […]' : ''}</pre></li>)}</ul>
				{query && history.nextOffset !== null && <Button disabled={loading} onClick={() => void load(query, history.nextOffset!)}>Carregar próximas mensagens</Button>}
			</>}
			<form className="owner-form" onSubmit={event => {
				event.preventDefault();
				void owner?.execute('tool', { name: 'owner_send_message', args: { chatId: target.id, body } });
			}}>
				<label>Mensagem para {target.name}<textarea value={body} onChange={event => setBody(event.target.value)} maxLength={4000} required /></label>
				<div><Button variant="primary" type="submit" disabled={owner?.busy || !body.trim()}>Preparar mensagem</Button></div>
			</form>
		</Card>
	);
}

export function OwnerChats() {
	const [target, setTarget] = useState<Target>();
	return (
		<>
			<Header title="Conversas do Gramonta" />
			<OwnerFeedback />
			<div className="owner-grid">
				<Card className="owner-card"><h2>Buscar contato ou grupo</h2><ChatSearch select={setTarget} /></Card>
				{target ? <ChatDetail key={target.id} target={target} /> : <Card className="owner-card"><p>Selecione uma conversa para consultar o histórico ou preparar uma mensagem.</p></Card>}
			</div>
		</>
	);
}
