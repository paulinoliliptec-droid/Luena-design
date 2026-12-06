import { serviceClient } from "@/lib/staff-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Link público e difícil de adivinhar para a proposta do criativo (o WhatsApp vai buscar a imagem aqui).
export async function GET(_req: Request, { params }: { params: Promise<{ token: string; n: string }> }) {
  const { token, n } = await params;
  const idx = Number(n);
  if (!/^[0-9a-f]{24}$/.test(token) || !Number.isSafeInteger(idx) || idx < 0 || idx > 20) return new Response("Não encontrado", { status: 404 });
  const supa = serviceClient();
  if (!supa) return new Response("Indisponível", { status: 503 });
  const { data } = await supa.from("creative_requests").select("generated_paths").eq("public_token", token).maybeSingle();
  const path = data?.generated_paths?.[idx];
  if (!path) return new Response("Não encontrado", { status: 404 });
  const { data: file } = await supa.storage.from("criativos").download(path);
  if (!file) return new Response("Não encontrado", { status: 404 });
  const type = path.endsWith(".png") ? "image/png" : path.endsWith(".webp") ? "image/webp" : "image/jpeg";
  return new Response(file, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Robots-Tag": "noindex" } });
}
