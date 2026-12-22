# Central web do Gramonta

A conta do cliente abre em `/wpp/`, na origem **HTTPS** gerenciada pela
infraestrutura. O painel React abre em `/wpp/conta/` e reúne as funções do cliente
e do proprietário.
`/wpp` redireciona para `/wpp/`. O API Gateway da porta 8000 encaminha a rota
por padrão para `127.0.0.1:4890`. No modo padrão, o painel executa dentro do processo existente `kozz-bot`;
não há outro processo PM2 nem porta pública nova. A porta interna pode ser
alterada com `WPP_PANEL_PORT`, mantendo o destino do proxy correspondente.

## Entrar

1. Entre no Kozz Connect com o e-mail e a senha da conta proprietária.
2. Use **Gestão de instâncias**, **Conversas** e **Ações e atividade** no menu.
   Na **Visão geral**, use **Ferramentas do proprietário** para acessar o
   assistente administrativo do Gramonta. O modo aparece mesmo quando a conta
   proprietária está sem instâncias de cliente.
   Em **Kozz Automate**, abra **Comandos e posts do Gramonta**.

Os endereços antigos `/wpp/proprietario/` e `/wpp/gestao/` redirecionam para
a Visão geral no modo proprietário e para `/wpp/conta/gestao/`. O painel
continua usando as rotas existentes e o mesmo armazenamento.

O nível Proprietário pertence à conta cujo ID interno está configurado em
`WPP_OWNER_ACCOUNT_ID` no ambiente privado do `kozz-bot`. O operador configura
o ID de uma conta já cadastrada. As demais contas têm nível Cliente, inclusive
quando cadastram o mesmo WhatsApp do Gramonta. `WPP_OWNER_PHONE` identifica a
sessão do WhatsApp usada pelas ferramentas privadas do Gramonta.
A sessão do Kozz Connect vale sete dias
e permanece válida após o reinício do serviço. Conversas da central e prévias
ficam em memória e são descartadas no reinício.

**Sair da central** encerra a sessão atual do Kozz Connect. **Encerrar todos os
acessos** termina todas as sessões da conta e revoga agentes externos. O
mesmo encerramento geral está disponível no chat consigo mesmo com
`!ai painel sair` ou `!ai painel revogar`.

O endereço externo deve manter seu Host original ao passar pela infraestrutura
até o API Gateway (`changeOrigin: false`). A origem é comparada com
`https://Host` e a sessão fica vinculada a ela. O backend recebe HTTP apenas no
loopback; o TLS termina na infraestrutura, conforme orientação do proprietário.
Cookies são sempre Secure: o endereço HTTP direto do servidor não permite login.
Não há necessidade de expor a porta 4890 ou de habilitar CORS.

## Contas e ativações do Kozz

Em `/wpp/`, a pessoa entra ou cria conta com e-mail e senha. O painel do
cliente abre em `/wpp/conta/` e tem as páginas **Visão geral**,
**Instâncias**, **Pagamentos** e **Conta**.

- **Instâncias** cadastra outro número no mesmo login e mostra o plano, a
  vigência, o acesso à IA e o QR de cada número. O cliente pode editar um
  pedido até a aprovação.
- **Pagamentos** mostra a mensalidade e as instruções do Pix para cada
  pedido pendente, com acesso ao envio do comprovante.
- **Conta** mostra o e-mail e o nível de acesso e permite encerrar a sessão.

Os dados e sessões ficam em `.runtime/tenant-activation/`.

O frontend React fica em `dashboard/`. As páginas carregam dados pelos
loaders do React Router usando `/wpp/conta/api/`. As consultas por página
usam `session`, `overview`, `activations`, `activations/:id` e `payments`.
`npm run check:dashboard` confere os tipos do frontend. `npm run build`
compila o bot e gera os arquivos estáticos em `dist/Services/OwnerPanel/public/painel-assets/`.

Cada instância custa R$ 20 por mês. O adicional opcional do comando de IA
custa R$ 15 por mês para o número selecionado. O responsável informa
`WPP_SUBSCRIPTION_PIX_KEY` e `WPP_SUBSCRIPTION_WHATSAPP` (formato internacional
com `+`) na configuração privada do processo. Com os dois valores configurados, o cliente vê as
instruções e pode enviar o comprovante ao contato do responsável no WhatsApp.

Depois de confirmar o crédito, o proprietário abre **Gestão de instâncias** em
seu painel privado, busca o número ou o e-mail, abre a instância e seleciona a
data de vigência em **Aprovar Pix**.
A confirmação registra o pagamento e enfileira a ativação uma única vez. O
cliente vê o pagamento aprovado e o estado da instância. Quando existe um
vínculo no gerenciador, a página acompanha a conexão do WhatsApp.

