// Criativos personalizados: o cliente descreve/envia o logótipo → o Muse gera a proposta → o cliente aprova no WhatsApp →
// o designer recebe tudo para preparar o ficheiro de impressão no Illustrator. Se a geração falhar, o pedido fica
// registado e a equipa é avisada para preparar a proposta manualmente (o cliente só ouve que o pedido foi registado).
import type { SupabaseClient } from "@supabase/supabase-js";
import { isOwnNumber, phoneFromCaller, resolveCustomerPhone, tgCall } from "./payments.ts";
import { buildPrompt, generateMockup, museConfigured, type Ref } from "./muse.ts";
import { newOrderCode, provisionalText, validationKeyboard, type Order } from "./orders.ts";
import { priceLine, unitPrice, type Product } from "./catalog.ts";
import { staffChatsFor } from "./customer-notify.ts";
import { creativeBelongs } from "./creative-owner.ts";
import { plainText, routeStaff, type Flag } from "./ops-channel.ts";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const IMG_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf", "image/svg+xml": "svg" };
export const MAX_ATTEMPTS = 3;

export type Creative = {
  id: number; public_token: string; el_conversation_id: string | null; customer_ref: string | null; customer_name: string | null;
  customer_id: string | null; product_id: number | null; product_name: string | null; brief: string; client_file_paths: string[];
  generated_paths: string[]; status: string; attempts: number; last_error: string | null; feedback: string | null; tg_messages: unknown[];
};

export const proposalUrl = (origin: string, c: Pick<Creative, "public_token">, n: number) => `${origin}/c/${c.public_token}/${n}`;

async function downloadConversationFile(conv: string, fileId: string): Promise<Ref | null> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return null;
  try {
    const r = await fetch(`https://api.elevenlabs.io/v1/convai/conversations/${encodeURIComponent(conv)}/files/${encodeURIComponent(fileId)}`,
      { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) return null;
    const mime = (r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!IMG_EXT[mime]) return null;
    const bytes = await r.arrayBuffer();
    return bytes.byteLength > 0 && bytes.byteLength <= 15 * 1024 * 1024 ? { bytes, mime, name: `${fileId}.${IMG_EXT[mime]}` } : null;
  } catch { return null; }
}

async function loadStored(supa: SupabaseClient, path: string): Promise<Ref | null> {
  const { data } = await supa.storage.from("criativos").download(path);
  if (!data) return null;
  const mime = data.type || (path.endsWith(".png") ? "image/png" : path.endsWith(".webp") ? "image/webp" : "image/jpeg");
  return { bytes: await data.arrayBuffer(), mime, name: path.split("/").pop() ?? "ref" };
}

async function staffChats(supa: SupabaseClient, flag: "notify_orders" | "notify_production", customerRef: string | null): Promise<number[]> {
  const { data } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq(flag, true);
  return staffChatsFor(customerRef, (data ?? []).map((r) => r.chat_id));
}

async function sendPhotoTo(chats: number[], png: ArrayBuffer | null, caption: string, keyboard?: unknown) {
  for (const chat of chats) {
    let ok = null;
    if (png) {
      const fd = new FormData();
      fd.set("chat_id", String(chat)); fd.set("caption", caption.slice(0, 1020)); fd.set("parse_mode", "HTML");
      if (keyboard) fd.set("reply_markup", JSON.stringify(keyboard));
      fd.set("photo", new Blob([png], { type: "image/jpeg" }), "proposta.jpg");
      ok = await tgCall("sendPhoto", fd);
    }
    if (!ok) await tgCall("sendMessage", { chat_id: chat, text: caption.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true, ...(keyboard ? { reply_markup: keyboard } : {}) });
  }
}

/** Aviso de criativo: quem tem o WhatsApp como canal recebe o modelo «alerta»; os outros recebem a foto no Telegram. */
async function alertCreative(supa: SupabaseClient, chats: number[], png: ArrayBuffer | null, caption: string, c: Pick<Creative, "id" | "customer_ref">, flags: Flag[], what: string, keyboard?: unknown) {
  const tg = await routeStaff(supa, chats, {
    kind: "alerta", flags, customerRef: c.customer_ref, key: `criativo:${c.id}:${what}:${Date.now()}`,
    target: { id: c.id }, summary: plainText(caption),
    params: () => [`criativo #${c.id}`, plainText(caption).split("\n").filter(Boolean).slice(0, 3).join(" · ").slice(0, 280)],
  });
  await sendPhotoTo(tg, png, caption, keyboard);
}

