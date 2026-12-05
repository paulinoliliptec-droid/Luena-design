"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";

export default function Entrar() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resetSent, setResetSent] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    const { error } = await supabaseBrowser().auth.signInWithPassword({ email: email.trim(), password });
    setLoading(false);
    if (error) {
      // Mensagem genérica: não revela se o email existe.
      setError("Email ou palavra-passe incorrectos.");
      return;
    }
    router.replace("/painel");
  }

  async function onReset() {
    setError(null);
    if (!email.trim()) { setError("Escreva o seu email para recuperar a palavra-passe."); return; }
    await supabaseBrowser().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/painel`,
    });
    setResetSent(true);
  }

  return (
    <main className="auth">
      <div className="auth-card">
        <a href="/" className="brand auth-brand">
          <img src="/logo-luena.svg" alt="" width={48} height={45} />
          <span>Luena <b>Design</b></span>
        </a>
        <h1>Entrar no portal</h1>
        <p className="muted">Acesso para a equipa e clientes da Luena Design.</p>

        <form onSubmit={onSubmit} className="auth-form">
          <label>
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            Palavra-passe
            <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          {resetSent && <p className="auth-ok" role="status">Se o email estiver registado, receberá um link para definir a palavra-passe.</p>}
          <button type="submit" className="btn btn-primary" disabled={loading}>
            {loading ? "A entrar…" : "Entrar"}
          </button>
          <button type="button" className="auth-link" onClick={onReset}>Esqueci-me da palavra-passe</button>
        </form>

        <p className="auth-foot muted">
          Ainda não tem conta? As contas são criadas pela administração da Luena Design.
          Para pedidos e orçamentos, <a href="https://wa.me/244944692292">fale connosco no WhatsApp</a>.
        </p>
      </div>
    </main>
  );
}
