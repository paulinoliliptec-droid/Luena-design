// Relato da chamada: nota de voz → texto (ElevenLabs speech-to-text) → campos do orçamento
// (Meta Model API, chat completions com json_schema; alternativa Vercel AI Gateway). Se a IA falhar,
// uma leitura simples apanha preço e quantidade e o bot pergunta o resto: nada fica oficial sem Confirmar.
import type { Quote, QuoteItem, Resultado } from "./quotes.ts";

/** Campos do relato: colunas do orçamento + o nome do cliente dito (para procurar no CRM). */
export type Parsed = Partial<Quote> & { customer_hint?: string };
import { logError, logUsage } from "./observe.ts";

const UNITS: Record<string, number> = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, "três": 3, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9, dez: 10,
  onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezasseis: 16, dezesseis: 16, dezassete: 17, dezessete: 17,
  dezoito: 18, dezanove: 19, dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70,
  oitenta: 80, noventa: 90, cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300,
  quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600,
  setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900,
};

/** Número por extenso em português («trezentos e sessenta mil» → 360000). null se não for um número. */
function wordsToNumber(s: string): number | null {
  const words = s.toLowerCase().replace(/[.,]/g, " ").split(/\s+/).filter((w) => w && w !== "e" && w !== "de" && w !== "kz" && w !== "kwanzas");
  if (!words.length) return null;
  let total = 0, cur = 0, any = false;
  for (const w of words) {
    if (w in UNITS) { cur += UNITS[w]; any = true; }
    else if (w === "mil") { total += (cur || 1) * 1000; cur = 0; any = true; }
    else if (w === "milhão" || w === "milhao" || w === "milhões" || w === "milhoes") { total += (cur || 1) * 1_000_000; cur = 0; any = true; }
    else return null;
  }
  return any ? total + cur : null;
}

/** Valor em Kz dito ou escrito de várias formas: 360000, «360.000 Kz», «360 mil», «1,2 milhões», «doze mil e quinhentos». */
export function parseKzSpoken(v: string | number | null | undefined): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  if (typeof v !== "string") return null;
  const s = v.toLowerCase().replace(/kwanzas?|kz|aoa/g, "").trim();
  if (!s) return null;
  const m = /^(\d{1,3}(?:[.\s]\d{3})+|\d+)(?:,(\d+))?\s*(mil|milhão|milhao|milhões|milhoes|m)?$/.exec(s);
  if (m) {
    const int = Number(m[1].replace(/[.\s]/g, ""));
    const num = m[2] ? Number(`${int}.${m[2]}`) : int;
    const mult = !m[3] ? 1 : m[3] === "mil" ? 1000 : 1_000_000;
    const n = Math.round(num * mult);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  const w = wordsToNumber(s);
  return w != null && w >= 0 ? w : null;
}

const clean = (v: unknown, max = 300) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Normaliza o JSON da IA (ou de qualquer leitura) para colunas de `quotes`. Campos desconhecidos são descartados. */
export function normalizeParsed(raw: unknown): Parsed {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Parsed = {};
  const hint = clean(r.cliente, 120);
  if (hint) out.customer_hint = hint;
  if (typeof r.pedir_proforma === "boolean") out.wants_proforma = r.pedir_proforma;
  const items = normalizeItems(r.itens);
  if (items.length) out.items = items;
  const desc = parseKzSpoken(r.desconto as any);
  if (desc != null && desc > 0) out.discount_kz = desc;
  const res = typeof r.resultado === "string" ? r.resultado.trim().toLowerCase() : "";
  if (res === "ganho" || res === "perdido" || res === "pendente") out.resultado = res as Resultado;
  for (const k of ["product", "category", "technique", "fabric", "deadline_text", "next_step", "note", "lost_reason"] as const) {
    const v = clean(r[k], k === "note" ? 800 : 300);
    if (v) (out as any)[k] = v;
  }
  const qty = parseKzSpoken(r.quantity as any);
  if (qty != null && qty > 0 && qty < 1_000_000) out.quantity = qty;
  const total = parseKzSpoken(r.total_kz as any);
  if (total != null && total > 0) out.total_kz = total;
  const unit = parseKzSpoken(r.unit_kz as any);
  if (unit != null && unit > 0) out.unit_kz = unit;
  if (out.items?.length) {
    // Várias linhas: o total é a soma menos o desconto; produto e quantidade resumem as linhas.
    const sub = out.items.reduce((s, i) => s + i.quantidade * i.preco_unitario_kz, 0);
    out.total_kz = Math.max(0, sub - Number(out.discount_kz ?? 0));
    if (!out.product) out.product = out.items.map((i) => i.descricao).join(" + ").slice(0, 300);
    out.quantity = out.items.reduce((s, i) => s + i.quantidade, 0);
    if (out.items.length === 1) out.unit_kz = out.items[0].preco_unitario_kz; else delete out.unit_kz;
    return out;
  }
  if (out.total_kz == null && out.unit_kz != null && out.quantity) out.total_kz = Math.max(0, out.unit_kz * out.quantity - Number(out.discount_kz ?? 0));
  if (out.unit_kz == null && out.total_kz != null && out.quantity) out.unit_kz = Math.round(out.total_kz / out.quantity);
  if (typeof r.urgent === "boolean") out.urgent = r.urgent;
  if (typeof r.due_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(r.due_date)) out.due_date = r.due_date;
  return out;
}