Para cada número aprovado, a fila cria um processo de pareamento ZAPO
isolado no PM2. A tela da instância acompanha a confirmação do Pix. Em
**Instâncias**, abra o número aprovado em um computador
ou em outra tela. No telefone desse número, abra **Dispositivos conectados**,
toque em **Conectar dispositivo** e escaneie o QR com a câmera do WhatsApp.
O painel exibe a validade do QR e acompanha as trocas feitas pela ZAPO.
Quando a tentativa terminar, **Gerar novo QR** inicia outra. A tentativa
preserva o banco de sessão. O painel distingue um QR vencido, um número
diferente do aprovado e uma identidade que o WhatsApp não informou em formato
verificável. O diretório privado por ativação fica em
`.runtime/tenant-activation/pairing/<id>/`. O processo de pareamento termina ao
vincular a conta, ao acabar a sequência de códigos ou após dez minutos.
Após o vínculo, a fila confere o número
gravado no SQLite e aguarda o processo de pareamento sair antes de iniciar o
ZAPO permanente e o bot. O ZAPO reabre o mesmo banco. O bot usa o subdiretório
`bot/` para seus dados. O painel informa **WhatsApp online** assim que a
sessão estiver pronta e os comandos do plano estiverem registrados.

O bot de cliente registra o catálogo completo de comandos no seu próprio
namespace. `!help` mostra os usos e o Kozz Automate controla os comandos
por instância. `!ai` é registrado com o adicional vigente e atua no chat de
origem. Ao vencer a mensalidade, os dois processos encerram e conservam a
sessão. A gestão permite renovar a vigência da instância.

Os comandos de dono exigem a própria conta do WhatsApp conectado. Uma chave
do Kozz Automate tem identidade própria. Em **Kozz Automate → Mídias dos
comandos**, a conta da instância pode enviar, ver, substituir e remover a
figurinha do `!antitodos`, as de vitória e derrota do `!wordle` e os arquivos
por horário do `!autostatus`. O `!debug` também usa a figurinha de vitória.
As imagens estáticas podem ser PNG, JPEG ou WebP. Figurinhas animadas precisam
estar em WebP, medir 512 × 512 e ter até 480 KB. Os horários de vídeo aceitam
MP4 de até 64 MB, com H.264 e áudio AAC opcional. Aos sábados são publicados
os primeiros 90 segundos. Os horários seguem o fuso de Brasília.

As alterações de mídia valem no próximo uso. Os grupos e a ativação da agenda
continuam no `!autostatus`. Pelo WhatsApp, ainda é possível citar mídia e usar
`!save tagged` ou `!save periodic NOME`, com o nome sem extensão conforme
`!autostatus agenda`.

O painel indica as integrações que dependem de configuração. O operador pode
definir em `bot/.integrations.env` no diretório privado da ativação um endpoint
CalvoBank isolado com `COINS_API_BASE_URL` e `COINS_TOKEN`, o servidor RPG com
`CHAT_RPG_BASE_URL` e `CHAT_RPG_TOKEN`, ou `SPOTIFY_REFRESH_TOKEN` da conta da
instância. `!cnpj` também exige `API_BRASIL_BEARER` e
`API_BRASIL_DEVICE_TOKEN`. Reinicie o bot da instância após alterar o arquivo.
A consulta `!news today` pode usar o provedor comum, e a busca de notícias usa
o CalvoBank da instância. O envio de avisos por `!updates` é uma função da
infraestrutura do Gramonta.

### Gestão de instâncias

- **Nova instância** cadastra um número para uma conta existente. O pedido fica
  pendente até a confirmação do Pix.
- **Gerenciar** abre o número, o e-mail, o plano, a vigência e o estado da conexão.
  O proprietário pode editar o número e o adicional de IA e ajustar a vigência
  de pedidos aprovados. Os processos de clientes aplicam o plano e a vigência no
  próximo ciclo da fila.
- A troca de um número aprovado transfere a vigência para o novo número e cria
  seu próprio QR. O registro antigo fica acessível no filtro **Arquivadas** e
  conserva os dados e credenciais originais. Seu plano já foi transferido para
  o novo registro. Uma nova troca deve partir da instância atual.
- **Arquivar instância** retira a instância da conta do cliente, bloqueia o acesso
  às suas integrações e agenda a parada dos processos. **Restaurar instância**
  volta a exibir a instância e retoma os processos se o plano estiver vigente
  e o pareamento ainda for válido.
- **Instâncias da infraestrutura** mostra a conexão de Gramonta e Maquinário e
  mantém o reinício operacional. O vínculo do Gramonta com a conta proprietária
  fica protegido no cadastro. O reinício de um cliente inclui seu bot e ZAPO.
  O gerenciador confere os nomes, scripts e diretórios no PM2.

A conta do cliente só mostra **WhatsApp online** quando o número conectado
corresponde ao aprovado e o gateway confirma conexão, registro e ausência de
QR pendente. A adoção quita o trabalho na fila de provisionamento sem apagar a
aprovação. Reiniciar pelo painel conserva o banco da sessão e o nome do
processo. A configuração canônica dos processos continua em
`Projects/ecosystem.config.cjs`.

