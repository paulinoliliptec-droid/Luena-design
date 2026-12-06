// Geração de imagens com o Muse Image (Meta). Duas vias, conforme a chave configurada:
//  - Meta Model API (META_MODEL_API_KEY): https://api.meta.ai/v1, modelo "muse-image-1.0", aceita várias imagens de referência.
//  - Vercel AI Gateway (AI_GATEWAY_API_KEY): https://ai-gateway.vercel.sh/v1, modelo "meta/muse-image-1.0".
// Ambas seguem o formato OpenAI Images (generations / edits) e devolvem base64.
export type Ref = { bytes: ArrayBuffer; mime: string; name: string };
export type MuseResult = { ok: true; png: ArrayBuffer; provider: string } | { ok: false; error: string };

function provider(): { base: string; key: string; model: string; name: string } | null {
  if (process.env.META_MODEL_API_KEY) return { base: "https://api.meta.ai/v1", key: process.env.META_MODEL_API_KEY, model: "muse-image-1.0", name: "meta" };
  if (process.env.AI_GATEWAY_API_KEY) return { base: "https://ai-gateway.vercel.sh/v1", key: process.env.AI_GATEWAY_API_KEY, model: "meta/muse-image-1.0", name: "ai-gateway" };
  return null;
}
export const museConfigured = () => provider() !== null;

function decode(j: any): ArrayBuffer | null {
  const b64 = j?.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64) return null;
  const buf = Buffer.from(b64, "base64");
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/** Gera a proposta. Com referências usa /images/edits (compõe produto + logótipo); sem referências, /images/generations. */
export async function generateMockup(prompt: string, refs: Ref[], timeoutMs = 90_000): Promise<MuseResult> {
  const p = provider();
  if (!p) return { ok: false, error: "Muse Image não configurado (falta META_MODEL_API_KEY ou AI_GATEWAY_API_KEY)" };
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let r: Response;
    if (refs.length === 0) {
      r = await fetch(`${p.base}/images/generations`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model: p.model, prompt, n: 1, size: "1024x1024", response_format: "b64_json" }),
      });
    } else if (p.name === "meta") {
      const fd = new FormData();
      fd.set("model", p.model);
      fd.set("prompt", prompt);
      fd.set("n", "1");
      fd.set("size", "1024x1024");
      fd.set("response_format", "b64_json");
      for (const ref of refs.slice(0, 6)) fd.append("image[]", new Blob([ref.bytes], { type: ref.mime }), ref.name);
      r = await fetch(`${p.base}/images/edits`, { method: "POST", signal, headers: { Authorization: `Bearer ${p.key}` }, body: fd });
    } else {
      const images = refs.slice(0, 6).map((ref) => ({ image_url: `data:${ref.mime};base64,${Buffer.from(ref.bytes).toString("base64")}` }));
      r = await fetch(`${p.base}/images/edits`, {
        method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.key}` },
        body: JSON.stringify({ model: p.model, prompt, images, n: 1, response_format: "b64_json" }),
      });
    }
    const j = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, error: `Muse ${p.name} HTTP ${r.status}: ${JSON.stringify(j?.error ?? j).slice(0, 200)}` };
    const png = decode(j);
    return png ? { ok: true, png, provider: p.name } : { ok: false, error: `Muse ${p.name}: resposta sem imagem` };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.name === "TimeoutError" ? "Muse: demorou demasiado" : `Muse: ${e instanceof Error ? e.message : "erro"}` };
  }
}

/** Instruções para o Muse: proposta realista do produto com a personalização do cliente. */
export function buildPrompt(productName: string, brief: string, hasProductRef: boolean, clientFiles: number): string {
  return [
    `Fotografia de produto realista, fundo neutro claro, iluminação de estúdio: ${productName} personalizado pela Luena Design (Angola).`,
    hasProductRef ? "Usa a primeira imagem como referência do produto (forma, tecido e corte) e mantém-na fiel." : "",
    clientFiles > 0 ? `Aplica o logótipo/arte das imagens enviadas pelo cliente (${clientFiles}) sem alterar as suas formas, cores ou texto.` : "",
    `Pedido do cliente: ${brief}`,
    "Mostra a peça de frente (e costas, se o pedido mencionar costas). Texto legível e bem escrito. Não acrescentes marcas, marcas de água ou texto que o cliente não pediu.",
  ].filter(Boolean).join(" ");
}