/** Gera (ou volta a gerar) a proposta e guarda-a. Não lança erros: devolve ok/erro. */
async function runGeneration(supa: SupabaseClient, c: Creative, extraNotes?: string): Promise<{ ok: true; png: ArrayBuffer; n: number } | { ok: false; error: string }> {
  if (!museConfigured()) return { ok: false, error: "Muse Image não configurado" };
  const refs: Ref[] = [];
  let hasProductRef = false;
  if (c.product_id) {
    const { data: p } = await supa.from("catalog_products").select("reference_paths").eq("id", c.product_id).maybeSingle();
    const first = (p?.reference_paths ?? [])[0];
    if (first) { const r = await loadStored(supa, first); if (r) { refs.push(r); hasProductRef = true; } }
  }
  const clientImgs: Ref[] = [];
  for (const path of c.client_file_paths.filter((p) => /\.(png|jpe?g|webp)$/i.test(p)).slice(0, 4)) {
    const r = await loadStored(supa, path);
    if (r) clientImgs.push(r);
  }
  refs.push(...clientImgs);
  const brief = extraNotes ? `${c.brief}. Alterações pedidas pelo cliente: ${extraNotes}` : c.brief;
  const res = await generateMockup(buildPrompt(c.product_name ?? "peça têxtil", brief, hasProductRef, clientImgs.length), refs);
  await supa.from("creative_requests").update({ attempts: c.attempts + 1, last_error: res.ok ? null : res.error }).eq("id", c.id);
  c.attempts += 1;
  if (!res.ok) return res;
  const n = c.generated_paths.length;
  const ext = res.mime === "image/png" ? "png" : res.mime === "image/webp" ? "webp" : "jpg";
  const path = `pedidos/${c.id}/proposta-${n + 1}.${ext}`;
  const up = await supa.storage.from("criativos").upload(path, res.png, { contentType: res.mime === "application/octet-stream" ? "image/jpeg" : res.mime, upsert: true });
  if (up.error) return { ok: false, error: `armazenamento: ${up.error.message}` };
  c.generated_paths = [...c.generated_paths, path];
  await supa.from("creative_requests").update({ generated_paths: c.generated_paths, status: "gerado" }).eq("id", c.id);
  return { ok: true, png: res.png, n };
}

export type CreativeInput = { conversationId: string | null; fileIds: string[]; callerId: string | null; customerName: string | null; product: string | null; brief: string };

export async function createCreative(supa: SupabaseClient, input: CreativeInput, origin: string):
  Promise<{ id: number; generated: boolean; imageUrl: string | null }> {
  // Produto do catálogo (para usar as imagens de referência).
  let productId: number | null = null, productName = input.product;
  if (input.product) {
    const { data: prods } = await supa.from("catalog_products").select("id, name").eq("active", true).ilike("name", `%${input.product.replace(/[%_]/g, "").slice(0, 40)}%`).limit(1);
    if (prods?.[0]) { productId = prods[0].id; productName = prods[0].name; }
  }
  const phone = await resolveCustomerPhone(input.callerId, input.conversationId);
  let customerId: string | null = null;
  if (phone) { const { data: cu } = await supa.from("crm_customers").select("id").eq("phone", phone).maybeSingle(); customerId = cu?.id ?? null; }

  const { data: row, error } = await supa.from("creative_requests").insert({
    el_conversation_id: input.conversationId, customer_ref: phone ?? (isOwnNumber(input.callerId) ? null : input.callerId), customer_name: input.customerName,
    customer_id: customerId, product_id: productId, product_name: productName, brief: input.brief,
  }).select("*").single();
  if (error || !row) throw new Error(`creative_requests: ${error?.message ?? "sem linha"}`);
  const c = row as Creative;

  // Ficheiros do cliente (logótipo, referências) → Storage.
  const paths: string[] = [];
  if (input.conversationId) {
    for (const f of [...new Set(input.fileIds)].slice(-4)) {
      const ref = await downloadConversationFile(input.conversationId, f);
      if (!ref) continue;
      const path = `pedidos/${c.id}/cliente-${paths.length + 1}.${IMG_EXT[ref.mime]}`;
      const up = await supa.storage.from("criativos").upload(path, ref.bytes, { contentType: ref.mime, upsert: true });
      if (!up.error) paths.push(path);
    }
  }
  if (paths.length) { c.client_file_paths = paths; await supa.from("creative_requests").update({ client_file_paths: paths }).eq("id", c.id); }

  const gen = await runGeneration(supa, c);
  const header = [
    `🎨 <b>Pedido de criativo #${c.id}</b>`,
    `Cliente: ${esc(c.customer_name ?? "—")}${c.customer_ref ? ` (${esc(c.customer_ref)})` : ""}`,
    `Produto: ${esc(productName ?? "—")}`,
    `Pedido: ${esc(input.brief.slice(0, 500))}`,
    `Ficheiros do cliente: ${paths.length}`,
  ].join("\n");
  const chats = await staffChats(supa, "notify_orders", c.customer_ref);
  if (gen.ok) {
    await alertCreative(supa, chats, gen.png, `${header}\n\n✅ Proposta automática enviada ao cliente para aprovação.`, c, ["notify_orders"], "pedido");
    return { id: c.id, generated: true, imageUrl: proposalUrl(origin, c, gen.n) };
  }
  // Plano B: pedido registado, a equipa prepara a proposta.
  const firstClient = paths.find((p) => /\.(png|jpe?g|webp)$/i.test(p));
  const clientImg = firstClient ? await loadStored(supa, firstClient) : null;
  await alertCreative(supa, chats, clientImg?.bytes ?? null, `${header}\n\n⚠️ <b>A proposta automática não foi gerada</b> (${esc(gen.error.slice(0, 120))}).\n👉 Prepare a proposta e envie-a ao cliente. Veja os ficheiros no portal, separador Criativos.`, c, ["notify_orders"], "pedido");
  await supa.from("creative_requests").update({ status: "registado" }).eq("id", c.id);
  return { id: c.id, generated: false, imageUrl: null };
}

