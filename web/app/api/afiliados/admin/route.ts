// Administração do programa de afiliados (só admin): activar/suspender, link do painel, reclamações,
// pagar/anular comissões, definições e exportação CSV.
import { staffFromRequest } from "@/lib/staff-auth";
import { issuePanelLink, kz, loadSettings, normalizePhone, notifyAffiliate, parseSettings, releaseHeld } from "@/lib/affiliates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const csvCell = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;

export async function GET(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  await releaseHeld(ctx.supa);
  const { data } = await ctx.supa.from("affiliate_commissions").select("id, status, amount_kz, base_kz, rate_pct, paid_kz, pay_by, paid_at, paid_by, payment_ref, created_at, affiliates(code, name, iban, mcx_express)").order("id", { ascending: false }).limit(5000);
  const head = ["id", "afiliado", "codigo", "iban", "multicaixa_express", "estado", "comissao_kz", "base_kz", "taxa_pct", "pago_cliente_kz", "pagar_ate", "paga_em", "paga_por", "referencia", "criada_em"];
  const rows = (data ?? []).map((c) => {
    const a = c.affiliates as unknown as { code: string; name: string; iban: string | null; mcx_express: string | null } | null;
    return [c.id, a?.name, a?.code, a?.iban, a?.mcx_express, c.status, c.amount_kz, c.base_kz, c.rate_pct, c.paid_kz, c.pay_by, c.paid_at, c.paid_by, c.payment_ref, c.created_at].map(csvCell).join(";");
  });
  return new Response("\uFEFF" + [head.join(";"), ...rows].join("\n"), { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="comissoes-afiliados.csv"` } });
}

export async function POST(req: Request) {
  const ctx = await staffFromRequest(req, { admin: true });
  if (ctx instanceof Response) return ctx;
  const supa = ctx.supa;
  const actor = `${ctx.profile.full_name ?? ctx.user.email ?? "admin"} (portal)`;
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const id = Number(b.id);
  const origin = new URL(req.url).origin;
  const now = new Date().toISOString();
  const log = (action: string, target: unknown, details: Record<string, unknown> = {}) => supa.from("audit_logs").insert({ actor, action, target: String(target), details });

  switch (b.action) {
    case "definicoes": {
      const cur = await loadSettings(supa);
      const next = parseSettings({ ...cur, ...(typeof b.settings === "object" && b.settings ? b.settings : {}) });
      await supa.from("app_settings").upsert({ key: "afiliados", value: next, updated_by: actor, updated_at: now });
      await log("affiliate.settings", "afiliados", next);
      return Response.json({ ok: true, settings: next });
    }
    case "activar":
    case "link": {
      const { data: a } = await supa.from("affiliates").select("id, code, name, phone, status").eq("id", id).maybeSingle();
      if (!a) return Response.json({ error: "Afiliado não encontrado." }, { status: 404 });
      if (b.action === "activar") {
        await supa.from("affiliates").update({ status: "activo", activated_at: now, activated_by: actor, phone_code_hash: null, updated_at: now }).eq("id", id);
        await log("affiliate.activate", id);
      } else if (a.status !== "activo") return Response.json({ error: "Active primeiro a conta." }, { status: 409 });
      const panel = await issuePanelLink(supa, id, origin);
      const sent = await notifyAffiliate(supa, a, "boas_vindas", [a.name.split(" ")[0], a.code, `${origin}/r/${a.code}`]);
      return Response.json({ ok: true, panel, link: `${origin}/r/${a.code}`, whatsapp: sent });
    }
    case "suspender": {
      await supa.from("affiliates").update({ status: "suspenso", updated_at: now }).eq("id", id);
      await log("affiliate.suspend", id);
      return Response.json({ ok: true });
    }
    case "taxa": {
      const rate = b.rate_pct === null || b.rate_pct === "" ? null : Number(b.rate_pct);
      if (rate !== null && !(rate >= 0 && rate <= 100)) return Response.json({ error: "Taxa entre 0 e 100." }, { status: 400 });
      await supa.from("affiliates").update({ rate_pct: rate, updated_at: now }).eq("id", id);
      await log("affiliate.rate", id, { rate_pct: rate });
      return Response.json({ ok: true });
    }
    case "aprovar_reclamacao":
    case "rejeitar_reclamacao": {
      const { data: c } = await supa.from("affiliate_customers").select("id, affiliate_id, claim_phone, status, affiliates(phone)").eq("id", id).maybeSingle();
      if (!c || c.status !== "por_aprovar") return Response.json({ error: "Pedido já decidido ou inexistente." }, { status: 409 });
      if (b.action === "rejeitar_reclamacao") {
        await supa.from("affiliate_customers").update({ status: "rejeitado", decided_by: actor, decided_at: now }).eq("id", id);
        await log("affiliate.claim.reject", id);
        return Response.json({ ok: true });
      }
      const phone = normalizePhone(c.claim_phone);
      const affPhone = (c.affiliates as unknown as { phone: string } | null)?.phone;
      if (phone && phone === normalizePhone(affPhone)) return Response.json({ error: "É o número do próprio afiliado." }, { status: 409 });
      const { data: cust } = await supa.from("crm_customers").select("id").in("phone", [phone, `+${phone}`, phone?.slice(3)].filter(Boolean) as string[]).limit(1).maybeSingle();
      if (!cust) return Response.json({ error: "Não há nenhum cliente com esse número no CRM." }, { status: 404 });
      const { error } = await supa.from("affiliate_customers").update({ customer_id: cust.id, status: "ligado", decided_by: actor, decided_at: now }).eq("id", id);
      if (error) return Response.json({ error: error.code === "23505" ? "Esse cliente já está ligado a outro afiliado." : error.message }, { status: 409 });
      await supa.from("crm_activities").insert({ customer_id: cust.id, kind: "sistema", body: `Cliente ligado a um afiliado por aprovação manual (${actor}).` });
      await log("affiliate.claim.approve", id, { customer_id: cust.id });
      return Response.json({ ok: true });
    }
    case "pagar": {
      const ref = String(b.ref ?? "").trim().slice(0, 120);
      if (!ref) return Response.json({ error: "Indique a referência da transferência." }, { status: 400 });
      const { data: c } = await supa.from("affiliate_commissions").update({ status: "paga", paid_at: now, paid_by: actor, payment_ref: ref }).eq("id", id).eq("status", "disponivel").select("id, amount_kz, affiliate_id").maybeSingle();
      if (!c) return Response.json({ error: "Só se pagam comissões «a pagar»." }, { status: 409 });
      const { data: a } = await supa.from("affiliates").select("id, phone").eq("id", c.affiliate_id).maybeSingle();
      if (a) await notifyAffiliate(supa, a, "paga", [kz(Number(c.amount_kz))]);
      // Pedido de pagamento resolvido quando já não há nada «a pagar».
      const { count: left } = await supa.from("affiliate_commissions").select("id", { count: "exact", head: true }).eq("affiliate_id", c.affiliate_id).eq("status", "disponivel");
      if (!left) await supa.from("affiliates").update({ payout_requested_at: null, updated_at: now }).eq("id", c.affiliate_id);
      await log("affiliate.commission.pay", id, { ref });
      return Response.json({ ok: true });
    }
    case "anular": {
      const reason = String(b.reason ?? "").trim().slice(0, 300);
      if (!reason) return Response.json({ error: "Indique o motivo (ex.: encomenda cancelada)." }, { status: 400 });
      const { data: c } = await supa.from("affiliate_commissions").update({ status: "anulada", void_reason: reason }).eq("id", id).in("status", ["pendente", "disponivel"]).select("id").maybeSingle();
      if (!c) return Response.json({ error: "Comissão já paga ou anulada." }, { status: 409 });
      await log("affiliate.commission.void", id, { reason });
      return Response.json({ ok: true });
    }
  }
  return Response.json({ error: "pedido inválido" }, { status: 400 });
}
