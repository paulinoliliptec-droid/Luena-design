# Relato da chamada e orçamentos — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** O consultor relata a chamada no Telegram (voz/texto ou perguntas), o preço só fica oficial com um autorizado, e o orçamento oficial chega ao histórico/CRM/agente (a) e, com o modelo aprovado, ao cliente com «Aceitar proposta» → encomenda a aguardar pagamento (b).

**Architecture:** Nova tabela `quotes` (um orçamento por relato) com máquina de estados; lógica pura em `lib/quotes.ts` (testada), I/O de transcrição/estruturação em `lib/quote-parse.ts`, fluxo Telegram em `lib/quote-flow.ts` chamado pelo webhook existente. Lado do cliente reaproveita `sendTemplate`, o gate test/live e o fluxo de comprovativo/encomenda existentes.

**Tech Stack:** Next.js (web/), Supabase (migrações via MCP `apply_migration`, projecto isonjgosxlznukinupzq), Telegram Bot API, ElevenLabs (speech-to-text, agente, ferramentas webhook), Vercel AI Gateway (estruturar o texto), testes `node --test` (`npm test` em web/).

**Spec:** `docs/superpowers/specs/2026-12-16-relato-chamada-design.md`

## Global Constraints
- Nenhum preço chega ao cliente sem `quotes.status` ≥ `oficial`; nenhum valor fica oficial sem Confirmar humano.
- `total_kz >= 1_000_000` → só o Elísio (chat 7390413873, `HIGH_VALUE_DEFAULT_CHATS`) pode tornar oficial.
- Validade por omissão: 7 dias (`QUOTE_VALID_DAYS = 7`).
- Aceite → encomenda directamente em `aguarda_pagamento`, `estimate_kz = total_kz`.
- Telegram é o canal principal; textos em português de Portugal/Angola, com o mesmo tom dos avisos existentes.
- Envio ao cliente: interruptor `WHATSAPP_QUOTE_NOTIFY` = off|test|live (omissão off); test só para `WHATSAPP_TEST_NUMBERS` (351961767411). Modelo em `WHATSAPP_TEMPLATE_PROPOSTA` (= `luena_proposta_orcamento`), params `{{1}} nome, {{2}} produto, {{3}} quantidade, {{4}} valor, {{5}} prazo, {{6}} válido até`.
- Fase sem ML: só recolha limpa dos factores.
- Publicar só via git + `create_deployment`, com «aprovado» do Garcia; live só com aprovação; segredos só em env vars; não ler credenciais locais.
- Verificar em fonte oficial (docs ElevenLabs / Vercel AI Gateway) cada endpoint e id de modelo antes de o usar (regra fontes-antes-de-avancar).

## Review Focus
1. Nota de voz com valores falados («trezentos e sessenta mil», «360 mil», «360.000») → `total_kz = 360000`, nunca 360 nem 360000000. Teste em Task 2 (`normalizeParsed`).
2. Duas pessoas carregam Aprovar/Confirmar ao mesmo tempo → só uma transição; a segunda recebe «Já decidido por X». Teste em Task 1 (`canTransition`) + update condicional em Task 4.
3. Consultor responde a uma escalada que ainda não assumiu, ou já resolvida → mensagem clara, nada criado. Teste em Task 3 (`replyTarget`).
4. Cliente carrega «Aceitar proposta» depois de expirada ou duas vezes → não cria segunda encomenda; expirada → agente explica e escala. Teste em Task 6 (`acceptDecision`).
5. Relato «perdido» sem preço → fecha a escalada e o negócio como perdido sem pedir preço. Teste em Task 1 (`missingFields`).

---

### Task 1: Tabela `quotes`, autorizados e regras puras

**Files:**
- Migration (MCP `apply_migration`, nome `quotes_relato_chamada`); documentar em `docs/db/orcamentos.md`
- Create: `web/lib/quotes.ts`
- Test: `web/lib/quotes.test.ts`

