import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Badge, Button, Card, Header, dateText } from '../ui';
import { errorText, ownerRequest } from './api';

const base = 'tenant-activations';
type Entry = {
	id: string; email: string | null; whatsappNumber: string; aiEnabled: boolean; paidThrough: number | null;
	status: 'pending' | 'current' | 'expired'; archived: boolean; replaced: boolean; managed: boolean; revision: number;
	connection?: string | null; restartId?: string | null;
};
type Infrastructure = { id: string; label: string; state: string };
const labels = { all: 'Todas em gestão', pending: 'Aguardando Pix', current: 'Vigente', expired: 'Vencida', archived: 'Arquivada', replaced: 'Número substituído' };
const connections: Record<string, string> = {
	online: 'WhatsApp online', disconnected: 'WhatsApp desconectado', waiting_for_pairing: 'Aguardando leitura do QR',
	refreshing_qr: 'Renovando QR', unavailable: 'Conexão indisponível', number_mismatch: 'Número não confirmado',
	identity_unverified: 'Identidade não verificada', passkey_required: 'Chave de acesso exigida',
	starting: 'Preparando pareamento', paired: 'Pareada', activating: 'Aplicando configuração',
	activation_failed: 'Falha na ativação', relink_required: 'Vínculo perdido', expired: 'Vigência encerrada', pairing_idle: 'Aguardando novo QR',
};
const recordPath = (id: string) => base + '/records/' + encodeURIComponent(id);
const restartPath = (id: string) => base + '/instances/' + encodeURIComponent(id) + '/restart';
const numberValue = (value: string) => value.trim().replace(/[ ().-]/g, '');
const inputDate = (value: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(value);
const deadline = (day: string) => Date.parse(day + 'T23:59:59.999-03:00');
const label = (entry: Entry) => labels[entry.replaced ? 'replaced' : entry.archived ? 'archived' : entry.status];

function Editor({ entry, busy, save, approve }: {
	entry?: Entry; busy: boolean; save: (body: object, swapping: boolean) => void; approve: (body: object) => void;
}) {
	const [number, setNumber] = useState(entry?.whatsappNumber ?? '');
	const [ai, setAi] = useState(entry?.aiEnabled ?? false);
	const changing = Boolean(entry?.paidThrough && numberValue(number) !== entry.whatsappNumber);
	const [checked, setChecked] = useState(false);
	const [error, setError] = useState('');
	const priorDate = entry?.paidThrough ? inputDate(entry.paidThrough) : '';
	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const fields = new FormData(event.currentTarget);
		const day = String(fields.get('until') ?? '');
		save({
			number, aiEnabled: ai, email: fields.get('email'), revision: entry?.revision,
			replaceNumber: changing && checked, ...(day && day !== priorDate ? { paidThrough: deadline(day) } : {}),
		}, changing);
	}
	return (
		<>
			<form className="owner-form" onSubmit={submit}>
				{!entry && <label>E-mail da conta cadastrada<input type="email" name="email" required maxLength={254} /></label>}
				<label>Número do WhatsApp<input type="tel" name="number" value={number} maxLength={30} required onChange={event => { setNumber(event.target.value); setChecked(false); }} /></label>
				{changing && <label className="check-option"><input type="checkbox" required checked={checked} onChange={event => setChecked(event.target.checked)} />Arquivar o número anterior e gerar um novo pareamento.</label>}
				<label className="check-option"><input type="checkbox" checked={ai} onChange={event => setAi(event.target.checked)} />Incluir o adicional de IA</label>
				{priorDate && <label>Vigência até (horário de Brasília)<input type="date" name="until" required defaultValue={priorDate} /></label>}
				<div><Button type="submit" variant="primary" disabled={busy}>{entry ? 'Salvar alterações' : 'Cadastrar instância'}</Button></div>
			</form>
			{entry?.status === 'pending' && <form className="owner-form owner-section" onSubmit={event => {
				event.preventDefault();
				if (numberValue(number) !== entry.whatsappNumber || ai !== entry.aiEnabled) {
					setError('Salve o número e o plano antes de aprovar.');
					return;
				}
				setError('');
				const fields = new FormData(event.currentTarget);
				approve({ id: entry.id, number, aiEnabled: ai, revision: entry.revision, paidThrough: deadline(String(fields.get('date'))) });
			}}>
				<h3>Aprovar Pix</h3>
				<label>Vigência até (horário de Brasília)<input type="date" name="date" required /></label>
				<label className="check-option"><input type="checkbox" required />Confirmei o Pix e o número do cliente.</label>
				{error && <p className="error" role="alert">{error}</p>}
				<div><Button type="submit" variant="primary" disabled={busy}>Aprovar pagamento</Button></div>
			</form>}
		</>
	);
}

