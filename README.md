# Gramonta Bot

## Publicação no Kozz Runtime

O repositório instala e compila sem os outros projetos do workspace. No painel
do Runtime, escolha este repositório, branch `master` e runtime Node.js 24 (ou
Bun com Node.js 24 disponível, como no pacote do Runtime). Na primeira
publicação, marque **Publicar automaticamente por push** e não fixe um commit
se quiser receber as próximas atualizações automaticamente. Vincular o GitHub
por si só não inicia nem ativa essa publicação. Confira a revisão ativa no
painel depois de cada push.

O Runtime injeta `KOZZ_GATEWAY_URL` e `KOZZ_TOKEN` fora do checkout. Não coloque
essas credenciais no Git. No listener atual do Runtime, o Gramonta registra e
responde `!ping` e `!8ball`, preservando as regras locais de grupo, banimento e
mute. Não inicia o painel legado do Gramonta, o `!ai`, proxies e automações,
nem anuncia aliases: o listener ainda não encaminha os eventos necessários
para esses recursos. O WhatsApp deve estar pareado no Runtime para experimentar
os comandos num chat.

No workspace tradicional, sem `KOZZ_TOKEN`, o bot segue usando o gateway
assinado (`GATEWAY_URL` e a configuração de chaves existente) e mantém o
catálogo completo. `npm start` compila o bot e o painel e usa o ambiente do
processo. Pode carregar um `.env` local, mas não o exige.

Para conferir a instalação fora do workspace, rode `npm ci --ignore-scripts`
ou `bun install --frozen-lockfile --ignore-scripts`, depois `npm run build` e
`node --test test/runtime-start.test.cjs`. O teste usa somente loopback e não
conecta ao WhatsApp. Veja `vendor/README.md` para regenerar as dependências do
framework.