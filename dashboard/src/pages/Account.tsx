import { useState } from 'react';
import { LogOut, UserRound } from 'lucide-react';
import { openLogin, request, type Session } from '../api';
import { Header } from '../ui';
import { ownerRequest } from '../owner/api';

export function AccountPage({ email, role }: Session) {
	const [leaving, setLeaving] = useState(false);
	const [error, setError] = useState('');
	async function logout(all = false) {
		setError('');
		setLeaving(true);
		try {
			if (all) await ownerRequest('logout-all', {});
			else await request('/logout', {});
			openLogin(false);
		} catch (error) {
			setError((error as Error).message);
			setLeaving(false);
		}
	}
	return (
		<>
			<Header title="Conta" />
			<section className="surface form-surface">
				<div className="profile-heading">
					<span className="tile-icon">
						<UserRound size={22} aria-hidden="true" />
					</span>
					<h2>Dados de acesso</h2>
				</div>
				<dl className="details-grid">
					<div>
						<dt>E-mail</dt>
						<dd>{email}</dd>
					</div>
					<div>
						<dt>Nível de acesso</dt>
						<dd>{role === 'owner' ? 'Proprietário' : 'Cliente'}</dd>
					</div>
				</dl>
				<div className="detail-section">
					<button
						type="button"
						className="button secondary"
						onClick={() => void logout()}
						disabled={leaving}
					>
						<LogOut size={16} aria-hidden="true" />{' '}
						{leaving ? 'Encerrando…' : 'Sair da conta'}
					</button>
					{role === 'owner' && <button className="button secondary" type="button" disabled={leaving} onClick={() => {
						if (window.confirm('Encerrar todas as sessões e revogar os agentes externos do proprietário?')) void logout(true);
					}}>Encerrar todos os acessos</button>}
					{error && (
						<p className="error" role="alert">
							{error}
						</p>
					)}
				</div>
			</section>
		</>
	);
}
