import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Button, Card, Header, Badge } from '../ui';
import { ChatSearch, McpAddress } from './WhatsApp';
import { OwnerApprovals, OwnerFeedback, useOwner } from './Workspace';
import { errorText, ownerRequest, when, type Pending, type Target } from './api';

function parseArg(raw: string, type: string) {
	function scalar(value: string) {
		if (type.startsWith('number')) {
			const number = Number(value);
			if (!Number.isFinite(number) || !value) throw new Error('Preencha os campos numéricos com números válidos.');
			return number;
		}
		if (type.startsWith('boolean')) {
			if (!['true', 'false'].includes(value)) throw new Error('Use true ou false nos campos booleanos.');
			return value === 'true';
		}
		return value;
	}
	return type.includes('[]') ? raw.split(',').map(value => scalar(value.trim())) : scalar(raw);
}

export function OwnerAutomations() {
	const owner = useOwner();
	const location = useLocation();
	const [target, setTarget] = useState<Target | undefined>(location.state?.target);
	const [moduleName, setModule] = useState('');
	const [methodName, setMethod] = useState('');
	const [error, setError] = useState('');
	const data = owner?.state;
	const module = data?.modules.find(item => item.name === moduleName) ?? data?.modules[0];
	const method = module?.methods.find(item => item.method === methodName) ?? module?.methods[0];
	const self = { id: data?.selfChatId ?? '', name: 'Chat comigo mesmo' };
	const destination = target ?? self;
	function prepare(name: string, args: object) {
		void owner?.execute('tool', { name, args });
	}
	function command(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!module || !method) return;
		const fields = new FormData(event.currentTarget);
		setError('');
		try {
			const args = Object.fromEntries(Object.entries(method.args ?? {}).flatMap(([name, type]) => {
				const raw = String(fields.get('arg-' + name) ?? '').trim();
				return !raw && type.endsWith('?') ? [] : [[name, parseArg(raw, type)]];
			}));
			prepare('owner_execute_command', {
				module: module.name, method: method.method, chatId: destination.id,
				immediateArg: fields.get('immediateArg'), namedArgs: JSON.stringify(args),
			});
		} catch (error) {
			setError(errorText(error));
		}
	}
	return (
		<section className="owner-stack" aria-label="Ferramentas do Gramonta">
			<OwnerFeedback />
			{!data && !owner?.error && <p role="status">Carregando ferramentas…</p>}
			{data && <>
				<div className="owner-grid">
					<Card className="owner-card">
						<h2>Posts periódicos</h2>
						<Badge tone={data.posts.enabled ? 'active' : 'neutral'}>{data.posts.enabled ? 'Em execução' : 'Pausados'}</Badge>
						<p className="muted">Pausar ou retomar afeta todos os grupos selecionados.</p>
						<Button disabled={owner?.busy || !data.posts.groups.length} onClick={() => prepare('owner_execute_command', {
							module: 'autostatus', method: data.posts.enabled ? 'parar' : 'iniciar',
							chatId: self.id, immediateArg: '', namedArgs: '{}',
						})}>{data.posts.enabled ? 'Pausar todos os envios' : 'Retomar envios'}</Button>
						<ul className="owner-list">
							{data.posts.groups.map(group => <li key={group.id} className="owner-entry"><strong>{group.name}</strong><small>{group.id}</small><Button disabled={owner?.busy} onClick={() => prepare('owner_set_periodic_posts', { chatId: group.id, enabled: false })}>Remover</Button></li>)}
						</ul>
					</Card>
					<Card className="owner-card">
						<h2>Adicionar grupo</h2>
						<p className="muted">Adicionar e ativar também retoma os outros grupos selecionados.</p>
						<ChatSearch groups select={group => prepare('owner_set_periodic_posts', { chatId: group.id, enabled: true })} />
					</Card>
				</div>
				<div className="owner-grid">
					<Card className="owner-card">
						<h2>Executar comandos do Gramonta</h2>
						<form className="owner-form" onSubmit={command}>
							<label>Módulo<select value={module?.name ?? ''} onChange={event => { setModule(event.target.value); setMethod(''); }}>{data.modules.map(item => <option key={item.name}>{item.name}</option>)}</select></label>
							<label>Comando<select value={method?.method ?? ''} onChange={event => setMethod(event.target.value)}>{module?.methods.map(item => <option key={item.method}>{item.method}</option>)}</select></label>
							<label>Texto do comando<textarea name="immediateArg" maxLength={4000} /></label>
							<div className="owner-form" key={module?.name + '/' + method?.method}>
								{Object.entries(method?.args ?? {}).map(([name, type]) => <label key={name}>{name} ({type})<input name={'arg-' + name} required={!type.endsWith('?')} /></label>)}
							</div>
							{error && <p className="error" role="alert">{error}</p>}
							<div><Button type="submit" variant="primary" disabled={!method || owner?.busy}>Revisar execução</Button></div>
						</form>
					</Card>
					<Card className="owner-card">
						<h2>Destino dos resultados</h2>
						<strong>{destination.name}</strong><small className="muted">{destination.id}</small>
						{target && <Button onClick={() => setTarget(undefined)}>Usar chat comigo mesmo</Button>}
						<ChatSearch select={setTarget} />
						<p className="muted">Use o WhatsApp com o arquivo anexado para comandos de mídia.</p>
					</Card>
				</div>
			</>}
		</section>
	);
}

