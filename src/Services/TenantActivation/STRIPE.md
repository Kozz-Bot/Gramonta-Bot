# Cobrança do Kozz Connect

O Checkout cria uma assinatura por número no Stripe. A conta do Kozz gerencia
o pagamento pelo portal hospedado. Uma assinatura não pode ser criada por quem
não tem acesso ao pedido, e a volta do Checkout não altera a vigência.
Cancelamento conserva o período comprovadamente pago. Se a renovação falhar,
o prazo não muda: no vencimento, o serviço pausa e preserva o pareamento.
Vigências legadas são respeitadas sem débito automático. Um cliente legado
só pode assinar após o fim da sua vigência. Não configure Pix neste momento.

## Ambiente privado do backend

Configure separadamente em sandbox e produção, no ambiente do backend
(Gramonta e `kozz-api`, se habilitado). Não coloque estas variáveis na Vercel:

| Variável | Configuração |
| --- | --- |
| `KOZZ_STRIPE_ENABLED` | `true` só depois de configurar os demais itens. |
| `KOZZ_STRIPE_MODE` | `test` com chave do sandbox ou `live` com chave de produção. Nunca use o banco de clientes para homologar. |
| `KOZZ_STRIPE_KEY` | Chave privada com permissões mínimas de leitura de Prices, Checkout Sessions, subscriptions, invoices e invoice payments, e escrita de Checkout Sessions, Customer Portal e Subscriptions (cancelamento ao fim do ciclo). |
| `KOZZ_STRIPE_WEBHOOK_SECRET` | Signing secret da URL registrada no ambiente correspondente. Não use a chave da API no lugar dele. |
| `KOZZ_STRIPE_AI_PRICE` | Price recorrente ativo em BRL de R$ 49,90 por mês, preço fixo por unidade. |
| `KOZZ_STRIPE_BASE_PRICE` | Opcional: Price mensal de R$ 20,00 para instâncias antigas sem IA. Sem este Price, essas instâncias mantêm a vigência existente, mas o plano base não aceita novas assinaturas. |
| `KOZZ_STRIPE_METHOD_CONFIG` | Configuração de métodos do Checkout para assinaturas, com cartão e sem Pix. A sessão também exclui Pix explicitamente; confirme os métodos na página hospedada. |
| `KOZZ_STRIPE_PORTAL_CONFIG` | Portal com faturas, alteração de meio de pagamento e cancelamento ao fim do período. Desabilite troca de plano e de quantidade. Não configure cupons ou testes grátis para esta oferta. |
| `KOZZ_STRIPE_RETURN_ORIGIN` | Origem HTTPS do painel; padrão `https://kozz-bot.com.br`. Em sandbox, configure a origem isolada. |
| `KOZZ_STRIPE_CHECKOUT_PAUSED` | `true` para bloquear novos Checkouts mantendo portal e webhooks. Expire também sessões abertas no Stripe se precisar suspender toda a adesão. |

Nunca habilite `KOZZ_LEGACY_MANUAL_BILLING` no corte para Stripe. A opção é
exclusiva para compatibilidade/testes do backend legado e não convive com
Stripe habilitado. As permissões e o agendador usam o mesmo SQLite; faça backup
e atualize todos os processos que abrem o store antes de aceitar assinaturas.
O schema tem novas tabelas que versões anteriores não reconhecem. Para pausar
uma implantação, mantenha a versão que lê os pagamentos e bloqueie só o Checkout;
não restaure um banco antigo por cima de pagamentos já registrados.

## Webhook e homologação

No Workbench, crie um destino HTTPS de eventos snapshot na origem do backend
que a Vercel usa, sem redirecionamento:

| Ambiente | Retorno do Checkout | Webhook no Stripe |
| --- | --- | --- |
| Sandbox | `https://homolog.kozz-bot.com.br` | `https://api-homolog.gramont.digital/wpp/conta/api/stripe/webhook` |
| Produção | `https://kozz-bot.com.br` | `https://gramont.digital/wpp/conta/api/stripe/webhook` |

O destino deve encaminhar o corpo original e `Stripe-Signature`; não requer
cookie, Origin nem proxy pelo domínio do site. Configure versão
`2026-12-16.endive` e os eventos `checkout.session.completed`,
`checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`,
`customer.subscription.updated` e `customer.subscription.deleted`.
Configure alertas operacionais no Stripe para entregas com falha, disputas,
reembolsos e Radar. O painel não altera vigência automaticamente por reembolso
ou disputa nesta versão; antes do corte, defina a política operacional para
esses casos. Verifique a configuração fiscal da oferta no Stripe/Stripe Tax
antes de liberar produção; a integração não habilita recolhimento automático.

1. Homologue com um banco, origem, Price, configurações de Checkout/portal e
   signing secret de sandbox. Não use clientes ou cartões de produção.
2. Confirme cancelamento do Checkout, falha inicial e sucesso. Antes do
   webhook de pagamento, abrir a URL de retorno não deve liberar o QR.
3. Envie o mesmo evento novamente e confirme que não há segunda ativação.
   Verifique que uma segunda conta não abre o Checkout/portal da primeira.
4. Teste falha de renovação, recuperação do pagamento e cancelamento no portal.
   Confira a vigência no fim de cada ciclo e que a sessão não foi apagada.
5. Após homologar e passar no **Verify Kozz Web** hospedado, coordene a publicação
   do backend, Kozz API e site. Comece com `KOZZ_STRIPE_CHECKOUT_PAUSED=true`.
   Antes de abrir o Checkout, confirme o roteamento e a entrega do webhook na
   origem de produção e verifique as opções da configuração do portal (sem
   troca de plano ou quantidade). Não crie cobranças reais só para validar a
   publicação. Ao liberar novas assinaturas, monitore o webhook e a aba Pagamentos.

## Operação de instâncias

A versão 4 de `activations.sqlite` registra a programação do cancelamento e a confirmação de encerramento separadamente. Atualize os processos que abrem o store em conjunto. Um binário limitado à versão 3 recusa o banco atualizado. Em caso de falha, preserve pagamentos e corrija a aplicação com suporte à versão 4.

A troca cria um novo identificador e exige novo pareamento. O vínculo da tentativa Stripe acompanha a instância nova na mesma transação. Não altere os metadados da assinatura no Dashboard. O histórico de faturas continua associado à tentativa original.

A remoção é lógica. A instância arquivada sai da conta e do provisionamento ativo. O histórico financeiro e a sessão anterior são preservados. Confira o webhook de encerramento e a vigência antes de investigar uma assinatura que ainda aparece após o pedido de cancelamento.
