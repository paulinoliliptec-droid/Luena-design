"use client";
// Acções do afiliado: pedir o pagamento, dados de pagamento e reclamar um cliente que chegou sem código.
import { useState } from "react";

const kz = (n: number) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, " ")} Kz`;

export function PainelAccoes({ token, iban, mcx, available, requestedAt }: { token: string; iban: string | null; mcx: string | null; available: number; requestedAt: string | null }) {
  const [d, setD] = useState({ iban: iban ?? "", mcx_express: mcx ?? "" });
  const [claim, setClaim] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  async function post(body: Record<string, unknown>, ok: string) {
    const r = await fetch("/api/afiliados/painel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, ...body }) });
    const j = await r.json().catch(() => ({}));
    setMsg(r.ok ? { ok: true, t: ok } : { ok: false, t: j.error ?? "Erro." });
  }
  return (
    <>
      <section className="track-card">
        <h2>Receber as comissões</h2>
        {available > 0 ? <p>Tem <b>{kz(available)}</b> a receber. Não há valor mínimo.</p> : <p className="muted">Ainda não tem comissões a receber.</p>}
        {requestedAt && <p className="muted">Pedido enviado a {requestedAt}. A equipa foi avisada.</p>}
        <button className="btn btn-sm" disabled={!(available > 0)} onClick={() => post({ action: "solicitar" }, "Pedido enviado. A equipa da Luena Design foi avisada e faz a transferência em breve.")}>Solicitar pagamento</button>
      </section>
      <section className="track-card">
        <h2>Dados de pagamento</h2>
        <label>IBAN<input value={d.iban} onChange={(e) => setD({ ...d, iban: e.target.value })} /></label>
        <label>Multicaixa Express<input value={d.mcx_express} onChange={(e) => setD({ ...d, mcx_express: e.target.value })} /></label>
        <button className="btn btn-sm" onClick={() => post({ action: "dados", ...d }, "Dados guardados.")}>Guardar</button>
      </section>
      <section className="track-card">
        <h2>Um cliente seu chegou sem o código?</h2>
        <p className="muted">Indique o número de WhatsApp dele. A equipa confirma e, se estiver certo, liga-o a si.</p>
        <input value={claim} onChange={(e) => setClaim(e.target.value)} placeholder="923 456 789" />
        <button className="btn btn-sm" onClick={() => post({ action: "reclamar", phone: claim }, "Pedido enviado à equipa.")}>Enviar pedido</button>
      </section>
      {msg && <p className={msg.ok ? "ok" : "error"}>{msg.t}</p>}
    </>
  );
}
