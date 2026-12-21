import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
	Check,
	ChevronRight,
	Copy,
	MessageCircle,
	Plug,
	Save,
	Trash2,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router';
import { activationApi, instancePath, request, type InstanceDetails } from '../api';
import { Badge, Button, Card } from '../ui';
import { OwnerAssistant } from '../owner/WhatsApp';
import { ConversationComposer, ConversationThread } from '../AssistantConversation';
import type {
	TenantAction,
	TenantAiState,
} from '../../../src/Services/TenantActivation/dashboard-contracts';

type Update = (state: TenantAiState) => void;
type Activity = Pick<TenantAiState, 'actions' | 'agents' | 'savedConversations'>;
const states = {
	pending: 'Aguardando aprovação',
	running: 'Executando…',
	completed: 'Concluída',
	failed: 'Falhou',
	uncertain: 'Sem confirmação',
	cancelled: 'Recusada',
	expired: 'Expirada',
};
const labels = { text: 'Mensagem', poll: 'Enquete', command: 'Comando' };
const readError = (error: unknown) =>
	error instanceof Error ? error.message : 'Tente novamente.';

const aiStates: Record<InstanceDetails['aiStatus'], string> = {
	active: 'IA ativa',
	not_included: 'Sem IA',
	pending: 'IA aguardando pagamento',
	expired: 'IA vencida',
};

function ActionDetails({ action }: { action: TenantAction }) {
	return (
		<div className="assistant-action-details">
			<div className="assistant-destination">
				<span>Destino no WhatsApp</span>
				<strong>{action.chatName || action.chatId}</strong>
				<small>
					{action.source}
					{action.chatName ? ' · ' + action.chatId : ''}
				</small>
			</div>
			<pre>{action.preview}</pre>
			{action.detail && <p className="muted">{action.detail}</p>}
		</div>
	);
}

function DeleteConfirmation({
	busy,
	onClick,
}: {
	busy: boolean;
	onClick: () => void;
}) {
	return (
		<Button
			className="assistant-icon-button"
			disabled={busy}
			onClick={onClick}
			aria-label="Excluir confirmação"
			title="Excluir confirmação"
		>
			<Trash2 size={15} aria-hidden="true" />
		</Button>
	);
}

function Approval({
	action,
	busy,
	onDecision,
	onDelete,
}: {
	action: TenantAction;
	busy: boolean;
	onDecision: (accept: boolean) => void;
	onDelete: () => void;
}) {
	return (
		<li className="assistant-action">
			<div className="assistant-row">
				<strong>{labels[action.kind]}</strong>
				<div className="assistant-action-controls">
					<Badge tone={action.status === 'pending' ? 'active' : 'neutral'}>
						{states[action.status]}
					</Badge>
					{action.status === 'pending' && (
						<DeleteConfirmation busy={busy} onClick={onDelete} />
					)}
				</div>
			</div>
			<ActionDetails action={action} />
			{action.status === 'pending' && (
				<div className="form-actions">
					<Button variant="primary" disabled={busy} onClick={() => onDecision(true)}>
						{action.kind === 'command' ? 'Autorizar comando' : 'Enviar ao WhatsApp'}
					</Button>
					<Button disabled={busy} onClick={() => onDecision(false)}>
						Recusar
					</Button>
				</div>
			)}
		</li>
	);
}

function ActionReceipt({
	action,
	busy,
	onDelete,
}: {
	action: TenantAction;
	busy: boolean;
	onDelete: () => void;
}) {
	const title = `${labels[action.kind]} para ${action.chatName || action.chatId}`;
	return (
		<li className="assistant-receipt-row">
			<details className="assistant-receipt">
				<summary>
					<span className="assistant-receipt-title" title={title}>
						{title}
					</span>
					<Badge tone={action.status === 'completed' ? 'active' : 'neutral'}>
						{states[action.status]}
					</Badge>
					<ChevronRight size={16} aria-hidden="true" />
				</summary>
				<ActionDetails action={action} />
			</details>
			<DeleteConfirmation busy={busy} onClick={onDelete} />
		</li>
	);
}

