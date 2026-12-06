"use client";
import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";
import { PasswordInput } from "./password-input";

// Login da equipa (administração, operações e secções de produção). Contas criadas pelo administrador.
export default function EquipaLogin() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  // Já com sessão → vai directo para o painel.
  useEffect(() => {
    supabaseBrowser().auth.getSession().then(({ data }) => {
      if (data.session) router.replace("/equipa/painel");
    });
  }, [router]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const { error } = await supabaseBrowser().auth.signInWithPassword({ email: email.trim(), password });
    setLoading(false);
    if (error) {
      setError("Email ou palavra-passe incorrectos."); // genérico: não revela se a conta existe
      return;
    }
    router.replace("/equipa/painel");
  }

  async function onReset() {
    setError(null);
    if (!email.trim()) { setError("Escreva o seu email para recuperar a palavra-passe."); return; }
    await supabaseBrowser().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/equipa/definir`,
    });
    setResetSent(true);
  }

  return (
    <main className="staff-login">
      <aside className="staff-side">
        <div className="staff-side-in">
          <img src="/logo-luena.svg" alt="Luena Design" className="staff-logo" />
          <h2>Portal da equipa</h2>
          <p>Encomendas, produção, materiais e custos num só lugar.</p>
          <ul>
            <li>Administração</li>
            <li>Operações</li>
            <li>Brindes</li>
            <li>Impressão e Estampagem</li>
            <li>Corte e Costura</li>
          </ul>
        </div>
      </aside>

      <section className="staff-form-wrap">
        <form onSubmit={onSubmit} className="staff-form" aria-labelledby="t">
          <p className="staff-kicker">Acesso restrito</p>
          <h1 id="t">Entrar</h1>
          <label>
            Email profissional
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Palavra-passe
            <PasswordInput autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          {resetSent && <p className="auth-ok" role="status">Se a conta existir, receberá um email para definir a palavra-passe.</p>}
          <button type="submit" className="btn btn-primary" disabled={loading}>{loading ? "A entrar…" : "Entrar"}</button>
          <button type="button" className="auth-link" onClick={onReset}>Esqueci-me da palavra-passe</button>
          <p className="staff-note">As contas são criadas pela administração. Em caso de problema, contacte o administrador.</p>
        </form>
      </section>
    </main>
  );
}
