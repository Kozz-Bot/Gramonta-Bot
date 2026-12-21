import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, Card } from '../ui';
import { errorText, ownerRequest, when, type OwnerState, type Pending, type ToolReply } from './api';

type Workspace = {
	state?: OwnerState;
	busy: boolean;
	error: string;
	feedback: string;
	execute: (path: string, payload: object) => Promise<boolean>;
	reload: () => Promise<void>;
	review: (action: Pending) => void;
};

const context = createContext<Workspace | null>(null);
export const useOwner = () => useContext(context);

export function OwnerWorkspace({ children }: { children: ReactNode }) {
	const [state, update] = useState<OwnerState>();
	const [error, setError] = useState('');
	const [feedback, setFeedback] = useState('');
	const [busy, setBusy] = useState(false);
	const [preview, setPreview] = useState<Pending>();
	const dialog = useRef<HTMLDialogElement>(null);
	const operation = useRef(false);
	const version = useRef(0);

	const reload = useCallback(async () => {
		const revision = ++version.current;
		try {
			const data = await ownerRequest<OwnerState>('state');
			if (revision === version.current) update(data);
		} catch (error) {
			if (revision === version.current) setError(errorText(error));
		}
	}, []);
	useEffect(() => { void reload(); }, [reload]);
	useEffect(() => {
		if (preview && !dialog.current?.open) dialog.current?.showModal();
	}, [preview]);

	async function execute(path: string, payload: object) {
		if (operation.current) return false;
		operation.current = true;
		setBusy(true);
		setFeedback('');
		setError('');
		try {
			const result = await ownerRequest<ToolReply>(path, payload);
			setFeedback(path === 'chat' ? '' : result.text);
			if (path === 'tool' && result.pending.length) setPreview(result.pending.at(-1));
			await reload();
			return true;
		} catch (error) {
			setError(errorText(error));
			await reload();
			return false;
		} finally {
			operation.current = false;
			setBusy(false);
		}
	}
	async function decide(accept: boolean) {
		if (!preview) return;
		await execute('approve', { id: preview.id, accept });
		dialog.current?.close();
	}
	return (
		<context.Provider value={{ state, busy, error, feedback, reload, execute, review: setPreview }}>
			{children}
			<dialog
				className="owner-dialog"
				ref={dialog}
				aria-labelledby="owner-review-title"
				onCancel={event => { if (busy) event.preventDefault(); }}
				onClose={() => setPreview(undefined)}
			>
				<h2 id="owner-review-title">Revisar ação</h2>
				{preview && <pre>{preview.preview}</pre>}
				<div className="form-actions">
					<Button variant="primary" disabled={busy} onClick={() => void decide(true)}>Aceitar e executar</Button>
					<Button disabled={busy} onClick={() => void decide(false)}>Recusar</Button>
					<Button disabled={busy} onClick={() => dialog.current?.close()}>Fechar</Button>
				</div>
			</dialog>
		</context.Provider>
	);
}

export function OwnerFeedback() {
	const owner = useOwner();
	return (
		<>
			{owner?.error && <p className="error" role="alert">{owner.error}</p>}
			{owner?.feedback && <p role="status">{owner.feedback}</p>}
		</>
	);
}

export function OwnerApprovals() {
	const owner = useOwner();
	return (
		<Card className="assistant-card">
			<h3>Confirmações do WhatsApp</h3>
			{owner?.state?.pending.length ? (
				<ul className="owner-list">
					{owner.state.pending.map(action => (
						<li key={action.id} className="owner-entry">
							<strong>{action.preview.split('\n').find(line => line.trim())}</strong>
							<small className="muted">Expira em {when(action.expiresAt)}</small>
							<Button disabled={owner.busy} onClick={() => owner.review(action)}>Revisar</Button>
						</li>
					))}
				</ul>
			) : <p className="muted">Nenhuma ação pendente.</p>}
		</Card>
	);
}
