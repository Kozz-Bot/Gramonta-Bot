import { Routine } from './Routine';
import { useState } from 'react';
import {
	Link,
	useLoaderData,
	useSearchParams,
	type LoaderFunctionArgs,
} from 'react-router';
import { Check, Copy, KeyRound } from 'lucide-react';
import { activationApi, loadPage, request, type InstanceDetails } from '../api';
import { EmptyInstances, Header } from '../ui';
import type {
	AutomateSettings,
	CommandMediaSlot,
} from '../../../src/Services/TenantActivation/dashboard-contracts';
import { OwnerAutomations } from '../owner/Operations';
import { useOwner } from '../owner/Workspace';
import { CommandMedia } from './CommandMedia';

const route = (id: string) => `/kozz-automate/${encodeURIComponent(id)}/`;
const apiPath = (id: string) => `${activationApi(id)}/automate`;
const integrationPath = '/wpp/automate/v1';

export async function loadAutomate({ request, params }: LoaderFunctionArgs) {
	const { instances } = await loadPage<{ instances: InstanceDetails[] }>(
		'/activations',
		request
	);
	const instance = params.id
		? instances.find(item => item.activation.id === params.id)
		: instances[0];
	const [settings, media] = instance
		? await Promise.all([
				loadPage<AutomateSettings>(apiPath(instance.activation.id), request),
				loadPage<{ slots: CommandMediaSlot[] }>(
					apiPath(instance.activation.id) + '/media',
					request
				),
			])
		: [null, null];
	return {
		instances,
		instance,
		settings,
		slots: media?.slots ?? [],
		missing: Boolean(params.id && !instance),
	};
}

function CopyButton({ value, label }: { value: string; label: string }) {
	const [copied, setCopied] = useState(false);
	const [failed, setFailed] = useState(false);
	return (
		<>
			<button
				type="button"
				className="button secondary"
				onClick={async () => {
					try {
						await navigator.clipboard.writeText(value);
						setCopied(true);
						setFailed(false);
					} catch {
						setFailed(true);
					}
				}}
			>
				{copied ? (
					<Check size={16} aria-hidden="true" />
				) : (
					<Copy size={16} aria-hidden="true" />
				)}
				{copied ? 'Copiado' : label}
			</button>
			{failed && <span role="status">Selecione o texto para copiar.</span>}
		</>
	);
}