/** Resposta do cliente à proposta: aprova ou pede alterações (até MAX_ATTEMPTS gerações automáticas). */
/** Proposta aprovada → encomenda provisória para a administração validar (nunca vai directa para produção). */
export async function createProvisionalOrder(supa: SupabaseClient, c: Creative, quantity: number | null, notes: string | null, png: ArrayBuffer | null): Promise<Order | null> {
  const { data: existing } = await supa.from("orders").select("*").eq("creative_id", c.id).maybeSingle();
  if (existing) return existing as Order;
  let product: Product | null = null;
  if (c.product_id) { const { data } = await supa.from("catalog_products").select("*").eq("id", c.product_id).maybeSingle(); product = (data as Product) ?? null; }
  const unit = product && quantity ? unitPrice(product, quantity) : null;
  const summary = [c.product_name, quantity ? `${quantity} un.` : null, c.brief, notes ? `Notas: ${notes}` : null].filter(Boolean).join(" · ").slice(0, 1500);
  let order: Order | null = null;
  for (let attempt = 0; attempt < 5 && !order; attempt++) {
    const { data, error } = await supa.from("orders").insert({
      code: newOrderCode(), status: "provisoria", creative_id: c.id, product_id: c.product_id, customer_id: c.customer_id, customer_ref: c.customer_ref,
      customer_name: c.customer_name, summary, quantity, estimate_kz: unit != null && quantity ? unit * quantity : null,
    }).select("*").single();
    if (data) order = data as Order;
    else if (error && /orders_creative_once/.test(error.message)) {
      const { data: again } = await supa.from("orders").select("*").eq("creative_id", c.id).maybeSingle();
      return (again as Order) ?? null;
    } else if (error && !/duplicate|unique/i.test(error.message)) { console.error("encomenda provisória:", error.message); return null; }
  }
  if (!order) return null;
  await supa.from("order_events").insert({ order_id: order.id, status: "provisoria", actor: "Agente (proposta aprovada)" });
  await supa.from("audit_logs").insert({ actor: "agente", action: "order.provisional", target: order.code, details: { creative: c.id, quantity, estimate: order.estimate_kz ?? null } });
  if (order.customer_id) await supa.from("crm_activities").insert({ customer_id: order.customer_id, kind: "sistema", body: `Encomenda provisória ${order.code} criada (proposta visual aprovada).` });
  const text = provisionalText(order, { product: c.product_name, unitPrice: unit, priceText: product ? priceLine(product) : null, notes, creativeId: c.id });
  const { data: admins } = await supa.from("telegram_recipients").select("chat_id").eq("status", "approved").eq("notify_payments", true);
  const tgAdmins = await routeStaff(supa, staffChatsFor(order.customer_ref, (admins ?? []).map((a) => a.chat_id)), {
    kind: "provisoria", flags: ["notify_payments"], customerRef: order.customer_ref, key: `provisoria:${order.id}`,
    target: { id: order.id, code: order.code }, summary: plainText(text),
    params: () => [order!.code, order!.customer_name ?? "Cliente", [c.product_name, quantity ? `${quantity} un.` : null].filter(Boolean).join(", ") || "por confirmar", order!.estimate_kz != null ? `${String(Math.round(Number(order!.estimate_kz))).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz` : "por orçamentar"],
  });
  await sendPhotoTo(tgAdmins, png, text, validationKeyboard(order));
  return order;
}

