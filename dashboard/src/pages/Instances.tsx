import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ArrowRight, Plus } from 'lucide-react';
import {
	Link,
	useLoaderData,
	useNavigate,
	useRevalidator,
	type LoaderFunctionArgs,
} from 'react-router';
import {
	activationApi,
	instancePath,
	loadPage,
	paymentPath,
	request,
	type InstanceDetails,
} from '../api';
import {
	dateText,
	EmptyInstances,
	Header,
	InstanceList,
	Refresh,
	Status,
} from '../ui';
import { InstanceActions } from '../InstanceActions';
import { Connection } from './Connection';

export async function loadInstances({ request, params }: LoaderFunctionArgs) {
	const [list, detail] = await Promise.all([
		loadPage<{ instances: InstanceDetails[] }>('/activations', request),
		params.id ? loadPage<InstanceDetails>(activationApi(params.id), request) : null,
	]);
	return { list: list.instances, detail };
}

function ActivationForm({
	item,
	onSave,
	onCancel,
}: {
	item?: InstanceDetails;
	onSave: (id: string) => void;
	onCancel?: () => void;
}) {
	const [error, setError] = useState('');
	const [saving, setSaving] = useState(false);
	const pendingRequest = useRef<AbortController>(null);
	useEffect(() => () => pendingRequest.current?.abort(), []);
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (saving) return;
		const fields = new FormData(event.currentTarget);
		setError('');
		setSaving(true);
		const controller = new AbortController();
		pendingRequest.current = controller;
		try {
			const url = item ? activationApi(item.activation.id) : '/activations';
			const { activation } = await request<{ activation: { id: string } }>(
				url,
				{
					number: fields.get('number'),
					aiEnabled: item?.activation.aiEnabled ?? true,
				},
				controller.signal
			);
			if (!controller.signal.aborted) onSave(activation.id);
		} catch (error) {
			if (!controller.signal.aborted) setError((error as Error).message);
		} finally {
			if (!controller.signal.aborted) setSaving(false);
		}
	}
	return (
		<form className="activation-form" method="post" onSubmit={submit}>
			<label htmlFor="number">Número de WhatsApp</label>
			<input
				id="number"
				name="number"
				type="tel"
				autoComplete="tel"
				maxLength={30}
				placeholder="+55 (11) 91234-5678"
				defaultValue={item?.activation.whatsappNumber}
				required
				aria-describedby="number-hint"
				disabled={saving}
			/>
			<p id="number-hint" className="field-hint">
				Inclua o código do país e o DDD.
			</p>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			<div className="form-actions">
				<button className="button primary" type="submit" disabled={saving}>
					{saving ? 'Salvando…' : item ? 'Salvar alterações' : 'Solicitar ativação'}
					<ArrowRight size={16} aria-hidden="true" />
				</button>
				{onCancel && (
					<button
						className="button secondary"
						type="button"
						disabled={saving}
						onClick={onCancel}
					>
						Cancelar
					</button>
				)}
			</div>
		</form>
	);
}

export function NewInstancePage() {
	const navigate = useNavigate();
	return (
		<>
			<Link className="back-link" to="/instancias/">
				<ArrowLeft size={16} aria-hidden="true" /> Instâncias
			</Link>
			<Header
				title="Nova instância"
				description="Vincule um número do WhatsApp à sua conta."
			/>
			<section className="surface form-surface">
				<h2>Kozz Connect + MCP</h2>
				<p className="muted">
					R$ 49,90 por mês por número, com IA incluída. A cobrança recorrente é feita pelo Stripe.
				</p>
				<ActivationForm onSave={id => navigate(instancePath(id))} />
			</section>
		</>
	);
}

const aiLabels = {
	active: 'Ativa',
	pending: 'Aguardando pagamento',
	expired: 'Vencida',
	not_included: 'Plano base',
};

function InstanceDetail({ entry }: { entry: InstanceDetails }) {
	const navigate = useNavigate();
	const [editing, setEditing] = useState(false);
	const { revalidate, state } = useRevalidator();
	const { activation, price, aiStatus, billingStatus } = entry;
	useEffect(() => {
		if (billingStatus !== 'pending' || editing || state !== 'idle') return;
		const timer = window.setTimeout(() => void revalidate(), 10_000);
		return () => clearTimeout(timer);
	}, [billingStatus, editing, revalidate, state]);
	return (
		<section className="surface detail-panel">
			<div className="detail-heading">
				<div>
					<p className="muted">Número de WhatsApp</p>
					<h2>{activation.whatsappNumber}</h2>
				</div>
				<Status status={billingStatus} />
			</div>
			<dl className="details-grid">
				<div>
					<dt>Mensalidade</dt>
					<dd>{price}{!entry.complimentary && '/mês'}</dd>
				</div>
				<div>
					<dt>IA</dt>
					<dd>{aiLabels[aiStatus]}</dd>
				</div>
				{activation.paidThrough && (
					<div>
						<dt>Vigência</dt>
						<dd>{entry.complimentary ? 'Sem vencimento' : dateText(activation.paidThrough)}</dd>
					</div>
				)}
			</dl>
			{billingStatus === 'current' && <Connection id={activation.id} />}
			{billingStatus === 'pending' && (
				<>
					{editing ? (
						<div className="detail-section">
							<h3>Editar pedido</h3>
							<ActivationForm
								item={entry}
								onCancel={() => setEditing(false)}
								onSave={() => {
									setEditing(false);
									void revalidate();
								}}
							/>
						</div>
					) : (
						<div className="detail-section">
						<p>O QR de pareamento fica disponível depois que o Stripe confirma o pagamento.</p>
							<div className="form-actions">
								<Link className="button primary" to={paymentPath(activation.id)}>
								Ir para Pagamentos <ArrowRight size={16} aria-hidden="true" />
								</Link>
								<button
									className="button secondary"
									type="button"
									onClick={() => setEditing(true)}
								>
									Editar pedido
								</button>
							</div>
						</div>
					)}
				</>
			)}
			{!editing && entry.controls && (
				<InstanceActions key={entry.controls.revision} controls={entry.controls} number={activation.whatsappNumber}
					run={async (action, body) => {
						const result = await request<{ id?: string }>(activationApi(activation.id) + '/' + action, body);
						if (result.id) await navigate(instancePath(result.id), { replace: true });
						else if (action === 'remove') await navigate('/instancias/', { replace: true });
						else await revalidate();
					}}
				/>
			)}
		</section>
	);
}

export function InstancesPage() {
	const { list, detail } = useLoaderData<typeof loadInstances>();
	return (
		<>
			{detail && (
				<Link className="back-link mobile-back" to="/instancias/">
					<ArrowLeft size={16} aria-hidden="true" /> Todas as instâncias
				</Link>
			)}
			<Header title="Instâncias">
				<Refresh />
				{Boolean(list.length) && (
					<Link className="button primary" to="/instancias/nova/">
						<Plus size={18} aria-hidden="true" /> Nova instância
					</Link>
				)}
			</Header>
			{detail ? (
				<div className="split-view" data-detail="true">
					<section className="collection">
						<h2>Números de WhatsApp</h2>
						<InstanceList instances={list} />
					</section>
					<InstanceDetail key={detail.activation.id} entry={detail} />
				</div>
			) : list.length ? (
				<section className="overview-list">
					<div className="section-heading">
						<h2>Números de WhatsApp</h2>
					</div>
					<InstanceList instances={list} />
				</section>
			) : (
				<EmptyInstances />
			)}
		</>
	);
}