**Migração:**
- `telegram_recipients.can_price boolean not null default false`; `update … set can_price = true where chat_id = 7390413873`.
- Enum `quote_status`: `rascunho, por_aprovar, oficial, enviado, aceite, recusado, expirado, perdido`.
- Tabela `quotes`: `id bigserial`, `escalation_id bigint references escalations`, `customer_id uuid`, `customer_ref text`, `customer_name text`, `deal_id uuid`, `order_id bigint`, `status quote_status default 'rascunho'`, `resultado text check in ('ganho','perdido','pendente')`, `product text`, `category text`, `technique text`, `fabric text`, `quantity int`, `unit_kz numeric`, `total_kz numeric`, `deadline_text text`, `due_date date`, `urgent boolean`, `next_step text`, `note text`, `lost_reason text`, `raw_text text`, `source text check in ('voz','texto','perguntas')`, `ask_field text` (campo em pergunta), `reported_by text`, `reported_chat bigint`, `approved_by text`, `approved_at timestamptz`, `valid_until date`, `sent_at timestamptz`, `wa_result jsonb`, `accepted_at timestamptz`, `tg_messages jsonb default '[]'`, `created_at/updated_at`.
- RLS como as outras tabelas (só admin via `is_admin()`; service_role total). Acrescentar caso a `private.rls_selftest()`.

**Interfaces — Produces (`lib/quotes.ts`):**
- `type QuoteStatus`, `type Quote` (colunas acima).
- `QUOTE_VALID_DAYS = 7`, `HIGH_VALUE_KZ = 1_000_000`.
- `missingFields(q: Partial<Quote>): ("resultado"|"product"|"quantity"|"total_kz")[]` — `resultado` sempre; se ganho/pendente também product, quantity, total_kz; se perdido nada mais.
- `officialDecision(q: Pick<Quote,"total_kz">, actor: { chat: number; can_price: boolean }): "oficial" | "por_aprovar" | "so_elisio"` — ≥1M e actor ≠ 7390413873 → `so_elisio`.
- `canTransition(from: QuoteStatus, to: QuoteStatus): boolean` — rascunho→por_aprovar|oficial|perdido; por_aprovar→oficial|rascunho; oficial→enviado|aceite|recusado|expirado; enviado→aceite|recusado|expirado.
- `validUntil(now: Date, days = QUOTE_VALID_DAYS): string` (YYYY-MM-DD, Africa/Luanda).
- `GUIDED_ORDER = ["resultado","product","quantity","total_kz","deadline_text","next_step"] as const`; `nextQuestion(q): { field; text; buttons? } | null`.
- `quoteSummary(q: Quote): string` (HTML Telegram, usa `kzFmt`).
- `parseQuoteCallback(data): { action: "ok"|"fix"|"ask"|"apr"|"adj"|"res"; id: number; value?: string } | null` — formato `quo:<action>:<id>[:<value>]`; `ask` é o início do modo perguntas por escalada (`quo:ask:<escalationId>`), `res` é a resposta por botão (`quo:res:<id>:ganho`).

- [ ] **Step 1: Testes** em `quotes.test.ts`: `missingFields({resultado:"perdido"})` → `[]`; `missingFields({resultado:"ganho", product:"x"})` → `["quantity","total_kz"]`; `officialDecision({total_kz:999_999},{chat:1,can_price:true})` → `"oficial"`; `officialDecision({total_kz:1_000_000},{chat:1,can_price:true})` → `"so_elisio"`; idem com chat 7390413873 → `"oficial"`; `can_price:false` → `"por_aprovar"`; `canTransition("aceite","oficial")` → false; `canTransition("enviado","aceite")` → true; `validUntil(new Date("2026-12-16T23:30:00Z"))` → `"2026-12-24"` (já 17/12 em Luanda); `parseQuoteCallback("quo:res:5:ganho")` → `{action:"res",id:5,value:"ganho"}`; `parseQuoteCallback("quo:x:5")` → null; `nextQuestion({resultado:"ganho",product:"a",quantity:3})?.field` → `"total_kz"`.
- [ ] **Step 2:** `cd web && npm test` → falha (módulo inexistente).
- [ ] **Step 3:** Aplicar a migração (MCP) e implementar `lib/quotes.ts`.
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `Orçamentos: tabela quotes, autorizados a dar preço e regras` (ramo `feat/relato-chamada`).

### Task 2: Transcrever e estruturar o relato

**Files:**
- Create: `web/lib/quote-parse.ts`
- Test: `web/lib/quote-parse.test.ts`

