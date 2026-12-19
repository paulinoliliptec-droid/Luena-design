// Testes automáticos de permissões (spec §3, §13 e §16): quem pode usar cada rota do servidor,
// e o isolamento entre secções na Produção. As regras da base de dados (RLS) são testadas
// todos os dias pela função private.rls_selftest() (resultado em Observabilidade).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { mayAssign, staffMayAct, visibleOrdersFor } from "./production.ts";

const ROOT = join(import.meta.dirname, "..");
const API = join(ROOT, "app", "api");

function walk(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (f === "route.ts") out.push(p);
  }
  return out;
}

type Guard = "admin" | "equipa-secao" | "equipa-propria" | "agente" | "cron" | "webhook-elevenlabs" | "webhook-telegram" | "link-de-acesso" | "admin-cron" | "link-de-acao" | "publico-afiliado" | "link-de-afiliado" | "callback-criativo2d";

// Mapa de permissões: cada rota tem de estar aqui. Uma rota nova sem classificação faz o teste falhar.
const MAP: Record<string, Guard> = {
  "afiliados/admin": "admin",
  "afiliados/painel": "link-de-afiliado",
  "afiliados/registo": "publico-afiliado",
  "criativos/2d": "admin",
  "criativos/2d/pronto": "callback-criativo2d",
  "agent/catalogo": "agente",
  "agent/comprovativo": "agente",
  "agent/criativo": "agente",
  "agent/criativo/resposta": "agente",
  "agent/escalar": "agente",
  "agent/memoria/consultar": "agente",
  "agent/orcamento": "agente",
  "catalogo": "admin",
  "elevenlabs/sync": "cron",
  "elevenlabs/webhook": "webhook-elevenlabs",
  "email/poll": "cron",
  "encomendas": "admin",
  "equipa": "admin",
  "equipa/acesso": "link-de-acesso",
  "escaladas": "admin",
  "orcamentos": "admin",
  "materiais": "admin",
  "observabilidade": "admin",
  "ops/acao": "link-de-acao",
  "ops/recipients": "admin",
  "pagamentos": "admin",
  "ponto": "equipa-propria",
  "producao": "equipa-secao",
  "producao/foto": "equipa-secao",
  "relatorios/telegram": "admin-cron",
  "telegram/recipients": "admin",
  "telegram/webhook": "webhook-telegram",
};

// O que cada tipo de protecção tem de ter no código.
const MUST: Record<Guard, RegExp[]> = {
  admin: [/staffFromRequest\(req, \{ admin: true \}\)|prof\.role !== "admin"/],
  "admin-cron": [/staffFromRequest\(req, \{ admin: true \}\)/, /CRON_SECRET/],
  "equipa-secao": [/staffFromRequest\(req\)/, /staffMayAct/],
  "equipa-propria": [/staffFromRequest\(req\)/],
  agente: [/toolAuthorized\(req\)|x-luena-tool-secret/],
  cron: [/CRON_SECRET/],
  "webhook-elevenlabs": [/verifyElevenLabsSignature/],
  "webhook-telegram": [/x-telegram-bot-api-secret-token/],
  "link-de-acesso": [/findActiveLink/],
  // Botão do modelo WhatsApp: o token autoriza, e a acção volta a verificar as permissões da pessoa (mayDo em runAction).
  "link-de-acao": [/findActionLink/, /runAction/],
  // Registo público: só com o programa ligado, limite por endereço e armadilha para robôs.
  "publico-afiliado": [/settings\.enabled/, /recentFails/, /website/],
  // Painel do afiliado: o link mágico (hash, 30 dias) autoriza.
  "link-de-afiliado": [/affiliateFromPanelToken/],
  // Resposta do Cloud Run: código aleatório de cada trabalho, comparado em tempo constante em handleCallback.
  "callback-criativo2d": [/handleCallback\(supa, body, bearer\)/, /authorization/],
};

const routes = walk(API).map((f) => ({ file: f, key: relative(API, f).replace(/\/route\.ts$/, "").replace(/\\/g, "/") }));

