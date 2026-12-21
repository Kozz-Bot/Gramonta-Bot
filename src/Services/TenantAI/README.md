### Rotinas de IA no Kozz Automate

Com o adicional de IA vigente, selecione a instância em Kozz Automate e salve
as instruções, frequência, hora e fuso IANA. A rotina começa em leitura.
Cada permissão marcada autoriza a respectiva ação sem revisão por execução,
inclusive em **Rodar agora**. Especifique ação e destino nas instruções.
Pausar mantém a execução manual disponível. Salve as alterações antes de rodar.

O painel consulta a fila a cada 15 segundos. O arquivo privado
`.runtime/tenant-activation/routines.sqlite` guarda uma configuração por
conta e ativação e as últimas 30 execuções. A reserva e o avanço da agenda
ocorrem na mesma transação antes de chamar a IA. Após indisponibilidade, a
fila processa uma ocorrência atrasada e calcula a próxima a partir de agora.
O listener único marca execuções interrompidas como falhas sem repetir ações.
Confira o WhatsApp antes de repetir uma operação incerta.

A autorização do plano e da instância é revalidada pelo TenantAI e pelo
Automate. Não é necessário cliente MCP.
A rotina usa o recurso `chat_history_page` da ZAPO pelo Gateway. É preciso
atualizar os dois módulos juntos. O chat interativo, a API pública e o MCP
mantêm seus contratos. A IA escolhe se precisa de outra página repetindo
`whatsapp_chat_history`. O servidor conserva o cursor por conversa e execução.
O painel permite abrir as páginas anteriores a partir dos links do resultado.
Uma execução manual retorna HTTP 202 e o painel acompanha seu andamento.

- Cada consulta busca até 30 mensagens (15 por padrão), das mais novas às
  mais antigas. Não há limite total de páginas ou mensagens por conversa.
  Uma página com dados renova a janela de 75 s e não consome o limite de
  seis rodadas sem avanço ou doze chamadas comuns. O modelo tem até 25 s
  por resposta, a ZAPO tem 15 s por página e o transporte aguarda até 18 s.
- A execução retém as duas rodadas recentes e notas cumulativas do modelo
  (até 6 mil caracteres). O modelo pode resumir ou omitir detalhes. O texto
  de cada mensagem é limitado a 1.500 caracteres e as mídias não são baixadas.
  Páginas com texto cortado ou registros ilegíveis indicam conteúdo parcial.
- O resultado indica quantos registros foram consultados e se ainda havia
  páginas. O fim indica apenas que os dados locais se esgotaram. A sincronização
  pode estar incompleta. O histórico é dinâmico, sem instantâneo. Se o cursor
  desaparecer, a consulta falha em vez de recomeçar ou repetir ações.
