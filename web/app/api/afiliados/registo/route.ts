// Registo público de afiliados: nome, email, WhatsApp, IBAN e Multicaixa Express + aceitação dos termos.
// O número é confirmado com um código de 6 dígitos enviado pelo WhatsApp (modelo Meta). Sem modelo aprovado,
// a conta fica «por verificar» e a equipa confirma-a no portal.
import { serviceClient } from "@/lib/staff-auth";
import { clientIp, ipHash, isBlocked, recentFails, recordAttempt } from "@/lib/track-limit";
import {
  TERMS_VERSION, hashToken, issuePanelLink, loadSettings, newCode, newPhoneCode, normalizeIban, normalizePhone,
  notifyAffiliate, sameHash, validEmail,
} from "@/lib/affiliates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(req: Request) {
  const supa = serviceClient();
  if (!supa) return bad("configuração em falta", 503);
  const settings = await loadSettings(supa);
  if (!settings.enabled) return bad("O programa de afiliados ainda não está aberto.", 503);
  // Limite por endereço (público): cada pedido conta como tentativa.
  const ip = ipHash(clientIp(req.headers), process.env.TRACK_SALT ?? "luena");
  if (isBlocked(await recentFails(supa, ip))) return bad("Demasiadas tentativas. Tente daqui a 15 minutos.", 429);
  await recordAttempt(supa, ip, false);

  let b: Record<string, unknown> = {};
  try { b = await req.json(); } catch { /* vazio */ }
  if (typeof b.website === "string" && b.website) return Response.json({ ok: true }); // armadilha para robôs

  if (b.action === "verificar") {
    const phone = normalizePhone(b.phone), code = String(b.code ?? "").replace(/\D/g, "");
    if (!phone || code.length !== 6) return bad("Indique o número e o código de 6 dígitos.");
    const { data: a } = await supa.from("affiliates").select("id, code, name, phone, status, phone_code_hash, phone_code_expires, phone_code_tries").eq("phone", phone).maybeSingle();
    if (!a || a.status !== "por_verificar" || !a.phone_code_hash) return bad("Não há nenhum código por confirmar para este número.");
    if (a.phone_code_tries >= 5 || !a.phone_code_expires || new Date(a.phone_code_expires) < new Date()) return bad("O código expirou. Peça ajuda à Luena Design no WhatsApp.");
    if (!sameHash(hashToken(code), a.phone_code_hash)) {
      await supa.from("affiliates").update({ phone_code_tries: a.phone_code_tries + 1 }).eq("id", a.id);
      return bad("Código errado.");
    }
    const now = new Date().toISOString();
    await supa.from("affiliates").update({ status: "activo", phone_verified_at: now, activated_at: now, activated_by: "verificação WhatsApp", phone_code_hash: null, updated_at: now }).eq("id", a.id);
    const origin = new URL(req.url).origin;
    const panel = await issuePanelLink(supa, a.id, origin);
    await notifyAffiliate(supa, a, "boas_vindas", [a.name.split(" ")[0], a.code, `${origin}/r/${a.code}`]);
    return Response.json({ ok: true, code: a.code, link: `${origin}/r/${a.code}`, panel });
  }

  // Registo
  const name = String(b.name ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
  const email = validEmail(b.email), phone = normalizePhone(b.phone), iban = normalizeIban(b.iban);
  const mcx = normalizePhone(b.mcx_express);
  if (name.length < 3) return bad("Indique o seu nome completo.");
  if (!email) return bad("Email inválido.");
  if (!phone) return bad("Número de WhatsApp angolano inválido (ex.: 923 456 789).");
  if (!iban) return bad("IBAN inválido (AO06 seguido de 21 dígitos).");
  if (!mcx) return bad("Número Multicaixa Express inválido.");
  if (b.terms !== true) return bad("Tem de aceitar os termos do programa.");

  const { data: exists } = await supa.from("affiliates").select("id, status").eq("phone", phone).maybeSingle();
  if (exists) return bad(exists.status === "por_verificar" ? "Este número já tem um registo por confirmar." : "Este número já é afiliado.", 409);

  const pin = newPhoneCode();
  let row: { id: number; code: string; name: string; phone: string } | null = null;
  for (let i = 0; i < 8 && !row; i++) {
    const { data, error } = await supa.from("affiliates").insert({
      code: newCode(), name, email, phone, iban, mcx_express: mcx, terms_version: TERMS_VERSION, terms_accepted_at: new Date().toISOString(),
      phone_code_hash: hashToken(pin), phone_code_expires: new Date(Date.now() + 30 * 60_000).toISOString(),
    }).select("id, code, name, phone").single();
    if (data) row = data;
    else if (error?.code !== "23505") return bad("Não foi possível registar agora.", 500);
  }
  if (!row) return bad("Não foi possível registar agora.", 500);
  const sent = await notifyAffiliate(supa, row, "codigo", [pin]);
  await supa.from("audit_logs").insert({ actor: "afiliados", action: "affiliate.register", target: String(row.id), details: { code: row.code, wa: sent } });
  return Response.json({ ok: true, codeSent: sent === "enviado" });
}
