import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
	createBrowserRouter,
	Link,
	NavLink,
	Navigate,
	Outlet,
	useLoaderData,
	useLocation,
	useNavigation,
	useRouteLoaderData,
	type LoaderFunctionArgs,
} from 'react-router';
import { RouterProvider } from 'react-router/dom';
import {
	Cable,
	LayoutDashboard,
	Menu,
	ListChecks,
	MessageCircle,
	Settings,
	Smartphone,
	UserRound,
	WalletCards,
	Workflow,
	X,
} from 'lucide-react';
import { loadPage, type Session } from './api';
import { RouteFailure } from './ui';
import { loadOverview, OverviewPage } from './pages/Overview';
import { loadInstances, InstancesPage, NewInstancePage } from './pages/Instances';
import { loadPayments, PaymentsPage } from './pages/Payments';
import { AiConsentPage, loadAiConsent } from './pages/AiConsent';
import { AccountPage } from './pages/Account';
import { AutomatePage, loadAutomate } from './pages/Automate';
import { OwnerWorkspace } from './owner/Workspace';
import { OwnerChats } from './owner/WhatsApp';
import { OwnerActivity } from './owner/Operations';
import { OwnerManagement } from './owner/Management';
import './styles.css';

const pages = [
	{ to: '/', label: 'Visão geral', icon: LayoutDashboard, end: true },
	{ to: '/instancias/', label: 'Instâncias', icon: Smartphone },
	{ to: '/kozz-automate/', label: 'Kozz Automate', icon: Workflow },
	{ to: '/pagamentos/', label: 'Pagamentos', icon: WalletCards },
	{ to: '/perfil/', label: 'Conta', icon: UserRound },
];
const ownerPages = [
	{ to: '/gestao/', label: 'Gestão de instâncias', icon: Settings },
	{ to: '/conversas/', label: 'Conversas', icon: MessageCircle },
	{ to: '/atividade/', label: 'Ações e atividade', icon: ListChecks },
];

function Sidebar({ email, role }: Session) {
	const [expanded, setExpanded] = useState(false);
	const toggle = useRef<HTMLButtonElement>(null);
	const domainStart = email.lastIndexOf('@');
	return (
		<aside
			className="sidebar"
			data-expanded={expanded}
			onKeyDown={event => {
				if (event.key === 'Escape' && expanded) {
					setExpanded(false);
					toggle.current?.focus();
				}
			}}
		>
			<div className="sidebar-top">
				<Link className="wordmark" to="/" aria-label="Kozz Connect">
					<span className="brand-mark">
						<Cable size={22} aria-hidden="true" />
					</span>
					<span>
						Kozz <small>Connect</small>
					</span>
				</Link>
				<button
					className="menu-toggle"
					type="button"
					ref={toggle}
					aria-label={expanded ? 'Fechar menu' : 'Abrir menu'}
					aria-expanded={expanded}
					aria-controls="main-nav"
					onClick={() => setExpanded(value => !value)}
				>
					{expanded ? <X size={23} aria-hidden="true" /> : <Menu size={23} aria-hidden="true" />}
				</button>
			</div>
			<nav id="main-nav" aria-label="Menu principal">
				{pages.map(({ to, label, icon: Icon, end }) => (
					<NavLink key={to} to={to} end={end} onClick={() => setExpanded(false)}>
						<Icon size={19} aria-hidden="true" /> {label}
					</NavLink>
				))}
				{role === 'owner' && ownerPages.map(({ to, label, icon: Icon }) => (
					<NavLink key={to} to={to} onClick={() => setExpanded(false)}>
						<Icon size={19} aria-hidden="true" /> {label}
					</NavLink>
				))}
			</nav>
			<Link className="sidebar-account" to="/perfil/">
				<span className="avatar" aria-hidden="true">
					{email.slice(0, 2).toUpperCase()}
				</span>
				<span>
					{domainStart < 0 ? email : (
						<>{email.slice(0, domainStart)}<wbr />{email.slice(domainStart)}</>
					)}
				</span>
			</Link>
		</aside>
	);
}

const loadSession = ({ request }: LoaderFunctionArgs) =>
	loadPage<Session>('/session', request);

function Dashboard() {
	const session = useLoaderData<typeof loadSession>();
	const { pathname } = useLocation();
	const { state } = useNavigation();
	const content = useRef<HTMLElement>(null);
	const previousPath = useRef(pathname);
	useEffect(() => {
		if (pathname === previousPath.current) return;
		previousPath.current = pathname;
		window.scrollTo(0, 0);
		content.current?.focus({ preventScroll: true });
	}, [pathname]);
	return (
		<div className="dashboard">
			<a href="#content" className="skip-link">
				Ir para o conteúdo
			</a>
			<Sidebar key={pathname} {...session} />
			{state === 'loading' && (
				<div
					className="route-progress"
					role="status"
					aria-label="Carregando página"
				/>
			)}
			<main
				id="content"
				className="content"
				tabIndex={-1}
				aria-busy={state === 'loading'}
				ref={content}
			>
				{session.role === 'owner' ? <OwnerWorkspace><Outlet /></OwnerWorkspace> : <Outlet />}
			</main>
		</div>
	);
}

function Profile() {
	const session = useRouteLoaderData<typeof loadSession>('dashboard');
	return session && <AccountPage {...session} />;
}

function OwnerRoutes() {
	const session = useRouteLoaderData<typeof loadSession>('dashboard');
	return session?.role === 'owner' ? <Outlet /> : <Navigate to="/" replace />;
}

const router = createBrowserRouter(
	[
		{
			id: 'dashboard',
			loader: loadSession,
			Component: Dashboard,
			hydrateFallbackElement: (
				<main className="shell-loading">
					<p role="status">Carregando painel…</p>
				</main>
			),
			errorElement: (
				<main className="shell-loading">
					<RouteFailure />
				</main>
			),
			children: [
				{
					errorElement: <RouteFailure />,
					children: [
						{ index: true, Component: OverviewPage, loader: loadOverview },
						{ path: 'instancias/nova', Component: NewInstancePage },
						{
							path: 'instancias/:id?',
							Component: InstancesPage,
							loader: loadInstances,
						},
						{
							path: 'pagamentos/:id?',
							Component: PaymentsPage,
							loader: loadPayments,
						},
						{ path: 'kozz-automate/:id?', Component: AutomatePage, loader: loadAutomate },
						{ path: 'conectar-ia', Component: AiConsentPage, loader: loadAiConsent },
						{ path: 'perfil', Component: Profile },
						{
							Component: OwnerRoutes,
							children: [
								{ path: 'gestao', Component: OwnerManagement },
								{ path: 'conversas', Component: OwnerChats },
								{ path: 'atividade', Component: OwnerActivity },
							],
						},
						{
							path: '*',
							element: (
								<div className="surface empty-state">
									<h1>Página não encontrada</h1>
									<Link className="button secondary" to="/">
										Voltar à visão geral
									</Link>
								</div>
							),
						},
					],
				},
			],
		},
	],
	{ basename: '/wpp/conta' }
);

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<RouterProvider router={router} />
	</StrictMode>
);
