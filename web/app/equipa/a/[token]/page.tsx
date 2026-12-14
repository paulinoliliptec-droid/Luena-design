import { serviceClient } from "@/lib/staff-auth";
import { findActionLink } from "@/lib/ops-channel";
import { proofFilesFor, viewFor } from "@/lib/ops-actions";

export const dynamic = "force-dynamic";

// Página aberta pelo botão do modelo WhatsApp: mostra o aviso e as acções possíveis agora. Ver não faz nada; só os botões (POST).
export default async function Acao({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; erro?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const supa = serviceClient();
  const link = supa ? await findActionLink(supa, token) : null;
  if (!supa || !link) {
    return (
      <main className="staff-form-wrap" style={{ minHeight: "100vh" }}>
        <div className="staff-form">
          <img src="/logo-luena.svg" alt="Luena Design" width={72} height={67} />
          <h1>Link expirado</h1>
          <p className="auth-error" role="alert">Este link já não é válido. Entre no <a href="/equipa">portal da equipa</a>.</p>
        </div>
      </main>
    );
  }
  const view = await viewFor(supa, link);
  const files = await proofFilesFor(supa, link).catch(() => []);
  return (
    <main className="staff-form-wrap" style={{ minHeight: "100vh" }}>
      <div className="staff-form">
        <img src="/logo-luena.svg" alt="Luena Design" width={72} height={67} />
        <p className="staff-kicker">Luena Design · aviso interno</p>
        <h1>{view.title}</h1>
        {sp.ok && <p className="staff-note" role="status">✅ {sp.ok}</p>}
        {sp.erro && <p className="auth-error" role="alert">{sp.erro}</p>}
        {view.status && <p className="staff-note">Estado: <strong>{view.status}</strong></p>}
        {link.summary && <p style={{ whiteSpace: "pre-wrap", textAlign: "left" }}>{link.summary}</p>}
        {files.map((f, i) => f.pdf
          ? <div key={i} style={{ margin: "12px 0" }}>
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="btn btn-ghost" style={{ width: "100%" }}>📄 Abrir o comprovativo (PDF){files.length > 1 ? ` ${i + 1}` : ""}</a>
              <p role="note" style={{ background: "#fff4d6", border: "2px solid #f28f3f", borderRadius: 8, padding: "10px 12px", marginTop: 8, fontWeight: 700, color: "#7a3b00", textAlign: "left" }}>
                ⚠️ O comprovativo é um PDF: toque em «Abrir o comprovativo (PDF)» acima para o ver. Confirme o valor e a conta antes de validar.
              </p>
            </div>
          : <a key={i} href={f.url} target="_blank" rel="noopener noreferrer" style={{ display: "block", margin: "12px 0" }}>
              <img src={f.url} alt={`Comprovativo${files.length > 1 ? ` ${i + 1}` : ""}`} style={{ width: "100%", height: "auto", borderRadius: 8, border: "1px solid #ddd" }} />
            </a>)}
        {view.actions.map((a) => (
          <form key={a.id} method="post" action="/api/ops/acao">
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="action" value={a.id} />
            <button type="submit" className={`btn ${a.primary ? "btn-primary" : "btn-ghost"}`} style={{ width: "100%", marginTop: 8 }}>{a.label}</button>
          </form>
        ))}
        {view.fee && (
          <form method="post" action="/api/ops/acao">
            <input type="hidden" name="token" value={token} />
            <input type="hidden" name="action" value="fee" />
            <label>Taxa de entrega (Kz)<input name="fee" inputMode="numeric" placeholder="5000" required /></label>
            <button type="submit" className="btn btn-primary" style={{ width: "100%", marginTop: 8 }}>Guardar taxa</button>
          </form>
        )}
        <p className="staff-note" style={{ marginTop: 16 }}><a href="/equipa/painel">Abrir o portal</a></p>
      </div>
    </main>
  );
}
