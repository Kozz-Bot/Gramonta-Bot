import { useRef, useState } from 'react';
import type { CommandMediaSlot } from '../../../src/Services/TenantActivation/dashboard-contracts';
import { dashboardApiPath, requestMedia } from '../api';

const groups = ['antitodos', 'wordle', 'autostatus'] as const;

function MediaRow({ path, slot }: { path: string; slot: CommandMediaSlot }) {
	const input = useRef<HTMLInputElement>(null);
	const [configured, setConfigured] = useState(slot.configured);
	const [pending, setPending] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [error, setError] = useState('');
	const [notice, setNotice] = useState('');
	const video = slot.kind === 'video';
	const limit = slot.maxBytes / 1024 ** 2;
	const mediaPath = `${path}/${slot.id}`;

	async function update(file?: File) {
		setNotice('');
		setError('');
		if (file && file.size > slot.maxBytes) {
			setError(`O arquivo deve ter até ${limit} MB.`);
			return;
		}
		setPending(true);
		try {
			const result = await requestMedia(mediaPath, file);
			setConfigured(result.configured);
			setNotice(file ? 'Mídia salva.' : 'Mídia removida.');
		} catch (error) {
			setError(error instanceof Error ? error.message : 'Tente novamente.');
		} finally {
			setPending(false);
			setConfirming(false);
		}
	}

	return (
		<li className="command-media-row">
			<div>
				<strong>{slot.label}</strong>
				<small>
					{configured ? 'Configurada' : 'Sem mídia'} ·{' '}
					{video ? 'MP4 (H.264/AAC)' : 'PNG, JPEG ou WebP'} · Até {limit} MB
				</small>
				{slot.trimToSeconds && (
					<small>Publica os primeiros {slot.trimToSeconds} segundos.</small>
				)}
			</div>
			{confirming ? (
				<div className="command-media-actions">
					<span>Remover esta mídia?</span>
					<button
						type="button"
						className="button secondary"
						disabled={pending}
						onClick={() => void update()}
					>
						{pending ? 'Removendo…' : 'Confirmar remoção'}
					</button>
					<button
						type="button"
						className="button secondary"
						disabled={pending}
						onClick={() => setConfirming(false)}
					>
						Cancelar
					</button>
				</div>
			) : (
				<div className="command-media-actions">
					{configured && (
						<a
							className="button secondary"
							href={dashboardApiPath(mediaPath)}
							target="_blank"
							rel="noopener"
							aria-label={`Ver mídia: ${slot.label}`}
						>
							Ver mídia
						</a>
					)}
					<input
						ref={input}
						type="file"
						accept={video ? '.mp4,video/mp4' : 'image/png,image/jpeg,image/webp'}
						hidden
						disabled={pending}
						onChange={event => {
							const file = event.currentTarget.files?.[0];
							event.currentTarget.value = '';
							if (file) void update(file);
						}}
					/>
					<button
						type="button"
						className="button secondary"
						disabled={pending}
						aria-label={`${configured ? 'Substituir' : 'Enviar'} mídia: ${slot.label}`}
						onClick={() => input.current?.click()}
					>
						{pending ? 'Enviando…' : configured ? 'Substituir' : 'Enviar mídia'}
					</button>
					{configured && (
						<button
							type="button"
							className="button secondary"
							disabled={pending}
							aria-label={`Remover mídia: ${slot.label}`}
							onClick={() => {
								setNotice('');
								setError('');
								setConfirming(true);
							}}
						>
							Remover
						</button>
					)}
				</div>
			)}
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			{notice && (
				<p role="status" className="command-media-notice">
					{notice}
				</p>
			)}
		</li>
	);
}

export function CommandMedia({
	path,
	slots,
}: {
	path: string;
	slots: CommandMediaSlot[];
}) {
	return (
		<section className="surface automate-section" aria-labelledby="command-media">
			<h2 id="command-media">Mídias dos comandos</h2>
			{groups.map(command => (
				<div className="command-media-group" key={command}>
					<h3>!{command}</h3>
					{command === 'wordle' && (
						<p className="muted">
							O !debug também usa a figurinha de vitória quando ela está configurada.
						</p>
					)}
					{command === 'autostatus' && (
						<p className="muted">
							Horários de Brasília. Ative as publicações e escolha os grupos com
							!autostatus no WhatsApp.
						</p>
					)}
					<ul className="command-media-list">
						{slots
							.filter(slot => slot.command === command)
							.map(slot => (
								<MediaRow key={slot.id} path={path} slot={slot} />
							))}
					</ul>
				</div>
			))}
		</section>
	);
}
