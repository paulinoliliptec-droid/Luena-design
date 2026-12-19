// Spec 18/12, funcionalidade B: preço negociado e pró-forma por Telegram. Um teste por critério de aceitação.
// Nada sai para fora: o fetch (Telegram, ElevenLabs/WhatsApp) é simulado e a base de dados é falsa.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { kzDuasFormas, kzPorExtenso, numeroPorExtenso } from "./kz-extenso.ts";
import { heuristicParse, normalizeParsed } from "./quote-parse.ts";
import { confirmKeyboard, parseQuoteCallback, quoteSummary, canTransition, type Quote } from "./quotes.ts";
import { NEW_CUSTOMER, parsePickCallback, rankCustomers } from "./post-call.ts";
import { PROFORMA_NOTICE, buildProformaPdf, formatIbanAO, issueProforma, luenaCompany, proformaModel, proformaNumber, pdfSafe } from "./proforma.ts";
import { handleLooseMessage, handlePickCallback } from "./post-call-flow.ts";
import { handleQuoteCallback } from "./quote-flow.ts";

type Row = Record<string, any>;
const ADMIN = 7390413873, STRANGER = 555000111, TEST_PHONE = "+351961767411";

/** Base de dados falsa com o que o fluxo usa (filtros, or, rpc, storage). */
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1000;
  const files: Record<string, Uint8Array> = {};
  const counters: Record<number, number> = {};
  const from = (table: string) => {
    const rows = (tables[table] ??= []);
    const filters: ((r: Row) => boolean)[] = [];
    let op: { kind: "select" | "insert" | "update" | "delete"; payload?: any } = { kind: "select" };
    let single = false;
    const run = () => {
      if (op.kind === "insert") {
        const list = (Array.isArray(op.payload) ? op.payload : [op.payload]).map((p: Row) => ({ id: p.id ?? nextId++, created_at: new Date().toISOString(), tg_messages: [], items: [], discount_kz: 0, voice_file_ids: [], ...(table === "proformas" ? { status: "emitida", version: 1 } : {}), ...p }));
        rows.push(...list);
        return { data: single ? list[0] : list, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op.kind === "update") for (const r of hit) Object.assign(r, op.payload);
      if (op.kind === "delete") for (const r of hit) rows.splice(rows.indexOf(r), 1);
      return { data: single ? hit[0] ?? null : hit, error: null };
    };
    const orFilter = (expr: string) => {
      const parts = expr.split(",").map((p) => /^(\w+)\.(eq|ilike)\.(.*)$/.exec(p)!).filter(Boolean);
      filters.push((r) => parts.some(([, k, o, v]) => o === "eq" ? String(r[k]) === v : new RegExp(v.replace(/%/g, ".*"), "i").test(String(r[k] ?? ""))));
    };
    const b: any = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return b; },
      in: (k: string, v: any[]) => { filters.push((r) => v.includes(r[k])); return b; },
      is: (k: string, v: any) => { filters.push((r) => (r[k] ?? null) === v); return b; },
      gte: (k: string, v: any) => { filters.push((r) => r[k] >= v); return b; },
      lt: (k: string, v: any) => { filters.push((r) => r[k] < v); return b; },
      or: (e: string) => { orFilter(e); return b; },
      insert: (p: Row) => { op = { kind: "insert", payload: p }; return b; },
      update: (p: Row) => { op = { kind: "update", payload: p }; return b; },
      delete: () => { op = { kind: "delete" }; return b; },
      maybeSingle: () => { single = true; return b; }, single: () => { single = true; return b; },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  };
  const rpc = async (name: string, args: any) => {
    assert.equal(name, "next_proforma_seq");
    counters[args.p_year] = (counters[args.p_year] ?? 0) + 1;
    return { data: counters[args.p_year], error: null };
  };
  const storage = { from: (bucket: string) => ({
    upload: async (path: string, bytes: Uint8Array) => { files[`${bucket}/${path}`] = bytes; return { error: null }; },
    download: async (path: string) => ({ data: files[`${bucket}/${path}`] ?? null }),
  }) };
  return { from, rpc, storage, tables, files } as any;
}

let sent: { url: string; body: any }[] = [];
const realFetch = globalThis.fetch;
const ENV_KEYS = ["TELEGRAM_BOT_TOKEN", "LUENA_NIF", "WHATSAPP_QUOTE_NOTIFY", "WHATSAPP_TEST_NUMBERS", "WHATSAPP_TEMPLATE_PROFORMA", "WHATSAPP_TEMPLATE_PROPOSTA",
  "ELEVENLABS_API_KEY", "ELEVENLABS_AGENT_ID", "WHATSAPP_PHONE_NUMBER_ID", "PUBLIC_SITE_URL", "META_MODEL_API_KEY", "AI_GATEWAY_API_KEY", "SUPABASE_URL"];