No diretório do Gramonta, a equipe de operação pode consultar o estado com
`node --env-file=.env scripts/manage-zapo.cjs status` e solicitar um reinício
com `node --env-file=.env scripts/manage-zapo.cjs restart NOME`.

O trabalho de provisionamento usa `aiEnabled` e `paidThrough` aprovados pelo
operador. O provisionador preenche
`KOZZ_TENANT_ID`, `KOZZ_TENANT_AI_ENABLED` e `KOZZ_TENANT_PAID_THROUGH` (fim
da vigência em milissegundos Unix). O módulo `!ai` checa a opção e a vigência
antes de executar comandos. A preferência pendente no painel do cliente não é
usada como autorização.

O gerenciador passa `KOZZ_CONNECT_DATA_DIR` absoluto ao worker do bot.
O padrão no servidor continua sendo `.runtime/tenant-activation` sob o
Gramonta. Ao configurar um diretório diferente, use o mesmo caminho em
todos os consumidores. O worker exige o caminho explícito, confere o número,
o namespace e `KOZZ_TENANT_REVISION` com o cadastro em leitura e recusa
comandos quando a configuração fica obsoleta. A rodada seguinte atualiza o
ambiente pelo PM2. Um script ou diretório divergente exige inspeção manual.

Os bancos de ativações e assistente usam `PRAGMA user_version` por arquivo.
O canal de diagnóstico `kozz.connect.sqlite` publica a duração em milissegundos
de migrações e da aquisição da trava de escrita, com o resultado da operação.
Para repetir a prova de compatibilidade, defina `KOZZ_ROLLBACK_BUILD` como o
caminho absoluto do `dist` compilado de `c271ac0` ao executar
`node --test test/tenant-activation.test.cjs`. O teste usa arquivos temporários.

Para reverter, suspenda as escritas, o agendador e a reconciliação. Encerre
os consumidores dos bancos, preserve uma cópia consistente com o WAL e
confira a integridade. Volte o painel e os workers ao mesmo build anterior,
mantendo o layout padrão e as sessões. A versão 1 é legível pela etapa 2.
Em caso de falha de integridade, restaure uma cópia verificada em diretório
separado e reconcilie alterações posteriores antes de retomar as escritas.
Confirme que há um único executor, as vigências e os vínculos de cada conta.

O gateway `kozz-connect-gw` escuta em `127.0.0.1:4523` e atende os namespaces
`tenant-<id>`. Os clientes usam as rotas de conta do `/wpp/`. Os processos
referenciam o código compilado e a chave de assinatura do servidor por caminhos
locais. Em um reinício do servidor, a fila recupera os processos ausentes das
contas pareadas e vigentes. Consulte `pm2 list` e `/wpp/conta/gestao/` para verificar
a ativação. Um processo online no PM2 ainda precisa confirmar registro do
WhatsApp e do catálogo antes de aparecer online no painel.

## Recursos

- **Agentes externos:** endpoint MCP remoto, lista de concessões, permissões,
  expiração, revogação individual e prévias dos agentes. A autorização OAuth exige
  consentimento no navegador e confirmação em duas etapas pelo WhatsApp. Consulte
  [OwnerMCP](../OwnerMCP/README.md). Encerrar todos os acessos também revoga agentes;
  sair de apenas um navegador preserva as concessões dos agentes.
  Em **Configurar autorização**, é possível habilitar execução autônoma sem
  aprovação por ação e marcar **Autorizar todos os métodos** (atuais e futuros).
  O modo autônomo e a ampliação para todos os métodos exigem confirmação explícita
  no formulário. A sessão humana é revalidada na ZAPO; o agente não pode promover
  sua própria autorização. Desmarcar todos os métodos permite definir uma lista.
  Essas mudanças preservam escopos/chats/prazo e invalidam prévias anteriores.

- **Ações e atividade:** módulos, grupos selecionados, ações pendentes e estado real
  de conexão/registro da sessão WhatsApp (sem QR ou credenciais).
- **Assistente IA:** conversa pelo Fuel IX usando as ferramentas privadas já
  existentes. As respostas ficam no painel. Geração de imagem/áudio e mensagem
  de tia ficam disponíveis pelo WhatsApp; o painel oferece ferramentas de texto,
  pesquisa web e gestão. O histórico padrão do chat de login não é enviado ao
  modelo. A conversa web fica na memória da sessão, limitada a doze mensagens.
- **Chats e histórico:** pesquisa de contatos/grupos, mensagens locais por
  intervalo de até sete dias, paginação e preparação de envios de texto.
  Datas são convertidas do horário do navegador para ISO com fuso explícito.
- **Posts periódicos:** seleção de grupos, remoção, pausa e retomada, compartilhando
  o estado do `!autostatus`. Adicionar e ativar um grupo pode retomar os demais
  previamente selecionados; a prévia lista os destinos resultantes.
