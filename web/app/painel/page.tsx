"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";

// Painel inicial. Perfis, secções e permissões (RLS) chegam na Fase 1.
export default function Painel() {
  const router = useRouter();
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    const sb = supabaseBrowser();
    sb.auth.getUser().then(({ data }) => {
      if (!data.user) router.replace("/entrar");
      else setEmail(data.user.email ?? "");
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => {
      if (!session) router.replace("/entrar");
    });
    return () => sub.subscription.unsubscribe();
  }, [router]);

  async function sair() {
    await supabaseBrowser().auth.signOut();
    router.replace("/entrar");
  }

  if (email === null) return <main className="auth"><p className="muted">A carregar…</p></main>;

  return (
    <main className="panel">
      <header className="panel-top">
        <a href="/" className="brand"><img src="/logo-luena.svg" alt="" width={36} height={34} /><span>Luena <b>Design</b></span></a>
        <div className="panel-user"><span className="muted">{email}</span><button className="btn btn-sm btn-ghost" onClick={sair}>Sair</button></div>
      </header>
      <section className="wrap panel-body">
        <h1>Bem-vindo ao portal</h1>
        <p className="muted">O painel de encomendas, produção e clientes está a ser preparado. Em breve verá aqui a área do seu perfil.</p>
        <div className="panel-grid">
          {["Encomendas", "Produção", "Clientes", "Catálogo e preços"].map((t) => (
            <div className="panel-card" key={t}><h3>{t}</h3><p className="muted">Em preparação</p></div>
          ))}
        </div>
      </section>
    </main>
  );
}