const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, {
    TELEGRAM_BOT_TOKEN: "teste", LUENA_NIF: "5417289736", WHATSAPP_QUOTE_NOTIFY: "test", WHATSAPP_TEST_NUMBERS: TEST_PHONE,
    WHATSAPP_TEMPLATE_PROFORMA: "luena_proforma_enviada", ELEVENLABS_API_KEY: "x", ELEVENLABS_AGENT_ID: "agent_teste", WHATSAPP_PHONE_NUMBER_ID: "123",
    PUBLIC_SITE_URL: "https://luena.teste",
  });
  sent = [];
  globalThis.fetch = (async (url: any, init: any) => {
    const body = init?.body instanceof FormData ? Object.fromEntries([...init.body.entries()].map(([k, v]) => [k, typeof v === "string" ? v : "<ficheiro>"])) : init?.body ? JSON.parse(init.body) : null;
    sent.push({ url: String(url), body });
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length }, conversation_id: "conv_teste" }), { status: 200 });
  }) as any;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
});
const tgTexts = () => sent.filter((s) => s.url.includes("api.telegram.org")).map((s) => s.body?.text ?? s.body?.caption ?? "");
const waSends = () => sent.filter((s) => s.url.includes("elevenlabs.io"));

const MARIA = "Falei com a Maria Santos, 50 regatas a 7 500 kwanzas cada, ela quer pró-forma";
const staffRow = { chat_id: ADMIN, name: "Elísio", status: "approved", notify_handoff: true, can_price: true };
const msg = (from: number, text: string) => ({ message_id: 1, chat: { id: from, type: "private" }, from: { id: from, first_name: "X" }, text });
const cb = (from: number, data: string) => ({ id: "cq", from: { id: from }, data, message: { message_id: 9, chat: { id: from } } });

// --- Valores por extenso --------------------------------------------------------------------------------------------
test("valores por extenso em português (cartão em algarismos e por extenso)", () => {
  assert.equal(numeroPorExtenso(150000), "cento e cinquenta mil");
  assert.equal(numeroPorExtenso(1500), "mil e quinhentos");
  assert.equal(numeroPorExtenso(1230), "mil duzentos e trinta");
  assert.equal(numeroPorExtenso(1_200_000), "um milhão e duzentos mil");
  assert.equal(numeroPorExtenso(2_000_000), "dois milhões");
  assert.equal(kzPorExtenso(1_000_000), "um milhão de kwanzas");
  assert.equal(kzPorExtenso(1), "um kwanza");
  assert.equal(kzDuasFormas(150000), "150 000 Kz (cento e cinquenta mil kwanzas)");
});

// --- Critério 1: o áudio de teste gera o cartão correcto ------------------------------------------------------------
test("«Falei com a Maria Santos, 50 regatas a 7 500 kwanzas cada, ela quer pró-forma» → campos certos", () => {
  const p = heuristicParse(MARIA);
  assert.equal(p.customer_hint, "Maria Santos");
  assert.equal(p.quantity, 50);
  assert.equal(p.product, "regatas");
  assert.equal(p.unit_kz, 7500);
  assert.equal(p.total_kz, 375000);
  assert.equal(p.wants_proforma, true);
});

test("resposta da IA com várias linhas e desconto → total = soma − desconto", () => {
  const p = normalizeParsed({ cliente: "Maria Santos", itens: [{ descricao: "Regata", quantidade: 50, preco_unitario_kz: 7500 }, { descricao: "Calção", quantidade: 50, preco_unitario_kz: 4000 }], desconto: 25000, pedir_proforma: true });
  assert.equal(p.total_kz, 50 * 7500 + 50 * 4000 - 25000);
  assert.equal(p.quantity, 100);
  assert.equal(p.items?.length, 2);
  assert.equal(p.discount_kz, 25000);
});

