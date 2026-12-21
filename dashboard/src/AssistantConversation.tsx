import { useEffect, useRef, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { Button } from './ui';

type Message = { role: 'user' | 'assistant'; content: string };

export function ConversationThread({ messages, pendingInput, busy, owner = false }: {
	messages?: Message[]; pendingInput?: string; busy?: boolean; owner?: boolean;
}) {
	const thread = useRef<HTMLDivElement>(null);
	const empty = !messages?.length && !pendingInput && !busy;
	useEffect(() => {
		if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
	}, [messages, pendingInput, busy]);
	return (
		<div
			className="assistant-thread"
			data-empty={empty}
			ref={thread}
			role="log"
			aria-live="polite"
			aria-label="Conversa com o assistente"
			tabIndex={empty ? undefined : 0}
		>
			{!messages?.length && !pendingInput && <p className="muted">Peça um resumo de uma conversa ou prepare uma mensagem para revisar antes de enviar.</p>}
			{messages?.map((message, index) => <div className="assistant-message" data-role={message.role} key={index}>
				<strong>{message.role === 'user' ? 'Você' : 'Kozz'}</strong>
				<p>{owner ? message.content.replace(/^\[#CalvoGpt?\]:\s*/i, '') : message.content}</p>
			</div>)}
			{pendingInput && <div className="assistant-message" data-role="user"><strong>Você</strong><p>{pendingInput}</p></div>}
			{busy && <p className="muted">Consultando o assistente…</p>}
		</div>
	);
}

export function ConversationComposer({ draft, change, send, maxLength, busy }: {
	draft: string; change: (value: string) => void; send: (event: FormEvent) => void;
	maxLength: number; busy?: boolean;
}) {
	return (
		<form className="assistant-form" onSubmit={send}>
			<textarea aria-label="Mensagem para a IA" placeholder="Mensagem"
				value={draft} onChange={event => change(event.target.value)} maxLength={maxLength} rows={1} />
			<Button type="submit" variant="primary" disabled={busy || !draft.trim()}>
				<Send size={16} aria-hidden="true" /> Enviar à IA
			</Button>
		</form>
	);
}
