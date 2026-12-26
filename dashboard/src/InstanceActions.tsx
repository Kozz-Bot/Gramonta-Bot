import { useState, type FormEvent } from 'react';
import type { InstanceDetails } from './api';
import { dateText } from './ui';

type Action = 'replace-number' | 'cancel-renewal' | 'remove';
type Props = {
	controls: NonNullable<InstanceDetails['controls']>;
	number: string;
	busy?: boolean;
	run: (action: Action, body: { revision: number; number?: string }) => Promise<void>;
};

export function InstanceActions({ controls, number, busy, run }: Props) {
	const [action, setAction] = useState<Action>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState('');
	const disabled = saving || busy;
	const replace = action === 'replace-number';
	const cancel = action === 'cancel-renewal';
	function select(next?: Action) {
		setError('');
		setAction(next);
	}
	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (!action || disabled) return;
		const fields = new FormData(event.currentTarget);
		setSaving(true);
		setError('');
		try {
			await run(action, {
				revision: controls.revision,
				...(replace && { number: String(fields.get('replacement') ?? '') }),
			});
			select();
		} catch (cause) {
			setError((cause as Error).message);
		} finally {
			setSaving(false);
		}
	}
	if (!controls.endsAt && !controls.canReplace && !controls.canCancel && !controls.canRemove) return null;
	return (
		<section className="detail-section">
			{controls.endsAt && <p role="status">Renovação cancelada. A instância será removida ao fim do período pago, em {dateText(controls.endsAt)}.</p>}
			{!action ? (
				<div className="form-actions">
					{controls.canReplace && <button type="button" className="button secondary" disabled={disabled} onClick={() => select('replace-number')}>Trocar número</button>}
					{controls.canCancel && <button type="button" className="button secondary" disabled={disabled} onClick={() => select('cancel-renewal')}>Cancelar assinatura</button>}
					{controls.canRemove && <button type="button" className="button secondary" disabled={disabled} onClick={() => select('remove')}>Excluir instância</button>}
				</div>
			) : (
				<form className="activation-form" onSubmit={submit}>
					{replace ? <>
						<label htmlFor="replacement">Novo número do WhatsApp</label>
						<input id="replacement" name="replacement" type="tel" required maxLength={30} placeholder="+55 (11) 91234-5678" disabled={disabled} />
						<p>A instância de {number} será encerrada agora. O plano, o pagamento e a vigência passam para a nova instância. Pareie o novo WhatsApp por QR. As conversas e configurações antigas não serão copiadas.</p>
					</> : cancel ? (
						<p>Cancelar a renovação de {number}? Você poderá usar a instância até o fim do período pago. Depois, ela será removida da conta.</p>
					) : (
						<p>Excluir a instância de {number} agora? O acesso a ela será encerrado imediatamente.</p>
					)}
					{error && <p role="alert" className="error">{error}</p>}
					<div className="form-actions">
						<button type="submit" className="button primary" disabled={disabled}>
							{saving ? 'Salvando…' : replace ? 'Confirmar troca' : cancel ? 'Confirmar cancelamento' : 'Confirmar exclusão'}
						</button>
						<button type="button" className="button secondary" disabled={disabled} onClick={() => select()}>Voltar</button>
					</div>
				</form>
			)}
		</section>
	);
}
