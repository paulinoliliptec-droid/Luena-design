"use client";
// Formulário de registo + confirmação do número (código de 6 dígitos).
import { useState } from "react";

export function RegistoAfiliado({ rate, days }: { rate: number; days: number }) {
  const [f, setF] = useState({ name: "", email: "", phone: "", iban: "", mcx_express: "", terms: false, website: "" });
  const [step, setStep] = useState<"form" | "code" | "manual" | "done">("form");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ code: string; link: string; panel: string } | null>(null);

  async function post(body: Record<string, unknown>) {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/afiliados/registo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error ?? "Erro. Tente de novo."); return null; }
      return j;
    } finally { setBusy(false); }
  }

  if (step === "done" && done) return (
    <section className="track-card">
      <h2>Bem-vindo ao programa! 🎉</h2>
      <p>O seu código: <b>{done.code}</b></p>
      <p>O seu link: <a href={done.link}>{done.link}</a></p>
      <p><a className="btn btn-wa" href={done.panel}>Abrir o meu painel</a></p>
      <p className="muted">Guarde o link do painel: é por ele que entra (válido 30 dias; pode pedir outro à Luena Design).</p>
    </section>
  );
  if (step === "manual") return (
    <section className="track-card">
      <h2>Registo recebido</h2>
      <p>A equipa da Luena Design vai confirmar o seu número e enviar-lhe o código, o link e o QR code.</p>
    </section>
  );
  if (step === "code") return (
    <section className="track-card">
      <h2>Confirme o seu número</h2>
      <p>Enviámos um código de 6 dígitos para o seu WhatsApp.</p>
      <input inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value)} placeholder="000000" />
      {err && <p className="error">{err}</p>}
      <button className="btn" disabled={busy} onClick={async () => {
        const j = await post({ action: "verificar", phone: f.phone, code });
        if (j) { setDone(j); setStep("done"); }
      }}>Confirmar</button>
    </section>
  );
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === "terms" ? e.target.checked : e.target.value });
  return (
    <section className="track-card">
      <h2>Registo</h2>
      <form onSubmit={async (e) => {
        e.preventDefault();
        const j = await post(f);
        if (j) setStep(j.codeSent ? "code" : "manual");
      }}>
        <label>Nome completo<input required value={f.name} onChange={set("name")} autoComplete="name" /></label>
        <label>Email<input required type="email" value={f.email} onChange={set("email")} autoComplete="email" /></label>
        <label>WhatsApp<input required value={f.phone} onChange={set("phone")} placeholder="923 456 789" autoComplete="tel" /></label>
        <label>IBAN (para receber as comissões)<input required value={f.iban} onChange={set("iban")} placeholder="AO06 …" /></label>
        <label>Número Multicaixa Express<input required value={f.mcx_express} onChange={set("mcx_express")} placeholder="923 456 789" /></label>
        <input type="text" value={f.website} onChange={set("website")} tabIndex={-1} autoComplete="off" aria-hidden="true" style={{ position: "absolute", left: "-9999px" }} />
        <details>
          <summary>Termos do programa e privacidade</summary>
          <p>Comissão de {rate} % sobre o valor de cada compra paga por clientes que cheguem pelo seu link ou código, calculada antes de descontos. Paga por transferência bancária até {days} dias úteis depois de a Luena Design confirmar o pagamento do cliente. Compras do próprio afiliado e clientes que já eram da Luena Design não contam. Se a compra for cancelada ou reembolsada, a comissão é anulada.</p>
          <p>Os seus dados (nome, email, WhatsApp, IBAN e número Multicaixa Express) são usados só para gerir o programa e pagar as comissões. O afiliado vê apenas o primeiro nome e a inicial do apelido dos clientes que trouxe, nunca contactos nem detalhes das encomendas. Pode pedir a correcção ou a eliminação dos seus dados à Luena Design.</p>
        </details>
        <label className="check"><input type="checkbox" checked={f.terms} onChange={set("terms")} /> Li e aceito os termos do programa e a política de privacidade.</label>
        {err && <p className="error">{err}</p>}
        <button className="btn" disabled={busy || !f.terms}>{busy ? "A enviar…" : "Registar"}</button>
      </form>
    </section>
  );
}
