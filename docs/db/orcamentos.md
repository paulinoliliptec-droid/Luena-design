# Orçamentos (relato da chamada) — 16/12/2026

Migração `quotes_relato_chamada` (aplicada via MCP):
- `telegram_recipients.can_price` (Elísio, chat 7390413873, ligado; gerido no portal → Consultores → «Autorizados a dar preço»; `audit_logs` `pricing.delegate`).
- enum `quote_status`: rascunho, por_aprovar, oficial, enviado, aceite, recusado, expirado, perdido.
- tabela `quotes`: escalada, cliente, negócio CRM, encomenda, resultado, produto/categoria/técnica/tecido, quantidade, preço unitário/total,
  prazo, urgência, próximo passo, nota, motivo da perda, texto bruto do relato, origem (voz/texto/perguntas), relator, aprovador, validade (7 dias),
  envio WhatsApp, aceite. RLS: só admin lê/actualiza; anon sem acesso; o servidor usa service_role.
- Os factores ficam guardados para uma futura precificação automática (sem modelo nesta fase).

Fluxo: escalada → «Eu trato» → resposta com voz/texto (ou «Responder por perguntas») → resumo → Confirmar →
oficial (autorizado; ≥ 1.000.000 Kz só o Elísio) ou «Preço por aprovar» (Aprovar/Ajustar) → CRM + escalada fechada + memória do agente
→ proposta ao cliente (WHATSAPP_QUOTE_NOTIFY + WHATSAPP_TEMPLATE_PROPOSTA, desligado até a Meta aprovar `luena_proposta_orcamento`)
→ «Aceitar» (ferramenta responder_orcamento) → encomenda `aguarda_pagamento` → comprovativo ao agente, ou reencaminhado pelo consultor ao bot.
Escalada automática: conversas novas com precisa_humano sem escalada aberta do número (7 dias).

# Leads quentes — 16/12/2026
Migração `escalations_temperatura`: `escalations.temperature` (quente/morno/frio; null = antigo, tratado como quente),
`temperature_reason`, `alerted_at`. Cron `luena-leads-mornos` (`0 7 * * 1-6` UTC = 8h Luanda) →
`private.luena_report('leads')` → lista dos mornos por atender. Limite de valor: env `LEAD_HOT_KZ` (omissão 100.000).
Quente: alerta normal 🔥. Morno: alerta Telegram sem som, sem WhatsApp, abaixo dos quentes. Frio: sem alerta.