**Interfaces — Produces:**
- `normalizeParsed(raw: unknown): Partial<Quote>` — aceita o JSON do modelo; converte valores («360 mil», «360.000», «1,2 milhões», 360000) para número Kz; `resultado` só ganho|perdido|pendente; descarta campos desconhecidos; `unit_kz`↔`total_kz` derivados se faltar um e houver quantity.
- `parseKzSpoken(v: string | number): number | null` (apoio, exportado para testes).
- `transcribeTelegramVoice(fileId: string): Promise<{ ok: true; text: string } | { ok: false; error: string }>` — `getFile` + download + ElevenLabs speech-to-text (confirmar endpoint e `model_id` actuais na documentação oficial; idioma `por`).
- `structureReport(text: string, ctx: { question: string; customer: string | null }): Promise<Partial<Quote> | null>` — Vercel AI Gateway `chat/completions` com resposta JSON; modelo em `QUOTE_PARSER_MODEL` (escolher id actual com `list_ai_gateway_models`, preferir um Gemini Flash); prompt pede só os campos de `quotes` + `raw_text`; nunca inventar preço (null se não dito). Pré-condição: confirmar que `AI_GATEWAY_API_KEY` existe no Vercel (sem ver o valor); se não, pedir ao Garcia.

- [ ] **Step 1: Testes:** `parseKzSpoken("360 mil")`→360000; `"360.000 Kz"`→360000; `"1,2 milhões"`→1200000; `"trezentos e sessenta mil"`→360000; `"doze mil e quinhentos"`→12500; `"abc"`→null. `normalizeParsed({resultado:"Ganho",quantity:"30",total_kz:"360 mil"})` → `{resultado:"ganho",quantity:30,total_kz:360000,unit_kz:12000}`; `normalizeParsed({resultado:"talvez"}).resultado` → undefined; `normalizeParsed({total_kz:-5}).total_kz` → undefined.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementar (rede só nas duas funções async; erros → `{ok:false}`/null e `console.error` para cair em `app_errors`).
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `Relato: transcrição e estruturação`.

### Task 3: Fluxo do relato no Telegram (voz/texto e perguntas)

**Files:**
- Create: `web/lib/quote-flow.ts`
- Modify: `web/lib/escalations.ts` (teclado após «Eu trato»), `web/app/api/telegram/webhook/route.ts` (despacho)
- Test: `web/lib/quote-flow.test.ts`

**Interfaces:**
- Consumes: Task 1 (`missingFields`, `nextQuestion`, `quoteSummary`, `parseQuoteCallback`), Task 2 (`transcribeTelegramVoice`, `structureReport`, `normalizeParsed`), `updateEscalation`, `tgCall`.
- Produces:
  - `replyTarget(replyText: string): { kind: "escalation"; id: number } | { kind: "quote"; id: number; field?: string } | null` — reconhece `#<id>` no texto das mensagens de escalada (`Cliente precisa de um consultor #<id>`) e das mensagens de orçamento/pergunta (`Orçamento #<id>`, `Orçamento #<id> — <campo>`).
  - `handleReport(supa, msg: { chatId: number; fromId: number; text?: string; voiceFileId?: string; replyText: string }): Promise<void>`
  - `handleQuoteCallback(supa, cq, parsed): Promise<string>` (texto do `answerCallbackQuery`).
- Regras: só quem tem `notify_handoff` aprovado; escalada tem de estar `em_contacto` (senão «Carregue primeiro em Eu trato»); `resolvida` → «Esta escalada já foi resolvida». Novo relato sobre um rascunho existente da mesma escalada substitui-o (Corrigir). Campos em falta → pergunta só esses (mensagem `Orçamento #<id> — <campo>`, resposta por reply ou botão). Modo perguntas: `quo:ask:<escId>` cria rascunho com `source='perguntas'` e segue `nextQuestion`. Fim → `quoteSummary` + botões `✅ Confirmar` (`quo:ok`) / `✏️ Corrigir` (`quo:fix`).
- `escalations.ts`: após `take`, teclado = `[[📝 Responder por perguntas → quo:ask:<id>], [✅ Resolvido]]` e mensagem extra «🎤 Depois da chamada, responda a esta mensagem com voz ou texto.»; «Resolvido» sem relato continua a funcionar (fecha sem orçamento).