type Agent = {
	id: string; name: string; clientId: string; expiresAt: number;
	approvalMode: 'manual' | 'automatic'; policyVersion: number;
	permissions: { scopes: string[]; chats: string[]; commands: string[] };
};
type AgentAction = Pending & {
	agentName: string; imageBase64?: string;
	media?: { mimeType: string; mediaBase64: string; fileName: string };
};

function AgentPolicy({ agent, save, busy }: { agent: Agent; save: (body: object) => void; busy: boolean }) {
	const [mode, setMode] = useState(agent.approvalMode);
	const hasCommands = agent.permissions.scopes.includes('whatsapp.commands');
	const [all, setAll] = useState(agent.permissions.commands.includes('*'));
	const consent = mode === 'automatic' || (all && !agent.permissions.commands.includes('*'));
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const values = new FormData(event.currentTarget);
		save({
			id: agent.id, expectedVersion: agent.policyVersion, approvalMode: mode, allCommands: all,
			commands: String(values.get('commands') ?? '').split(/\s+/).filter(Boolean),
			confirmation: values.get('confirmation'), understood: values.has('understood'),
		});
	}
	return (
		<form className="owner-form" onSubmit={submit}>
			<label>Modo de aprovação<select value={mode} onChange={event => setMode(event.target.value === 'automatic' ? 'automatic' : 'manual')}><option value="manual">Aprovação por ação</option><option value="automatic">Autônomo</option></select></label>
			{hasCommands && <>
				<label className="check-option"><input type="checkbox" checked={all} disabled={!agent.permissions.chats.includes('*')} onChange={event => setAll(event.target.checked)} /> Autorizar todos os métodos atuais e futuros</label>
				{!all && <label>Métodos permitidos<textarea name="commands" defaultValue={agent.permissions.commands.filter(value => value !== '*').join('\n')} required rows={4} /></label>}
			</>}
			{consent && <>
				<label className="check-option"><input name="understood" type="checkbox" required /> Revisei as permissões e os efeitos deste acesso.</label>
				<label>Digite AUTORIZAR<input name="confirmation" pattern="AUTORIZAR" required /></label>
			</>}
			<div><Button variant="primary" type="submit" disabled={busy}>Salvar autorização</Button></div>
		</form>
	);
}

