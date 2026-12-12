# Luena Design

Website, operations portal and AI sales agent for **Luena Design**, a custom T-shirt, printing, promotional
gifts and tailoring business in Luanda, Angola. Built for a real client.

## What it does

- **Public website**: products, how ordering works, order tracking and contact. Quotes are handled over WhatsApp.
- **AI sales agent**: an ElevenLabs conversational agent answers customers. It checks the catalogue and prices
  through a tool, and hands the conversation to a person when needed (escalations).
- **Email channel for the agent**: reads new emails from the business mailboxes over IMAP, sends each thread to
  the agent and replies over SMTP. It filters spam, automatic senders and forged senders (DMARC/SPF), limits
  replies per sender and per day, and has `off`, `dry_run` and `live` modes. Details in [`web/README.md`](web/README.md).
- **Operations portal** for the team: orders, production by section, materials, costs, payments, attendance,
  reports, a Telegram channel and observability.
- **Permissions tested automatically** at two levels: a test that fails if any API route is not classified and
  protected, and a daily database self-test of Supabase row-level security that simulates each role.
  See [`docs/db/testes-permissoes.md`](docs/db/testes-permissoes.md).

## Stack

Next.js (App Router) and TypeScript on Vercel · Supabase (Postgres, RLS, storage, cron) · ElevenLabs
Conversational AI · IMAP/SMTP (imapflow, nodemailer) · Telegram

## Repository layout

| Path | Purpose |
|---|---|
| `web/` | Next.js app: public site, team portal and API routes |
| `web/lib/` | Business logic: agent, catalogue, orders, production, payments, filters, permissions (with tests) |
| `docs/db/` | Database permission tests |
| `docs/manual/` | User manual (PDF) and the script that builds it |
| `brand/` | Logo |

## Development

Requires Node 22 or newer.

```bash
cd web
npm install
cp .env.example .env.local   # fill in the values; secrets live only in Vercel
npm run dev
npm test                      # unit tests
npm run typecheck
```

The documentation inside the repository is in Portuguese, the client's language.
