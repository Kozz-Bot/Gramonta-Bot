# Texto original de comandos

`commandText.ts` recupera argumentos sem alterar maiúsculas, acentos, caminhos
ou parâmetros de URL. A rota do gateway pode usar `santizedBody`, que converte
o comando inteiro para minúsculas; por isso `rawCommand.query` e `immediateArg`
não são fontes confiáveis de IDs sensíveis a caixa.

Use `originalCommandQuery(requester, 'fb')` para a consulta completa ou
`originalCommandQuery(requester, 's', 'from-link')` para o argumento após o
subcomando. Só usa `message.body` quando o nome do comando e o subcomando
correspondem. Sem esse texto, mantém o campo estruturado adequado, importante
para IA/painel/MCP e testes. Um comando original sem argumento continua vazio;
o helper não busca uma URL em outra mensagem nem inventa um destino.

A comparação dos nomes de comando/subcomando segue a normalização do gateway
(minúsculas e remoção de acentos por NFKD), mas nunca normaliza os argumentos.
Assim, `!vídeo`, `/VÍDEO` e `!áudio` preservam a caixa do caminho e das
assinaturas de URLs, inclusive com acentos Unicode decompostos. Isso corrige
a falha de 2026-11-09 em que `!vídeo` usava a query normalizada e invalidava
um link curto do TikTok. A regressão passa pelo parser real e pelos handlers
de download com transporte simulado.

Validação de 2026-11-09: build, TypeScript, Prettier e 40 testes de links,
downloads e integração da IA aprovados. `kozz-bot` reiniciado; comandos
`video` e `audio` confirmados no gateway. Sem envio de teste ao WhatsApp.

Consumidores: downloads de redes sociais, YouTube (vídeo/voz) e figurinha por
URL. Eventos e lembretes também preservam seus textos originais, com seus
parsers de aliases e flags. O parser geral, as permissões e os transportes
de mídia não foram alterados.

Regressões em `test/command-links.test.cjs`, `test/twitter.test.cjs` e
`test/role.test.cjs` exercitam os handlers com argumentos normalizados pelo
parser real. APIs externas são simuladas, sem baixar mídia ou publicar eventos
reais. Também cobrem parâmetros assinados, consultas textuais, vazios e
fallback para chamadas sintéticas.

Validação de 2026-11-07: build, TypeScript, formatação e 35 testes focados
aprovados, cobrindo comandos de links, downloads sociais, eventos, figurinhas e
confinamento da IA. Ativação somente em `kozz-bot`, com sessões preservadas.
