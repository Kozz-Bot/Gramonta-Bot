import { ArrowRight, Plus } from 'lucide-react';
import { Link, useLoaderData, useRouteLoaderData, type LoaderFunctionArgs } from 'react-router';
import { loadPage, type InstanceDetails, type Overview, type Session } from '../api';
import { Assistant } from './Assistant';
import { EmptyInstances, Header, InstanceList } from '../ui';

export async function loadOverview({ request }: LoaderFunctionArgs) {
	const [overview, { instances }] = await Promise.all([
		loadPage<Overview>('/overview', request),
		loadPage<{ instances: InstanceDetails[] }>('/activations', request),
	]);
	return { ...overview, instances };
}

export function OverviewPage() {
	const data = useLoaderData<typeof loadOverview>();
	const session = useRouteLoaderData<Session>('dashboard');
	const isOwner = session?.role === 'owner';
	if (!isOwner && !data.total && !data.instances.length) {
		return (
			<>
				<Header title="Visão geral" />
				<EmptyInstances />
			</>
		);
	}
	return (
		<>
			<Header title="Visão geral">
				{Boolean(data.total) && (
					<Link className="button primary" to="/instancias/nova/">
						<Plus size={18} aria-hidden="true" /> Nova instância
					</Link>
				)}
			</Header>
			<dl className="instance-summary" aria-label="Resumo das instâncias">
				<div>
					<dt>Instâncias</dt>
					<dd>{data.total}</dd>
				</div>
				<div>
					<dt>Em vigência</dt>
					<dd>{data.current}</dd>
				</div>
				<div data-pending={data.pending > 0}>
					<dt>Pagamento pendente</dt>
					<dd>{data.pending}</dd>
				</div>
			</dl>
			<Assistant
				instances={data.instances}
				isOwner={isOwner}
			/>
			{data.total ? (
				<section className="overview-list">
					<div className="section-heading">
						<h2>Instâncias recentes</h2>
						<Link className="text-link" to="/instancias/" aria-label="Ver todas as instâncias">
							Ver todas <ArrowRight size={15} aria-hidden="true" />
						</Link>
					</div>
					<InstanceList instances={data.recent} />
				</section>
			) : (
				<EmptyInstances />
			)}
		</>
	);
}