- [ ] **Step 1: Testes:** `replyTarget("📞 Cliente precisa de um consultor #12\n…")` → `{kind:"escalation",id:12}`; `replyTarget("Orçamento #7 — total_kz")` → `{kind:"quote",id:7,field:"total_kz"}`; `replyTarget("olá")` → null. Teste da decisão de estado do relato com função pura exportada `reportGate(escStatus)`: `"aberta"`→`"assumir_primeiro"`, `"resolvida"`→`"ja_resolvida"`, `"em_contacto"`→`"ok"`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementar `quote-flow.ts`; no webhook, antes do bloco «Pedido de acesso», encaminhar `message.reply_to_message` com `voice`/`audio`/`text` cujo `replyTarget` ≠ null para `handleReport`, e callbacks `quo:*` para `handleQuoteCallback`.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run build` → PASS.
- [ ] **Step 5:** Commit `Relato da chamada no Telegram: voz/texto e perguntas`.

### Task 4: Confirmar, aprovar e tornar oficial (a)

**Files:**
- Modify: `web/lib/quote-flow.ts`, `web/lib/memory.ts`
- Create: `web/lib/quote-apply.ts`
- Test: `web/lib/memory.test.ts`, `web/lib/quotes.test.ts`

**Interfaces:**
- Produces:
  - `confirmQuote(supa, id, actor: {chat; name; can_price}): Promise<{ok:true; status: QuoteStatus} | {ok:false; reason}>` — update condicional `.eq("status","rascunho")`; aplica `officialDecision`; `perdido` vai directo para `perdido`.
  - `approveQuote(supa, id, actor, adjustedTotal?: number)` — só `can_price` (e Elísio se ≥1M); condicional `.eq("status","por_aprovar")`; Ajustar = responder `Orçamento #<id> — ajustar` com o valor.
  - `applyOfficial(supa, q: Quote): Promise<void>` — `valid_until`; `crm_activities` (kind `orcamento`, texto do resumo); `crm_deals` upsert por `customer_id`+escalada (`value_kz=total_kz`, `stage` = `proposta`, perdido → `perdido`); `updateEscalation(…,"done", actor, note=resumo curto)`; audit `quote.official`; chama `sendQuoteToCustomer` (Task 5).
  - Pedido de aprovação: Telegram para `can_price=true` aprovados (≥1M: só Elísio) com `✅ Aprovar` (`quo:apr`) / `✏️ Ajustar` (`quo:adj`).
- `memory.ts`: `MemoryInput.quote: MemQuote | null` (último quote `oficial|enviado` válido do número); `buildMemory` devolve `orcamento: { id, produto, quantidade, valor_total, prazo, valido_ate, estado }` e a instrução «valor aprovado pela equipa: apresentar tal como está, nunca alterar».

- [ ] **Step 1: Testes:** `buildMemory({...base, quote:{id:3,status:"oficial",product:"Abadás",quantity:50,total_kz:250000,deadline_text:"25/12",valid_until:"2026-12-23"}})` → `orcamento.valor_total === "250.000 Kz"` (formato de `kzFmt`) e `estado === "oficial"`; quote expirado (valid_until < hoje) → sem `orcamento`. Em `quotes.test.ts`, função pura `approvalAudience(total, recipients)` → ≥1M só `[7390413873]`; <1M todos com `can_price`.
- [ ] **Step 2:** `npm test` → FAIL.
- [ ] **Step 3:** Implementar; incluir quote em `loadMemory` (tabela `quotes` por `customer_ref` normalizado).
- [ ] **Step 4:** `npm test && npm run typecheck` → PASS.
- [ ] **Step 5:** Commit `Orçamento oficial: aprovação, CRM, escalada e memória do agente`.

### Task 5: Enviar a proposta ao cliente (b, atrás do interruptor)

**Files:**
- Modify: `web/lib/quote-apply.ts`
- Test: `web/lib/quotes.test.ts`

**Interfaces:**
- Produces: `sendQuoteToCustomer(supa, q: Quote): Promise<WaResult & {skipped?: string}>` — `quoteNotifyMode()` lê `WHATSAPP_QUOTE_NOTIFY` (off|test|live, omissão off); test usa `isTestCustomer`; sem `WHATSAPP_TEMPLATE_PROPOSTA` → skipped `modelo_inactivo`; `sendTemplate(q.customer_ref, "WHATSAPP_TEMPLATE_PROPOSTA", quoteParams(q), { modo_conversa:"cliente", outbound_reason:"proposta_orcamento", quote_id:String(q.id) })`; ok → status `enviado`, `sent_at`, `wa_result`; resultado também no Telegram do relator (`notifyLine`). Falhas → `app_errors` («whatsapp cliente»). Sempre template nesta fase (decisão do plano: sem mensagens de sessão).
- `quoteParams(q): string[]` = `[primeiroNome, product, String(quantity), kzSemSufixo(total), deadline_text ?? "a combinar", dd/mm/aaaa(valid_until)]`.

