import { Bold, Line } from 'kozz-module-maker';

export const Help = () => (
	<>
		<Line>
			<Bold>Anti-todos</Bold>
		</Line>
		<Line>
			Marca como lidas as mensagens com a marcação de todos do WhatsApp ou @todos
			digitado e responde com a figurinha salva como tagged.
		</Line>
		<Line>Somente o dono do bot pode configurar, dentro de um grupo.</Line>
		<Line>
			Envie <Bold>!antitodos</Bold> para ativar neste grupo. Envie novamente para
			desativar.
		</Line>
		<Line>
			A configuração de cada grupo é independente e continua após reiniciar o bot.
		</Line>
	</>
);

export const Feedback = ({ text }: { text: string }) => <Line>{text}</Line>;
export const Changed = ({ enabled }: { enabled: boolean }) => (
	<Line>Anti-todos {enabled ? 'ativado' : 'desativado'} neste grupo.</Line>
);
