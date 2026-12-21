import { useEffect, useState } from 'react';
import { QrCode } from 'lucide-react';
import type {
	ConnectionState,
	ConnectionStatus,
} from '../../../src/Services/TenantActivation/dashboard-contracts';
import { activationApi, request } from '../api';

const connectionLabels: Record<ConnectionState, string> = {
	online: 'WhatsApp online',
	disconnected: 'WhatsApp desconectado',
	waiting_for_pairing: 'Escaneie o QR pelo WhatsApp',
	refreshing_qr: 'Atualizando o QR…',
	unavailable: 'Não foi possível consultar a conexão. O painel vai tentar novamente.',
	number_mismatch:
		'O QR foi lido, mas não foi possível confirmar o número. Use o WhatsApp do número aprovado acima.',
	identity_unverified: 'O WhatsApp não forneceu um número que o Kozz pudesse verificar.',
	passkey_required:
		'O WhatsApp exigiu uma chave de acesso. Se acontecer de novo, fale com o suporte do Kozz.',
	starting: 'Gerando o QR do WhatsApp…',
	paired: 'Número vinculado. Preparando o Kozz.',
	activating: 'Iniciando o bot e a conexão com o WhatsApp',
	activation_failed:
		'Não foi possível iniciar a instância. Confira novamente em instantes.',
	relink_required:
		'O vínculo com o WhatsApp foi perdido. Fale com o responsável pelo Kozz.',
	expired: 'Mensalidade vencida',
	pairing_idle: 'Gere um novo QR para conectar seu WhatsApp.',
};

type ConnectionSnapshot = ConnectionStatus & { qrDeadline?: number };

function snapshot(
	instance: ConnectionStatus | null,
	requestedAt: number
): ConnectionSnapshot | null {
	if (
		instance?.state !== 'waiting_for_pairing' ||
		!instance.qr?.startsWith('data:image/svg+xml;base64,')
	)
		return instance;
	const msLeft = instance.expiresInMs ?? (instance.expiresAt ?? 0) - Date.now();
	return { ...instance, qrDeadline: requestedAt + Math.max(0, msLeft) };
}

export function Connection({ id }: { id: string }) {
	const url = activationApi(id) + '/instance';
	const [status, setStatus] = useState<ConnectionSnapshot | null>();
	const [clock, setClock] = useState(() => performance.now());
	const [retrying, setRetrying] = useState(false);
	const [error, setError] = useState('');
	useEffect(() => {
		if (retrying) return;
		const controller = new AbortController();
		let timer: number;
		async function poll() {
			const requestedAt = performance.now();
			let delay = 2000;
			try {
				const { instance } = await request<{ instance: ConnectionStatus | null }>(
					url,
					undefined,
					controller.signal
				);
				if (!controller.signal.aborted) {
					setClock(performance.now());
					setStatus(snapshot(instance, requestedAt));
					if (instance?.state === 'online') delay = 8000;
				}
			} catch {
				if (!controller.signal.aborted) {
					setStatus(current =>
						current?.qrDeadline && current.qrDeadline > performance.now()
							? current
							: { state: 'unavailable' }
					);
					delay = 4000;
				}
			}
			if (!controller.signal.aborted) timer = window.setTimeout(poll, delay);
		}
		void poll();
		return () => {
			controller.abort();
			clearTimeout(timer);
		};
	}, [url, retrying]);
	const deadline = status?.qrDeadline;
	useEffect(() => {
		if (deadline === undefined) return;
		const expiresAt = deadline;
		let timer: number;
		function tick() {
			const now = performance.now();
			setClock(now);
			const remaining = expiresAt - now;
			if (remaining > 0)
				timer = window.setTimeout(tick, Math.min(1000, remaining + 1));
		}
		tick();
		return () => clearTimeout(timer);
	}, [deadline]);
	const seconds = Math.max(0, Math.ceil(((deadline ?? clock) - clock) / 1000));
	const qr = seconds > 0 ? status?.qr : undefined;
	const state = deadline !== undefined && !qr ? 'refreshing_qr' : status?.state;
	const canRetry = status?.canRetry;
	let label = state ? connectionLabels[state] : 'Consultando o WhatsApp…';
	if (status === null) label = 'Aguardando preparação da instância.';
	if (state === 'waiting_for_pairing' && !qr)
		label = 'WhatsApp aguardando vínculo. Fale com o responsável pelo Kozz.';
	if (state === 'unavailable' && canRetry)
		label = 'Não foi possível gerar o QR. Tente novamente.';
	if (state === 'number_mismatch' && !canRetry)
		label = 'A sessão conectada não corresponde ao número aprovado.';
	if (retrying) label = 'Preparando novo QR…';
	async function retry() {
		setError('');
		setRetrying(true);
		const requestedAt = performance.now();
		try {
			const { instance } = await request<{ instance: ConnectionStatus }>(
				url + '/pair',
				{}
			);
			setClock(performance.now());
			setStatus(snapshot(instance, requestedAt));
		} catch (error) {
			setError((error as Error).message);
		} finally {
			setRetrying(false);
		}
	}
	return (
		<section className="detail-section">
			<h3>Conexão com o WhatsApp</h3>
			<p className="connection-label" role="status">
				<span className={state === 'online' ? 'dot online' : 'dot'} />
				{label}
			</p>
			{(qr || state === 'refreshing_qr') && (
				<>
					<figure className="pairing-figure">
						<div className="pairing-qr">
							{qr ? (
								<img
									className="qr"
									alt="QR para vincular seu WhatsApp"
									width="384"
									height="384"
									src={qr}
								/>
							) : (
								<span>Atualizando…</span>
							)}
						</div>
						<figcaption>
							{qr ? `Este QR expira em ${seconds} s` : 'Aguardando o próximo QR'}
						</figcaption>
					</figure>
					<p>
						Abra esta página em um computador ou em outra tela. No celular do
						número aprovado, abra <strong>Dispositivos conectados</strong> no
						menu ⋮ do Android ou nas <strong>Configurações</strong> do iPhone.
						Toque em <strong>Conectar dispositivo</strong> e aponte a câmera do
						WhatsApp para o QR.
					</p>
				</>
			)}
			{canRetry && (
				<button
					className="button secondary"
					type="button"
					disabled={retrying}
					onClick={retry}
				>
					<QrCode size={16} aria-hidden="true" />{' '}
					{retrying ? 'Preparando…' : 'Gerar novo QR'}
				</button>
			)}
			{error && (
				<p className="error" role="alert">
					{error}
				</p>
			)}
		</section>
	);
}