- [ ] **Step 1: Testes:** `quoteParams({customer_name:"Edgar Pombal",product:"Camisolas",quantity:30,total_kz:360000,deadline_text:null,valid_until:"2026-12-23"})` → `["Edgar","Camisolas","30","360.000","a combinar","23/12/2026"]`; `quoteNotifyMode({})` → `"off"`; `{WHATSAPP_QUOTE_NOTIFY:"live"}` → `"live"`; `"xx"` → `"off"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npm test && npm run typecheck` PASS.
- [ ] **Step 5:** Commit `Proposta ao cliente por modelo WhatsApp (desligada por omissão)`.

### Task 6: Aceitar/recusar pelo agente → encomenda a aguardar pagamento

**Files:**
- Create: `web/app/api/agent/orcamento/route.ts`
- Modify: `web/lib/quote-apply.ts`, `web/lib/whatsapp.ts` (`AGENT_VAR_DEFAULTS.quote_id = ""`)
- Test: `web/lib/quotes.test.ts`
- ElevenLabs: nova ferramenta webhook `responder_orcamento` (mesmo segredo `AGENT_TOOL_SECRET` das outras; params `decisao` aceitar|recusar, `motivo`, `system__caller_id`, `system__conversation_id`); prompt: secção «Orçamento aprovado pela equipa» (usar `orcamento` da memória ou `quote_id`; nunca alterar valor; ao aceitar dar os dados de pagamento BAI já no prompt e pedir o comprovativo aqui).