function Confirmations({
	actions,
	busy,
	onDecision,
	onDelete,
}: {
	actions: TenantAction[];
	busy: boolean;
	onDecision: (id: string, accept: boolean) => void;
	onDelete: (id: string) => void;
}) {
	const pending = actions.filter(action => action.status === 'pending');
	const running = actions.filter(action => action.status === 'running');
	const history = actions.filter(
		action => action.status !== 'pending' && action.status !== 'running'
	);

	return (
		<Card
			className="assistant-card assistant-confirmations"
			aria-labelledby="assistant-actions"
		>
			<h3 id="assistant-actions" tabIndex={-1}>
				Confirmações do WhatsApp
			</h3>
			{!pending.length && (
				<p className="muted" role="status">
					Nenhuma ação pendente.
				</p>
			)}
			{(pending.length > 0 || running.length > 0) && (
				<ul className="assistant-actions" aria-label="Ações em andamento">
					{[...pending, ...running].map(action => (
						<Approval
							key={action.id}
							action={action}
							busy={busy}
							onDecision={accept => onDecision(action.id, accept)}
							onDelete={() => onDelete(action.id)}
						/>
					))}
				</ul>
			)}
			{history.length > 0 && (
				<>
					<hr className="assistant-separator" />
					<h4>Histórico</h4>
					<ul className="assistant-actions" aria-label="Histórico de ações">
						{history.map(action => (
							<ActionReceipt
								key={action.id}
								action={action}
								busy={busy}
								onDelete={() => onDelete(action.id)}
							/>
						))}
					</ul>
				</>
			)}
		</Card>
	);
}