function MediaPreview({ action }: { action: AgentAction }) {
	const { media } = action;
	return (
		<>
			{action.imageBase64 && <img alt="Imagem que será aplicada ao grupo" src={'data:image/jpeg;base64,' + action.imageBase64} />}
			{media && <>
				{['image/jpeg', 'image/png', 'image/gif', 'image/webp'].includes(media.mimeType) && <img alt="Arquivo que será enviado" src={'data:' + media.mimeType + ';base64,' + media.mediaBase64} />}
				{media.mimeType.startsWith('audio/') && <audio controls preload="none" src={'data:' + media.mimeType + ';base64,' + media.mediaBase64} />}
				{media.mimeType.startsWith('video/') && <video controls preload="none" src={'data:' + media.mimeType + ';base64,' + media.mediaBase64} />}
				<a download={media.fileName} href={'data:application/octet-stream;base64,' + media.mediaBase64}>Baixar arquivo para conferir</a>
			</>}
		</>
	);
}

function OwnerAgents() {
	const [data, setData] = useState<{ endpoint: string | null; agents: Agent[]; pending: AgentAction[] }>();
	const [error, setError] = useState('');
	const [feedback, setFeedback] = useState('');
	const [edit, setEdit] = useState('');
	const [busy, setBusy] = useState(false);
	async function load() {
		try {
			setData(await ownerRequest<NonNullable<typeof data>>('agents'));
		} catch (error) { setError(errorText(error)); }
	}
	useEffect(() => { void load(); }, []);
	async function apply(path: string, body: object, message: string) {
		setBusy(true);
		setError('');
		setFeedback('');
		try {
			const result = await ownerRequest<{ status?: string }>('agents/' + path, body);
			setFeedback(path === 'approve' && result.status !== 'rejected' ? 'Ação processada. Confira o resultado no WhatsApp.' : message);
			setEdit('');
		} catch (error) { setError(errorText(error)); }
		finally {
			await load();
			setBusy(false);
		}
	}
	return (
		<Card className="owner-card">
			<h2>Agentes externos do Gramonta</h2>
			<p className="muted">Conecte um cliente MCP remoto e confirme as permissões no WhatsApp.</p>
			<McpAddress endpoint={data?.endpoint ?? null} />
			<div><Button disabled={busy} onClick={() => { setError(''); void load(); }}>Atualizar solicitações</Button></div>
			{feedback && <p role="status">{feedback}</p>}
			{error && <p className="error" role="alert">{error}</p>}
			<h3>Acessos ativos</h3>
			<ul className="owner-list">
				{data?.agents.map(agent => <li key={agent.id} className="owner-entry">
					<strong>{agent.name}</strong>
					<small>{agent.clientId} · Até {when(agent.expiresAt)}</small>
					<Badge tone={agent.approvalMode === 'automatic' ? 'active' : 'neutral'}>{agent.approvalMode === 'automatic' ? 'Autônomo' : 'Aprovação por ação'}</Badge>
					<dl className="owner-permissions"><dt>Escopos</dt><dd>{agent.permissions.scopes.join(', ')}</dd><dt>Conversas</dt><dd>{agent.permissions.chats.join(', ')}</dd><dt>Métodos</dt><dd>{agent.permissions.commands.includes('*') ? 'Todos os métodos' : agent.permissions.commands.join(', ') || 'Nenhum'}</dd></dl>
					<div className="form-actions">
						<Button disabled={busy} onClick={() => setEdit(edit === agent.id ? '' : agent.id)}>{edit === agent.id ? 'Cancelar' : 'Configurar autorização'}</Button>
						<Button disabled={busy} onClick={() => { if (window.confirm('Revogar o acesso de ' + agent.name + '?')) void apply('revoke', { id: agent.id }, 'Acesso revogado.'); }}>Revogar acesso</Button>
					</div>
					{edit === agent.id && <AgentPolicy key={agent.id + '/' + agent.policyVersion} agent={agent} busy={busy} save={body => void apply('policy', body, 'Autorização atualizada.')} />}
				</li>)}
			</ul>
			{data && !data.agents.length && <p className="muted">Nenhum agente autorizado.</p>}
			<h3>Ações aguardando aprovação</h3>
			{data && !data.pending.length && <p className="muted">Nenhuma ação pendente.</p>}
			<ul className="owner-list">
				{data?.pending.map(action => <li key={action.id} className="owner-entry">
					<strong>{action.agentName}</strong><pre>{action.preview}</pre><MediaPreview action={action} />
					<small>Expira em {when(action.expiresAt)}</small>
					<div className="form-actions"><Button variant="primary" disabled={busy} onClick={() => void apply('approve', { id: action.id, accept: true }, '')}>Aceitar e executar</Button><Button disabled={busy} onClick={() => void apply('approve', { id: action.id, accept: false }, 'Ação recusada.')}>Recusar</Button></div>
				</li>)}
			</ul>
		</Card>
	);
}

