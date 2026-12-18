import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildOutbound, chooseChannel, classifyHttp, fallbackAfter, maskPhone, opsAllowed, opsEnabled, plainText, routeStaff,
  metaErrorReason, targetFromKey, templateApproved, templateFor, toE164, _clearTemplateCache, type StaffEvent,
} from "./ops-channel.ts";

// ---------------- Regra de escolha do canal ----------------

test("canal: a preferência da pessoa manda", () => {
  assert.equal(chooseChannel("whatsapp", "telegram", true, true), "whatsapp");
  assert.equal(chooseChannel("telegram", "whatsapp", true, true), "telegram");
});

test("canal: «automático» segue a opção global do admin", () => {
  assert.equal(chooseChannel("auto", "whatsapp", true, true), "whatsapp");
  assert.equal(chooseChannel("auto", "telegram", true, true), "telegram");
  assert.equal(chooseChannel(null, "whatsapp", true, true), "whatsapp");
});

test("canal: sem o canal pedido, usa o que a pessoa tiver", () => {
  assert.equal(chooseChannel("whatsapp", "telegram", false, true), "telegram"); // sem número → Telegram
  assert.equal(chooseChannel("telegram", "telegram", true, false), "whatsapp"); // sem Telegram → WhatsApp
  assert.equal(chooseChannel("auto", "telegram", false, false), null);
});

// ---------------- Fallback ----------------

test("fallback: enviado, na fila ou já enviado = tratado", () => {
  for (const s of ["enviado", "em_fila", "duplicado"] as const) assert.equal(fallbackAfter(s, true), "done");
});

test("fallback: bloqueado/falhado/incerto vai pelo Telegram se a pessoa o tiver; senão fica pendente", () => {
  for (const s of ["bloqueado", "falhado", "incerto"] as const) {
    assert.equal(fallbackAfter(s, true), "telegram");
    assert.equal(fallbackAfter(s, false), "pending");
  }
});

// ---------------- Guardas ----------------

test("guarda: desligado por omissão", () => {
  assert.equal(opsEnabled({}), false);
  assert.equal(opsEnabled({ WHATSAPP_OPS_ENABLED: "false" }), false);
  assert.equal(opsEnabled({ WHATSAPP_OPS_ENABLED: "true" }), true);
});

test("guarda: fora do modo live só o número de teste 351961767411 pode receber", () => {
  assert.equal(opsAllowed("+351961767411", {}), true);
  assert.equal(opsAllowed("+244944692292", {}), false);
  assert.equal(opsAllowed("+244923000000", { WHATSAPP_OPS_ALLOWED_NUMBERS: "351961767411" }), false);
  assert.equal(opsAllowed("+244923000000", { WHATSAPP_OPS_LIVE: "true" }), true);
  assert.equal(opsAllowed("", { WHATSAPP_OPS_LIVE: "true" }), false);
});

test("guarda: sem META_WA_TOKEN nenhum modelo conta como aprovado", async () => {
  _clearTemplateCache();
  const r = await templateApproved("luena_ops_etapa", "pt_PT", {}, (async () => { throw new Error("não devia chamar"); }) as any);
  assert.equal(r.ok, false);
});

test("guarda: só APPROVED no idioma certo conta", async () => {
  const meta = (rows: any[]) => (async () => new Response(JSON.stringify({ data: rows }), { status: 200 })) as any;
  const env = { META_WA_TOKEN: "x" };
  _clearTemplateCache();
  assert.equal((await templateApproved("luena_ops_etapa", "pt_PT", env, meta([{ name: "luena_ops_etapa", status: "APPROVED", language: "pt_PT" }]))).ok, true);
  _clearTemplateCache();
  assert.equal((await templateApproved("luena_ops_etapa", "pt_PT", env, meta([{ name: "luena_ops_etapa", status: "PENDING", language: "pt_PT" }]))).ok, false);
  _clearTemplateCache();
  assert.equal((await templateApproved("luena_ops_etapa", "pt_PT", env, meta([{ name: "luena_ops_etapa", status: "APPROVED", language: "pt_BR" }]))).ok, false);
  _clearTemplateCache();
  assert.equal((await templateApproved("luena_ops_etapa", "pt_PT", env, (async () => new Response("{}", { status: 500 })) as any)).ok, false);
});

