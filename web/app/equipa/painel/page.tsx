"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";

// Painel inicial da equipa. Perfis, secções e permissões (RLS) chegam na Fase 1.
const areas = [
  { t: "Encomendas", d: "Encomendas provisórias, validação e estados." },
  { t: "Produção", d: "Roteiros por secção, tarefas e progresso." },
  { t: "Clientes e leads", d: "Pedidos vindos do WhatsApp e do email." },
  { t: "Catálogo e preços", d: "Produtos, escalões e histórico de preços." },
  { t: "Materiais e custos", d: "Consumos, custos e margens." },
  { t: "Relatórios", d: "Indicadores e auditoria." },
];

export default function Painel() {
  const router = useRouter();
  const [email, setEmail] = useState<string | null>(null);
  const [role, setRole] = useState<string | null | undefined>(undefined); // undefined = a carregar, null = sem perfil

  useEffect(() => {
    const sb = supabaseBrowser();
    sb.auth.getUser().then(({ data }) => {
      if (!data.user) { router.replace("/equipa"); return; }
      setEmail(data.user.email ?? "");
      sb.from("staff_profiles").select("role, active").eq("user_id", data.user.id).maybeSingle()
        .then(({ data: prof }) => setRole(prof && prof.active ? prof.role : null));
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => {
      if (!session) router.replace("/equipa");
    });
    return () => sub.subscription.unsubscribe();
  }, [router]);

  async function sair() {
    await supabaseBrowser().auth.signOut();
    router.replace("/equipa");
  }

  const ROLE_LABEL: Record<string, string> = { admin: "Administrador", section_lead: "Responsável de secção", employee: "Funcionário" };

  if (email === null || role === undefined) return <main className="staff-loading"><p>A carregar…</p></main>;

  return (
    <div className="staff-app">
      <nav className="staff-nav" aria-label="Menu do portal">
        <div className="staff-nav-brand"><img src="/logo-luena.svg" alt="" width={34} height={32} /><span>Luena Design</span></div>
        <ul>
          <li className="active">Início</li>
          {areas.map((a) => <li key={a.t} aria-disabled="true">{a.t}</li>)}
        </ul>
      </nav>
      <main className="staff-main">
        <header className="staff-top">
          <h1>Início</h1>
          <div className="panel-user"><span>{email}{role ? ` · ${ROLE_LABEL[role] ?? role}` : ""}</span><button className="btn btn-sm btn-ghost" onClick={sair}>Sair</button></div>
        </header>
        {role === null && (
          <p className="auth-error" role="alert">A sua conta ainda não tem perfil atribuído. Contacte a administração.</p>
        )}
        {role !== null && <>
        <p className="staff-intro">O portal está a ser preparado por fases. As áreas abaixo ficam disponíveis à medida que forem concluídas.</p>
        <div className="staff-grid">
          {areas.map((a) => (
            <div className="staff-card" key={a.t}>
              <h3>{a.t}</h3>
              <p>{a.d}</p>
              <span className="staff-badge">Em preparação</span>
            </div>
          ))}
        </div>
        </>}
      </main>
    </div>
  );
}
