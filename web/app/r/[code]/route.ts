// Link do afiliado: regista o clique e abre o WhatsApp do agente com o código pré-preenchido.
// O WhatsApp não passa a origem do clique: a atribuição depende do código na 1.ª mensagem.
import { createHash } from "node:crypto";
import { serviceClient } from "@/lib/staff-auth";
import { findByCode, normalizeCode } from "@/lib/affiliates";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const AGENT_WA = () => (process.env.LUENA_AGENT_WHATSAPP ?? "244944692292").replace(/\D/g, "");

export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  const code = normalizeCode(raw);
  const plain = `https://wa.me/${AGENT_WA()}?text=${encodeURIComponent("Olá Luena Design! Gostaria de pedir um orçamento.")}`;
  if (!code) return Response.redirect(plain, 302);
  const supa = serviceClient();
  const aff = supa ? await findByCode(supa, code).catch(() => null) : null;
  if (!supa || !aff || aff.status !== "activo") return Response.redirect(plain, 302);
  const ua = req.headers.get("user-agent") ?? "";
  await supa.from("affiliate_clicks").insert({ affiliate_id: aff.id, code, ua_hash: createHash("sha256").update(ua).digest("hex").slice(0, 16) }).then(() => null, () => null);
  const text = `Olá! Vim pela recomendação ${code}.`;
  return Response.redirect(`https://wa.me/${AGENT_WA()}?text=${encodeURIComponent(text)}`, 302);
}