test("erro Meta: guarda code, tipo, mensagem e fbtrace, nunca o token", async () => {
  const tok = "EAAGabcdefghijklmnopqrstuvwxyz0123456789";
  const body = JSON.stringify({ error: { message: `Invalid OAuth access token - Cannot parse access token ${tok}`, type: "OAuthException", code: 190, error_subcode: 463, fbtrace_id: "AbC123" } });
  const r = metaErrorReason(401, body, tok);
  assert.match(r, /^Meta HTTP 401 ao verificar o modelo \(code 190\/463; OAuthException; Invalid OAuth access token/);
  assert.match(r, /fbtrace AbC123/);
  assert.ok(!r.includes(tok));
  assert.ok(!metaErrorReason(400, "Bearer EAAxyzxyzxyzxyzxyzxyzxyzxyz").includes("EAAxyz"));
  assert.equal(metaErrorReason(500, ""), "Meta HTTP 500 ao verificar o modelo");
  _clearTemplateCache();
  const res = await templateApproved("luena_ops_etapa", "pt_PT", { META_WA_TOKEN: tok }, (async () => new Response(body, { status: 401 })) as any);
  assert.equal(res.ok, false);
  if (!res.ok) { assert.match(res.reason, /code 190\/463/); assert.ok(!res.reason.includes(tok)); }
});

test("resposta HTTP: 4xx não saiu; 5xx e sem resposta são incertos (não se repete)", () => {
  assert.equal(classifyHttp(200), "enviado");
  assert.equal(classifyHttp(400), "falhado");
  assert.equal(classifyHttp(502), "incerto");
  assert.equal(classifyHttp(null), "incerto");
});

// ---------------- Formatos ----------------

test("E.164: aceita formatos comuns e recusa lixo", () => {
  assert.equal(toE164("923 000 000"), "+244923000000");
  assert.equal(toE164("00351961767411"), "+351961767411");
  assert.equal(toE164("+351 961 767 411"), "+351961767411");
  assert.equal(toE164("abc"), null);
  assert.equal(toE164(""), null);
});

test("logs: número mascarado não mostra o meio", () => {
  const m = maskPhone("+351961767411");
  assert.equal(m, "+351•••411");
  assert.ok(!m.includes("961767"));
});

test("pedido à ElevenLabs: corpo, botão URL com o token e modo equipa; sem chaves", () => {
  const b: any = buildOutbound({ phoneId: "1506694612521525", agentId: "agent_x", waUser: "351961767411", template: "luena_ops_etapa", lang: "pt_PT", params: ["Ana", "LD-1\nX"], buttonSuffix: "tok123", kind: "etapa" });
  assert.equal(b.template_params[0].type, "body");
  assert.equal(b.template_params[0].parameters[1].text, "LD-1 X"); // sem quebras de linha
  assert.deepEqual(b.template_params[1], { type: "button", sub_type: "url", index: 0, parameters: [{ type: "text", text: "tok123" }] });
  assert.equal(b.conversation_initiation_client_data.dynamic_variables.modo_conversa, "equipa_interna");
  assert.ok(!JSON.stringify(b).includes("xi-api-key"));
});

test("modelos: nome por omissão e por variável", () => {
  assert.deepEqual(templateFor("etapa", {}), { name: "luena_ops_etapa", lang: "pt_PT" });
  assert.equal(templateFor("etapa", { WHATSAPP_OPS_TEMPLATE_ETAPA: "outro" }).name, "outro");
});

test("texto simples a partir do HTML do Telegram", () => {
  assert.equal(plainText("<b>LD-1</b> &amp; &lt;x&gt;"), "LD-1 & <x>");
});

// ---------------- routeStaff com uma base de dados falsa ----------------

type Row = Record<string, any>;
function fakeDb(tables: Record<string, Row[]>) {
  let nextId = 1000;
  const from = (table: string) => {
    if (table === "company_holidays") throw new Error("sem feriados no teste");
    const rows = (tables[table] ??= []);
    let filters: ((r: Row) => boolean)[] = [];
    let op: { kind: "select" | "insert" | "update"; payload?: Row } = { kind: "select" };
    let single = false;
    const run = () => {
      if (op.kind === "insert") {
        const r = { id: nextId++, ...op.payload };
        if (table === "ops_wa_messages" && rows.some((x) => x.dedup_key === r.dedup_key)) return { data: null, error: { message: "duplicate key" } };
        rows.push(r);
        return { data: single ? r : [r], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op.kind === "update") for (const r of hit) Object.assign(r, op.payload);
      return { data: single ? hit[0] ?? null : hit, error: null };
    };
    const b: any = {
      select: () => b, order: () => b, limit: () => b,
      eq: (k: string, v: any) => { filters.push((r) => r[k] === v); return b; },
      in: (k: string, v: any[]) => { filters.push((r) => v.includes(r[k])); return b; },
      lte: (k: string, v: any) => { filters.push((r) => r[k] <= v); return b; },
      insert: (p: Row) => { op = { kind: "insert", payload: p }; return b; },
      update: (p: Row) => { op = { kind: "update", payload: p }; return b; },
      maybeSingle: () => { single = true; return b; }, single: () => { single = true; return b; },
      then: (res: any, rej: any) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  };
  return { from, tables } as any;
}

const ev = (over: Partial<StaffEvent> = {}): StaffEvent => ({
  kind: "etapa", flags: ["notify_production"], key: `etapa:${Math.random()}`, summary: "LD-TESTE etapa 1", params: (n) => [n, "LD-TESTE", "Desenho", "1 de 5", "18/12/2026"], ...over,
});

test("flag desligada: devolve exactamente a mesma lista e não toca na base de dados", async () => {
  const supa = { from: () => { throw new Error("não devia ler a base de dados"); } } as any;
  const chats = [1196366816, 7390413873];
  const out = await routeStaff(supa, chats, ev(), {});
  assert.deepEqual(out, chats);
});

test("flag ligada, preferência WhatsApp mas modelo por confirmar: cai para o Telegram e fica registado", async () => {
  _clearTemplateCache();
  const db = fakeDb({
    app_settings: [{ key: "ops_default_channel", value: "telegram" }],
    telegram_recipients: [{ chat_id: 1, name: "Garcia", whatsapp_number: "+351961767411", preferred_channel: "whatsapp", status: "approved", notify_payments: true }],
  });
  const out = await routeStaff(db, [1], ev(), { WHATSAPP_OPS_ENABLED: "true" });
  assert.deepEqual(out, [1]);
  assert.equal(db.tables.ops_wa_messages[0].status, "bloqueado");
  assert.match(db.tables.ops_wa_messages[0].error, /META_WA_TOKEN/);
});

test("flag ligada, número fora da lista de teste: bloqueia, regista e cai para o Telegram", async () => {
  const db = fakeDb({
    app_settings: [{ key: "ops_default_channel", value: "whatsapp" }],
    telegram_recipients: [{ chat_id: 2, name: "Ana", whatsapp_number: "+244923000000", preferred_channel: "auto", status: "approved" }],
  });
  const out = await routeStaff(db, [2], ev(), { WHATSAPP_OPS_ENABLED: "true", META_WA_TOKEN: "x" });
  assert.deepEqual(out, [2]);
  assert.equal(db.tables.ops_wa_messages[0].status, "bloqueado");
  assert.match(db.tables.ops_wa_messages[0].error, /não autorizado/);
  assert.equal(db.tables.ops_wa_messages[0].number_masked, "+244•••000");
});

test("flag ligada, pessoa só com WhatsApp bloqueada: fica pendente (nada se perde em silêncio)", async () => {
  const db = fakeDb({
    app_settings: [{ key: "ops_default_channel", value: "telegram" }],
    ops_wa_recipients: [{ id: 7, name: "Bento", whatsapp_number: "+244923000001", status: "approved", notify_production: true, department: null }],
  });
  const out = await routeStaff(db, [], ev(), { WHATSAPP_OPS_ENABLED: "true", META_WA_TOKEN: "x" });
  assert.deepEqual(out, []);
  assert.equal(db.tables.ops_wa_messages[0].status, "pendente");
});

test("flag ligada, número de teste e modelo aprovado: envia uma vez pelo WhatsApp e não pelo Telegram", async () => {
  _clearTemplateCache();
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push(String(url));
    if (String(url).includes("graph.facebook.com")) return new Response(JSON.stringify({ data: [{ name: "luena_ops_etapa", status: "APPROVED", language: "pt_PT" }] }), { status: 200 });
    const body = JSON.parse(init.body);
    assert.equal(body.whatsapp_user_id, "351961767411");
    assert.equal(body.template_params[0].parameters[0].text, "Garcia");
    return new Response(JSON.stringify({ conversation_id: "conv_x" }), { status: 200 });
  }) as any;
  try {
    const db = fakeDb({
      app_settings: [{ key: "ops_default_channel", value: "telegram" }],
      telegram_recipients: [
        { chat_id: 1, name: "Garcia Monteiro", whatsapp_number: "+351961767411", preferred_channel: "whatsapp" },
        { chat_id: 3, name: "Elísio", whatsapp_number: null, preferred_channel: "auto" },
      ],
    });
    const env = { WHATSAPP_OPS_ENABLED: "true", META_WA_TOKEN: "x", ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "a", WHATSAPP_PHONE_NUMBER_ID: "p" };
    const e = ev({ key: "etapa:42" });
    const out = await routeStaff(db, [1, 3], e, env);
    assert.deepEqual(out, [3]); // o Elísio continua no Telegram
    const sent = db.tables.ops_wa_messages.filter((m: Row) => m.status === "enviado");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].el_conversation_id, "conv_x");
    assert.equal(db.tables.ops_action_links.length, 1);
    // O mesmo aviso outra vez: não volta a enviar.
    const before = calls.filter((u) => u.includes("elevenlabs")).length;
    const again = await routeStaff(db, [1, 3], e, env);
    assert.deepEqual(again, [3]);
    assert.equal(calls.filter((u) => u.includes("elevenlabs")).length, before);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("resultado incerto (5xx): não repete e cai para o Telegram", async () => {
  _clearTemplateCache();
  const realFetch = globalThis.fetch;
  let el = 0;
  globalThis.fetch = (async (url: any) => {
    if (String(url).includes("graph.facebook.com")) return new Response(JSON.stringify({ data: [{ name: "luena_ops_etapa", status: "APPROVED", language: "pt_PT" }] }), { status: 200 });
    el++;
    return new Response("{}", { status: 502 });
  }) as any;
  try {
    const db = fakeDb({
      app_settings: [{ key: "ops_default_channel", value: "whatsapp" }],
      telegram_recipients: [{ chat_id: 1, name: "Garcia", whatsapp_number: "+351961767411", preferred_channel: "auto" }],
    });
    const env = { WHATSAPP_OPS_ENABLED: "true", META_WA_TOKEN: "x", ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "a", WHATSAPP_PHONE_NUMBER_ID: "p" };
    const out = await routeStaff(db, [1], ev({ key: "etapa:99" }), env);
    assert.deepEqual(out, [1]);
    assert.equal(el, 1); // uma só tentativa
    assert.equal(db.tables.ops_wa_messages[0].status, "incerto");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("cliente de teste: pessoas só-WhatsApp fora da lista de teste não recebem", async () => {
  const db = fakeDb({
    app_settings: [{ key: "ops_default_channel", value: "telegram" }],
    ops_wa_recipients: [{ id: 8, name: "Real", whatsapp_number: "+244923000002", status: "approved", notify_production: true }],
  });
  await routeStaff(db, [], ev({ customerRef: "+351961767411" }), { WHATSAPP_OPS_ENABLED: "true", WHATSAPP_TEST_NUMBERS: "351961767411" });
  assert.equal((db.tables.ops_wa_messages ?? []).length, 0);
});

test("opsAllowed: números autorizados no portal (extra)", () => {
  const env = { WHATSAPP_OPS_ALLOWED_NUMBERS: "351961767411" };
  assert.equal(opsAllowed("+244924734029", env), false);
  assert.equal(opsAllowed("+244924734029", env, ["+244924734029"]), true);
  assert.equal(opsAllowed("+244924734029", env, ["+244 924 734 029"]), true);
  assert.equal(opsAllowed("+244923000000", env, ["+244924734029"]), false);
});

test("targetFromKey: id do alvo a partir da chave", () => {
  assert.equal(targetFromKey("consultor:38|wa:3"), 38);
  assert.equal(targetFromKey("consultor:38|wa:3#bloqueado#123"), 38);
  assert.equal(targetFromKey("relatorio:diario:2026-12-16|wa:3"), null);
  assert.equal(targetFromKey(null), null);
});
