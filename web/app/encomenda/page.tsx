import { redirect } from "next/navigation";

// /encomenda?c=LD-XXXXXX (formulário da landing e da página «não encontrada») → /encomenda/LD-XXXXXX
export default async function Procurar({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const raw = String((await searchParams).c ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const code = raw.startsWith("LD") ? `LD-${raw.slice(2, 8)}` : `LD-${raw.slice(0, 6)}`;
  redirect(/^LD-[A-Z0-9]{6}$/.test(code) ? `/encomenda/${code}` : "/#acompanhar");
}