/** Linhas vindas da IA: só ficam as que têm descrição, quantidade e preço por unidade. */
export function normalizeItems(raw: unknown): QuoteItem[] {
  if (!Array.isArray(raw)) return [];
  const out: QuoteItem[] = [];
  for (const it of raw.slice(0, 20)) {
    const o = (it && typeof it === "object" ? it : {}) as Record<string, unknown>;
    const descricao = clean(o.descricao, 200);
    const quantidade = parseKzSpoken(o.quantidade as any);
    const preco = parseKzSpoken(o.preco_unitario_kz as any);
    if (descricao && quantidade && quantidade > 0 && quantidade < 1_000_000 && preco != null && preco > 0) out.push({ descricao, quantidade, preco_unitario_kz: preco });
  }
  return out;
}

/** Leitura simples sem IA: «30 camisolas … 360 mil … ganho». Só o que é claro. */
export function heuristicParse(text: string): Parsed {
  const t = text.toLowerCase();
  const out: Record<string, unknown> = {};
  // «Falei com a Maria Santos», «combinei com o Sr. João Pedro»: nome com maiúsculas a seguir.
  const who = /(?:[Ff]alei|[Ff]al[áa]mos|[Cc]ombinei|[Cc]ombin[áa]mos|[Ll]iguei|[Ee]stive)\s+(?:com|para)\s+(?:[ao]\s+|(?:a\s+)?(?:sr\.?|sra\.?|dona|senhora|senhor)\s+)?((?:[A-ZÀ-Ú][a-zà-ú]+)(?:\s+(?:d[aeo]s?\s+)?[A-ZÀ-Ú][a-zà-ú]+){0,3})/.exec(text);
  if (who) out.cliente = who[1];
  if (/pr[óo][\s-]?forma/.test(t)) out.pedir_proforma = true;
  // «50 regatas a 7 500 kwanzas cada»: quantidade, produto e preço por unidade.
  const each = /(\d{1,6})\s+([a-zà-ú][a-zà-ú\s-]{2,40}?)\s+(?:a|por)\s+(\d{1,3}(?:[.\s]\d{3})+|\d+(?:,\d+)?)\s*(mil)?\s*(?:kz|kwanzas?)?\s*(?:cada|por\s+unidade|a\s+unidade|\/\s*un)/.exec(t);
  if (each) {
    out.quantity = each[1];
    out.product = each[2].trim();
    out.unit_kz = `${each[3]}${each[4] ? " mil" : ""}`;
    const n = normalizeParsed(out);
    if (out.pedir_proforma && !n.resultado) n.resultado = "pendente";
    return n;
  }
  if (/\b(perdid[oa]|não quer|nao quer|desistiu|recusou)\b/.test(t)) out.resultado = "perdido";
  else if (/\b(ganh[oa]|fechad[oa]|aceitou|vai pagar|paga amanhã|confirmou)\b/.test(t)) out.resultado = "ganho";
  else if (/\b(pendente|vai pensar|ainda vai|aguarda)\b/.test(t)) out.resultado = "pendente";
  const money = /(\d{1,3}(?:[.\s]\d{3})+|\d+(?:,\d+)?)\s*(mil|milhões|milhoes|milhão|milhao|kz|kwanzas)/.exec(t);
  if (money) out.total_kz = `${money[1]} ${money[2]}`;
  const qty = /(\d{1,6})\s+(?!mil\b|milh|kz\b|kwanza)([a-zà-ú]{3,})/.exec(t);
  if (qty) out.quantity = qty[1];
  const n = normalizeParsed(out);
  if (out.pedir_proforma && !n.resultado) n.resultado = "pendente";
  return n;
}

