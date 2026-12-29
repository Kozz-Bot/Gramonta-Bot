# Dependências do framework para o checkout isolado

Os tarballs versionados são os artefatos compilados das revisões do SDK e dos
tipos fixadas em `scripts/pack-framework.sh`. Incluem os subcaminhos `dist/*`
usados pelo Gramonta. Não contêm `.env`, chaves, dados nem `node_modules`.

O `kozz-module-maker@0.5.1` do npm tem as credenciais do piloto, mas não tem o
contrato de execução local usado pelo Gramonta (`commandMethods`,
`executeCommand` e o retorno encadeável de `upsertResource`). A fonte fixada tem
os dois contratos. Mantenha o código-fonte no framework; estes arquivos são
somente snapshots compilados, não um fork. Quando atualizar as revisões,
troque também a versão e a referência a cada tarball no manifesto e regenere os
dois lockfiles. Não publique estas versões privadas no npm.