test("cartão de confirmação: valores em algarismos e por extenso, pró-forma e ✅ Confirmar · ✏️ Corrigir · ❌ Cancelar", () => {
  const q = { id: 7, customer_name: "Maria Santos", resultado: "pendente", ...heuristicParse(MARIA) } as any;
  const s = quoteSummary(q);
  assert.match(s, /375 000 Kz \(trezentos e setenta e cinco mil kwanzas\)/);
  assert.match(s, /7 500 Kz \(sete mil e quinhentos kwanzas\)/);
  assert.match(s, /Quantidade: <b>50<\/b>/);
  assert.match(s, /Pediu pró-forma/);
  const kb = confirmKeyboard(7).inline_keyboard[0].map((b) => b.callback_data);
  assert.deepEqual(kb, ["quo:ok:7", "quo:fix:7", "quo:can:7"]);
  assert.deepEqual(parseQuoteCallback("quo:can:7"), { action: "can", id: 7 });
  assert.deepEqual(parseQuoteCallback("quo:pf:7"), { action: "pf", id: 7 });
  assert.equal(canTransition("rascunho", "cancelado"), true);
  assert.equal(canTransition("oficial", "cancelado"), false);
});

// --- Critério 2: cliente ambíguo → botões; inexistente → pergunta se cria ------------------------------------------
test("procura de clientes: todas as palavras primeiro, nunca escolhe sozinha", () => {
  const rows = [{ name: "Maria Santos" }, { name: "Maria dos Santos Neto" }, { name: "Maria João" }, { name: "Ana Santos" }];
  assert.deepEqual(rankCustomers("Maria Santos", rows).map((r) => r.name), ["Maria Santos", "Maria dos Santos Neto"]);
  assert.deepEqual(rankCustomers("Joana Lopes", rows), []);
  assert.deepEqual(parsePickCallback(`pick:dir:5:${NEW_CUSTOMER}`), { kind: "dir", pending: 5, target: NEW_CUSTOMER });
});

test("cliente ambíguo → botões com os candidatos + cliente novo + cancelar", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [],
    crm_customers: [{ id: "c1", name: "Maria Santos", phone: "+244923000001" }, { id: "c2", name: "Maria Santos Lopes", phone: "+244923000002" }] });
  assert.equal(await handleLooseMessage(db, msg(ADMIN, MARIA)), true);
  const ask = sent.find((s) => s.body?.reply_markup?.inline_keyboard)!;
  assert.match(ask.body.text, /Encontrei 2 clientes/);
  const labels = ask.body.reply_markup.inline_keyboard.map((r: any) => r[0].text);
  assert.equal(labels.length, 4);
  assert.match(labels[2], /Cliente novo/);
  assert.match(labels[3], /Cancelar/);
  assert.ok(!labels.join(" ").includes("923000001"), "o telefone aparece mascarado");
  assert.equal(db.tables.quotes?.length ?? 0, 0, "nada é criado antes de escolher");
});

test("cliente inexistente → pergunta se cria cliente novo", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [], crm_customers: [{ id: "c9", name: "Pedro Costa", phone: null }] });
  await handleLooseMessage(db, msg(ADMIN, MARIA));
  const ask = sent.find((s) => s.body?.reply_markup?.inline_keyboard)!;
  assert.match(ask.body.text, /Não encontrei «Maria Santos» no CRM\. Criar cliente novo\?/);
});

// --- Critério 3: utilizador sem permissão → recusado e registado ---------------------------------------------------
test("utilizador sem permissão: mensagem de preço ignorada e registada; botões recusados e registados", async () => {
  const db = fakeDb({ telegram_recipients: [], quotes: [{ id: 3, status: "rascunho" }] });
  assert.equal(await handleLooseMessage(db, msg(STRANGER, MARIA)), false);
  assert.equal(db.tables.audit_logs?.[0]?.action, "pricing.denied");
  assert.equal(db.tables.audit_logs?.[0]?.actor, `telegram:${STRANGER}`);
  assert.equal(await handleQuoteCallback(db, cb(STRANGER, "quo:ok:3"), { action: "ok", id: 3 }), "Sem permissão.");
  assert.equal(db.tables.audit_logs.length, 2);
  assert.equal(db.tables.quotes[0].status, "rascunho");
  assert.equal(waSends().length, 0);
});

// --- Critério 4: sem ✅ nada muda no CRM nem é enviado -------------------------------------------------------------
async function draftFor(db: any) {
  await handleLooseMessage(db, msg(ADMIN, MARIA));
  const pending = db.tables.tg_pending[0];
  await handlePickCallback(db, cb(ADMIN, `pick:dir:${pending.id}:1`), "https://luena.teste/equipa/painel");
  return db.tables.quotes[0] as Quote;
}

