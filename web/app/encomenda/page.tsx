import { redirect } from "next/navigation";
import type { Metadata } from "next";

export const metadata: Metadata = { title: "Acompanhar encomenda · Luena Design", robots: { index: false, follow: false } };

// /encomenda?c=LD-XXXXXX → /encomenda/LD-XXXXXX ; sem código mostra o formulário.
export default async function Procurar({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const code = (c ?? "").trim().toUpperCase();
  if (/^LD-[A-Z0-9]{6}$/.test(code)) redirect(`/encomenda/${code}`);
  return (
    <main className="track">
      <header className="track-head"><img src="/logo-luena.svg" alt="Luena Design" width={64} height={60} /><div><h1>Acompanhar encomenda</h1><p>A qualidade próxima de si</p></div></header>
      <section className="track-card">
        <p>Escreva o código que recebeu no WhatsApp quando o pagamento foi confirmado.</p>
        <form action="/encomenda" className="track-form"><input name="c" placeholder="LD-XXXXXX" required /><button className="btn btn-primary btn-sm">Procurar</button></form>
      </section>
    </main>
  );
}