- **Comandos:** catálogo real dos módulos/métodos iniciados, campos conforme seus
  schemas e seleção do chat de destino. Módulos mantêm validação e middlewares.
  Seus resultados aparecem no WhatsApp de destino; comandos de mídia devem ser
  executados no WhatsApp com os anexos apropriados.
- **Ações e atividade:** prévias da sessão atual e os últimos oitenta registros
  de auditoria (tipo, horário, estado e hash do destino; sem conteúdo de mensagens).

Envios, mudanças e execuções continuam exigindo **Aceitar / Recusar** na prévia.
A interface usa a mesma fila e o mesmo executor do `!ai`, com origens separadas
por navegador: uma aprovação da web não pode ser consumida por outro navegador
ou por um comando do WhatsApp. Cada token vence em cinco minutos e é consumido
antes da ação; falhas ou resultados incertos não geram repetição automática.

## Proteções

- A central, a gestão e o consentimento web do MCP do proprietário validam
  a sessão do Kozz Connect e o nível Proprietário a cada acesso.
- O servidor pede à ZAPO uma delegação interna de cinco minutos na primeira
  ferramenta que consulta ou age no WhatsApp. O pedido assinado é válido por
  trinta segundos e a ZAPO rejeita reuso. A emissão exige o WhatsApp registrado
  com o número exato do Gramonta. O login e a gestão abrem mesmo durante uma
  indisponibilidade do WhatsApp.
- O cookie HttpOnly/Secure/SameSite=Strict é limitado a `/wpp/`. O identificador
  aleatório de 256 bits fica salvo como hash no banco de contas. A
  credencial interna da ZAPO fica no servidor e a boundary armazena seu hash.
- Mutações exigem origem HTTPS exata e token CSRF da sessão. Cada sessão
  aceita uma operação de IA ou confirmação por vez.
- Dados, nomes e textos são renderizados como texto. A política de conteúdo
  restringe scripts, estilos e conexões à própria origem e impede iframes.
- APIs usam `Cache-Control: no-store`. Pesquisas e históricos usam POST com JSON.
- Acesso negado não revela stack traces, QR, caminhos privados ou respostas
  brutas de provedores. Aprovações não equivalem a entrega/leitura no WhatsApp.

## Desenvolvimento e ativação

Fontes em `auth.ts`, `server.ts`, `bridge.ts` e `public/`.
A assinatura usa o arquivo privado `.runtime/owner-panel/boundary.key` com 32 bytes
e modo 600. A ZAPO principal recebe o caminho em `ZAPO_OWNER_PANEL_KEY_FILE`
pelo PM2. O bot permite configurar o mesmo caminho em `WPP_OWNER_PANEL_KEY_FILE`.
O build Babel existente copia HTML/CSS/JS para `dist/Services/OwnerPanel/public/`.
Não é necessário instalar dependências nem publicar em hospedagem externa.

Checks na aplicação:

```sh
npm run build
npx tsc --noEmit --pretty false
node test/owner-panel.test.cjs
node test/owner-ai.test.cjs
node test/owner-ai-handler.test.cjs
node test/fuelix-web-search.test.cjs
node test/autostatus.test.cjs
```

Os testes HTTP abrem uma porta efêmera no loopback e simulam WhatsApp/Fuel IX.
Os testes de interface usam JSDOM para navegação, formulários, prévias e escape
de texto; não substituem uma inspeção visual em navegador real. Um comando e
clique reais do proprietário são necessários para validar o fluxo no seu aparelho.

No API Gateway, compilar `npm run build`; as rotas personalizadas ficam no arquivo
local ignorado `src/Router/routes.ts`. Preservar as outras rotas e configurações.
Para mudanças só na aplicação, compilar/reiniciar `kozz-bot`. Reiniciar também
`api-gateway` apenas se suas rotas/código mudarem. Esta alteração de sessões
inclui a ZAPO: compilar o fonte canônico e reiniciar `kozz-zapo` e `machine-ai-zapo`,
pois compartilham o dist. Não resetar credenciais ou pareamento. Depois, verificar
processos online, `/wpp/`, assets e APIs sem sessão pelo gateway.

Ativação em 2026-10-26: builds da aplicação e do API Gateway, check TypeScript e
19 testes focados/regressões passaram. `kozz-bot` e `api-gateway` reiniciados e
confirmados online. Pelo gateway, `/wpp/`, CSS e JS retornaram 200/no-store;
`/wpp` redirecionou corretamente, a API protegida recusou ausência de sessão
(401) e origem hostil (403). O desafio sozinho não concedeu acesso e os cookies
vieram Secure/HttpOnly/SameSite=Strict no caminho correto. O comando `painel` e
os métodos de aprovação foram confirmados no gateway. A sessão Gramonta permaneceu
conectada/registrada sem QR; a porta 4890 foi confirmada apenas em 127.0.0.1.
A terminação TLS externa, a inspeção visual no navegador e o comando real do
proprietário no aparelho não foram simulados por esses testes.