test("sem ✅: o rascunho fica só no orçamento; CRM, pró-forma e WhatsApp intactos; ❌ cancela", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [], crm_customers: [{ id: "c1", name: "Maria Santos", phone: TEST_PHONE }] });
  const q = await draftFor(db);
  assert.equal(q.status ?? "rascunho", "rascunho");
  assert.equal(q.customer_id, "c1");
  assert.equal(Number(q.total_kz), 375000);
  assert.ok(tgTexts().some((t) => /Está certo\?/.test(t) && /375 000 Kz \(trezentos e setenta e cinco mil kwanzas\)/.test(t)), "cartão com o valor por extenso");
  assert.equal(db.tables.crm_customers.length, 1);
  assert.equal(db.tables.crm_activities?.length ?? 0, 0);
  assert.equal(db.tables.crm_deals?.length ?? 0, 0);
  assert.equal(db.tables.proformas?.length ?? 0, 0);
  assert.equal(waSends().length, 0);
  q.status = "rascunho";
  assert.equal(await handleQuoteCallback(db, cb(ADMIN, `quo:can:${q.id}`), { action: "can", id: q.id }), "Cancelado.");
  assert.equal(db.tables.quotes[0].status, "cancelado");
  assert.equal(db.tables.crm_activities?.length ?? 0, 0);
  assert.equal(waSends().length, 0);
});

// --- Critérios 5, 6 e 7: ✅ → CRM, histórico, PDF e envio pelo modelo aprovado --------------------------------------
test("✅: preço oficial, histórico de auditoria, pró-forma PF 2026/0001 e envio só por modelo aprovado (número de teste)", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [], crm_customers: [{ id: "c1", name: "Maria Santos", phone: TEST_PHONE }] });
  const q = await draftFor(db);
  q.status = "rascunho";
  const r = await handleQuoteCallback(db, cb(ADMIN, `quo:ok:${q.id}`), { action: "ok", id: q.id });
  assert.equal(r, "Preço oficial.");
  const fresh = db.tables.quotes[0];
  assert.equal(fresh.status, "oficial");
  assert.equal(fresh.approved_by, "Elísio (Telegram)");
  // Histórico: quem, quando, transcrição, preço.
  const h = db.tables.quote_price_history[0];
  assert.equal(h.quote_id, q.id);
  assert.equal(h.actor, "Elísio (Telegram)");
  assert.equal(Number(h.new_total_kz), 375000);
  assert.match(h.transcript, /Maria Santos/);
  assert.ok(db.tables.audit_logs.some((a: Row) => a.action === "quote.official"));
  assert.ok(db.tables.audit_logs.some((a: Row) => a.action === "proforma.issued"));
  // Pró-forma: número, validade de 15 dias, guardada e ligada ao orçamento.
  const pf = db.tables.proformas[0];
  assert.equal(pf.number, `PF ${new Date(Date.now() + 3_600_000).getUTCFullYear()}/0001`);
  assert.equal(pf.quote_id, q.id);
  const days = (Date.parse(pf.valid_until) - Date.parse(new Date(Date.now() + 3_600_000).toISOString().slice(0, 10))) / 86_400_000;
  assert.equal(days, 15);
  assert.ok(db.files[`proformas/${pf.storage_path}`]);
  // WhatsApp: modelo aprovado (vale dentro e fora das 24 h), para o número de teste, com a ligação ao PDF.
  const wa = waSends();
  assert.equal(wa.length, 1);
  assert.equal(wa[0].body.template_name, "luena_proforma_enviada");
  assert.equal(wa[0].body.whatsapp_user_id, TEST_PHONE.replace(/\D/g, ""));
  const params = wa[0].body.template_params[0].parameters.map((p: any) => p.text);
  assert.deepEqual(params.slice(0, 3), ["Maria", pf.number, "375.000"]);
  assert.match(params[4], /^https:\/\/luena\.teste\/pf\/[A-Za-z0-9_-]{24}$/);
  // Telegram: o PDF segue para quem relatou, com o resultado do envio.
  assert.ok(sent.some((s) => s.url.endsWith("/sendDocument") && /Pró-forma/.test(s.body.caption) && /Enviada ao cliente/.test(s.body.caption)));
});

test("fora dos números de teste não se envia nada ao cliente (modo test)", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [], crm_customers: [{ id: "c1", name: "Maria Santos", phone: "+244923999999" }] });
  const q = await draftFor(db);
  q.status = "rascunho";
  await handleQuoteCallback(db, cb(ADMIN, `quo:ok:${q.id}`), { action: "ok", id: q.id });
  assert.equal(waSends().length, 0);
  assert.equal(db.tables.proformas[0].wa_result.skipped, "bloqueado_teste");
  assert.ok(sent.some((s) => s.url.endsWith("/sendDocument") && /reencaminhe este PDF/.test(s.body.caption)));
});