function Settings({
	id,
	initial,
	slots,
}: {
	id: string;
	initial: AutomateSettings;
	slots: CommandMediaSlot[];
}) {
	const [settings, setSettings] = useState(initial);
	const [pending, setPending] = useState<string>();
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const [token, setToken] = useState<string>();
	const [confirmation, setConfirmation] = useState<'rotate' | 'revoke'>();
	const apiUrl = new URL(integrationPath, location.origin).href;
	const wsUrl = new URL(apiUrl + '/events');
	wsUrl.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';

	async function update(path: string, body: object, field: string, message: string) {
		setPending(field);
		setError('');
		setNotice('');
		try {
			const { token: newToken, ...next } = await request<AutomateSettings>(
				apiPath(id) + path,
				body
			);
			setSettings(next);
			if (path === '/key') setToken(newToken);
			setConfirmation(undefined);
			setNotice(message);
		} catch (error) {
			setError(error instanceof Error ? error.message : 'Tente novamente.');
		} finally {
			setPending(undefined);
		}
	}

	if (!settings.supported)
		return (
			<section className="surface empty-state">
				<h2>Automação indisponível</h2>
				<p>Esta instância não oferece integração pelo painel.</p>
			</section>
		);

	return (
		<>
			{error && (
				<p className="error" role="alert">
					{error}
				</p>
			)}
			<p className="automate-status" role="status">
				{notice}
			</p>
			<section
				className="surface automate-section"
				aria-labelledby="automate-commands"
			>
				<h2 id="automate-commands">Comandos</h2>
				<p className="muted">
					Os controles valem para o WhatsApp e para a API desta instância.
				</p>
				{slots.length > 0 && (
					<p>
						<a href="#command-media">Configurar mídias dos comandos</a>
					</p>
				)}
				{settings.commands.length ? (
					<ul className="automate-commands">
						{settings.commands.map(({ name, methods, enabled, requirement }) => (
							<li key={name}>
								<div>
									<strong>{'!' + name}</strong>
									{methods.length > 0 && <small>{methods.join(' · ')}</small>}
									{requirement && <small>{requirement}</small>}
								</div>
								<button
									type="button"
									className="automate-switch"
									role="switch"
									aria-label={'!' + name}
									aria-checked={enabled}
									disabled={Boolean(pending)}
									onClick={() =>
										void update(
											'/commands',
											{ name, enabled: !enabled },
											name,
											`!${name} ${enabled ? 'desligado' : 'ligado'}.`
										)
									}
								>
									<span aria-hidden="true" />
									{pending === name ? 'Salvando…' : enabled ? 'Ligado' : 'Desligado'}
								</button>
							</li>
						))}
					</ul>
				) : (
					<p>O catálogo ainda está carregando. Atualize a página em instantes.</p>
				)}
			</section>
			{slots.length > 0 && (
				<CommandMedia path={apiPath(id) + '/media'} slots={slots} />
			)}
			<section
				className="surface automate-section"
				aria-labelledby="automate-connection"
			>
				<h2 id="automate-connection">Conexão externa</h2>
				<p className="muted">
					Use a API para executar ações e o WebSocket para receber eventos em tempo
					real.
				</p>
				<dl className="automate-endpoints">
					<div>
						<dt>API REST</dt>
						<dd>
							<code>{apiUrl}</code>
							<CopyButton value={apiUrl} label="Copiar URL da API" />
						</dd>
					</div>
					<div>
						<dt>WebSocket</dt>
						<dd>
							<code>{wsUrl.href}</code>
							<CopyButton value={wsUrl.href} label="Copiar URL do WebSocket" />
						</dd>
					</div>
				</dl>
				<div className="automate-key">
					<h3>
						<KeyRound size={18} aria-hidden="true" /> Chave da instância
					</h3>
					<p className="muted">
						{settings.keyCreatedAt
							? 'Chave gerada em ' +
								new Date(settings.keyCreatedAt).toLocaleString('pt-BR')
							: 'Nenhuma chave gerada.'}
					</p>
					{!settings.canIssueKey && (
						<p className="muted">
							Uma assinatura em vigência é necessária para gerar a chave.
						</p>
					)}
					{token && (
						<div className="automate-token">
							<p>Copie e guarde esta chave agora. Ela é exibida uma única vez.</p>
							<code>{token}</code>
							<CopyButton key={token} value={token} label="Copiar chave" />
						</div>
					)}
					{confirmation ? (
						<div className="automate-confirm">
							<p>
								{confirmation === 'rotate'
									? 'Gerar outra chave desconecta as integrações que usam a chave atual.'
									: 'Revogar a chave desconecta as integrações desta instância.'}
							</p>
							<div className="automate-actions">
								<button
									className="button primary"
									type="button"
									disabled={Boolean(pending)}
									onClick={() =>
										void update(
											'/key',
											{ action: confirmation },
											'key',
											confirmation === 'rotate'
												? 'Nova chave gerada.'
												: 'Chave revogada.'
										)
									}
								>
									Confirmar
								</button>
								<button
									className="button secondary"
									type="button"
									disabled={Boolean(pending)}
									onClick={() => setConfirmation(undefined)}
								>
									Cancelar
								</button>
							</div>
						</div>
					) : (
						<div className="automate-actions">
							<button
								className="button primary"
								type="button"
								disabled={!settings.canIssueKey || Boolean(pending)}
								onClick={() =>
									settings.keyCreatedAt
										? setConfirmation('rotate')
										: void update(
												'/key',
												{ action: 'rotate' },
												'key',
												'Chave gerada.'
											)
								}
							>
								{settings.keyCreatedAt ? 'Gerar nova chave' : 'Gerar chave'}
							</button>
							{settings.keyCreatedAt && (
								<button
									className="button secondary"
									type="button"
									disabled={Boolean(pending)}
									onClick={() => setConfirmation('revoke')}
								>
									Revogar chave
								</button>
							)}
						</div>
					)}
				</div>
				<details className="automate-docs">
					<summary>Como integrar</summary>
					<p>
						Envie <code>Authorization: Bearer SUA_CHAVE</code> nas chamadas HTTPS e
						na abertura do WebSocket. Nas chamadas POST, envie{' '}
						<code>Content-Type: application/json</code> e um{' '}
						<code>Idempotency-Key</code> único para cada operação.
					</p>
					<dl>
						<dt>
							<code>GET /commands</code>
						</dt>
						<dd>Lista comandos, métodos e seus estados.</dd>
						<dt>
							<code>GET /status</code>
						</dt>
						<dd>Consulta o estado da conexão.</dd>
						<dt>
							<code>GET /chats</code>
						</dt>
						<dd>Lista conversas e seus identificadores.</dd>
						<dt>
							<code>GET /chats/&#123;chatId&#125;/messages</code>
						</dt>
						<dd>Consulta mensagens recentes.</dd>
						<dt>
							<code>
								GET /chats/&#123;chatId&#125;/messages/&#123;messageId&#125;
							</code>
						</dt>
						<dd>Consulta uma mensagem e sua mídia disponível.</dd>
						<dt>
							<code>POST /commands/run</code>
						</dt>
						<dd>
							<code>{'{"chatId":"...","command":"!ping"}'}</code>. Envie{' '}
							<code>messageId</code> ao referenciar uma mensagem. Use{' '}
							<code>mentionedContactIds</code> para incluir menções.
						</dd>
						<dt>
							<code>POST /messages</code>
						</dt>
						<dd>
							<code>{'{"chatId":"...","text":"Olá!"}'}</code>
						</dd>
						<dt>
							<code>POST /polls</code>
						</dt>
						<dd>
							<code>
								{'{"chatId":"...","name":"Vamos?","options":["Sim","Não"]}'}
							</code>
						</dd>
					</dl>
					<p>
						O WebSocket entrega eventos ao vivo no formato{' '}
						<code>{'{event, data, timestamp}'}</code>. Consulte o histórico pela API
						após uma desconexão.
					</p>
				</details>
			</section>
		</>
	);
}