Atualização de sessões em 2026-10-26: prazo absoluto de 30 dias, persistência
após reinícios e revogação individual/global ativados. Builds da aplicação/ZAPO,
check TypeScript e 60 testes passaram, incluindo avanço simulado além de quinze
minutos e até o vencimento em trinta dias, reabertura do armazenamento, restauração
do transporte, recusa por troca de conta e revogação persistente. `kozz-bot`,
`kozz-zapo` e `ai-test-zapo` reiniciados e confirmados online; Gramonta conectado,
registrado e sem QR. `/wpp/` e assets responderam 200; APIs recusaram ausência de
sessão (401) e origem hostil (403). Login real do proprietário não foi simulado;
esse era o prazo do login antigo por código.

## Kozz Automate

A aba [Kozz Automate](https://gramont.digital/wpp/conta/kozz-automate/)
permite ativar ou desativar comandos por instância e gerar, substituir ou revogar
a chave de integração. Cada controle vale para o comando, seus métodos e aliases
no WhatsApp e nas execuções pela API. Os módulos do Gramonta vinculado aparecem
conforme iniciam. Em instâncias de clientes online, a lista consulta os métodos
registrados no gateway da própria instância. A chave é exibida ao ser gerada e só seu hash é
persistido. Todos os acessos usam a instância da chave e requerem vigência.
O WhatsApp precisa estar vinculado e disponível para ações e consultas a chats.

### API externa

Base HTTPS em `/wpp/automate/v1`. Use `Authorization: Bearer SUA_CHAVE`.
Rotas POST recebem JSON e exigem `Idempotency-Key`. Reutilize o mesmo
identificador, caminho e corpo JSON para repetir uma requisição após perder a
resposta. Espaços fora dos valores não importam; preserve a ordem dos campos e
dos itens de listas. Enquanto a chave estiver registrada para a instância, um
pedido diferente recebe `409 idempotency_conflict`.

Resultados sem incerteza ficam disponíveis por pelo menos 24 horas a partir
da primeira requisição e depois podem ser removidos. Uma nova submissão após
essa janela pode executar de novo. Resultados marcados com `uncertain: true`
e chaves sem resultado gravado não expiram pela limpeza automática. `409
idempotency_pending` indica que o servidor ainda está processando o pedido;
`409 idempotency_uncertain` indica que não há confirmação registrada e a
execução não pôde ser observada por este servidor. Ambos bloqueiam novo envio
com a mesma chave. Consulte a conversa ou o histórico quando aplicável antes de
tentar com outra chave; uma falta de confirmação não significa que nada foi
enviado.

| Método e caminho | Uso |
| --- | --- |
| `GET /commands` | Catálogo, métodos e estado dos comandos da instância |
| `GET /status` | Estado de conexão, registro e disponibilidade do WhatsApp |
| `GET /chats?limit=30` | Conversas disponíveis e seus identificadores |
| `GET /chats/{chatId}/messages?limit=20` | Resumo de mensagens recentes |
| `GET /chats/{chatId}/messages/{messageId}` | Mensagem e mídia disponível no chat indicado |
| `POST /commands/run` | `{ chatId, command, messageId?, mentionedContactIds? }` |
| `POST /messages` | `{ chatId, text }` |
| `POST /polls` | `{ chatId, name, options, selectableCount? }` |

```sh
curl -X POST 'https://gramont.digital/wpp/automate/v1/commands/run' \
  -H "Authorization: Bearer $KOZZ_AUTOMATE_KEY" \
  -H 'Idempotency-Key: ping-001' \
  -H 'Content-Type: application/json' \
  -d '{"chatId":"123@s.whatsapp.net","command":"!ping"}'
```

Use o formato do WhatsApp para comandos, por exemplo `!s` com o identificador
de uma mensagem do mesmo chat em `messageId`. `mentionedContactIds` aceita uma
lista de até vinte JIDs obtidos na mesma instância. As respostas dos comandos
normalmente aparecem no chat de destino. `handled` indica que o handler foi
executado. Ao enviar texto ou enquete diretamente, o indicador `submitted`
confirma a submissão ao WhatsApp. A prova do proprietário segue o fluxo
existente do WhatsApp e do [OwnerMCP](../OwnerMCP/README.md).

### Eventos

Abra `wss://gramont.digital/wpp/automate/v1/events` em um cliente que possa
configurar o cabeçalho `Authorization` no upgrade. A primeira mensagem
`connected` inclui a lista de eventos, mas não confirma que o gateway já
começou a encaminhá-los. Os quadros JSON têm `{ event, data, timestamp }` e
incluem conexão, mensagens, recibos, alterações, reações, enquetes, grupos,
presença e digitação. Baixe os anexos pela API de mensagens.

O fluxo é ao vivo: não há cursor, reenvio nem garantia de entrega. Podem
existir lacunas ao abrir o WebSocket, após uma desconexão e durante a
reconexão da ponte com o gateway, mesmo se o WebSocket continuar aberto.
Para reconciliar mensagens, consulte `GET /chats/{chatId}/messages` e
compare os IDs com os já recebidos; use a rota de mensagem individual para
buscar detalhes de um ID conhecido. O histórico contém apenas as mensagens
disponíveis na instância e não reproduz todos os eventos, como digitação,
presença ou recibos.

Se a assinatura expirar ou a chave for revogada, o WebSocket fecha com `1008`:
verifique o acesso antes de reconectar. `1012` indica que a
instância ficou indisponível ou mudou de destino. `1013` indica que o próximo
quadro ultrapassaria o limite de fila do cliente (1 MiB); drene os eventos a
tempo, reconecte com espera e recupere as mensagens disponíveis pelo histórico.

### Operação

As chaves, os comandos desativados e os identificadores idempotentes ficam em
`.runtime/tenant-activation/automate.sqlite`. Os workers leem o banco
compartilhado e recebem comandos por um socket Unix no diretório privado de cada
bot. Nenhum novo processo PM2 permanente é necessário. Mudanças completas na
integração exigem compilar a aplicação, o gateway Kozz, o ZAPO e o API Gateway
externo. Reinicie os processos correspondentes, incluindo os pares de clientes
ativos que usam o código compartilhado, preservando as sessões.

Não execute versões antigas e novas deste adaptador contra o mesmo SQLite na
transição. A limpeza antiga também apaga chaves sem confirmação depois de
24 horas; voltar a essa versão reabre a possibilidade de reenvio dessas chaves.

## Assistente de IA do Kozz Connect

Na **Visão geral** do [Kozz Connect](https://gramont.digital/wpp/conta/),
selecione uma instância com o adicional de IA ativo. O chat usa o Fuel IX e
opera no WhatsApp vinculado a essa instância. O assistente pode localizar
conversas pelo índice local da instância, consultar mensagens recentes e listar os
comandos disponíveis. A busca apresenta o horário da última mensagem conhecida
para distinguir nomes parecidos e conversas sem histórico local.
O assistente usa as últimas doze mensagens como contexto. **Salvar conversa**
guarda as mensagens da conversa na conta e instância selecionadas. Abra o
seletor **Conversas salvas** para retomar. As mensagens seguintes são salvas
nessa mesma conversa. **Nova conversa** abre um chat em branco.

O chat e os agentes externos preparam prévias de textos, enquetes e comandos.
A área **Confirmações do WhatsApp** fica ao lado do chat no desktop e abaixo
da conversa em telas estreitas. A prévia mostra o destino e o conteúdo de
cada pedido. Use **Enviar ao WhatsApp**,
**Autorizar comando** ou **Recusar** na prévia. Digitar `Confirmo` no chat
mostra onde revisar ou informa que não há uma ação pendente. A prévia expira
em dez minutos e seu estado aparece no histórico de ações. Expanda uma linha
do histórico para consultar o destino, o conteúdo e o resultado registrado.
A lixeira remove a confirmação do painel. Ao excluir uma prévia pendente,
o pedido fica cancelado; ações em execução aguardam um resultado. Os comandos disponíveis nesse fluxo
são os autorizados para execução no chat selecionado. Um envio concluído
indica submissão ao WhatsApp. Recibos e entrega podem ser conferidos no chat.

### Conectar um agente externo

Adicione `https://gramont.digital/wpp/connect/mcp` a um cliente que suporte MCP
remoto por HTTP e OAuth. O cliente registra o callback e abre a autorização.
Entre na conta Kozz Connect, confira o nome e o callback, selecione a instância
e confirme. A autorização permite consultas. A opção **Permitir pedidos de
envio e execução de comandos** também habilita ferramentas que criam prévias.

O consentimento vale por até sete dias, limitado pela vigência da instância.
A área **Agentes externos** permite revogar a conexão. O acesso e as prévias
da conexão revogada perdem a validade. Cada chamada verifica o plano e a
autorização. Use `whatsapp_action_status` para acompanhar um pedido no agente.

O MCP de clientes usa descoberta OAuth, autorização por código com PKCE S256,
escopos `whatsapp.read` e `whatsapp.actions` e o mesmo prefixo `/wpp/`. Expõe
Streamable HTTP com as versões `2025-11-25`, `2025-06-18` e `2025-03-26`.
As credenciais têm hashes persistidos em
`.runtime/tenant-activation/assistant.sqlite`, junto com aprovações e suas
decisões. O endpoint usa a origem HTTPS `WPP_MCP_ORIGIN`. O chat usa
`FUELIX_API_KEY` e o modelo configurado em `LLM_MODEL`.

Para ativar uma atualização completa, compile o Gramonta e o API Gateway,
reinicie `kozz-bot` e `api-gateway` e atualize eventuais workers de clientes
já ativos que executam `dist/tenant-worker.js`. Verifique os processos e o
pareamento após o reinício. Os testes focados estão em
`test/tenant-assistant.test.cjs` e `test/tenant-gateway.test.cjs`.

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

## Proteção do supervisor e teste isolado

O Connect consulta o PM2 por `TenantActivation/pm2.ts`. Antes de chamar a CLI,
`pm2-supervisor.ts` confere o PID, a identificação do daemon em /proc, os
sockets locais RPC e PUB, a posse dos dois descritores e a conexão RPC. Mesmo
uma consulta da CLI pode iniciar outro daemon. Se o supervisor não puder ser
identificado, investigar pelo sistema operacional antes de abrir a CLI.
Uma resposta de inventário sem exatamente um kozz-bot e um kozz-connect-gw
é rejeitada. O provisionamento pode ficar pendente até a próxima rodada.
Isso não atesta a supervisão do systemd nem impede mudanças entre verificação
e execução. A ZAPO também protege o diretório de sessão com flock.

No diretório do Gramonta, `npm run test:connect` usa Bash, Node 24, as
dependências instaladas e os pacotes compartilhados canônicos. Verifica os
tipos do bot e do dashboard, compila gateway, ZAPO, bot e frontend em uma
árvore temporária e executa casos do Connect com provedores simulados.
O script exclui a árvore temporária ao sair e não escreve no dist ativo.
Os pacotes compartilhados module-maker, boundary-maker e types ainda precisam
estar disponíveis. O comando não comprova a instalação do zero via Git.

### Verificação de checkout para CI

Em Linux, com Bash, Git, Node 24, Bun 1.3.11, FFmpeg e `libsecret-1-dev`, rode
`npm run verify:connect` na raiz do Gramonta. Mantenha os checkouts irmãos no
layout `kozz/framework/kozz-{types,boundary-maker,module-maker,gw,zapo}`,
`kozz/instances/kozz-api` e `API-Gateway` ao lado de `kozz`. Use um `TMPDIR`
com espaço suficiente para as dependências e os builds. A instalação é em
árvore temporária, com cache vazio e sem reutilizar `dist`, `node_modules`,
dados dos handlers, sessões, configuração do host ou a pasta do Baileys.
O script imprime os SHAs e rejeita alterações locais no modo padrão;
`npm run verify:connect -- --worktree` aceita um candidato não commitado e
identifica essa diferença no log. O modo de checkout é o usado em CI.

A ordem é Types → Boundary Maker → Module Maker → Gateway/ZAPO → Gramonta.
O Gramonta usa o `bun.lock` congelado e recompõe os links canônicos `file:`;
os pacotes compartilhados e a API usam `npm ci`. As suítes contam somente
testes aprovados. Há verificações independentes de roteamento, persistência
após reinício e painel, com portas locais efêmeras e transporte simulado.
`npm test` roda os testes Node do Gramonta sobre os artefatos já construídos;
para checar a origem dos artefatos, use `verify:connect`.

| Consumidor | Dependências do workspace ou ligações entre processos |
| --- | --- |
| Boundary Maker e Module Maker | `kozz-types` via `file:../kozz-types` |
| Gateway Kozz | Types e Module Maker como dependências `file:`; aliases `src` apontam para o build novo |
| ZAPO | Types e Boundary Maker via `file:`; implementa a integração WhatsApp sem `kozz-baileys` |
| Gramonta e workers | Types e Module Maker via `file:`; Gateway Kozz e ZAPO executam separadamente, com namespace por tenant |
| Kozz API | Importa o roteador compilado de contas do Gramonta; a extração das regras e dos bancos continua pendente |
| API-Gateway | O seletor usa `src/gateway.cjs` do `kozz-api` e `http-proxy-middleware` v2 do próprio gateway; o verificador compila o servidor da borda com rotas sintéticas |

Antes de integrar esta revisão em um checkout de produção, faça backup dos
JSONs locais de handlers. Eles deixaram de ser versionados; uma atualização do
checkout pode remover cópias antes rastreadas. Não substitua o estado local por
fixtures e não restaure esses dados no Git.

O GitHub Actions roda no repositório privado `kozz-api`, para que os testes
não precisem carregar código privado em um workflow público. Os SHAs completos
dos checkouts irmãos ficam no próprio workflow `verify-connect.yml`; o SHA da
API é o da execução. Após publicar um novo candidato, atualize os respectivos
SHAs no workflow do `kozz-api`. Não use um runner de produção.

### Matriz de borda e reversão

| Rotas públicas | Destino com a configuração atual | Com o seletor habilitado |
| --- | --- | --- |
| `/wpp/`, `/wpp/conta/` e `/wpp/painel-assets/*` | Gramonta | Gramonta |
| Conta, sessão, pagamentos e ativações sob `/wpp/conta/api` | Gramonta | `kozz-api` somente nas rotas de `routes.cjs` |
| Assistente, painel do proprietário, Automate REST e WebSocket | Gramonta | Gramonta |
| MCP do proprietário e de clientes, OAuth e `/.well-known/oauth-*` | Gramonta | Gramonta |

O teste do `kozz-api` inicia o servidor compilado do API-Gateway com destinos
simulados em loopback. Verifica o redirecionamento, rotas HTTP de conta e do
runtime, discovery OAuth e o WebSocket do Automate com o seletor ligado e
desligado. As rotas de conta voltam ao legado quando a opção é desligada.
O teste não carrega rotas privadas nem altera o proxy/PM2 em produção.

### Painel completo e agendador independentes

A matriz acima descreve o seletor parcial `KOZZ_API_ENABLED`. Para a troca
completa, use o mesmo build e diretório de trabalho do Gramonta em todos os
processos. A raiz de dados do Connect deve ser local, do usuário do serviço,
com modo 0700 e caminho curto para sockets Unix. Mantenha as sessões ZAPO
e o restante de `.runtime` nos locais existentes. Use a mesma origem MCP,
identidade do proprietário e configurações de integração em cada consumidor.

| Estado ou operação | Quem mantém | Como atravessa o processo |
| --- | --- | --- |
| Conta, login, papéis e gestão | Painel e bancos do Connect | Consulta da sessão e autorização por requisição. O CSRF é vinculado à sessão e à origem. |
| REST, WebSocket e assistente dos clientes | Painel | Bridges por instância e execução pelo socket do worker. As conexões, conversas em memória e autorizações OAuth pendentes pertencem ao processo que as abriu. |
| Catálogo, handlers e comandos da instância adotada | Bot | Catálogo publicado por substituição atômica. O socket privado `bot.sock` recebe a ativação e o comando com o remetente Automate, revalida o vínculo e devolve o resultado do handler. |
| OwnerAI e OwnerMCP | Bot | O painel encaminha as rotas privadas com cookie, origem, CSRF e autorização ao mesmo executor. Socket da IA, histórico, aprovações, delegações, políticas e sessões em memória permanecem juntos. Durante uma queda essas ações podem responder 503. Confira o destino antes de repetir uma ação incerta. |
| Rotinas e pareamento do Connect | Agendador | A trava SQLite exclusiva precede a recuperação. O socket `scheduler.sock` recebe alterações e execuções manuais de rotinas com a sessão original. O encerramento aguarda tarefas em curso. As tarefas próprias dos handlers continuam no bot. |

#### Ativação em duas mudanças

1. Prepare backup consistente, suspenda escritas na troca de build e confirme
   que nenhum agendador de versão antiga sobreviverá à atualização. Versões
   anteriores não conhecem a trava. Suba o bot com `KOZZ_BOT_PANEL=bridge`
   e `KOZZ_SCHEDULER=embedded`. Ele mantém a porta antiga e publica o
   executor privado. Sem opções, o modo padrão permanece `embedded`.
2. Execute `node dist/connect-panel.js` em loopback. O padrão é
   `KOZZ_PANEL_PORT=4892` e `KOZZ_PANEL_MODE=preview`. Confira a página
   e os assets. A prévia bloqueia operações e não instala o WebSocket.
   Reinicie só o painel com `KOZZ_PANEL_MODE=live` para testar a API.
3. No API-Gateway, preserve o arquivo local de rotas, conforme o modelo
   `src/Router/routes.example.ts`. Mantenha `KOZZ_API_ENABLED=false` e
   configure `KOZZ_PANEL_PORT=4892` no ambiente da borda. Recarregue a borda.
   HTTP, descoberta OAuth e upgrade do Automate devem seguir o mesmo destino.
   Verifique cookie, gestão, REST, eventos e MCP. Mantenha o agendador antigo.
4. Em uma janela distinta, encerre o bot com tempo para drenar os ciclos e
   retorne com `KOZZ_BOT_PANEL=bridge` e `KOZZ_SCHEDULER=off`. Depois da
   saída do executor de tarefas anterior, inicie `node dist/connect-scheduler.js`
   com `KOZZ_SCHEDULER=standalone` somente nesse processo. Verifique a fila
   e o histórico por ocorrência. Uma segunda partida deve falhar por trava.
   Após encerrar a janela de reversão, `KOZZ_BOT_PANEL=executor` permite
   retirar o HTTP do bot mantendo o socket privado.
5. Para voltar a rota enquanto o modo bridge está ativo, retire
   `KOZZ_PANEL_PORT` da borda e recarregue somente o API-Gateway. Se o
   listener anterior já foi retirado, restaure o modo bridge primeiro.
   Restabeleça streams e refaça autorizações pendentes. Para voltar o
   agendador, pare o independente com SIGTERM, aguarde a saída e confira
   ações incertas antes de reativar `embedded`. Preserve o histórico de
   idempotência. Nunca apague a trava para forçar uma segunda partida.

A prova integrada usa `node --test test/integration/connect.test.cjs`
após compilar os dois projetos. Para um checkout de revisão, aponte
`KOZZ_TEST_EDGE_BUILD` para o caminho absoluto do `dist` da borda.
O teste usa contas descartáveis, transporte simulado e portas efêmeras.