export async function answerCreative(supa: SupabaseClient, id: number, conversationId: string | null, approved: boolean, notes: string | null, origin: string, quantity: number | null = null, caller: string | null = null):
  Promise<{ ok: boolean; message: string; imageUrl?: string; orderCode?: string }> {
  const { data } = await supa.from("creative_requests").select("*").eq("id", id).maybeSingle();
  const c = data as Creative | null;
  if (!c || !creativeBelongs(c, conversationId, caller)) return { ok: false, message: "Pedido de criativo não encontrado nesta conversa." };

  if (approved) {
    await supa.from("creative_requests").update({ status: "aprovado", approved_at: new Date().toISOString(), feedback: notes ?? c.feedback }).eq("id", c.id);
    const last = c.generated_paths[c.generated_paths.length - 1];
    const png = last ? (await loadStored(supa, last))?.bytes ?? null : null;
    const caption = [
      `✅ <b>Criativo #${c.id} aprovado pelo cliente</b>`,
      `Cliente: ${esc(c.customer_name ?? "—")} · Produto: ${esc(c.product_name ?? "—")}`,
      `Pedido: ${esc(c.brief.slice(0, 400))}`,
      notes ? `Notas: ${esc(notes.slice(0, 200))}` : null,
      `\n👉 Preparar o ficheiro de impressão/estampagem no Illustrator a partir desta proposta e do logótipo original (portal → Criativos #${c.id}).`,
    ].filter(Boolean).join("\n");
    await alertCreative(supa, [...new Set([...(await staffChats(supa, "notify_production", c.customer_ref)), ...(await staffChats(supa, "notify_orders", c.customer_ref))])], png, caption, c, ["notify_production", "notify_orders"], "aprovado");
    const order = await createProvisionalOrder(supa, c, quantity, notes, png);
    return order
      ? { ok: true, orderCode: order.code, message: `Proposta aprovada. Ficou registada a encomenda provisória ${order.code}. Diz ao cliente o código e explica que a equipa vai confirmar o preço final, as quantidades e o prazo; depois de validada, ele recebe os dados de pagamento e só com o pagamento confirmado a encomenda entra em produção. NÃO peças o pagamento agora.` }
      : { ok: true, message: "Proposta aprovada e enviada à equipa. Diz ao cliente que a equipa confirma o preço final e o prazo e depois envia os dados de pagamento." };
  }

  const feedback = [c.feedback, notes].filter(Boolean).join(" | ").slice(0, 1500);
  await supa.from("creative_requests").update({ status: "alteracoes", feedback }).eq("id", c.id);
  if (c.attempts < MAX_ATTEMPTS && museConfigured()) {
    const gen = await runGeneration(supa, c, notes ?? undefined);
    if (gen.ok) {
      await alertCreative(supa, await staffChats(supa, "notify_orders", c.customer_ref), gen.png, `🎨 <b>Criativo #${c.id}: nova versão</b> (alterações: ${esc((notes ?? "—").slice(0, 200))})`, c, ["notify_orders"], "versao");
      return { ok: true, message: "Nova proposta gerada. Envia-a ao cliente e pergunta se aprova.", imageUrl: proposalUrl(origin, c, gen.n) };
    }
  }
  await alertCreative(supa, await staffChats(supa, "notify_orders", c.customer_ref), null,
    `✏️ <b>Criativo #${c.id}: o cliente pediu alterações</b>\nCliente: ${esc(c.customer_name ?? "—")}${c.customer_ref ? ` (${esc(c.customer_ref)})` : ""}\nAlterações: ${esc((notes ?? "—").slice(0, 500))}\n👉 A equipa prepara a nova proposta (portal → Criativos).`, c, ["notify_orders"], "alteracoes");
  return { ok: true, message: "Alterações registadas. Diz ao cliente que a equipa vai preparar a nova proposta e enviá-la em breve." };
}
