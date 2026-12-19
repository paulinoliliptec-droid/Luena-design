// Página pública «Seja afiliado da Luena». Só abre quando o programa estiver ligado no portal.
import type { Metadata } from "next";
import Link from "next/link";
import { serviceClient } from "@/lib/staff-auth";
import { loadSettings } from "@/lib/affiliates";
import { RegistoAfiliado } from "./registo";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Seja afiliado · Luena Design" };

export default async function Afiliados() {
  const supa = serviceClient();
  const s = supa ? await loadSettings(supa) : null;
  return (
    <main className="track">
      <header className="track-head">
        <Link href="/"><img src="/logo-luena.svg" alt="Luena Design" width={64} height={60} /></Link>
        <div><h1>Seja afiliado da Luena</h1><p>Recomende a Luena Design e ganhe {s?.rate_pct ?? 1} % de cada compra.</p></div>
      </header>
      {!s?.enabled ? (
        <section className="track-card"><p>O programa de afiliados abre em breve. Volte a visitar esta página.</p></section>
      ) : (
        <>
          <section className="track-card">
            <h2>Como funciona</h2>
            <ol>
              <li>Registe-se e confirme o seu número com o código que recebe no WhatsApp.</li>
              <li>Recebe o seu código (ex.: LUE-4821), o seu link e um QR code.</li>
              <li>Partilhe o link. Quem carregar nele fala connosco no WhatsApp com o seu código.</li>
              <li>Por cada compra paga desse cliente recebe <b>{s.rate_pct} %</b> do valor, calculado antes de qualquer desconto.</li>
              <li>Pagamos a comissão por transferência bancária até {s.pay_within_working_days} dias úteis depois de confirmarmos o pagamento do cliente.</li>
            </ol>
          </section>
          <RegistoAfiliado rate={s.rate_pct} days={s.pay_within_working_days} />
        </>
      )}
    </main>
  );
}