const auditTypes: Record<string, string> = {
	owner_send_message: 'Envio de mensagem', owner_execute_command: 'Execução de comando',
	owner_set_periodic_posts: 'Posts periódicos', mcp_policy: 'Permissão de agente', mcp_revoke: 'Revogação de agente',
};
const auditStatus: Record<string, string> = {
	started: 'Iniciada', completed: 'Concluída', not_completed: 'Não concluída',
	failed_or_unknown: 'Falha ou resultado incerto', autonomy_enabled: 'Autonomia autorizada',
	approval_required: 'Aprovação por ação ativada',
};

export function OwnerActivity() {
	const owner = useOwner();
	const [params] = useSearchParams();
	const agents = params.get('aba') === 'agentes';
	const [whatsapp, setWhatsapp] = useState<{ ready: boolean; connected: boolean; registered: boolean; hasQr: boolean }>();
	async function refresh() {
		void owner?.reload();
		try { setWhatsapp(await ownerRequest<NonNullable<typeof whatsapp>>('whatsapp')); }
		catch { setWhatsapp(undefined); }
	}
	useEffect(() => { if (!agents) void refresh(); }, [agents]);
	const data = owner?.state;
	return (
		<>
			<Header title="Ações e atividade">{!agents && <Button onClick={() => void refresh()}>Atualizar</Button>}</Header>
			<nav className="form-actions" aria-label="Atividade do proprietário">
				<Link className={'button ' + (!agents ? 'primary' : 'secondary')} to="/atividade/">Atividade</Link>
				<Link className={'button ' + (agents ? 'primary' : 'secondary')} to="/atividade/?aba=agentes">Agentes externos</Link>
			</nav>
			{agents ? <OwnerAgents /> : <>
				<OwnerFeedback />
				<Card className="owner-card">
					<h2>Estado do Gramonta</h2>
					<p>{whatsapp?.ready ? 'WhatsApp online' : whatsapp?.hasQr ? 'WhatsApp aguardando pareamento' : whatsapp ? 'WhatsApp desconectado' : 'Conexão indisponível'}</p>
					{data && <p className="muted">{data.modules.length} módulos · {data.posts.groups.length} grupos selecionados · {data.usage.calls} chamadas de IA · {data.usage.errors} falhas · {data.usage.tokens} tokens</p>}
				</Card>
				<OwnerApprovals />
				<Card className="owner-card">
					<h2>Atividade recente</h2>
					<ul className="owner-list">{data?.activity.map((item, index) => <li key={item.at + '/' + index} className="owner-entry"><strong>{auditTypes[item.operation] ?? item.operation}</strong><span>{auditStatus[item.status] ?? item.status}</span><time className="muted">{when(item.at)}</time></li>)}</ul>
					{!data?.activity.length && <p className="muted">Nenhuma ação registrada.</p>}
					<p className="muted">O histórico registra o resultado das ações. Verifique a entrega das mensagens no WhatsApp.</p>
				</Card>
			</>}
		</>
	);
}
