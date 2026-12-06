// Catálogo e preços (geridos pelo admin). O agente consulta-os pela ferramenta consultar_catalogo.
const kz = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;

export type Product = {
  id: number; name: string; category: string | null; description: string | null; unit: string;
  price_kz: number | null; bulk_min_qty: number | null; bulk_price_kz: number | null; quote_only: boolean;
  agent_notes: string | null; active: boolean; sort: number; updated_at?: string; updated_by?: string | null;
};

/** Preço unitário para uma quantidade (null = orçamento à medida). */
export function unitPrice(p: Pick<Product, "price_kz" | "bulk_min_qty" | "bulk_price_kz" | "quote_only">, qty: number): number | null {
  if (p.quote_only || p.price_kz == null) return null;
  const base = Number(p.price_kz);
  if (p.bulk_min_qty && p.bulk_price_kz != null && qty >= p.bulk_min_qty) return Number(p.bulk_price_kz);
  return base;
}

export function priceLine(p: Product): string {
  if (p.quote_only || p.price_kz == null) return "orçamento à medida (a equipa prepara)";
  const base = `${kz(Number(p.price_kz))} por ${p.unit}`;
  return p.bulk_min_qty && p.bulk_price_kz != null
    ? `${base}; a partir de ${p.bulk_min_qty} ${p.unit === "unidade" ? "unidades" : p.unit}: ${kz(Number(p.bulk_price_kz))} cada`
    : base;
}

/** Texto compacto para o agente (só produtos activos, por ordem). */
export function catalogForAgent(products: Product[]): string {
  const act = products.filter((p) => p.active).sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  if (act.length === 0) return "Catálogo vazio: diz ao cliente que a equipa prepara o orçamento.";
  return act.map((p) => {
    const extra = [p.description, p.agent_notes].filter(Boolean).join(" ");
    return `- ${p.name}${p.category ? ` [${p.category}]` : ""}: ${priceLine(p)}${extra ? `. ${extra}` : ""}`;
  }).join("\n");
}

export const AGENT_RULES =
  "Usa só estes preços (valores de referência; a confirmação final é da equipa). Total estimado = quantidade × preço do escalão certo. " +
  "Produtos com «orçamento à medida» ou que não estejam na lista: recolhe os dados e diz que a equipa prepara o orçamento. Nunca inventes nem dês descontos.";
