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
import { Financas } from "./financas";
import { Logistica } from "./logistica";
import { Observabilidade } from "./observabilidade";
import { Afiliados } from "./afiliados";

const ROLE_LABEL: Record<string, string> = { admin: "Administrador", section_lead: "Responsável de secção", employee: "Funcionário" };
// Separadores de todos os funcionários e os só do administrador.
const STAFF_TABS = [
  { id: "producao", label: "Produção" },
  { id: "ponto", label: "O meu ponto" },
  { id: "remuneracao", label: "A minha remuneração" },
];
// Áreas do administrador (menu agrupado e cards do Início).
const AREAS: { id: string; title: string; icon: string; desc: string; tabs: { id: string; label: string }[] }[] = [
  { id: "vendas", title: "Vendas", icon: "💬", desc: "Conversas do agente, clientes, propostas visuais e preços.", tabs: [
    { id: "conversas", label: "Conversas" }, { id: "clientes", label: "Clientes" }, { id: "pipeline", label: "Pipeline" },
    { id: "criativos", label: "Criativos" }, { id: "catalogo", label: "Catálogo e preços" }, { id: "consultores", label: "Consultores" }, { id: "afiliados", label: "Afiliados" }] },
  { id: "producao", title: "Encomendas e produção", icon: "🧵", desc: "Encomendas pagas, etapas por secção e prazos.", tabs: [
    { id: "encomendas", label: "Encomendas" }, { id: "producao", label: "Produção" }] },
  { id: "financas", title: "Finanças", icon: "💰", desc: "Comprovativos, entradas e saídas, facturas, extracto, pendentes e investidores.", tabs: [
    { id: "financas", label: "Finanças" }, { id: "pagamentos", label: "Comprovativos" }, { id: "relatorios", label: "Relatórios" }] },
  { id: "logistica", title: "Logística", icon: "📦", desc: "Fornecedores, compras em trânsito, stock e custos de materiais.", tabs: [
    { id: "logistica", label: "Fornecedores e compras" }, { id: "materiais", label: "Stock e materiais" }] },
  { id: "equipa", title: "Equipa", icon: "👥", desc: "Funcionários, assiduidade, salários e avisos do Telegram.", tabs: [
    { id: "equipa", label: "Equipa" }, { id: "salarios", label: "Salários" }, { id: "telegram", label: "Telegram" }] },
  { id: "sistema", title: "Sistema", icon: "🛠️", desc: "Erros, custos do agente e das imagens, automatismos e relatórios do Telegram.", tabs: [
    { id: "observabilidade", label: "Observabilidade" }] },
];
const ADMIN_TABS = [{ id: "inicio", label: "Início" }, ...AREAS.flatMap((a) => a.tabs).filter((t) => t.id !== "producao")];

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
  const current = [...tabs, ...AREAS.flatMap((a) => a.tabs)].find((t) => t.id === tab)?.label ?? "Portal";

  return (
    <div className="staff-app">
      <nav className="staff-nav" aria-label="Menu do portal">
        <div className="staff-nav-brand"><img src="/logo-luena.svg" alt="" width={34} height={32} /><span>Luena Design</span></div>
        {isAdmin ? (
          <>
            <ul><li className={tab === "inicio" ? "active" : ""}><button onClick={() => setTab("inicio")}>Início</button></li></ul>
            {AREAS.map((a) => (
              <div key={a.id} className="staff-nav-group">
                <p>{a.title}</p>
                <ul>{a.tabs.map((t) => <li key={t.id} className={tab === t.id ? "active" : ""}><button onClick={() => setTab(t.id)}>{t.label}</button></li>)}</ul>
              </div>
            ))}
            <div className="staff-nav-group"><p>Pessoal</p><ul>{STAFF_TABS.filter((t) => t.id !== "producao").map((t) => <li key={t.id} className={tab === t.id ? "active" : ""}><button onClick={() => setTab(t.id)}>{t.label}</button></li>)}</ul></div>
          </>
        ) : (
          <ul>
            {tabs.map((t) => (
              <li key={t.id} className={tab === t.id ? "active" : ""}><button onClick={() => setTab(t.id)}>{t.label}</button></li>
            ))}
          </ul>
        )}
      </nav>
      <main className="staff-main">
        <header className="staff-top">
          <h1>{current}</h1>
          <div className="panel-user"><span>{me.email}{role ? ` · ${ROLE_LABEL[role] ?? role}` : ""}</span><button className="btn btn-sm btn-ghost" onClick={sair}>Sair</button></div>
        </header>

        {role === null && <p className="auth-error" role="alert">A sua conta ainda não tem perfil atribuído. Contacte a administração.</p>}

        {isAdmin && tab === "inicio" && (
          <>
            <div className="area-grid">
              {AREAS.map((a) => (
                <section key={a.id} className="area-card">
                  <h2><span aria-hidden="true">{a.icon}</span> {a.title}</h2>
                  <p>{a.desc}</p>
                  <div className="area-links">{a.tabs.map((t) => <button key={t.id} className="btn btn-sm btn-ghost" onClick={() => setTab(t.id)}>{t.label}</button>)}</div>
                </section>
              ))}
            </div>
            <h2 className="area-sub">Canal comercial (WhatsApp e email)</h2>
            <Overview sb={sb} go={setTab} />
          </>
        )}
        {isAdmin && tab === "observabilidade" && <Observabilidade sb={sb} />}
        {isAdmin && tab === "financas" && <Financas sb={sb} me={me} />}
        {isAdmin && tab === "logistica" && <Logistica sb={sb} me={me} goStock={() => setTab("materiais")} />}
        {isAdmin && tab === "conversas" && <Conversations sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "clientes" && <Customers sb={sb} me={me} focusId={focusCustomer} />}
        {isAdmin && tab === "pipeline" && <Pipeline sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "telegram" && <TelegramRecipients sb={sb} />}
        {isAdmin && tab === "criativos" && <Criativos sb={sb} me={me} openCustomer={openCustomer} />}
        {isAdmin && tab === "catalogo" && <Catalogo sb={sb} />}
        {isAdmin && tab === "encomendas" && <Encomendas sb={sb} openCustomer={openCustomer} />}
        {isAdmin && tab === "consultores" && <Consultores sb={sb} openCustomer={openCustomer} />}
        {isAdmin && tab === "afiliados" && <Afiliados sb={sb} openCustomer={openCustomer} />}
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
