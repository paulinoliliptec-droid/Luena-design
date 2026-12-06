"use client";
import { useEffect, useState, type FormEvent } from "react";
import { useParams, useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";
import { PasswordInput } from "../../password-input";

// Link de acesso enviado pela administração: uso único, sem prazo.
export default function Acesso() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const [state, setState] = useState<"loading" | "ok" | "invalid">("loading");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/equipa/acesso", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "check", token }) })
      .then(async (r) => { const d = await r.json().catch(() => ({})); if (r.ok) { setEmail(d.email); setState("ok"); } else setState("invalid"); })
      .catch(() => setState("invalid"));
  }, [token]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (pw.length < 10) { setError("A palavra-passe deve ter pelo menos 10 caracteres."); return; }
    if (pw !== pw2) { setError("As palavras-passe não coincidem."); return; }
    setSaving(true);
    const r = await fetch("/api/equipa/acesso", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set", token, password: pw }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setSaving(false); setError(d.error ?? "Não foi possível guardar."); return; }
    const { error: signErr } = await supabaseBrowser().auth.signInWithPassword({ email, password: pw });
    setSaving(false);
    if (signErr) { router.replace("/equipa"); return; }
    router.replace("/equipa/painel");
  }

  return (
    <main className="staff-form-wrap" style={{ minHeight: "100vh" }}>
      <form onSubmit={onSubmit} className="staff-form">
        <img src="/logo-luena.svg" alt="Luena Design" width={72} height={67} />
        <p className="staff-kicker">Portal da equipa</p>
        <h1>Definir palavra-passe</h1>
        {state === "loading" && <p className="staff-note">A validar o link…</p>}
        {state === "invalid" && <p className="auth-error" role="alert">Este link já foi usado ou foi substituído por outro. Entre em <a href="/equipa">/equipa</a> com a sua palavra-passe, ou peça um link novo à administração.</p>}
        {state === "ok" && (
          <>
            <p className="staff-note">Conta: <strong>{email}</strong></p>
            <label>Nova palavra-passe<PasswordInput autoComplete="new-password" required minLength={10} value={pw} onChange={(e) => setPw(e.target.value)} /></label>
            <label>Repetir palavra-passe<PasswordInput autoComplete="new-password" required minLength={10} value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "A guardar…" : "Guardar e entrar"}</button>
          </>
        )}
      </form>
    </main>
  );
}
