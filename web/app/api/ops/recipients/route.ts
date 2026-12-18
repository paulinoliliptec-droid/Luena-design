import { staffFromRequest } from "@/lib/staff-auth";
import { OPS_FLAGS, opsEnabled, requeueOpsMessages, toE164, type Flag } from "@/lib/ops-channel";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEPTS = new Set(["administracao", "operacoes", "brindes", "impressao_estampagem", "corte_costura"]);

// Canal dos avisos por pessoa (Telegram/WhatsApp), opção global e pessoas só com WhatsApp. Só o admin.
export async function GET(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const { supa } = ctx;
  const [g, wa, msgs] = await Promise.all([
    supa.from("app_settings").select("value").eq("key", "ops_default_channel").maybeSingle(),
    supa.from("ops_wa_recipients").select("*").order("created_at"),
    supa.from("ops_wa_messages").select("id, kind, recipient_name, number_masked, template, status, error, created_at").in("status", ["pendente", "incerto", "bloqueado", "falhado", "em_fila"]).order("id", { ascending: false }).limit(30),
  ]);
  return Response.json({ enabled: opsEnabled(), global: g.data?.value === "whatsapp" ? "whatsapp" : "telegram", people: wa.data ?? [], messages: msgs.data ?? [] });
}

export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const { supa, user } = ctx;
  const actor = user.email ?? user.id;
  const b: any = await req.json().catch(() => ({}));
  const audit = (action: string, target: string, details: Record<string, unknown>) => supa.from("audit_logs").insert({ actor, action, target, details });

  if (b.action === "set_global") {
    const v = b.value === "whatsapp" ? "whatsapp" : "telegram";
    const { error } = await supa.from("app_settings").update({ value: v, updated_by: actor, updated_at: new Date().toISOString() }).eq("key", "ops_default_channel");
    if (error) return Response.json({ error: "Não foi possível guardar." }, { status: 500 });
    await audit("ops.default_channel", "app_settings", { value: v });
    return Response.json({ ok: true });
  }

  // Pessoa com Telegram: número WhatsApp e canal preferido.
  if (b.action === "set_telegram_person") {
    const chatId = Number(b.chat_id);
    if (!Number.isSafeInteger(chatId)) return Response.json({ error: "chat_id inválido" }, { status: 400 });
    const patch: Record<string, unknown> = {};
    if ("whatsapp_number" in b) {
      if (b.whatsapp_number === "" || b.whatsapp_number === null) patch.whatsapp_number = null;
      else { const n = toE164(b.whatsapp_number); if (!n) return Response.json({ error: "Número inválido. Use o formato +244 9XX XXX XXX." }, { status: 400 }); patch.whatsapp_number = n; }
      patch.wa_authorized = false; // número novo → volta a precisar de autorização
    }
    if ("wa_authorized" in b) patch.wa_authorized = !!b.wa_authorized;
    if ("preferred_channel" in b) {
      if (!["auto", "telegram", "whatsapp"].includes(b.preferred_channel)) return Response.json({ error: "Canal inválido" }, { status: 400 });
      patch.preferred_channel = b.preferred_channel;
    }
    const { error } = await supa.from("telegram_recipients").update(patch).eq("chat_id", chatId);
    if (error) return Response.json({ error: "Não foi possível guardar." }, { status: 500 });
    await audit("ops.telegram_person", String(chatId), { ...patch, whatsapp_number: patch.whatsapp_number ? "definido" : patch.whatsapp_number });
    return Response.json({ ok: true });
  }

  // Pessoa só com WhatsApp.
  if (b.action === "add_wa_person" || b.action === "update_wa_person") {
    const row: Record<string, unknown> = {};
    if ("name" in b) { const n = String(b.name ?? "").trim().slice(0, 120); if (!n) return Response.json({ error: "Nome obrigatório" }, { status: 400 }); row.name = n; }
    if ("whatsapp_number" in b) { const n = toE164(b.whatsapp_number); if (!n) return Response.json({ error: "Número inválido. Use o formato +244 9XX XXX XXX." }, { status: 400 }); row.whatsapp_number = n; row.wa_authorized = false; }
    if ("wa_authorized" in b) row.wa_authorized = !!b.wa_authorized;
    if ("department" in b) row.department = b.department && DEPTS.has(b.department) ? b.department : null;
    if ("status" in b) row.status = b.status === "blocked" ? "blocked" : "approved";
    for (const f of OPS_FLAGS) if (f in b) row[f] = !!b[f as Flag];
    row.updated_at = new Date().toISOString();
    const res = b.action === "add_wa_person"
      ? await supa.from("ops_wa_recipients").insert({ ...row, created_by: actor }).select("id").single()
      : await supa.from("ops_wa_recipients").update(row).eq("id", Number(b.id)).select("id").single();
    if (res.error) return Response.json({ error: /unique|duplicate/i.test(res.error.message) ? "Este número já está registado." : "Não foi possível guardar." }, { status: 400 });
    await audit(`ops.${b.action}`, String(res.data.id), { ...row, whatsapp_number: row.whatsapp_number ? "definido" : undefined });
    return Response.json({ ok: true, id: res.data.id });
  }

  // Marca um aviso pendente como tratado (o admin avisou a pessoa por outro meio).
  if (b.action === "resolve_message") {
    const { error } = await supa.from("ops_wa_messages").update({ status: "falhado", error: `resolvido à mão por ${actor}`, updated_at: new Date().toISOString() }).eq("id", Number(b.id)).in("status", ["pendente", "incerto"]);
    if (error) return Response.json({ error: "Não foi possível guardar." }, { status: 500 });
    return Response.json({ ok: true });
  }
  // Reenviar avisos pendentes/bloqueados (ex.: número autorizado depois). Voltam à fila e saem no próximo ciclo.
  if (b.action === "resend_messages") {
    const ids = (Array.isArray(b.ids) ? b.ids : [b.id]).map(Number).filter(Number.isSafeInteger).slice(0, 100);
    const n = await requeueOpsMessages(supa, ids).catch(() => -1);
    if (n < 0) return Response.json({ error: "Não foi possível reenviar." }, { status: 500 });
    await audit("ops.resend", "ops_wa_messages", { ids, requeued: n });
    return Response.json({ ok: true, requeued: n });
  }
  return Response.json({ error: "acção desconhecida" }, { status: 400 });
}
