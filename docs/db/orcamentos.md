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

# Preço negociado e pró-forma por Telegram — 19/12/2026 (spec «Criativo 2D, Pro-forma e Afiliados», funcionalidade B)
Migração `quotes_proforma_telegram` (aplicada via MCP, só acrescenta):
- `quote_status` + `cancelado`; `quotes.items` (linhas), `discount_kz`, `wants_proforma`, `voice_file_ids`, `new_customer`, `revises_quote_id`.
- `quote_price_history`: cada preço validado (quem, quando, transcrição, notas de voz, preço e linhas anteriores, orçamento substituído).
- `proformas` (PF AAAA/NNNN, versões `-v2`, `emitida`/`substituida`, PDF no bucket privado `proformas`, `public_token` para `/pf/<token>`),
  `proforma_counters` + `next_proforma_seq(ano)` (numeração atómica). `tg_pending.kind` + `direto`. RLS ligada (só o servidor).

Fluxo: quem dá preço (`can_price`) manda ao bot, sem responder a nada, voz ou texto («Falei com a Maria Santos, 50 regatas a 7 500 Kz cada,
quer pró-forma») → transcrição → campos (cliente, linhas, desconto, pró-forma) → procura no CRM → botões (candidatos · cliente novo · cancelar;
nunca escolhe sozinho) → cartão com valores em algarismos e por extenso → ✅ Confirmar · ✏️ Corrigir · ❌ Cancelar. Sem ✅ nada entra no CRM.
✅ → oficial, histórico, CRM (cliente novo só aqui) e, se pediu pró-forma, PDF + modelo `luena_proforma_enviada` + PDF no Telegram.
Orçamento oficial sem pró-forma: botão «📄 Emitir pró-forma». Cliente com orçamento em aberto: o novo substitui-o (pró-forma -v2, a antiga deixa de abrir).
Sem permissão: ignorado e registado em `audit_logs` (`pricing.denied`).

Configuração (Vercel): `LUENA_NIF=5417289736` (sem ele não se emite), `LUENA_REGIME_IVA` (omissão «IVA: não aplicável»), `LUENA_PROFORMA_VALID_DAYS`
(omissão 15), `WHATSAPP_TEMPLATE_PROFORMA=luena_proforma_enviada` só depois de a Meta aprovar. Envio pelo interruptor `WHATSAPP_QUOTE_NOTIFY`.
A validade da pró-forma (15 dias) estende a validade do orçamento.

Modelo Meta a submeter: `luena_proforma_enviada` (pt_PT, UTILITY):
«Olá {{1}}, segue a pró-forma {{2}} da Luena Design no valor de {{3}} Kz, válida até {{4}}. Pode abri-la aqui: {{5}}
Para avançar, faça a transferência para o IBAN indicado no documento e envie-nos o comprovativo por aqui.»
Exemplos: {{1}} Maria · {{2}} PF 2026/0001 · {{3}} 375.000 · {{4}} 03/01/2027 · {{5}} https://luena-design.vercel.app/pf/xxxxxxxxxxxxxxxxxxxxxxxx

Faturação: a plataforma não emite faturas. Ponto de integração em `web/lib/invoicing.ts` para o software certificado pela AGT.