test("permissões: todas as rotas do servidor estão no mapa de permissões", () => {
  const unknown = routes.filter((r) => !(r.key in MAP)).map((r) => r.key);
  assert.deepEqual(unknown, [], `Rotas novas sem permissões definidas: ${unknown.join(", ")}`);
  const gone = Object.keys(MAP).filter((k) => !routes.some((r) => r.key === k));
  assert.deepEqual(gone, [], `Rotas no mapa que já não existem: ${gone.join(", ")}`);
});

test("permissões: cada rota tem a protecção que o mapa exige", () => {
  for (const r of routes) {
    const src = readFileSync(r.file, "utf8");
    for (const re of MUST[MAP[r.key]]) assert.match(src, re, `${r.key} (${MAP[r.key]}) não tem ${re}`);
    // Rotas de administração nunca podem aceitar uma sessão normal de funcionário.
    if (MAP[r.key] === "admin" || MAP[r.key] === "admin-cron") assert.doesNotMatch(src, /staffFromRequest\(req\)(?!\s*,)/, `${r.key} aceita qualquer funcionário`);
  }
});

test("permissões: a chave de serviço nunca chega ao navegador", () => {
  const files: string[] = [];
  const scan = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) { if (f !== "node_modules" && f !== ".next") scan(p); } else if (/\.(tsx?|jsx?)$/.test(f)) files.push(p); } };
  scan(join(ROOT, "app")); scan(join(ROOT, "lib"));
  for (const f of files) {
    const src = readFileSync(f, "utf8");
    if (/^["']use client["']/.test(src.trimStart())) {
      assert.doesNotMatch(src, /SERVICE_ROLE|serviceClient|CRON_SECRET|AGENT_TOOL_SECRET|TELEGRAM_BOT_TOKEN/, `${relative(ROOT, f)} (componente do navegador) refere um segredo`);
    }
    for (const m of src.matchAll(/NEXT_PUBLIC_[A-Z0-9_]+/g)) assert.doesNotMatch(m[0], /SECRET|SERVICE|TOKEN|PRIVATE/, `${relative(ROOT, f)}: variável pública com nome de segredo (${m[0]})`);
  }
});

const admin = { role: "admin", department: "administracao" };
const impressao = { role: "employee", department: "impressao_estampagem" };
const costura = { role: "employee", department: "corte_costura" };
const chefeCostura = { role: "section_lead", department: "corte_costura" };
const semSecao = { role: "employee", department: null };

test("secções: cada um só mexe nas etapas da sua secção", () => {
  assert.equal(staffMayAct(impressao, "impressao_estampagem"), true);
  assert.equal(staffMayAct(impressao, "corte_costura"), false);
  assert.equal(staffMayAct(chefeCostura, "impressao_estampagem"), false, "o responsável também não sai da sua secção");
  assert.equal(staffMayAct(semSecao, "brindes"), false, "sem secção não mexe em etapas de secção");
  assert.equal(staffMayAct(admin, "brindes"), true);
  assert.equal(staffMayAct(costura, null), true, "etapas sem secção são de todos");
});

test("secções: a Produção só mostra encomendas com etapas da secção", () => {
  const orders = [
    { code: "A", tasks: [{ department: "impressao_estampagem" }, { department: "corte_costura" }] },
    { code: "B", tasks: [{ department: "corte_costura" }] },
    { code: "C", tasks: [{ department: "brindes" }] },
    { code: "D", tasks: [] as { department: string | null }[] },
  ];
  const codes = (p: { role: string; department: string | null }) => visibleOrdersFor(p, orders).map((o) => o.code);
  assert.deepEqual(codes(impressao), ["A"]);
  assert.deepEqual(codes(costura), ["A", "B"]);
  assert.deepEqual(codes(chefeCostura), ["A", "B"]);
  assert.deepEqual(codes(semSecao), []);
  assert.deepEqual(codes(admin), ["A", "B", "C", "D"]);
});

test("secções: só o responsável atribui, e só a pessoas da sua secção", () => {
  assert.equal(mayAssign(chefeCostura, "corte_costura"), true);
  assert.equal(mayAssign(chefeCostura, "impressao_estampagem"), false);
  assert.equal(mayAssign(costura, "corte_costura"), false, "funcionário não atribui");
  assert.equal(mayAssign({ role: "section_lead", department: null }, null), false);
  assert.equal(mayAssign(admin, "brindes"), true);
});
