# WhatsApp como 2.º canal das operações (12/12/2026)

Migração `ops_whatsapp_channel` (Supabase luena-design). Só acrescenta; o Telegram fica igual.

- `telegram_recipients`: colunas novas `whatsapp_number` (E.164, opcional) e `preferred_channel` (`auto`/`telegram`/`whatsapp`, por omissão `auto`).
- `ops_wa_recipients`: pessoas só com WhatsApp, com as mesmas flags `notify_*` e `department`. RLS: só admin.
- `app_settings`: `ops_default_channel` = `telegram` (opção global do admin). RLS: admin lê e altera.
- `ops_wa_messages`: cada envio WhatsApp à equipa (chave única por aviso e pessoa). Sem políticas: só service_role.
- `ops_action_links`: hash do token do botão (`/equipa/a/<token>`), 14 dias. Sem políticas: só service_role.

| Variável | Para quê | Por omissão |
|---|---|---|
| `WHATSAPP_OPS_ENABLED` | liga o canal | desligado |
| `WHATSAPP_OPS_ALLOWED_NUMBERS` | quem pode receber fora do modo live | `351961767411` |
| `WHATSAPP_OPS_LIVE` | `true` levanta a lista de teste | desligado |
| `META_WA_TOKEN` | lê o estado dos modelos na Meta (sem ele nada é enviado) | — |
| `WHATSAPP_WABA_ID` | conta WhatsApp Business | `4834183293468635` |
| `WHATSAPP_OPS_TEMPLATE_<TIPO>` | nome do modelo (ETAPA, COMPROVATIVO, PROVISORIA, CONSULTOR, PRONTA, TAXA, ALERTA, RELATORIO) | `luena_ops_<tipo>` |
| `WHATSAPP_OPS_TEMPLATE_LANG` | idioma dos modelos | `pt_PT` |
