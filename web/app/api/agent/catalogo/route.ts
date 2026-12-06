import { timingSafeEqual } from "node:crypto";
import { serviceClient } from "@/lib/staff-auth";
import { AGENT_RULES, catalogForAgent, type Product } from "@/lib/catalog";

import { agentHoursNote } from "@/lib/off-hours";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Ferramenta do agente «consultar_catalogo»: devolve os produtos activos com os preços actuais.
function authorized(req: Request): boolean {
  const secret = process.env.AGENT_TOOL_SECRET;
  if (!secret) return false;
  const got = Buffer.from(req.headers.get("x-luena-tool-secret") ?? "");
  const want = Buffer.from(secret);
  return got.length === want.length && timingSafeEqual(got, want);
}

async function handle(req: Request) {
  if (!authorized(req)) return new Response("Não autorizado", { status: 401 });
  const supa = serviceClient();
  if (!supa) return Response.json({ catalogo: "Catálogo indisponível: diz ao cliente que o consultor confirma os preços." });
  const { data, error } = await supa.from("catalog_products").select("*").eq("active", true).order("sort").order("name");
  if (error) return Response.json({ catalogo: "Catálogo indisponível: diz ao cliente que o consultor confirma os preços." });
  return Response.json({ catalogo: catalogForAgent((data ?? []) as Product[]), regras: AGENT_RULES, aviso_horario: await agentHoursNote(supa) });
}
export const GET = handle;
export const POST = handle;
