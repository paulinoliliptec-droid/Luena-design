"use client";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";
import { PasswordInput } from "../password-input";

// Chega-se aqui pelo link do email (convite ou recuperação). O Supabase cria a sessão a partir do link.
export default function DefinirPalavraPasse() {
  const router = useRouter();
  const [ready, setReady] = useState<"loading" | "ok" | "invalid">("loading");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const sb = supabaseBrowser();
    // O cliente lê o token do link automaticamente; damos-lhe um momento e verificamos a sessão.
    const check = () => sb.auth.getSession().then(({ data }) => {
      if (data.session) { setEmail(data.session.user.email ?? ""); setReady("ok"); }
      else setReady("invalid");
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => {
      if (session) { setEmail(session.user.email ?? ""); setReady("ok"); }
    });
    const t = setTimeout(check, 800);
    return () => { clearTimeout(t); sub.subscription.unsubscribe(); };
  }, []);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (pw.length < 10) { setError("A palavra-passe deve ter pelo menos 10 caracteres."); return; }
    if (pw !== pw2) { setError("As palavras-passe não coincidem."); return; }
    setSaving(true);
    const { error } = await supabaseBrowser().auth.updateUser({ password: pw });
    setSaving(false);
    if (error) { setError("Não foi possível guardar. Peça um novo link à administração."); return; }
    router.replace("/equipa/painel");
  }

  return (
    <main className="staff-form-wrap" style={{ minHeight: "100vh" }}>
      <form onSubmit={onSubmit} className="staff-form">
        <img src="/logo-luena.svg" alt="Luena Design" width={72} height={67} />
        <p className="staff-kicker">Portal da equipa</p>
        <h1>Definir palavra-passe</h1>
        {ready === "loading" && <p className="staff-note">A validar o link…</p>}
        {ready === "invalid" && (
          <p className="auth-error" role="alert">
            O link é inválido ou expirou. Peça à administração para enviar um novo, ou use «Esqueci-me da palavra-passe» em <a href="/equipa">/equipa</a>.
          </p>
        )}
        {ready === "ok" && (
          <>
            <p className="staff-note">Conta: <strong>{email}</strong></p>
            <label>
              Nova palavra-passe
              <PasswordInput autoComplete="new-password" required minLength={10} value={pw} onChange={(e) => setPw(e.target.value)} />
            </label>
            <label>
              Repetir palavra-passe
              <PasswordInput autoComplete="new-password" required minLength={10} value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </label>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <button type="submit" className="btn btn-primary" disabled={saving}>{saving ? "A guardar…" : "Guardar e entrar"}</button>
          </>
        )}
      </form>
    </main>
  );
}
