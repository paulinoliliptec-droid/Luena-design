// Acções do afiliado no painel (autenticado pelo link mágico): actualizar dados de pagamento e reclamar
// um cliente que chegou sem o código. A reclamação fica à espera da aprovação do admin.
import { serviceClient } from "@/lib/staff-auth";
import { affiliateFromPanelToken, kz, loadSettings, normalizeIban, normalizePhone, notifyStaff, payoutRequestError } from "@/lib/affiliates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const supa = serviceClient();
  if (!supa) return Response.json({ error: "configuração em falta" }, { status: 503 });
  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  const aff = await affiliateFromPanelToken(supa, String(b.token ?? ""));
  if (!aff) return Response.json({ error: "Link expirado. Peça um novo à Luena Design." }, { status: 401 });
  if (aff.status !== "activo") return Response.json({ error: "Conta suspensa ou por confirmar." }, { status: 403 });

  if (b.action === "dados") {
    const iban = normalizeIban(b.iban), mcx = normalizePhone(b.mcx_express);
    if (!iban || !mcx) return Response.json({ error: "IBAN (AO06 + 21 dígitos) e número Multicaixa Express válidos, por favor." }, { status: 400 });
    await supa.from("affiliates").update({ iban, mcx_express: mcx, updated_at: new Date().toISOString() }).eq("id", aff.id);
    await supa.from("audit_logs").insert({ actor: `afiliado ${aff.code}`, action: "affiliate.payment_data", target: String(aff.id), details: {} });
    return Response.json({ ok: true });
  }

  if (b.action === "solicitar") {
    // Pedido de pagamento: avisa quem trata dos pagamentos (Telegram) e fica marcado no portal.
    const { data: comms } = await supa.from("affiliate_commissions").select("amount_kz").eq("affiliate_id", aff.id).eq("status", "disponivel");
    const available = (comms ?? []).reduce((a, c) => a + Number(c.amount_kz), 0);
    const settings = await loadSettings(supa);
    const err = payoutRequestError({ availableKz: available, iban: aff.iban, mcx: aff.mcx_express, lastRequestedAt: aff.payout_requested_at, minPayoutKz: settings.min_payout_kz });
    if (err) return Response.json({ error: err }, { status: 409 });
    const now = new Date().toISOString();
    await supa.from("affiliates").update({ payout_requested_at: now, updated_at: now }).eq("id", aff.id);
    const sent = await notifyStaff(supa, `💸 <b>Afiliado pede o pagamento</b>\n${aff.name.replace(/[<>&]/g, "")} (${aff.code}) pede já <b>${kz(available)}</b> em ${(comms ?? []).length} comissão(ões).\nIBAN: ${aff.iban ?? "—"} · Express: ${aff.mcx_express ?? "—"}\nPortal: Vendas → Afiliados → Comissões a pagar.`);
    await supa.from("audit_logs").insert({ actor: `afiliado ${aff.code}`, action: "affiliate.payout_request", target: String(aff.id), details: { available_kz: available, telegram: sent } });
    return Response.json({ ok: true });
  }

  if (b.action === "reclamar") {
    const phone = normalizePhone(b.phone);
    if (!phone) return Response.json({ error: "Indique o número do cliente." }, { status: 400 });
    if (phone === aff.phone) return Response.json({ error: "Não pode indicar o seu próprio número." }, { status: 400 });
    const { count } = await supa.from("affiliate_customers").select("id", { count: "exact", head: true }).eq("affiliate_id", aff.id).eq("status", "por_aprovar");
    if ((count ?? 0) >= 20) return Response.json({ error: "Tem muitos pedidos por aprovar. Aguarde a resposta da equipa." }, { status: 429 });
    await supa.from("affiliate_customers").insert({ affiliate_id: aff.id, claim_phone: phone, source: "reclamacao", status: "por_aprovar" });
    return Response.json({ ok: true });
  }
  return Response.json({ error: "pedido inválido" }, { status: 400 });
}
