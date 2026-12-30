# Copypastas

Use `!copypasta` ou `!copypasta list` para ver os nomes e números dos textos
salvos. Envie `!copypasta NOME` ou `!copypasta NÚMERO` para ler o texto completo.
Para salvar um texto, responda à mensagem com `!copypasta add NOME`. Consulte as
outras opções com `!copypasta help`.

O JSON é privado e não acompanha o repositório. Na instalação legada, o banco
fica em `src/Handlers/Copypasta/Copypastas.json`. No Runtime autenticado,
fica em `.runtime/legacy-db/src/Handlers/Copypasta/Copypastas.json`, dentro
do estado persistente do módulo. Uma instalação sem esse arquivo começa vazia.

Ao migrar a mesma conta, faça backup e restaure o JSON nesse destino sem
sobrescrever um banco já existente. Preserve os índices e os registros
apagados: eles não aparecem no comando, mas mantêm a numeração histórica.
Não copie o banco para outras instâncias nem o inclua no Git.