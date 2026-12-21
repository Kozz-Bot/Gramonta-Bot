import { useRef, useState } from 'react';
import {
	ArrowLeft,
	ArrowRight,
	Copy,
	ExternalLink,
} from 'lucide-react';
import {
	Link,
	NavLink,
	useLoaderData,
	useParams,
	type LoaderFunctionArgs,
} from 'react-router';
import { instancePath, loadPage, paymentPath, type PaymentDetails } from '../api';
import { dateText, EmptyInstances, Header, Refresh, Status } from '../ui';

export const loadPayments = ({ request }: LoaderFunctionArgs) =>
	loadPage<{ payments: PaymentDetails[] }>('/payments', request);

function Pix({ payment }: { payment: NonNullable<PaymentDetails['payment']> }) {
	const key = useRef<HTMLInputElement>(null);
	const [feedback, setFeedback] = useState('');
	async function copy() {
		try {
			await navigator.clipboard.writeText(payment.key);
			setFeedback('Chave copiada.');
		} catch {
			key.current?.focus();
			key.current?.select();
			setFeedback('A chave foi selecionada para copiar.');
		}
	}
	return (
		<div className="detail-section">
			<h3>Pagar com Pix</h3>
			<label className="field-label" htmlFor="pix-key">
				Chave Pix
			</label>
			<div className="copy-field">
				<input id="pix-key" value={payment.key} ref={key} readOnly />
				<button type="button" className="button secondary" onClick={copy}>
					<Copy size={16} aria-hidden="true" /> Copiar
				</button>
			</div>
			{feedback && (
				<p className="muted" role="status">
					{feedback}
				</p>
			)}
			<p>
				Depois de pagar, envie o comprovante pelo WhatsApp e informe o número da
				instância.
			</p>
			<a
				className="button primary"
				href={payment.whatsappUrl}
				target="_blank"
				rel="noopener noreferrer"
			>
				Enviar comprovante <ExternalLink size={15} aria-hidden="true" />
			</a>
		</div>
	);
}

function PaymentPanel({ item }: { item: PaymentDetails }) {
	const { activation, billingStatus, payment } = item;
	return (
		<section className="surface detail-panel">
			<div className="detail-heading">
				<div>
					<p className="muted">Mensalidade de</p>
					<h2>{activation.whatsappNumber}</h2>
				</div>
				<Status status={billingStatus} />
			</div>
			<dl className="details-grid">
				<div>
					<dt>Plano</dt>
					<dd>{activation.aiEnabled ? 'Kozz com IA' : 'Kozz'}</dd>
				</div>
				<div>
					<dt>Valor mensal</dt>
					<dd>{item.price}</dd>
				</div>
				{activation.paidThrough && (
					<div>
						<dt>Vigência até</dt>
						<dd>{dateText(activation.paidThrough)}</dd>
					</div>
				)}
			</dl>
			{payment ? (
				<Pix payment={payment} />
			) : (
				billingStatus === 'pending' && (
					<p className="detail-section muted">
						As instruções do Pix ainda estão indisponíveis. Atualize em instantes.
					</p>
				)
			)}
			<Link className="back-link detail-link" to={instancePath(activation.id)}>
				Abrir instância <ArrowRight size={16} aria-hidden="true" />
			</Link>
		</section>
	);
}

export function PaymentsPage() {
	const { id } = useParams();
	const { payments: list } = useLoaderData<typeof loadPayments>();
	const selected = id
		? list.find(item => item.activation.id === id)
		: (list.find(item => item.billingStatus === 'pending') ?? list[0]);
	return (
		<>
			{id && selected && (
				<Link className="back-link mobile-back" to="/pagamentos/">
					<ArrowLeft size={16} aria-hidden="true" /> Todas as mensalidades
				</Link>
			)}
			<Header
				title="Pagamentos"
				description="Consulte a vigência e pague a mensalidade de cada número."
			>
				<Refresh />
			</Header>
			{list.length ? (
				<div
					className="split-view payment-view"
					data-detail={Boolean(id && selected)}
				>
					<section className="collection">
						<h2>Mensalidades</h2>
						<ul className="instance-list">
							{list.map(item => (
								<li key={item.activation.id}>
									<NavLink
										to={paymentPath(item.activation.id)}
										end
										className="instance-row"
										data-selected={item.activation.id === selected?.activation.id}
									>
										<span className="instance-number">
											<strong>{item.activation.whatsappNumber}</strong>
											<small>{item.price}/mês</small>
										</span>
										<Status status={item.billingStatus} />
									</NavLink>
								</li>
							))}
						</ul>
					</section>
					{selected ? (
						<PaymentPanel key={selected.activation.id} item={selected} />
					) : (
						<div className="surface detail-panel">
							<p className="muted" role="status">
								Escolha um número da sua conta para consultar a mensalidade.
							</p>
						</div>
					)}
				</div>
			) : (
				<EmptyInstances message="As mensalidades aparecem aqui quando você cadastra uma instância." />
			)}
		</>
	);
}
