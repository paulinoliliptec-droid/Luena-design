# Luena Design — web

Next.js (App Router) na Vercel + Supabase `luena-design` (ref `isonjgosxlznukinupzq`).

## Canal email do agente comercial

`GET|POST /api/email/poll` (cabeçalho `Authorization: Bearer $CRON_SECRET`):

1. Para cada caixa (`comercial@` e `geral@luenadesign.com`) lê por IMAP os emails novos da INBOX, em modo só leitura (não marca como lidos).
2. Na primeira execução só regista o ponto de partida: **não responde ao histórico antigo**.
3. Ignora: emails do próprio domínio, remetentes automáticos (no-reply, newsletters), respostas automáticas, listas, devoluções, corpo vazio e, em teste, remetentes fora de `EMAIL_TEST_ALLOWLIST`.
4. Envia o email (com o histórico do fio) ao agente ElevenLabs por WebSocket, em modo só texto. A conversa aparece no histórico do agente, com análise e recolha de dados.
5. Se o agente responder `IGNORAR` (spam/publicidade), não responde.
6. `EMAIL_REPLY_MODE`: `off` (não faz nada), `dry_run` (guarda a resposta no Supabase sem enviar), `live` (envia por SMTP e guarda cópia em Enviados).
7. Deduplicação pela chave única `(mailbox, message_id)`. Máximo de 8 respostas por fio; depois passa a humano.

Tabelas: `email_mailboxes`, `email_threads`, `email_messages` (RLS ligado, sem políticas: só a service role acede).

Variáveis: ver `.env.example`. Os segredos ficam só na Vercel.

## Comandos

```bash
npm test          # testes dos filtros
npm run typecheck
npm run build
```