test("preço muda depois: nova versão PF …-v2 e a anterior fica substituída", async () => {
  const db = fakeDb({ telegram_recipients: [staffRow], escalations: [], crm_customers: [{ id: "c1", name: "Maria Santos", phone: TEST_PHONE }] });
  const q1 = await draftFor(db);
  q1.status = "rascunho";
  await handleQuoteCallback(db, cb(ADMIN, `quo:ok:${q1.id}`), { action: "ok", id: q1.id });
  await handleLooseMessage(db, msg(ADMIN, "Falei com a Maria Santos, 50 regatas a 7 000 kwanzas cada, ela quer pró-forma"));
  const pending = db.tables.tg_pending.at(-1);
  await handlePickCallback(db, cb(ADMIN, `pick:dir:${pending.id}:1`), "https://luena.teste/equipa/painel");
  const q2 = db.tables.quotes.at(-1);
  assert.equal(q2.revises_quote_id, q1.id);
  q2.status = "rascunho";
  await handleQuoteCallback(db, cb(ADMIN, `quo:ok:${q2.id}`), { action: "ok", id: q2.id });
  const [old, neu] = db.tables.proformas;
  assert.equal(neu.number, `${old.number}-v2`);
  assert.equal(old.status, "substituida");
  assert.equal(old.replaced_by, neu.id);
  assert.equal(db.tables.quotes[0].status, "expirado");
  const h2 = db.tables.quote_price_history.at(-1);
  assert.equal(Number(h2.old_total_kz), 375000, "o histórico guarda o preço anterior");
  assert.equal(Number(h2.new_total_kz), 350000);
});

// --- Critério 5: o PDF ------------------------------------------------------------------------------------------------
/** Texto do PDF: descomprime os fluxos e junta as strings hexadecimais dos operadores de texto. */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  let out = "";
  for (const m of raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    let s = m[1];
    try { s = inflateSync(Buffer.from(m[1], "latin1")).toString("latin1"); } catch { /* sem compressão */ }
    for (const h of s.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)) out += Buffer.from(h[1], "hex").toString("latin1") + "\n";
  }
  return out;
}

test("PDF: logótipo, NIF, numeração, validade, IBAN e «Este documento não serve de fatura»", async () => {
  const company = luenaCompany()!;
  const q = { id: 12, status: "oficial", customer_name: "Maria Santos", customer_ref: TEST_PHONE, product: "regatas", quantity: 50, unit_kz: 7500, total_kz: 375000, discount_kz: 0, items: [], deadline_text: "10 dias" } as any;
  const m = proformaModel(q, company, { number: proformaNumber(2026, 1), issued: "2026-12-19", validUntil: "2027-01-03" });
  const bytes = await buildProformaPdf(m);
  assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
  assert.match(Buffer.from(bytes).toString("latin1"), /\/Subtype \/Image/, "tem o logótipo");
  const t = pdfText(bytes);
  for (const s of ["FATURA PRÓ-FORMA", "N.º PF 2026/0001", "NIF 5417289736", "Válida até: 03/01/2027", "Data de emissão: 19/12/2026",
    PROFORMA_NOTICE.toUpperCase(), "IBAN: AO06 0040 0000 6111 5727 1014 9", "375 000 Kz", "IVA: não aplicável", "Maria Santos"]) {
    assert.ok(t.includes(s), `falta «${s}» no PDF`);
  }
});

test("pró-forma: sem NIF configurado não se emite; linhas que não batem com o total são recusadas", async () => {
  assert.equal(luenaCompany({}), null);
  assert.equal(formatIbanAO("004000006111572710149"), "AO06 0040 0000 6111 5727 1014 9");
  assert.equal(proformaNumber(2026, 1, 2), "PF 2026/0001-v2");
  assert.equal(pdfSafe("Olá — 🎉"), "Olá — -");
  const company = luenaCompany()!;
  const bad = { id: 1, items: [{ descricao: "Regata", quantidade: 10, preco_unitario_kz: 1000 }], discount_kz: 0, total_kz: 9000 } as any;
  assert.throws(() => proformaModel(bad, company, { number: "PF 2026/0002", issued: "2026-12-19", validUntil: "2027-01-03" }), /não batem/);
  delete process.env.LUENA_NIF;
  const r = await issueProforma(fakeDb({}), { id: 1, status: "oficial", total_kz: 1 } as any, "teste", "https://x");
  assert.deepEqual(r, { ok: false, error: "falta configurar o NIF da Luena (LUENA_NIF)" });
});
