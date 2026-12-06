"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";
import { Conversations, Customers, Overview, Pipeline, TelegramRecipients } from "./crm";

const ROLE_LABEL: Record<string, string> = { admin: "Administrador", section_lead: "Responsável de secção", employee: "Funcionário" };
const TABS = [
  { id: "inicio", label: "Início" },
  { id: "conversas", label: "Conversas" },
  { id: "clientes", label: "Clientes" },
  { id: "pipeline", label: "Pipeline" },
  { id: "telegram", label: "Telegram" },
] as const;
const SOON = ["Encomendas", "Produção", "Catálogo e preços", "Materiais e custos", "Relatórios"];

export default function Painel() {
  const router = useRouter();
  const sb = supabaseBrowser();
  const [me, setMe] = useState<{ id: string; email: string } | null>(null);
  const [role, setRole] = useState<string | null | undefined>(undefined); // undefined = a carregar, null = sem perfil
  const [tab, setTab] = useState<string>("inicio");
  const [focusCustomer, setFocusCustomer] = useState<string | null>(null);

  useEffect(() => {
    sb.auth.getUser().then(({ data }) => {
      if (!data.user) { router.replace("/equipa"); return; }
      setMe({ id: data.user.id, email: data.user.email ?? "" });
      sb.from("staff_profiles").select("role, active").eq("user_id", data.user.id).maybeSingle()
        .then(({ data: prof }) => setRole(prof && prof.active ? prof.role : null));
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => { if (!session) router.replace("/equipa"); });
    return () => sub.subscription.unsubscribe();
  }, [router, sb]);

  async function sair() { await sb.auth.signOut(); router.replace("/equipa"); }
  const openCustomer = (id: string) => { setFocusCustomer(id); setTab("clientes"); };

  if (!me || role === undefined) return <main className="staff-loading"><p>A carregar…</p></main>;
  const isAdmin = role === "admin";
  const current = TABS.find((t) => t.id === tab)?.label ?? "Início";

  return (
    <div className="staff-app">
      <nav className="staff-nav" aria-label="Menu do portal">
        <div className="staff-nav-brand"><img src="/logo-luena.svg" alt="" width={34} height={32} /><span>Luena Design</span></div>
        <ul>
          {(isAdmin ? TABS : TABS.slice(0, 1)).map((t) => (
            <li key={t.id} className={tab === t.id ? "active" : ""}><button onClick={() => setTab(t.id)}>{t.label}</button></li>
          ))}
          {SOON.map((s) => <li key={s} aria-disabled="true"><span>{s}</span></li>)}
        </ul>
      </nav>
      <main className="staff-main">
        <header className="staff-top">
          <h1>{current}</h1>
          <div className="panel-user"><span>{me.email}{role ? ` · ${ROLE_LABEL[role] ?? role}` : ""}</span><button className="btn btn-sm btn-ghost" onClick={sair}>Sair</button></div>
        </header>

        {role === null && <p className="auth-error" role="alert">A sua conta ainda não tem perfil atribuído. Contacte a administração.</p>}
        {role !== null && !isAdmin && <p className="staff-intro">As áreas da sua secção ficam disponíveis em breve.</p>}

        {isAdmin && tab === "inicio" && <><p className="staff-intro">Resumo do canal comercial (WhatsApp e email).</p><Overview sb={sb} go={setTab} /></>}
        {isAdmin && tab === "conversas" && <Conversations sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "clientes" && <Customers sb={sb} me={me} focusId={focusCustomer} />}
        {isAdmin && tab === "pipeline" && <Pipeline sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "telegram" && <TelegramRecipients sb={sb} />}
      </main>
    </div>
  );
}