**Interfaces:**
- Produces: `acceptDecision(q: Pick<Quote,"status"|"valid_until"|"order_id">, today: string): "criar" | "ja_aceite" | "expirado" | "indisponivel"`; `acceptQuote(supa, phone, decision, motivo): Promise<{ ok; order_code?; message }>` — encontra o último quote `oficial|enviado` do número; `criar` → insere `orders` com `status='aguarda_pagamento'`, `estimate_kz=total_kz`, `quantity`, `summary` (produto + prazo + «Orçamento #id»), `customer_ref`, `customer_id`, `code=newOrderCode()`; `order_events`, audit, `quotes.order_id/accepted_at/status='aceite'`, `crm_deals.stage='ganho'`; Telegram ao relator: «Cliente aceitou o Orçamento #id → <code>. Se o comprovativo lhe chegar a si, reencaminhe-o aqui em resposta a esta mensagem.» Recusar → `recusado`, `lost_reason`, deal `perdido`.
- O comprovativo enviado ao agente liga-se sozinho (já existe: `awaitingOrderFor` por `customer_ref`).

- [ ] **Step 1: Testes:** `acceptDecision({status:"enviado",valid_until:"2026-12-23",order_id:null},"2026-12-20")`→`"criar"`; com `order_id:5`→`"ja_aceite"`; `valid_until:"2026-12-19"`→`"expirado"`; `status:"por_aprovar"`→`"indisponivel"`.
- [ ] **Step 2:** FAIL. **Step 3:** implementar rota (autorização `toolAuthorized` como `/api/agent/comprovativo`) e lógica; criar a ferramenta e publicar o prompt num **ramo** do agente (não em main) até ao teste.
- [ ] **Step 4:** `npm test && npm run typecheck && npm run build` PASS.
- [ ] **Step 5:** Commit `Aceitar orçamento pelo agente cria encomenda a aguardar pagamento`.

### Task 7: Comprovativo reencaminhado pelo consultor

**Files:**
- Modify: `web/lib/payments.ts` (extrair o upload de ficheiro de `registerProof` para `storeProofFile(supa, proofId, bytes, mime)`), `web/lib/quote-flow.ts`, webhook
- Test: `web/lib/quote-flow.test.ts`

**Interfaces:**
- Produces: `registerProofFromTelegram(supa, { quoteOrOrderId; kind: "quote"|"order"; fileId; mime; actor }): Promise<{ok:true; proofId:number} | {ok:false; reason}>` — foto/documento em reply a uma mensagem de orçamento ou da encomenda criada no aceite; cria `payment_proofs` (`customer_ref`/nome do quote, `amount_kz=null`, `order_summary` com o código, nota «reencaminhado por <actor>») com o ficheiro (Telegram `getFile`), e segue o caminho normal de aviso (`proofCaption` + botões Validar/Rejeitar para `notify_payments`); a validação usa `afterProofValidated` existente.
- Função pura `proofReplyTarget(replyText)` reconhece `Orçamento #<id>` e `→ LD-XXXXXX`.

- [ ] **Step 1: Testes** de `proofReplyTarget`: `"Cliente aceitou o Orçamento #4 → LD-AB12CD…"` → `{kind:"order",code:"LD-AB12CD"}`; `"Orçamento #4 — resumo"` → `{kind:"quote",id:4}`; `"x"` → null.
- [ ] **Step 2:** FAIL. **Step 3:** implementar, sem mudar o comportamento de `registerProof` (testes de payments continuam verdes). **Step 4:** `npm test && npm run typecheck` PASS.
- [ ] **Step 5:** Commit `Comprovativo reencaminhado pelo consultor no Telegram`.

### Task 8: Seguimento garantido e expiração

**Files:**
- Modify: `web/lib/conversations.ts` (`ingestConversation`), `web/app/api/elevenlabs/sync/route.ts`
- Test: `web/lib/conversations.test.ts`

**Interfaces:**
- Produces: `needsAutoEscalation(c: Pick<MappedConversation,"needs_human"|"handoff_reason"|"customer_phone">, hasOpen: boolean): boolean` — true se `needs_human` e há telefone e não há escalada aberta/em_contacto desse número nos últimos 7 dias; ignora ruído (`isNoise` do memory, códigos Instagram). Quando true → `registerEscalation` com `reason:"outro"`, question = `handoff_reason + resumo` (≤700), customer_name do CRM; a fila de fora de horário já é respeitada por `deliver`/outbox.
- `expireQuotes(supa, today)` no sync: `oficial|enviado` com `valid_until < today` → `expirado` (sem avisar o cliente).

- [ ] **Step 1: Testes:** `needsAutoEscalation({needs_human:true,handoff_reason:"orçamento à medida",customer_phone:"+244…"}, false)` → true; `hasOpen=true` → false; `needs_human:false` → false; sem telefone → false.
- [ ] **Step 2:** FAIL. **Step 3:** implementar. **Step 4:** `npm test && npm run typecheck` PASS.
- [ ] **Step 5:** Commit `Escalada automática quando o agente promete seguimento; expiração de orçamentos`.

### Task 9: Portal — orçamentos e autorizados a dar preço

**Files:**
- Modify: `web/app/equipa/painel/consultores.tsx`, `web/app/api/escaladas/route.ts` (ou nova `app/api/orcamentos/route.ts`), `web/lib/permissions.test.ts` (mapa de rotas)

**Interfaces:** GET lista de quotes (filtros estado/30 dias) com escalada, cliente, valor, relator, aprovador, encomenda; PATCH `can_price` por `chat_id` (só admin; audit `pricing.delegate`, Elísio não pode ser desligado). Mostrar na escalada a nota do relato.

- [ ] **Step 1:** Acrescentar a rota nova ao mapa em `permissions.test.ts` (só admin) → `npm test` FAIL.
- [ ] **Step 2:** Implementar rota + UI (lista «Orçamentos» e secção «Autorizados a dar preço» com interruptor).
- [ ] **Step 3:** `npm test && npm run typecheck && npm run build` PASS.
- [ ] **Step 4:** Commit `Portal: orçamentos e autorizados a dar preço`.

### Task 10: Teste ponta a ponta, publicação e manual

- [ ] **Step 1:** Push do ramo; deploy de **pré-visualização**; com `WHATSAPP_QUOTE_NOTIFY=test`. Teste só com +351961767411 e o Telegram da LiLi (7295001539, `can_price` temporário): conversa → escalada → Eu trato → nota de voz → Confirmar → (não autorizado) Aprovar → oficial → memória mostra `orcamento` → (se o modelo estiver activo) proposta recebida → «Aceitar proposta» → encomenda `aguarda_pagamento` → comprovativo reencaminhado no Telegram → Validar → produção avisada. Registar ids.
- [ ] **Step 2:** Pedir o «aprovado» do Garcia → produção via `create_deployment`; fundir o ramo do agente.
- [ ] **Step 3:** Limpar dados de teste (backup `backup_testes_<data>`), repor `can_price` da LiLi, actualizar `SYNC_IGNORE_BEFORE_UNIX`.
- [ ] **Step 4:** Manual (docs/manual → PDF na Drive): secção «Relatar uma chamada e dar preço».
- [ ] **Step 5:** `WHATSAPP_QUOTE_NOTIFY=live` só quando `luena_proposta_orcamento` estiver ACTIVO na Meta e com novo «aprovado».
