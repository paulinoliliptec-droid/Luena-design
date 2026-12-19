import { serviceClient } from "@/lib/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Link público e difícil de adivinhar para o PDF da pró-forma (vai no modelo luena_proforma_enviada).
// Uma pró-forma substituída já não se serve: o cliente vê o número da versão que vale.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{24}$/.test(token)) return new Response("Não encontrado", { status: 404 });
  const supa = serviceClient();
  if (!supa) return new Response("Indisponível", { status: 503 });
  const { data } = await supa.from("proformas").select("number, status, storage_path, replaced_by").eq("public_token", token).maybeSingle();
  if (!data) return new Response("Não encontrado", { status: 404 });
  if (data.status === "substituida") {
    const { data: next } = data.replaced_by ? await supa.from("proformas").select("number").eq("id", data.replaced_by).maybeSingle() : { data: null };
    return new Response(`A pró-forma ${data.number} foi substituída${next ? ` pela ${next.number}` : ""}. Peça a versão actual à Luena Design no WhatsApp.`,
      { status: 410, headers: { "Content-Type": "text/plain; charset=utf-8", "X-Robots-Tag": "noindex" } });
  }
  const { data: file } = await supa.storage.from("proformas").download(data.storage_path);
  if (!file) return new Response("Não encontrado", { status: 404 });
  const name = `${data.number.replace(/[^\w-]+/g, "_")}.pdf`;
  return new Response(file, { headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "Cache-Control": "private, max-age=600", "X-Robots-Tag": "noindex" } });
}
