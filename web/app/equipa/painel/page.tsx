"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase-browser";
import { Conversations, Customers, Overview, Pipeline, TelegramRecipients } from "./crm";
import { Assiduidade, Equipa, Remuneracao, Salarios } from "./rh";
import { Pagamentos } from "./pagamentos";
import { Consultores } from "./consultores";
import { Encomendas } from "./encomendas";
import { Catalogo } from "./catalogo";
import { Criativos } from "./criativos";
import { Producao } from "./producao";
import { Materiais } from "./materiais";
import { Relatorios } from "./relatorios";

const ROLE_LABEL: Record<string, string> = { admin: "Administrador", section_lead: "Responsável de secção", employee: "Funcionário" };
// Separadores de todos os funcionários e os só do administrador.
const STAFF_TABS = [
  { id: "producao", label: "Produção" },
  { id: "ponto", label: "O meu ponto" },
  { id: "remuneracao", label: "A minha remuneração" },
];
const ADMIN_TABS = [
  { id: "inicio", label: "Início" },
  { id: "conversas", label: "Conversas" },
  { id: "clientes", label: "Clientes" },
  { id: "pipeline", label: "Pipeline" },
  { id: "pagamentos", label: "Pagamentos" },
  { id: "encomendas", label: "Encomendas" },
  { id: "materiais", label: "Materiais e custos" },
  { id: "relatorios", label: "Relatórios" },
  { id: "catalogo", label: "Catálogo e preços" },
  { id: "criativos", label: "Criativos" },
  { id: "consultores", label: "Consultores" },
  { id: "equipa", label: "Equipa" },
  { id: "salarios", label: "Salários" },
  { id: "telegram", label: "Telegram" },
];

export default function Painel() {
  const router = useRouter();
  const sb = supabaseBrowser();
  const [me, setMe] = useState<{ id: string; email: string } | null>(null);
  const [role, setRole] = useState<string | null | undefined>(undefined); // undefined = a carregar, null = sem perfil
  const [tab, setTab] = useState<string>("");
  const [focusCustomer, setFocusCustomer] = useState<string | null>(null);

  useEffect(() => {
    sb.auth.getUser().then(({ data }) => {
      if (!data.user) { router.replace("/equipa"); return; }
      setMe({ id: data.user.id, email: data.user.email ?? "" });
      sb.from("staff_profiles").select("role, active").eq("user_id", data.user.id).maybeSingle()
        .then(({ data: prof }) => {
          const r = prof && prof.active ? prof.role : null;
          setRole(r);
          setTab(r === "admin" ? "inicio" : r ? "producao" : "ponto");
        });
    });
    const { data: sub } = sb.auth.onAuthStateChange((_e, session) => { if (!session) router.replace("/equipa"); });
    return () => sub.subscription.unsubscribe();
  }, [router, sb]);

  async function sair() { await sb.auth.signOut(); router.replace("/equipa"); }
  const openCustomer = (id: string) => { setFocusCustomer(id); setTab("clientes"); };

  if (!me || role === undefined) return <main className="staff-loading"><p>A carregar…</p></main>;
  const isAdmin = role === "admin";
  const tabs = role === null ? [] : isAdmin ? [...ADMIN_TABS, ...STAFF_TABS] : STAFF_TABS;
  const current = tabs.find((t) => t.id === tab)?.label ?? "Portal";

  return (
    <div className="staff-app">
      <nav className="staff-nav" aria-label="Menu do portal">
        <div className="staff-nav-brand"><img src="/logo-luena.svg" alt="" width={34} height={32} /><span>Luena Design</span></div>
        <ul>
          {tabs.map((t) => (
            <li key={t.id} className={tab === t.id ? "active" : ""}><button onClick={() => setTab(t.id)}>{t.label}</button></li>
          ))}
        </ul>
      </nav>
      <main className="staff-main">
        <header className="staff-top">
          <h1>{current}</h1>
          <div className="panel-user"><span>{me.email}{role ? ` · ${ROLE_LABEL[role] ?? role}` : ""}</span><button className="btn btn-sm btn-ghost" onClick={sair}>Sair</button></div>
        </header>

        {role === null && <p className="auth-error" role="alert">A sua conta ainda não tem perfil atribuído. Contacte a administração.</p>}

        {isAdmin && tab === "inicio" && <><p className="staff-intro">Resumo do canal comercial (WhatsApp e email).</p><Overview sb={sb} go={setTab} /></>}
        {isAdmin && tab === "conversas" && <Conversations sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "clientes" && <Customers sb={sb} me={me} focusId={focusCustomer} />}
        {isAdmin && tab === "pipeline" && <Pipeline sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "telegram" && <TelegramRecipients sb={sb} />}
        {isAdmin && tab === "criativos" && <Criativos sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "catalogo" && <Catalogo sb={sb} />}
        {isAdmin && tab === "encomendas" && <Encomendas sb={sb} openCustomer={openCustomer} />}
        {isAdmin && tab === "consultores" && <Consultores sb={sb} openCustomer={openCustomer} />}
        {isAdmin && tab === "pagamentos" && <Pagamentos sb={sb} openCustomer={openCustomer} />}
        {isAdmin && tab === "equipa" && <Equipa sb={sb} me={me} />}
        {isAdmin && tab === "salarios" && <Salarios sb={sb} me={me} />}
        {role !== null && tab === "producao" && <Producao sb={sb} />}
        {isAdmin && tab === "materiais" && <Materiais sb={sb} />}
        {isAdmin && tab === "relatorios" && <Relatorios sb={sb} />}
        {role !== null && tab === "ponto" && <Assiduidade sb={sb} userId={me.id} me={me} canClock adminTools={false} />}
        {role !== null && tab === "remuneracao" && <Remuneracao sb={sb} userId={me.id} />}
      </main>
    </div>
  );
}