/** Descarrega a nota de voz do Telegram e transcreve-a (ElevenLabs speech-to-text, modelo scribe_v2). */
export async function transcribeTelegramVoice(fileId: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const bot = process.env.TELEGRAM_BOT_TOKEN, key = process.env.ELEVENLABS_API_KEY;
  if (!bot || !key) return { ok: false, error: "transcrição não configurada" };
  try {
    const f = await fetch(`https://api.telegram.org/bot${bot}/getFile?file_id=${encodeURIComponent(fileId)}`, { signal: AbortSignal.timeout(15_000) }).then((r) => r.json());
    const path = f?.result?.file_path;
    if (!path) return { ok: false, error: "ficheiro do Telegram indisponível" };
    const audio = await fetch(`https://api.telegram.org/file/bot${bot}/${path}`, { signal: AbortSignal.timeout(30_000) });
    if (!audio.ok) return { ok: false, error: `Telegram HTTP ${audio.status}` };
    const form = new FormData();
    form.append("file", new Blob([await audio.arrayBuffer()], { type: "audio/ogg" }), "nota.ogg");
    form.append("model_id", process.env.STT_MODEL_ID || "scribe_v2");
    form.append("language_code", "por");
    const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": key }, body: form, signal: AbortSignal.timeout(60_000) });
    const j: any = await r.json().catch(() => ({}));
    logUsage("stt_relato", { ok: r.ok, ref: r.ok ? "scribe" : `HTTP ${r.status}` });
    if (!r.ok) return { ok: false, error: `transcrição HTTP ${r.status}: ${String(j?.detail?.message ?? j?.detail ?? "").slice(0, 120)}` };
    const text = String(j?.text ?? "").trim();
    return text ? { ok: true, text } : { ok: false, error: "transcrição vazia" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 160) : "erro na transcrição" };
  }
}

const SCHEMA = {
  type: "object",
  properties: {
    resultado: { type: ["string", "null"], enum: ["ganho", "perdido", "pendente", null] },
    product: { type: ["string", "null"] }, category: { type: ["string", "null"] },
    technique: { type: ["string", "null"] }, fabric: { type: ["string", "null"] },
    quantity: { type: ["integer", "null"] }, unit_kz: { type: ["number", "null"] }, total_kz: { type: ["number", "null"] },
    deadline_text: { type: ["string", "null"] }, due_date: { type: ["string", "null"] }, urgent: { type: ["boolean", "null"] },
    next_step: { type: ["string", "null"] }, note: { type: ["string", "null"] }, lost_reason: { type: ["string", "null"] },
    cliente: { type: ["string", "null"] },
    itens: { type: ["array", "null"], items: { type: "object", properties: {
      descricao: { type: "string" }, quantidade: { type: "integer" }, preco_unitario_kz: { type: "number" } },
      required: ["descricao", "quantidade", "preco_unitario_kz"], additionalProperties: false } },
    desconto: { type: ["number", "null"] }, pedir_proforma: { type: ["boolean", "null"] },
  },
  required: ["resultado", "product", "quantity", "total_kz"],
  additionalProperties: false,
};

