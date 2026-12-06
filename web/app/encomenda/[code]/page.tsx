import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { serviceClient } from "@/lib/staff-auth";
import { clientIp, ipHash, isBlocked, recentFails, recordAttempt, TRACK_WINDOW_MIN } from "@/lib/track-limit";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Acompanhar encomenda · Luena Design", robots: { index: false, follow: false } };

type Track = {
  code: string; status: string; delivery_method: "levantamento" | "domicilio"; delivery_fee_kz: number | null; summary: string | null;
  first_name: string; created_at: string; ready_at: string | null; delivered_at: string | null; events: { status: string; at: string }[];
  due_date?: string | null; stages?: { label: string; status: "pendente" | "em_curso" | "concluida"; started_at: string | null; finished_at: string | null }[];
};
// Encomendas que nasceram de uma proposta visual aprovada passam primeiro por estas duas fases.
const PRE_STEPS = [
  { s: "provisoria", l: "Encomenda registada", d: "Recebemos o seu pedido e a proposta aprovada. A equipa está a confirmar o preço final e o prazo." },
  { s: "aguarda_pagamento", l: "A aguardar pagamento", d: "Encomenda validada. Faça a transferência para o Banco BAI, titular Luena Design, coordenada 0040 0000 6111 5727 10149, e envie o comprovativo no WhatsApp." },
];
const STEPS = [
  { s: "pagamento_validado", l: "Pagamento confirmado", d: "Recebemos e confirmámos o seu pagamento." },
  { s: "em_producao", l: "Em produção", d: "A equipa está a preparar a sua encomenda (normalmente 4 a 6 dias úteis)." },
  { s: "pronta", l: "Pronta", d: "A encomenda está pronta. Um consultor vai ligar-lhe para combinar." },
  { s: "entregue", l: "Entregue", d: "Encomenda entregue. Obrigado pela preferência!" },
];
const fmt = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Luanda" });
const kz = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} Kz`;

async function load(code: string): Promise<Track | null | "bloqueado"> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  // Limite de tentativas falhadas por endereço (protege os códigos de quem tenta adivinhar).
  const svc = serviceClient();
  const hash = svc ? ipHash(clientIp(await headers()), process.env.CRON_SECRET ?? "luena") : null;
  if (svc && hash && isBlocked(await recentFails(svc, hash))) return "bloqueado";
  if (!/^LD-[A-Z0-9]{6}$/i.test(code)) { if (svc && hash) await recordAttempt(svc, hash, false); return null; }
  // A função track_order só pode ser chamada pelo servidor (o acesso público directo foi retirado), para o limite valer sempre.
  const sb = svc ?? createClient(url, key, { auth: { persistSession: false } });
  const { data } = await sb.rpc("track_order", { p_code: code });
  if (svc && hash) await recordAttempt(svc, hash, Boolean(data));
  return (data as Track) ?? null;
}

export default async function Encomenda({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const res = await load(decodeURIComponent(code));
  const blocked = res === "bloqueado";
  const t = blocked ? null : res;
  const reached = new Map((t?.events ?? []).map((e) => [e.status, e.at]));
  const steps = t && (reached.has("provisoria") || t.status === "provisoria" || t.status === "aguarda_pagamento") ? [...PRE_STEPS, ...STEPS] : STEPS;
  const current = t ? steps.findIndex((x) => x.s === t.status) : -1;
  const stages = t?.stages ?? [];
  const done = stages.filter((x) => x.status === "concluida").length;
  const running = stages.find((x) => x.status === "em_curso");
  return (
    <main className="track">
      <header className="track-head">
        <Link href="/"><img src="/logo-luena.svg" alt="Luena Design" width={64} height={60} /></Link>
        <div><h1>Acompanhar encomenda</h1><p>A qualidade próxima de si</p></div>
      </header>
      {blocked ? (
        <section className="track-card">
          <h2>Demasiadas tentativas</h2>
          <p>Por segurança, espere {TRACK_WINDOW_MIN} minutos e tente de novo. Se tiver dúvidas sobre o código, fale connosco no WhatsApp.</p>
          <a className="btn btn-wa btn-sm" href="https://wa.me/244944692292">Falar connosco no WhatsApp</a>
        </section>
      ) : !t ? (
        <section className="track-card">
          <h2>Encomenda não encontrada</h2>
          <p>Confirme o código que recebeu no WhatsApp (formato LD-XXXXXX).</p>
          <form action="/encomenda" className="track-form"><input name="c" placeholder="LD-XXXXXX" defaultValue={code.toUpperCase()} /><button className="btn btn-primary btn-sm">Procurar</button></form>
        </section>
      ) : (
        <section className="track-card">
          <p className="track-code">Encomenda <strong>{t.code}</strong>{t.first_name ? ` · ${t.first_name}` : ""}</p>
          {t.summary && <p className="track-summary">{t.summary}</p>}
          {t.due_date && !t.ready_at && t.status !== "cancelada" && <p className="track-due">📅 Data prevista para ficar pronta: <strong>{t.due_date.split("-").reverse().join("/")}</strong></p>}
          {t.status === "cancelada" && <p className="track-alert" role="status">Esta encomenda foi cancelada. Se tiver dúvidas, fale connosco no WhatsApp.</p>}
          <ol className="track-steps">
            {steps.map((x, i) => {
              const isDone = i < current || (i === current && !["em_producao", "provisoria", "aguarda_pagamento"].includes(x.s));
              return (
                <li key={x.s} className={isDone ? "done" : i === current ? "now" : ""} aria-current={i === current ? "step" : undefined}>
                  <span className="dot" aria-hidden="true">{isDone ? "✓" : i + 1}</span>
                  <div className="track-step-body">
                    <strong>{x.l}</strong>{reached.get(x.s) ? <small> · {fmt(reached.get(x.s)!)}</small> : null}
                    <p>{x.d}</p>
                    {x.s === "em_producao" && stages.length > 0 && (
                      <div className="track-progress">
                        <p><b>{done} de {stages.length} etapas concluídas</b>{running ? ` · agora: ${running.label}` : ""}</p>
                        <div className="track-bar" role="progressbar" aria-valuemin={0} aria-valuemax={stages.length} aria-valuenow={done} aria-label="Progresso da produção"><span style={{ width: `${Math.round((done / stages.length) * 100)}%` }} /></div>
                        <ol className="track-stages" aria-label="Etapas da produção">
                          {stages.map((st, j) => <li key={j} className={`ts-${st.status}`} title={st.finished_at ? `Concluída a ${fmt(st.finished_at)}` : st.started_at ? `Iniciada a ${fmt(st.started_at)}` : "Por iniciar"}>{st.status === "concluida" ? "✓ " : st.status === "em_curso" ? "▶ " : ""}{st.label}</li>)}
                        </ol>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
          <p className="track-delivery">
            {t.delivery_method === "domicilio"
              ? <>🚚 Entrega ao domicílio{t.delivery_fee_kz != null ? <> · taxa de entrega {kz(t.delivery_fee_kz)}</> : <> · a taxa de entrega é confirmada pela equipa</>}.</>
              : <>🏬 Levantamento na Luena Design: Luanda, Bairro Mártires de Kifangondo, Rua Nº 1, na rua da Clínica do Exército.</>}
          </p>
          <a className="btn btn-wa btn-sm" href="https://wa.me/244944692292">Falar connosco no WhatsApp</a>
        </section>
      )}
    </main>
  );
}
