import { createClient } from "@supabase/supabase-js";
import { refreshRecipientsFromUpdates, sendWelcome } from "@/lib/telegram";
import { telegramWebhookSecret } from "@/lib/payments";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Acções do administrador sobre os destinatários Telegram. Autenticado com a sessão Supabase do admin.
export async function POST(req: Request) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return Response.json({ error: "configuração em falta" }, { status: 503 });
  const supa = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return new Response("Não autorizado", { status: 401 });
  const { data: u } = await supa.auth.getUser(token);
  if (!u.user) return new Response("Não autorizado", { status: 401 });
  const { data: prof } = await supa.from("staff_profiles").select("role, active").eq("user_id", u.user.id).maybeSingle();
  if (!prof || prof.role !== "admin" || !prof.active) return new Response("Proibido", { status: 403 });

  let body: any = {};
  try { body = await req.json(); } catch { /* vazio */ }

  if (body.action === "refresh") {
    const added = await refreshRecipientsFromUpdates(supa);
    return Response.json({ ok: true, added });
  }

  // Liga o webhook do bot (necessário para os botões «Validar/Rejeitar» e para os pedidos /start em tempo real).
  if (body.action === "setup_webhook") {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) return Response.json({ error: "TELEGRAM_BOT_TOKEN em falta" }, { status: 503 });
    const r = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: `${new URL(req.url).origin}/api/telegram/webhook`,
        secret_token: telegramWebhookSecret(token),
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const j = await r.json().catch(() => ({}));
    await supa.from("audit_logs").insert({ actor: u.user.email ?? u.user.id, action: "telegram.setup_webhook", target: "bot", details: { ok: !!j.ok } });
    return Response.json({ ok: !!j.ok, description: j.description ?? null }, { status: j.ok ? 200 : 502 });
  }

  if (body.action === "approve" || body.action === "block") {
    const chatId = Number(body.chat_id);
    if (!Number.isSafeInteger(chatId)) return Response.json({ error: "chat_id inválido" }, { status: 400 });
    const approve = body.action === "approve";
    const { data: row, error } = await supa.from("telegram_recipients").update({
      status: approve ? "approved" : "blocked",
      approved_by: approve ? u.user.id : null,
      approved_at: approve ? new Date().toISOString() : null,
    }).eq("chat_id", chatId).select("chat_id, name").single();
    if (error || !row) return Response.json({ error: "não encontrado" }, { status: 404 });
    await supa.from("audit_logs").insert({
      actor: u.user.email ?? u.user.id, action: approve ? "telegram.approve" : "telegram.block",
      target: String(chatId), details: { name: row.name },
    });
    if (approve) await sendWelcome(chatId, row.name);
    return Response.json({ ok: true });
  }

  return Response.json({ error: "acção desconhecida" }, { status: 400 });
}