function ExternalAgents({
	data,
	base,
	update,
}: {
	data: TenantAiState;
	base: string;
	update: Update;
}) {
	const [copied, setCopied] = useState(false);
	const [selected, setSelected] = useState<string>();
	const [busy, setBusy] = useState(false);
	const [feedback, setFeedback] = useState('');
	async function copy() {
		if (!data.mcpUrl) return;
		try {
			await navigator.clipboard.writeText(data.mcpUrl);
			setCopied(true);
			setFeedback('Endereço MCP copiado.');
		} catch {
			setCopied(false);
			setFeedback('Selecione o endereço para copiar.');
		}
	}
	async function revoke(id: string) {
		setBusy(true);
		setFeedback('');
		try {
			update(
				await request<TenantAiState>(
					base + '/agents/' + encodeURIComponent(id) + '/revoke',
					{}
				)
			);
			setSelected(undefined);
			setFeedback('Conexão revogada.');
		} catch (error) {
			setFeedback(readError(error));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Card
			className="assistant-card assistant-external"
			aria-labelledby="assistant-mcp"
		>
			<h3 id="assistant-mcp">
				<Plug size={18} aria-hidden="true" /> Agentes externos
			</h3>
			<p className="muted">Conecte um cliente com suporte a MCP remoto e OAuth.</p>
			{data.mcpUrl ? (
				<>
					<div className="assistant-endpoint">
						<input
							type="text"
							aria-label="Endereço MCP"
							readOnly
							value={data.mcpUrl}
							onFocus={event => event.currentTarget.select()}
						/>
						<Button
							className="assistant-copy"
							aria-label="Copiar endereço MCP"
							title="Copiar endereço MCP"
							onClick={() => void copy()}
						>
							{copied ? (
								<Check size={17} aria-hidden="true" />
							) : (
								<Copy size={17} aria-hidden="true" />
							)}
						</Button>
					</div>
				</>
			) : (
				<p className="muted">O endereço MCP está indisponível no momento.</p>
			)}
			{feedback && <p role="status">{feedback}</p>}
			{data.agents.length > 0 && (
				<ul className="assistant-agents" aria-label="Conexões autorizadas">
					{data.agents.map(agent => (
						<li key={agent.id}>
							<strong>{agent.name}</strong>
							<small className="muted">{new URL(agent.callback).host}</small>
							<small className="muted">
								{agent.canRequestActions
									? 'Consultas e pedidos de ação'
									: 'Somente consultas'}{' '}
								· Até {new Date(agent.expiresAt).toLocaleDateString('pt-BR')}
							</small>
							{selected === agent.id ? (
								<div className="form-actions">
									<Button
										variant="primary"
										disabled={busy}
										onClick={() => void revoke(agent.id)}
									>
										Confirmar revogação
									</Button>
									<Button disabled={busy} onClick={() => setSelected(undefined)}>
										Cancelar
									</Button>
								</div>
							) : (
								<Button disabled={busy} onClick={() => setSelected(agent.id)}>
									Revogar conexão
								</Button>
							)}
						</li>
					))}
				</ul>
			)}
		</Card>
	);
}

function AssistantContent({ instance }: { instance: InstanceDetails }) {
	const base = activationApi(instance.activation.id) + '/assistant';
	const [data, setData] = useState<TenantAiState>();
	const [draft, setDraft] = useState('');
	const [pendingInput, setPendingInput] = useState('');
	const [busy, setBusy] = useState('');
	const [error, setError] = useState('');
	const [reloading, setReloading] = useState(0);
	const [showConfirmation, setShowConfirmation] = useState(false);
	const mutation = useRef(false);
	const revision = useRef(0);
	useEffect(() => {
		const controller = new AbortController();
		let reading = false;
		const refresh = async (initial = false) => {
			if (reading || (!initial && document.hidden)) return;
			reading = true;
			const startedAt = revision.current;
			try {
				if (initial) {
					const current = await request<TenantAiState>(
						base,
						undefined,
						controller.signal
					);
					if (!mutation.current && startedAt === revision.current) setData(current);
				} else {
					const current = await request<Activity>(
						base + '/activity',
						undefined,
						controller.signal
					);
					if (!mutation.current && startedAt === revision.current)
						setData(previous => previous && { ...previous, ...current });
				}
			} catch (error) {
				if (initial && !controller.signal.aborted) setError(readError(error));
			} finally {
				reading = false;
			}
		};
		void refresh(true);
		const interval = window.setInterval(() => void refresh(), 5000);
		return () => {
			controller.abort();
			window.clearInterval(interval);
		};
	}, [base, reloading]);
	useEffect(() => {
		if (!showConfirmation) return;
		document.getElementById('assistant-actions')?.focus();
		setShowConfirmation(false);
	}, [showConfirmation]);

	const update: Update = next => {
		revision.current++;
		setData(next);
	};
	async function act(path: string, payload: object) {
		setError('');
		setBusy(path);
		mutation.current = true;
		revision.current++;
		try {
			const next = await request<TenantAiState>(base + path, payload);
			update(next);
			if (
				path === '/chat' &&
				next.actions.some(action => action.status === 'pending')
			)
				setShowConfirmation(true);
			return true;
		} catch (error) {
			setError(readError(error));
			return false;
		} finally {
			mutation.current = false;
			setBusy('');
		}
	}
	async function send(event: FormEvent) {
		event.preventDefault();
		const input = draft.trim();
		if (!input || busy) return;
		setPendingInput(input);
		setDraft('');
		if (!(await act('/chat', { input }))) setDraft(input);
		setPendingInput('');
	}
	function switchConversation(path: string) {
		if (
			data?.messages.length &&
			!data.conversationId &&
			!window.confirm('Descartar a conversa atual sem salvar?')
		)
			return;
		void act(path, {}).then(changed => {
			if (changed) setDraft('');
		});
	}
	if (!data)
		return (
			<Card className="assistant-card">
				{error ? (
					<>
						<p role="alert" className="error">
							{error}
						</p>
						<div>
							<Button
								onClick={() => {
									setError('');
									setReloading(value => value + 1);
								}}
							>
								Tentar novamente
							</Button>
						</div>
					</>
				) : (
					<p role="status">Carregando assistente…</p>
				)}
			</Card>
		);
	return (
		<>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			<div className="assistant-layout">
				<Card
					className="assistant-card assistant-chat"
					aria-labelledby="assistant-chat"
				>
					<header className="assistant-row assistant-chat-head">
						<h3 id="assistant-chat">
							<MessageCircle size={20} aria-hidden="true" /> Chat com a IA
						</h3>
						{data.messages.length > 0 && (
							<div className="assistant-chat-controls">
								{data.conversationId ? (
									<Badge tone="active">Salva</Badge>
								) : (
									<Button
										disabled={Boolean(busy)}
										onClick={() => void act('/conversations/save', {})}
									>
										<Save size={15} aria-hidden="true" /> Salvar conversa
									</Button>
								)}
								<Button
									disabled={Boolean(busy)}
									onClick={() => switchConversation('/reset')}
								>
									Nova conversa
								</Button>
							</div>
						)}
					</header>
					{data.savedConversations.length > 0 && (
						<div className="assistant-saved">
							<select
								aria-label="Conversas salvas"
								disabled={Boolean(busy)}
								value={data.conversationId ?? ''}
								onChange={event =>
									switchConversation(
										'/conversations/' +
											encodeURIComponent(event.target.value) +
											'/open'
									)
								}
							>
								<option value="" disabled>
									Conversas salvas
								</option>
								{data.savedConversations.map(item => (
									<option key={item.id} value={item.id}>
										{item.title}
									</option>
								))}
							</select>
						</div>
					)}
					{(data.assistantAvailable || data.messages.length > 0) && (
						<ConversationThread messages={data.messages} pendingInput={pendingInput} busy={busy === '/chat'} />
					)}
					{data.assistantAvailable ? (
						<ConversationComposer draft={draft} change={setDraft} send={event => void send(event)} maxLength={6000} busy={Boolean(busy)} />
					) : (
						<p className="muted">O assistente está indisponível no momento.</p>
					)}
				</Card>
				<div className="assistant-side">
					<Confirmations
						actions={data.actions}
						busy={Boolean(busy)}
						onDecision={(id, accept) => void act('/actions/' + id, { accept })}
						onDelete={id => {
							void act('/actions/' + id + '/dismiss', {}).then(removed => {
								if (removed) setShowConfirmation(true);
							});
						}}
					/>
					<ExternalAgents data={data} base={base} update={update} />
				</div>
			</div>
		</>
	);
}

export function Assistant({ instances, isOwner }: { instances: InstanceDetails[]; isOwner: boolean }) {
	const [params, setParams] = useSearchParams();
	const ownerMode = isOwner && (!instances.length || params.get('modo') === 'proprietario');
	const [selection, select] = useState(
		() =>
			instances.find(item => item.aiStatus === 'active')?.activation.id ??
			instances[0]?.activation.id ??
			''
	);
	const instance = instances.find(item => item.activation.id === selection) ?? instances[0];
	function setMode(owner: boolean) {
		const next = new URLSearchParams(params);
		if (owner) next.set('modo', 'proprietario');
		else next.delete('modo');
		setParams(next, { replace: true, preventScrollReset: true });
	}
	return (
		<section
			className="overview-assistant"
			aria-labelledby="overview-assistant-title"
		>
			<div className="section-heading assistant-heading">
				<h2 id="overview-assistant-title">Assistente de IA</h2>
				{instance && !ownerMode && (
					<label>
						Instância do WhatsApp
						<select
							value={instance.activation.id}
							onChange={event => select(event.target.value)}
						>
							{instances.map(item => (
								<option key={item.activation.id} value={item.activation.id}>
									{item.activation.whatsappNumber} · {aiStates[item.aiStatus]}
								</option>
							))}
						</select>
					</label>
				)}
				{isOwner && instance && (
					<label>
						Modo do assistente
						<select value={ownerMode ? 'owner' : 'tenant'} onChange={event => setMode(event.target.value === 'owner')}>
							<option value="tenant">Ferramentas da instância</option>
							<option value="owner">Ferramentas do proprietário</option>
						</select>
					</label>
				)}
			</div>
			{ownerMode ? <OwnerAssistant /> : instance?.aiStatus === 'active' ? (
				<AssistantContent key={instance.activation.id} instance={instance} />
			) : (
				<Card className="assistant-card">
					<p>
						{instance
							? 'Ative o adicional de IA nesta instância para usar o chat e conectar agentes.'
							: 'Cadastre uma instância com o adicional de IA para começar.'}
					</p>
					<div>
						<Link
							className="button secondary"
							to={
								instance ? instancePath(instance.activation.id) : '/instancias/nova/'
							}
						>
							{instance ? 'Ver instância' : 'Nova instância'}
						</Link>
					</div>
				</Card>
			)}
		</section>
	);
}