export function OwnerManagement() {
	const [records, setRecords] = useState<Entry[]>([]);
	const [search, setSearch] = useState({ q: '', filter: 'all', offset: 0 });
	const [next, setNext] = useState<number | null>(null);
	const [previous, setPrevious] = useState<number[]>([]);
	const [entry, setEntry] = useState<Entry>();
	const [error, setError] = useState('');
	const [dialogError, setDialogError] = useState('');
	const [notice, setNotice] = useState('');
	const [busy, setBusy] = useState(false);
	const [loading, setLoading] = useState(true);
	const [infrastructure, setInfrastructure] = useState<Infrastructure[]>();
	const dialog = useRef<HTMLDialogElement>(null);
	const detailVersion = useRef(0);
	useEffect(() => {
		let active = true;
		setLoading(true);
		const params = new URLSearchParams({ ...search, offset: String(search.offset) });
		void ownerRequest<{ records: Entry[]; nextOffset: number | null }>(base + '/records?' + params).then(result => {
			if (!active) return;
			setRecords(result.records);
			setNext(result.nextOffset);
		}).catch(error => { if (active) setError(errorText(error)); }).finally(() => { if (active) setLoading(false); });
		return () => { active = false; };
	}, [search]);
	async function open(id?: string) {
		const generation = ++detailVersion.current;
		setDialogError('');
		setEntry(undefined);
		if (!id) return dialog.current?.showModal();
		try {
			const result = await ownerRequest<{ record: Entry }>(recordPath(id));
			if (generation !== detailVersion.current) return;
			setEntry(result.record);
			dialog.current?.showModal();
		} catch (error) { setError(errorText(error)); }
	}
	async function act(path: string, body: object, message: string, method?: string, close = true) {
		if (busy) return;
		setBusy(true);
		setDialogError('');
		setError('');
		try {
			await ownerRequest(path, body, method);
			if (close) dialog.current?.close();
			setNotice(message);
			setSearch(previous => ({ ...previous }));
		} catch (error) {
			(dialog.current?.open ? setDialogError : setError)(errorText(error));
		} finally { setBusy(false); }
	}
	async function loadInfrastructure() {
		try {
			setInfrastructure((await ownerRequest<{ instances: Infrastructure[] }>(base + '/instances?scope=system')).instances);
		} catch (error) { setError(errorText(error)); }
	}
	return (
		<>
			<Header title="Gestão de instâncias"><Button variant="primary" onClick={() => void open()}>Nova instância</Button></Header>
			{notice && <p role="status">{notice}</p>}{error && <p className="error" role="alert">{error}</p>}
			<Card className="owner-card">
				<form className="owner-search" onSubmit={event => {
					event.preventDefault();
					const fields = new FormData(event.currentTarget);
					setError('');
					setPrevious([]);
					setSearch({ q: String(fields.get('q')), filter: String(fields.get('filter')), offset: 0 });
				}}>
					<label>Buscar por número ou e-mail<input name="q" type="search" maxLength={254} /></label>
					<label>Situação<select name="filter">{(['all', 'pending', 'current', 'expired', 'archived'] as const).map(key => <option key={key} value={key}>{labels[key]}</option>)}</select></label>
					<Button type="submit" disabled={loading}>Buscar</Button>
				</form>
				{loading && <p role="status">Carregando instâncias…</p>}
				{!loading && !records.length && <p className="muted">Nenhuma instância encontrada.</p>}
				<ul className="owner-list">
					{records.map(record => <li className="owner-entry owner-record" key={record.id}>
						<div><strong>{record.whatsappNumber}</strong><small className="muted">{record.email ?? 'E-mail indisponível'}</small></div>
						<div><Badge tone={record.status === 'current' && !record.archived ? 'active' : 'neutral'}>{label(record)}</Badge><small className="muted">{record.aiEnabled ? 'Com IA' : 'Plano base'}</small></div>
						<Button onClick={() => void open(record.id)} aria-label={'Gerenciar ' + record.whatsappNumber}>Gerenciar</Button>
					</li>)}
				</ul>
				<div className="form-actions">
					{previous.length > 0 && <Button disabled={loading} onClick={() => {
						setSearch({ ...search, offset: previous.at(-1)! }); setPrevious(previous.slice(0, -1));
					}}>Anterior</Button>}
					{next !== null && <Button disabled={loading} onClick={() => {
						setPrevious([...previous, search.offset]); setSearch({ ...search, offset: next });
					}}>Próxima</Button>}
				</div>
			</Card>
			<Card className="owner-card">
				<details onToggle={event => { if (event.currentTarget.open) void loadInfrastructure(); }}>
					<summary>Instâncias da infraestrutura</summary>
					<ul className="owner-list">{infrastructure?.map(item => <li className="owner-entry" key={item.id}>
						<strong>{item.label}</strong><span>{connections[item.state] ?? 'Indisponível'}</span>
						<Button disabled={busy} onClick={() => { if (window.confirm('Reiniciar a conexão de ' + item.label + '?')) void act(restartPath(item.id), {}, 'Reinício solicitado.', 'POST', false); }}>Reiniciar</Button>
					</li>)}</ul>
					<Button onClick={() => void loadInfrastructure()}>Atualizar conexão</Button>
				</details>
			</Card>
			<dialog ref={dialog} className="owner-dialog" aria-labelledby="manage-title" onCancel={event => { if (busy) event.preventDefault(); }}>
				<div className="section-heading"><h2 id="manage-title">{entry ? 'Detalhes da instância' : 'Nova instância'}</h2><Button disabled={busy} onClick={() => dialog.current?.close()}>Fechar</Button></div>
				{dialogError && <p className="error" role="alert">{dialogError}</p>}
				{entry && <dl className="owner-permissions">
					<dt>Conta</dt><dd>{entry.email ?? 'E-mail indisponível'}</dd>
					<dt>Número</dt><dd>{entry.whatsappNumber}</dd>
					<dt>Situação</dt><dd>{label(entry)}</dd>
					<dt>Plano</dt><dd>{entry.aiEnabled ? 'Com adicional de IA' : 'Plano base'}</dd>
					<dt>Vigência</dt><dd>{entry.paidThrough ? dateText(entry.paidThrough) : 'Aguardando confirmação'}</dd>
					{entry.connection && <><dt>Conexão</dt><dd>{connections[entry.connection] ?? 'Indisponível'}</dd></>}
					{entry.managed && <><dt>Gestão</dt><dd>Instância da infraestrutura</dd></>}
				</dl>}
				{!entry?.archived && !entry?.managed && <Editor key={entry?.id ?? 'new'} entry={entry} busy={busy}
					save={(body, swap) => void act(entry ? recordPath(entry.id) : base + '/records', body,
						swap ? 'Número atualizado. O cliente pode parear o novo WhatsApp.' : entry ? 'Alterações salvas.' : 'Instância cadastrada.', entry ? 'PATCH' : 'POST')}
					approve={body => void act(base + '/approve', body, 'Pagamento aprovado e ativação enfileirada.')}
				/>}
				{entry && !entry.replaced && !entry.managed && <div className="form-actions owner-section">
					{entry.restartId && <Button disabled={busy} onClick={() => { if (window.confirm('Reiniciar a conexão?')) void act(restartPath(entry.restartId!), {}, 'Reinício solicitado.'); }}>Reiniciar conexão</Button>}
					{entry.archived ? <Button disabled={busy} onClick={() => void act(recordPath(entry.id) + '/restore', { revision: entry.revision }, 'Instância restaurada.')}>Restaurar instância</Button> :
						<Button disabled={busy} onClick={() => { if (window.confirm('Arquivar ' + entry.whatsappNumber + ' e interromper a instância?')) void act(recordPath(entry.id), { revision: entry.revision }, 'Instância arquivada.', 'DELETE'); }}>Arquivar instância</Button>}
				</div>}
			</dialog>
		</>
	);
}
