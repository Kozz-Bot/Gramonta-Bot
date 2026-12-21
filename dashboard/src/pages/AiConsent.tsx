import { useState } from 'react';
import { Link, useLoaderData, type LoaderFunctionArgs } from 'react-router';
import { loadPage, request } from '../api';
import { Header } from '../ui';
import type { TenantConsent } from '../../../src/Services/TenantActivation/dashboard-contracts';

export function loadAiConsent({ request }: LoaderFunctionArgs) {
	const ticket = new URL(request.url).searchParams.get('pedido') ?? '';
	if (!/^[A-Za-z0-9_-]{43}$/.test(ticket))
		throw new Error('Pedido de autorização inválido.');
	const path = '/assistant/authorize/' + encodeURIComponent(ticket);
	return loadPage<TenantConsent>(path, request).then(info => ({ info, path }));
}

export function AiConsentPage() {
	const { info, path } = useLoaderData<typeof loadAiConsent>();
	const [id, select] = useState('');
	const [writes, allowWrites] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	async function decide(accept: boolean) {
		setBusy(true);
		setError('');
		try {
			const { redirect } = await request<{ redirect: string }>(path, {
				activationId: id,
				accept,
				writes,
			});
			location.assign(redirect);
		} catch (error) {
			setBusy(false);
			setError(
				error instanceof Error
					? error.message
					: 'Não foi possível concluir a autorização.'
			);
		}
	}
	return (
		<>
			<Header
				title="Conectar agente externo"
				description="Confira a conexão e escolha a instância do WhatsApp."
			/>
			<section className="surface assistant-card assistant-consent">
				<h2>{info.name}</h2>
				<p className="muted">
					Nome informado pelo cliente. Após confirmar, você volta para este endereço:
				</p>
				<code>{info.callback}</code>
				{info.instances.length > 0 ? (
					<>
						<label>
							Instância autorizada
							<select value={id} onChange={event => select(event.target.value)}>
								<option value="">Selecione uma instância</option>
								{info.instances.map(item => (
									<option value={item.activation.id} key={item.activation.id}>
										{item.activation.whatsappNumber}
									</option>
								))}
							</select>
						</label>
						<p>
							O agente poderá consultar as conversas e os comandos desta instância
							por até sete dias.
						</p>
						{info.canRequestActions && (
							<label className="assistant-check">
								<input
									type="checkbox"
									checked={writes}
									onChange={event => allowWrites(event.target.checked)}
								/>{' '}
								Permitir pedidos de envio e execução de comandos. Cada pedido exige
								sua aprovação na Visão geral.
							</label>
						)}
					</>
				) : (
					<p>Você precisa de uma instância com o adicional de IA ativo.</p>
				)}
				{error && (
					<p className="error" role="alert">
						{error}
					</p>
				)}
				<div className="form-actions">
					<button
						className="button primary"
						type="button"
						disabled={busy || !id}
						onClick={() => void decide(true)}
					>
						Autorizar agente
					</button>
					<button
						className="button secondary"
						type="button"
						disabled={busy}
						onClick={() => void decide(false)}
					>
						Recusar
					</button>
					<Link className="button secondary" to="/">
						Visão geral
					</Link>
				</div>
			</section>
		</>
	);
}
