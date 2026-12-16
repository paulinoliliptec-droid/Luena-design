# Leads quentes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Só os leads quentes alertam o consultor; mornos vão para uma lista diária às 8h; frios ficam só registados.

**Architecture:** Uma função pura `classifyLead` decide quente/morno/frio a partir de sinais. `registerEscalation` grava a
temperatura e só notifica quando é quente (ou sobe a quente numa segunda chamada). A lista diária reutiliza o agendador
de relatórios (período «leads»).

**Tech Stack:** Next.js 15, Supabase (pg_cron + pg_net), node:test com strip-types, ElevenLabs webhook tools.

**Spec:** docs/superpowers/specs/2026-12-16-leads-quentes-design.md

## Global Constraints
- Limite de valor: `LEAD_HOT_KZ` (env), por omissão 100000.
- Passam sempre como quentes: motivo `reclamacao`, `encomenda_existente`, `valor_alto`, ou `urgencia=urgente`.
- Lista diária: seg–sáb 08:00 Luanda = `0 7 * * 1-6` UTC.
- Números de teste (+351961767411) continuam a ir só para a LiLi (`staffChatsFor`).
- Texto ao utilizador em português de Angola/PT, sem jargão.

## Review Focus
1. Cliente morno volta a chamar `escalar_consultor` com os dados que faltavam → a escalada existente sobe a quente e alerta UMA vez.
2. Escalada antiga sem temperatura (linhas de 16/12) → tratada como quente no portal, sem quebrar a lista.
3. Quantidade dita em texto («30 peças») ou 0 → só conta se for número > 0.
4. Lista diária sem mornos → não envia mensagem vazia.
5. Agente sem os novos parâmetros (versão antiga do prompt) → classificação usa a questão/valor que houver; nunca falha a chamada.

---

### Task 1: classifyLead
**Files:** Create `web/lib/leads.ts`, `web/lib/leads.test.ts`
**Interfaces — Produces:**
`type LeadSignals = { quantity: number|null; deadline: string|null; valueKz: number|null; designApproved?: boolean; wantsInvoice?: boolean; wantsPayment?: boolean; sentProof?: boolean; reason?: string|null; urgent?: boolean; outOfScope?: boolean }`
`classifyLead(s: LeadSignals, hotKz = hotLimit()): { temperature: "quente"|"morno"|"frio"; why: string; missing: ("quantidade"|"prazo")[] }`
`hotLimit(): number` (lê LEAD_HOT_KZ, 100000 por omissão)
`TEMP_ICON: Record<temperature, string>` = 🔥 🌤 ❄️

- [ ] Testes: reclamação sem dados → quente; urgente → quente; 30 un + prazo → quente; 2 un sem prazo → morno com missing ["prazo"]; sem quantidade e sem valor → frio; outOfScope → frio; valor 120000 sem prazo → quente; quantidade 0 → tratada como null.
- [ ] Implementar, `npm test` verde.

### Task 2: base de dados
- [ ] Migração `escalations_temperatura`: `temperature text check in ('quente','morno','frio')` (null = antigo), `temperature_reason text`, `alerted_at timestamptz`. Índice em (temperature, status).
- [ ] Função cron: job `luena-leads-mornos` `0 7 * * 1-6` → `select private.luena_report('leads')`.
- [ ] Documentar em docs/db/orcamentos.md (secção leads).

### Task 3: registerEscalation com temperatura
**Files:** Modify `web/lib/escalations.ts`, `web/app/api/agent/escalar/route.ts`
**Interfaces — Consumes:** Task 1. **Produces:** `EscalationInput.signals?: LeadSignals`; retorno ganha `temperature`, `missing`.
- [ ] Sem `signals` → quente (compatível). Calcular temperatura; gravar `temperature`, `temperature_reason`.
- [ ] Quente → notificar como hoje (texto com «🔥 Lead quente: <why>»), gravar `alerted_at`.
- [ ] Morno/frio → não notificar.
- [ ] Duplicado aberto na mesma conversa (ou mesmo número, 7 dias) e não alertado: se a nova classificação é quente, actualizar e notificar; senão devolver duplicate.
- [ ] Rota: ler `quantidade`, `prazo`, `valor_estimado_kz`, `sinais` (array: desenho_aprovado, pede_proforma, pede_pagamento, enviou_comprovativo, fora_ambito); mensagem ao agente por temperatura (morno: «Antes de passar, pergunta: …; diz que a equipa analisa o pedido»; frio: «Regista e responde com simpatia; a equipa vê o pedido no dia útil seguinte»).

### Task 4: escalada automática usa a classificação
**Files:** Modify `web/lib/conversations.ts`
- [ ] Passar `signals` a partir de quantity, deadline, estimated_value_kz, order_confirmed (→ designApproved/wantsPayment).

### Task 5: lista diária
**Files:** Modify `web/lib/escalations.ts` (`warmLeadsText(rows): string|null` pura + teste), `web/app/api/relatorios/telegram/route.ts` (periodo «leads» → envia a notify_handoff via staffChatsFor; nada se null).

### Task 6: portal
**Files:** Modify `web/app/equipa/painel/consultores.tsx`
- [ ] Ícone 🔥/🌤/❄️ + motivo em cada escalada; filtro «Quentes / Mornos / Frios / Todas» (Por resolver mantém-se).

### Task 7: agente e publicação
- [ ] Ferramenta escalar_consultor (tool_3001m94xsaese24snt6s9d6xqdc7): parâmetros quantidade, prazo, valor_estimado_kz, sinais.
- [ ] Prompt: antes de escalar por orçamento à medida/pedido de pessoa, tentar obter quantidade e prazo; seguir a mensagem da ferramenta.
- [ ] typecheck, testes, build; commit; deploy produção; verificar READY e 401 nas rotas; publicar o agente.
