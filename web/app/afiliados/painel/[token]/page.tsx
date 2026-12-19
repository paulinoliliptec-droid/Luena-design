// Painel do afiliado (link mágico). Mostra link, QR, cliques, clientes (nome reduzido) e comissões.
import type { Metadata } from "next";
import Link from "next/link";
import QRCode from "qrcode";
import { headers } from "next/headers";
import { serviceClient } from "@/lib/staff-auth";
import { affiliateFromPanelToken, kz, maskName } from "@/lib/affiliates";
import { PainelAccoes } from "./accoes";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Painel de afiliado · Luena Design", robots: { index: false, follow: false } };

const ST: Record<string, string> = { pendente: "Pendente", disponivel: "A pagar", paga: "Paga", anulada: "Anulada" };
const date = (s: string | null) => (s ? new Date(s).toLocaleDateString("pt-PT", { timeZone: "Africa/Luanda" }) : "—");

export default async function Painel({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supa = serviceClient();
  const aff = supa ? await affiliateFromPanelToken(supa, token) : null;
  if (!supa || !aff) return (
    <main className="track"><section className="track-card"><h1>Link expirado</h1><p>Peça um novo link do painel à Luena Design no WhatsApp.</p><Link href="/afiliados">Programa de afiliados</Link></section></main>
  );
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "https"}://${h.get("host")}`;
  const link = `${origin}/r/${aff.code}`;
  const qr = await QRCode.toDataURL(link, { margin: 1, width: 240 });
  const [{ count: clicks }, { data: customers }, { data: comms }] = await Promise.all([
    supa.from("affiliate_clicks").select("id", { count: "exact", head: true }).eq("affiliate_id", aff.id),
    supa.from("affiliate_customers").select("id, status, source, created_at, crm_customers(name)").eq("affiliate_id", aff.id).order("id", { ascending: false }).limit(200),
    supa.from("affiliate_commissions").select("id, amount_kz, base_kz, status, created_at, pay_by, paid_at, customer_id, crm_customers(name)").eq("affiliate_id", aff.id).order("id", { ascending: false }).limit(200),
  ]);
  const sum = (s: string) => (comms ?? []).filter((c) => c.status === s).reduce((a, c) => a + Number(c.amount_kz), 0);
  const nameOf = (x: unknown) => maskName((x as { name?: string } | null)?.name ?? null);
  const wa = `https://wa.me/?text=${encodeURIComponent(`Precisa de camisolas, brindes ou estampagem? Fale com a Luena Design: ${link}`)}`;
  return (
    <main className="track">
      <header className="track-head">
        <Link href="/"><img src="/logo-luena.svg" alt="Luena Design" width={64} height={60} /></Link>
        <div><h1>Olá, {aff.name.split(" ")[0]}</h1><p>Código {aff.code}{aff.status !== "activo" ? " · conta suspensa" : ""}</p></div>
      </header>
      <section className="track-card">
        <h2>O seu link</h2>
        <p><a href={link}>{link}</a></p>
        <img src={qr} alt={`QR code do link ${aff.code}`} width={200} height={200} />
        <p><a className="btn btn-wa btn-sm" href={wa}>Partilhar no WhatsApp</a> <a className="btn btn-sm btn-ghost" href={qr} download={`luena-${aff.code}.png`}>Descarregar QR</a></p>
      </section>
      <section className="track-card">
        <h2>Resumo</h2>
        <p>Cliques no link: <b>{clicks ?? 0}</b> · Clientes trazidos: <b>{(customers ?? []).filter((c) => c.status === "ligado").length}</b></p>
        <p>A pagar: <b>{kz(sum("disponivel") + sum("pendente"))}</b> · Já pago: <b>{kz(sum("paga"))}</b></p>
      </section>
      <section className="track-card">
        <h2>Clientes</h2>
        {(customers ?? []).length === 0 ? <p className="muted">Ainda sem clientes.</p> : (
          <ul>{(customers ?? []).map((c) => <li key={c.id}>{c.status === "ligado" ? nameOf(c.crm_customers) : "Pedido manual"} · {c.status === "ligado" ? "ligado" : c.status === "por_aprovar" ? "à espera de aprovação" : "não aprovado"} · {date(c.created_at)}</li>)}</ul>
        )}
      </section>
      <section className="track-card">
        <h2>Comissões</h2>
        {(comms ?? []).length === 0 ? <p className="muted">Ainda sem comissões.</p> : (
          <ul>{(comms ?? []).map((c) => <li key={c.id}>{nameOf(c.crm_customers)} · <b>{kz(Number(c.amount_kz))}</b> (de {kz(Number(c.base_kz))}) · {ST[c.status] ?? c.status}{c.status === "paga" ? ` em ${date(c.paid_at)}` : c.status === "disponivel" ? ` até ${date(c.pay_by)}` : ""}</li>)}</ul>
        )}
      </section>
      <PainelAccoes token={token} iban={aff.iban} mcx={aff.mcx_express} available={sum("disponivel")} requestedAt={aff.payout_requested_at ? date(aff.payout_requested_at) : null} />
    </main>
  );
}
