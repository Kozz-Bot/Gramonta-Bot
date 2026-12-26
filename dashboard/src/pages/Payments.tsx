import { useEffect, useState } from 'react';
import {
	ArrowLeft,
	ArrowRight,
	ExternalLink,
} from 'lucide-react';
import {
	Link,
	NavLink,
	useLoaderData,
	useParams,
	useRevalidator,
	useSearchParams,
	type LoaderFunctionArgs,
} from 'react-router';
import { activationApi, instancePath, loadPage, paymentPath, request, type PaymentDetails } from '../api';
import { dateText, EmptyInstances, Header, Refresh, Status } from '../ui';

export const loadPayments = ({ request }: LoaderFunctionArgs) =>
	loadPage<{ payments: PaymentDetails[] }>('/payments', request);

function PaymentActions({ item }: { item: PaymentDetails }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [params] = useSearchParams();
	const returned = params.get('stripe');
	const { revalidate } = useRevalidator();
	const { stripeAction, billingStatus } = item;
	useEffect(() => {
		if (returned !== 'retorno' || billingStatus === 'current') return;
		const timer = window.setInterval(() => void revalidate(), 5000);
		const stop = window.setTimeout(() => clearInterval(timer), 60_000);
		return () => { clearInterval(timer); clearTimeout(stop); };
	}, [returned, billingStatus, revalidate]);
	async function pay() {
		if (busy || !stripeAction) return;
		setBusy(true);
		setError('');
		try {
			const { url } = await request<{ url: string }>(`${activationApi(item.activation.id)}/stripe/${stripeAction}`, {});
			const page = new URL(url);
			const host = stripeAction === 'portal' ? 'billing.stripe.com' : 'checkout.stripe.com';
			if (page.origin !== `https://${host}` || page.username || page.password)
				throw new Error('Endereço de pagamento inválido.');
			window.location.assign(page.href);
		} catch (failure) {
			setError(failure instanceof Error ? failure.message : 'Não foi possível abrir o Stripe.');
			setBusy(false);
		}
	}
	return (
		<div className="detail-section">
			{billingStatus !== 'current' && returned === 'retorno' && <p role="status">Aguardando confirmação do Stripe. Se o status não mudar, use Atualizar.</p>}
			{billingStatus !== 'current' && returned === 'cancelado' && <p role="status">Você voltou do Stripe sem concluir o Checkout. Pode tentar novamente.</p>}
			{stripeAction === 'checkout' && <p>A cobrança é mensal e automática. O acesso é liberado assim que o Stripe confirmar o pagamento.</p>}
			{stripeAction === 'portal' && <p>Consulte faturas, atualize a forma de pagamento ou cancele a renovação no Stripe.</p>}
			{stripeAction ? (
				<button type="button" className="button primary" onClick={() => void pay()} disabled={busy}>
					{busy ? 'Abrindo Stripe…' : stripeAction === 'portal' ? 'Gerenciar assinatura no Stripe' : 'Pagar com Stripe'} <ExternalLink size={15} aria-hidden="true" />
				</button>
			) : billingStatus !== 'current' && <p className="muted">O pagamento ainda não está disponível para esta instância.</p>}
			{error && <p role="alert" className="error">{error}</p>}
		</div>
	);
}

function PaymentPanel({ item }: { item: PaymentDetails }) {
	const { activation, billingStatus } = item;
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
						<dt>Vigência</dt>
						<dd>{item.complimentary ? 'Sem vencimento' : dateText(activation.paidThrough)}</dd>
					</div>
				)}
			</dl>
			<PaymentActions item={item} />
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
											<small>{item.price}{!item.complimentary && '/mês'}</small>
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