export function AutomatePage() {
	const { instances, instance, settings, slots, missing } =
		useLoaderData<typeof loadAutomate>();
	const owner = useOwner();
	const [params] = useSearchParams();
	const gramonta = Boolean(owner && params.get('aba') === 'gramonta');
	return (
		<>
			<Header
				title="Kozz Automate"
				description="Gerencie os comandos e conecte suas instâncias a outros sistemas."
			/>
			{owner && (
				<nav className="form-actions" aria-label="Área do Kozz Automate">
					<Link
						className={'button ' + (!gramonta ? 'primary' : 'secondary')}
						to={instance ? route(instance.activation.id) : '/kozz-automate/'}
					>
						Instâncias
					</Link>
					<Link
						className={'button ' + (gramonta ? 'primary' : 'secondary')}
						to="/kozz-automate/?aba=gramonta"
					>
						Comandos e posts do Gramonta
					</Link>
				</nav>
			)}
			{gramonta ? (
				<OwnerAutomations />
			) : !instances.length ? (
				<EmptyInstances />
			) : (
				<nav className="automate-instances" aria-label="Escolher instância">
					{instances.map(({ activation }) => (
						<Link
							key={activation.id}
							to={route(activation.id)}
							className={
								'button ' +
								(instance?.activation.id === activation.id ? 'primary' : 'secondary')
							}
							aria-current={
								instance?.activation.id === activation.id ? 'page' : undefined
							}
						>
							{activation.whatsappNumber}
						</Link>
					))}
				</nav>
			)}
			{missing && (
				<p className="error" role="alert">
					Instância não encontrada.
				</p>
			)}
			{instance?.aiStatus === 'active' && (
				<Routine key={"routine-" + instance.activation.id} id={instance.activation.id} />
			)}
			{instance && settings && (
				<Settings
					key={instance.activation.id}
					id={instance.activation.id}
					initial={settings}
					slots={slots}
				/>
			)}
		</>
	);
}
