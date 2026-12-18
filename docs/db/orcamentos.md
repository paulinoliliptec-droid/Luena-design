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

## Proposta pelo WhatsApp (18/12/2026)
- Modelo `luena_proposta_orcamento` (pt_PT, UTILITY): `{{1}}` nome, `{{2}}` produto, `{{3}}` quantidade, `{{4}}` valor sem «Kz» (ex. 360.000), `{{5}}` prazo, `{{6}}` válido até. Botões: «Aceitar proposta», «Falar com consultor».
- `quotes.wa_result` guarda o resultado, o modo (test/live) e os valores exactos das 6 variáveis (`params`).
- Idempotência: não reenvia se já foi enviada (`sent_at`/`enviado`) nem repete sozinho depois de uma falha; verificar o estado antes de reenviar à mão.
- «Falar com consultor»: o agente escala (`escalar_consultor`); a escalada fica ligada ao orçamento em aberto do mesmo número (`consultant_requested_at`, `consultant_escalation_id`).
- Estados: oficial → enviado → aceite | recusado | expirado (o sync expira pela validade).
