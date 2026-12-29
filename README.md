# Gramonta Bot

## Publicação no Kozz Runtime

O repositório instala e compila sem os outros projetos do workspace. No painel
do Runtime, escolha este repositório, branch `master` e **Node.js 24**. O
catálogo usa `node:sqlite`, que não está disponível no Bun do Runtime. Na primeira
publicação, marque **Publicar automaticamente por push** e não fixe um commit
se quiser receber as próximas atualizações automaticamente. Vincular o GitHub
por si só não inicia nem ativa essa publicação. Confira a revisão ativa no
painel depois de cada push.

O Runtime injeta `KOZZ_GATEWAY_URL`, `KOZZ_TOKEN` e `KOZZ_MODULE_STATE_DIR` fora
do checkout. Não coloque credenciais no Git. O catálogo exige o listener local
`runtime-full-v1` e só declara prontidão após a confirmação de todos os módulos
iniciados. Regras de grupo, banimento e mute continuam valendo. `!ai` só é
registrado com adicional vigente fornecido pelo Runtime; o painel legado não é
iniciado. `!autotramonta` e `!autostatus` exigem a configuração de proprietário.
As agendas `GRAMONTA_PERIODIC_STATUS` (somente grupos cadastrados) e
`GRAMONTA_BAGUNCINHA_NEWS` (com adicional de IA) são opcionais e devem ser
habilitadas apenas após a migração do estado, sem executar em dois hosts.

Em publicações GitHub, o Gramonta usa o diretório persistente do Runtime para
`.runtime/`, para os bancos JSON legados e para mídias salvas por `!save` pela
conta conectada. Mídias personalizadas no estado prevalecem sobre os arquivos
do checkout. Para migrar mídias de uma instalação anterior, copie apenas os
arquivos personalizados para `KOZZ_MODULE_STATE_DIR/media/saved/`, mantendo a
subpasta `periodic/` e sem sobrescrever arquivos já migrados. Antes da migração,
faça backup restaurável e confira a sessão existente do WhatsApp: deve estar
conectada e registrada, sem QR pendente. Não copie a sessão para o módulo.

No workspace tradicional, sem `KOZZ_TOKEN`, o bot segue usando o gateway
assinado (`GATEWAY_URL` e a configuração de chaves existente) e mantém o
catálogo completo. `npm start` compila o bot e o painel e usa o ambiente do
processo. Pode carregar um `.env` local, mas não o exige.

Para conferir a instalação fora do workspace, rode `npm ci --ignore-scripts`
ou `bun install --frozen-lockfile --ignore-scripts`, depois `npm run build` e
`node --test test/runtime-start.test.cjs`. O teste usa somente loopback e não
conecta ao WhatsApp. Veja `vendor/README.md` para regenerar as dependências do
framework.