function llm(): { url: string; key: string; model: string; name: string } | null {
  if (process.env.META_MODEL_API_KEY) return { url: "https://api.meta.ai/v1/chat/completions", key: process.env.META_MODEL_API_KEY, model: process.env.QUOTE_PARSER_MODEL || "muse-spark-1.3", name: "meta" };
  if (process.env.AI_GATEWAY_API_KEY) return { url: "https://ai-gateway.vercel.sh/v1/chat/completions", key: process.env.AI_GATEWAY_API_KEY, model: process.env.QUOTE_PARSER_MODEL || "google/gemini-2.5-flash", name: "ai-gateway" };
  return null;
}

/** Texto do consultor → campos. IA primeiro; se falhar, leitura simples. Nunca inventa preço. */
export async function structureReport(text: string, ctx: { question: string; customer: string | null; today: string }): Promise<Parsed> {
  const p = llm();
  if (p) {
    try {
      const r = await fetch(p.url, {
        method: "POST", signal: AbortSignal.timeout(45_000),
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({
          model: p.model,
          messages: [
            { role: "system", content: [
              "Arrumas o relato de um consultor da Luena Design (gráfica/têxtil em Luanda, Angola) depois de ligar a um cliente.",
              "Devolve só os campos pedidos. Valores em Kwanzas (Kz) como número inteiro: «360 mil» = 360000, «1,2 milhões» = 1200000.",
              "total_kz = preço TOTAL combinado; unit_kz = preço por unidade, se for dito. NUNCA inventes valores: se não foi dito, null.",
              "resultado: ganho (cliente aceitou/vai pagar), perdido (desistiu/recusou), pendente (vai pensar/aguarda). Se não for claro, null.",
              "technique: sublimação, estampagem, bordado, serigrafia, DTF, etc. fabric: tecido (ex. malha fria, dry-fit). category: tipo de peça.",
              "deadline_text = prazo como foi dito; due_date = data ISO se der para saber (hoje é " + ctx.today + "). urgent = true se houver urgência.",
              "lost_reason só se perdido. note = outros pormenores úteis, curto. Português de Angola/Portugal.",
              "cliente = nome do cliente tal como foi dito (ex. «Maria Santos»), senão null.",
              "itens = uma linha por peça com preço por unidade dito (descricao, quantidade, preco_unitario_kz); se só houver um preço total, itens = null.",
              "desconto = valor do desconto em Kz se foi dito; pedir_proforma = true se o cliente pediu pró-forma/proforma.",
              "Se o cliente pediu pró-forma e o resultado não foi dito, resultado = pendente.",
            ].join("\n") },
            { role: "user", content: `Pedido original do cliente: ${ctx.question.slice(0, 600)}\nCliente: ${ctx.customer ?? "—"}\n\nRelato do consultor:\n${text.slice(0, 4000)}` },
          ],
          response_format: { type: "json_schema", json_schema: { name: "relato_orcamento", schema: SCHEMA } },
        }),
      });
      const j: any = await r.json().catch(() => ({}));
      logUsage("llm_relato", { ok: r.ok, ref: r.ok ? p.name : `HTTP ${r.status}` });
      const content = j?.choices?.[0]?.message?.content;
      if (r.ok && typeof content === "string") {
        const parsed = normalizeParsed(JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, "")));
        // A leitura simples completa o que a IA deixou em branco (nome, pró-forma), nunca preços.
        const h = heuristicParse(text);
        if (!parsed.customer_hint && h.customer_hint) parsed.customer_hint = h.customer_hint;
        if (parsed.wants_proforma == null && h.wants_proforma) parsed.wants_proforma = true;
        // Rede de segurança: um preço que não aparece no texto como número não fica.
        if (parsed.total_kz != null && !/\d|mil|milh|cento|cem|duzent|trezent|quatrocent|quinhent|seiscent|setecent|oitocent|novecent/i.test(text)) delete parsed.total_kz;
        return parsed;
      }
      logError("relato: IA sem resposta válida", `${p.name} HTTP ${r.status} ${JSON.stringify(j?.error ?? "").slice(0, 200)}`);
    } catch (e) {
      logError("relato: falha na IA", e instanceof Error ? e.message : String(e));
    }
  }
  return heuristicParse(text);
}
