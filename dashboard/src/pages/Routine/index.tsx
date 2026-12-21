import { useRoutine } from './behavior';
import './styles.css';
export function Routine(props: { id: string }) {
	const {
		data,
		config,
		error,
		save,
		busy,
		run,
		toggle,
		open,
		older,
		conversation,
		date,
	} = useRoutine(props);
	return (
		<section className="surface automate-section ai-routine">
			<h2>Rotina de IA</h2>
			<p className="muted">
				A IA consulta o histórico local por páginas até obter os dados necessários ou
				chegar ao fim da conversa.
			</p>
			{error && (
				<p role="alert" className="error">
					{error}
				</p>
			)}
			{data && (
				<>
					<form onSubmit={save}>
						<label>
							Instruções
							<textarea
								name="prompt"
								defaultValue={config.prompt}
								required
								maxLength={6000}
								rows={4}
							/>
						</label>
						<div className="routine-row">
							<label>
								Frequência
								<select name="day" defaultValue={config.day ?? ''}>
									<option value="">Todos os dias</option>
									{[
										'domingo',
										'segunda',
										'terça',
										'quarta',
										'quinta',
										'sexta',
										'sábado',
									].map((d, i) => (
										<option key={d} value={i}>
											Semanal · {d}
										</option>
									))}
								</select>
							</label>
							<label>
								Hora
								<input type="time" name="time" required defaultValue={config.time} />
							</label>
							<label>
								Fuso horário
								<input
									name="zone"
									required
									defaultValue={config.zone}
									placeholder="America/Sao_Paulo"
								/>
							</label>
						</div>
						<fieldset>
							<legend>Ações automáticas sem confirmação</legend>
							<p>
								Marque apenas o que a rotina pode executar. Especifique o destino e a
								ação nas instruções.
							</p>
							{[
								['whatsapp_send_message', 'Enviar mensagens'],
								['whatsapp_send_poll', 'Enviar enquetes'],
								['whatsapp_run_command', 'Executar comandos permitidos'],
							].map(([name, label]) => (
								<label key={name}>
									<input
										type="checkbox"
										name="actions"
										value={name}
										defaultChecked={config.actions.includes(name)}
									/>{' '}
									{label}
								</label>
							))}
						</fieldset>
						<div className="routine-row">
							<button className="button primary" disabled={busy}>
								Salvar rotina
							</button>
							{data.config && (
								<>
									<button
										type="button"
										className="button secondary"
										onClick={run}
										disabled={busy}
									>
										Rodar agora
									</button>
									<button
										type="button"
										className="button secondary"
										onClick={toggle}
										disabled={busy}
									>
										{data.due ? 'Pausar' : 'Retomar'}
									</button>
								</>
							)}
						</div>
					</form>
					{data.config && (
						<p role="status">
							Rodar agora usa a configuração salva. Última execução ·{' '}
							{data.history.length ? date(data.history[0].started) : 'Nenhuma'} ·
							Próxima · {data.due ? date(data.due) : 'Pausada'} ({config.zone})
						</p>
					)}
					{conversation && <pre id="routine-chat">{conversation}</pre>}
					{older && (
						<button
							type="button"
							className="button secondary"
							disabled={busy}
							onClick={older}
						>
							Mensagens anteriores
						</button>
					)}
					{data.history.map((entry, i) => (
						<details key={entry.started} open={i === 0}>
							<summary>
								{date(entry.started)} · {entry.status}
							</summary>
							<pre>{entry.result}</pre>
							{entry.chats.map(chat => (
								<a key={chat} href="#routine-chat" onClick={event => { event.preventDefault(); void open(chat); }}>
									Abrir conversa · {chat}
								</a>
							))}
						</details>
					))}
				</>
			)}
		</section>
	);
}
