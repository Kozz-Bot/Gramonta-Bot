import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Link, NavLink, useRevalidator, useRouteError } from 'react-router';
import { instancePath, type InstanceDetails } from './api';

export const billingLabels = {
	pending: 'Pagamento pendente',
	current: 'Em vigência',
	expired: 'Vencida',
};

export function Card({ className, ...props }: ComponentPropsWithoutRef<'section'>) {
	return (
		<section {...props} className={className ? 'surface ' + className : 'surface'} />
	);
}

export function Button({
	variant = 'secondary',
	type = 'button',
	className = '',
	...props
}: ComponentPropsWithoutRef<'button'> & { variant?: 'primary' | 'secondary' }) {
	return (
		<button
			{...props}
			type={type}
			className={`button ${variant} ${className}`.trim()}
		/>
	);
}

export function Badge({
	tone = 'neutral',
	children,
}: {
	tone?: 'neutral' | 'active';
	children: ReactNode;
}) {
	return (
		<span className="ui-badge" data-tone={tone}>
			{children}
		</span>
	);
}

export const dateText = (date: number) =>
	new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' }).format(date);

export function Header({
	title,
	description,
	children,
}: {
	title: string;
	description?: string;
	children?: ReactNode;
}) {
	return (
		<div className="page-heading">
			<div>
				<h1>{title}</h1>
				{description && <p>{description}</p>}
			</div>
			{children && <div className="heading-actions">{children}</div>}
		</div>
	);
}

export function Status({ status }: { status: InstanceDetails['billingStatus'] }) {
	return <span className={`status status--${status}`}>{billingLabels[status]}</span>;
}

export function Refresh({ label = 'Atualizar' }: { label?: string }) {
	const { revalidate, state } = useRevalidator();
	return (
		<button
			type="button"
			className="button secondary"
			disabled={state === 'loading'}
			onClick={() => void revalidate()}
		>
			<RefreshCw size={16} aria-hidden="true" />{' '}
			{state === 'loading' ? 'Atualizando…' : label}
		</button>
	);
}

export function RouteFailure() {
	const error = useRouteError();
	return (
		<div className="surface empty-state">
			<h2>Não foi possível carregar a página</h2>
			<p className="error" role="alert">
				{error instanceof Error ? error.message : 'Tente novamente.'}
			</p>
			<Refresh label="Tentar novamente" />
		</div>
	);
}

export function EmptyInstances({
	message = 'Cadastre um número do WhatsApp. Você poderá vinculá-lo após a confirmação do pagamento.',
}: {
	message?: string;
}) {
	return (
		<section className="empty-state empty-instances" aria-labelledby="empty-instances-title">
			<h2 id="empty-instances-title">Nenhuma instância cadastrada</h2>
			<p>{message}</p>
			<Link className="button primary" to="/instancias/nova/">
				Adicionar instância <ArrowRight size={16} aria-hidden="true" />
			</Link>
		</section>
	);
}

export function InstanceList({ instances }: { instances: InstanceDetails[] }) {
	return (
		<ul className="instance-list">
			{instances.map(item => {
				const { activation } = item;
				return (
					<li key={activation.id}>
						<NavLink to={instancePath(activation.id)} className="instance-row" end>
							<span className="instance-number">
								<strong>{activation.whatsappNumber}</strong>
								<small>
									{activation.aiEnabled ? 'Kozz com IA' : 'Plano Kozz'} ·{' '}
									{item.price}/mês
								</small>
							</span>
							<Status status={item.billingStatus} />
							<ArrowRight size={16} className="row-arrow" aria-hidden="true" />
						</NavLink>
					</li>
				);
			})}
		</ul>
	);
}
