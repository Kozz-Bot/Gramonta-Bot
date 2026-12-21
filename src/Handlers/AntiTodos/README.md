# Anti-todos

`!antitodos` alterna a automação somente no grupo onde foi enviado. Apenas a
conta dona (`fromHostAccount` verificado pelo WhatsApp) pode configurar, também
pelo `!ai` no grupo de origem. Começa desativado em todos os grupos.

Quando ativo, o bot marca como lida a marcação nativa de todos do WhatsApp ou
uma mensagem de outro participante com a palavra `@todos` (sem distinguir
maiúsculas). Depois, responde à mensagem com `media/saved/tagged.webp`, salva
antes com `!save tagged`.
Não altera o estado de leitura das contas dos demais participantes. Não reage
ao texto de uma citação, a mensagens próprias, nem a palavras como `@todosabc`.
O envio usa a boundary da mensagem recebida; a assinatura é `kozz-zapo/*`.
No The Last Apocalipse, a marcação nativa chegou no texto como `@all`. A ZAPO
identifica a marcação pelo campo `nonJidMentions` da mensagem recebida.
A resposta usa a operação de envio de figurinha do WhatsApp.

Estado independente por grupo em `.runtime/antitodos/groups.json`, fora do Git,
preservado nos reinícios. Ativar exige a figurinha disponível; desativar não.
Falha de leitura não impede tentar a resposta; figurinha ausente não impede a
leitura. Falhas automáticas são registradas sem detalhes privados.

Ajuda: `!antitodos help` e catálogo `!help`. Os middlewares habituais de comandos
de grupo, mute e banimentos são preservados. A automação de leitura é separada
da execução de comandos.

Em 2026-11-30, o gateway ainda mostrava o comando registrado, mas a assinatura
de mensagens havia expirado. Na reconexão, o fechamento do socket antigo
marcava a conexão nova como offline. O gateway passou a atualizar o estado da
assinatura somente quando o socket que está fechando é o registrado. Após
reiniciar `kozz-gw`, a assinatura voltou a ficar ativa com os quatro grupos
já configurados e a sessão WhatsApp pareada.

Validação: `npm run build`, `npx tsc --noEmit --pretty false`,
`node --test test/antitodos.test.cjs`. Testes usam o handler real com transporte
simulado, permissões, toggle, reinício do store, leitura/mídia e confinamento
da IA, inclusive efeitos de mensagens posteriores. Não comprovam entrega real.
