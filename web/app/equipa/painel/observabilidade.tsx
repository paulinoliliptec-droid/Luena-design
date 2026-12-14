"use client";
// Observabilidade (só administração): erros do sistema, custos do agente (créditos, USD, tokens),
// imagens geradas, saúde dos automatismos e relatórios do Telegram.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { staffApi } from "./producao";
import type { WaHealth } from "@/lib/observe-whatsapp";

type Err = { id: number; source: string; message: string; detail: Record<string, unknown> | null; count: number; first_at: string; last_at: string; resolved_at: string | null };
type Conv = { started_at: string | null; usage: { credits: number | null; usd: number | null; llm_usd: number | null; tokens_in: number; tokens_cached: number; tokens_out: number; tool_errors: number; model: string | null } | null };
const when = (s: string) => new Date(s).toLocaleString("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Luanda" });
const usd = (n: number) => `${n.toFixed(2).replace(".", ",")} USD`;
const nf = (n: number) => Math.round(n).toLocaleString("pt-PT");
const day = (iso: string) => new Date(new Date(iso).getTime() + 3_600_000).toISOString().slice(0, 10);

export function Observabilidade({ sb }: { sb: SupabaseClient }) {
  const [errs, setErrs] = useState<Err[] | null>(null);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [muse, setMuse] = useState<{ ok: boolean; created_at: string }[]>([]);
  const [health, setHealth] = useState<{ lastSync: string | null; outbox: number; outboxNext: string | null }>({ lastSync: null, outbox: 0, outboxNext: null });
  const [el, setEl] = useState<{ tier: string | null; used: number | null; limit: number | null; reset_unix: number | null } | null | undefined>(undefined);
  const [wa, setWa] = useState<WaHealth | null | undefined>(undefined);
  const [showResolved, setShowResolved] = useState(false);
  const [report, setReport] = useState<{ p: string; text: string } | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [rls, setRls] = useState<{ ran_at: string; passed: number; failed: number; results: { grupo: string; teste: string; ok: boolean; detalhe: string }[] } | null>(null);
  const [showRls, setShowRls] = useState(false);

  const load = useCallback(async () => {
    const since = new Date(Date.now() - 31 * 86_400_000).toISOString();
    const [e, c, m, last, ob] = await Promise.all([
      sb.from("app_errors").select("*").order("last_at", { ascending: false }).limit(200),
      sb.from("agent_conversations").select("started_at, usage").gte("started_at", since).limit(5000),
      sb.from("usage_events").select("ok, created_at").eq("service", "muse_image").gte("created_at", since),
      sb.from("agent_conversations").select("updated_at").order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      sb.from("telegram_outbox").select("deliver_after", { count: "exact" }).is("sent_at", null).order("deliver_after").limit(1),
    ]);
    setErrs((e.data as Err[]) ?? []); setConvs((c.data as Conv[]) ?? []); setMuse(m.data ?? []);
    setHealth({ lastSync: last.data?.updated_at ?? null, outbox: ob.count ?? 0, outboxNext: ob.data?.[0]?.deliver_after ?? null });
    staffApi(sb, "/api/observabilidade", {}).then((r) => { setEl(r.ok ? r.data.elevenlabs : null); setWa(r.ok ? r.data.whatsapp : null); });
    sb.from("rls_test_runs").select("ran_at, passed, failed, results").order("ran_at", { ascending: false }).limit(1).maybeSingle().then(({ data }) => setRls(data as any));
  }, [sb]);
  useEffect(() => { load(); }, [load]);

  async function resolve(e: Err) {
    const { error } = await sb.from("app_errors").update({ resolved_at: new Date().toISOString() }).eq("id", e.id);
    setMsg(error ? { ok: false, text: "Não foi possível." } : { ok: true, text: "Marcado como resolvido. Se voltar a acontecer, aparece de novo." });
    load();
  }
  async function preview(p: string, send = false) {
    setMsg(null);
    const r = await staffApi(sb, "/api/relatorios/telegram", { periodo: p, action: send ? "send" : "preview" });
    if (!r.ok) { setMsg({ ok: false, text: r.data.error ?? "Não foi possível gerar o relatório." }); return; }
    setReport({ p, text: r.data.text });
    if (send) setMsg({ ok: true, text: `Relatório enviado para ${r.data.sent} ${r.data.sent === 1 ? "pessoa" : "pessoas"} no Telegram.` });
  }

  if (!errs) return <p className="staff-note">A carregar…</p>;
  const today = day(new Date().toISOString());
  const month = today.slice(0, 7);
  const tot = (list: Conv[]) => list.reduce((s, c) => ({
    n: s.n + 1, usd: s.usd + Number(c.usage?.usd ?? 0), credits: s.credits + Number(c.usage?.credits ?? 0),
    tokens: s.tokens + Number(c.usage?.tokens_in ?? 0) + Number(c.usage?.tokens_cached ?? 0) + Number(c.usage?.tokens_out ?? 0), toolErr: s.toolErr + Number(c.usage?.tool_errors ?? 0),
  }), { n: 0, usd: 0, credits: 0, tokens: 0, toolErr: 0 });
  const withUsage = convs.filter((c) => c.started_at && c.usage);
  const tToday = tot(withUsage.filter((c) => day(c.started_at!) === today));
  const tMonth = tot(withUsage.filter((c) => day(c.started_at!).startsWith(month)));
  const days = [...Array(14)].map((_, i) => day(new Date(Date.now() - i * 86_400_000).toISOString()));
  const perDay = days.map((d) => ({ d, ...tot(withUsage.filter((c) => day(c.started_at!) === d)), muse: muse.filter((m) => day(m.created_at) === d).length }));
  const maxUsd = Math.max(0.01, ...perDay.map((x) => x.usd));
  const open = errs.filter((e) => !e.resolved_at);
  const shown = showResolved ? errs : open;
  const syncLate = !health.lastSync || Date.now() - new Date(health.lastSync).getTime() > 6 * 3_600_000;

  return (
    <div className="rh">
      {msg && <p className={msg.ok ? "clock-ok" : "auth-error"} role="status">{msg.text}</p>}
      <div className="kpi-grid">
        <div className={`kpi kpi-static ${open.length ? "kpi-alert" : ""}`}><span>Erros por resolver</span><strong>{open.length}</strong></div>
        <div className="kpi kpi-static"><span>Agente hoje</span><strong>{usd(tToday.usd)}</strong><small>{tToday.n} conversas · {nf(tToday.credits)} créditos</small></div>
        <div className="kpi kpi-static"><span>Agente este mês</span><strong>{usd(tMonth.usd)}</strong><small>{tMonth.n} conversas · média {usd(tMonth.n ? tMonth.usd / tMonth.n : 0)}</small></div>
        <div className="kpi kpi-static"><span>Tokens este mês</span><strong>{nf(tMonth.tokens)}</strong><small>{tMonth.toolErr ? `${tMonth.toolErr} erros de ferramentas` : "sem erros de ferramentas"}</small></div>
        <div className="kpi kpi-static"><span>Saldo ElevenLabs</span><strong>{el === undefined ? "…" : el?.limit ? `${Math.round(100 * (1 - (el.used ?? 0) / el.limit))}% livre` : "—"}</strong><small>{el?.limit ? `${nf(el.used ?? 0)} de ${nf(el.limit)} créditos${el.reset_unix ? ` · renova a ${new Date(el.reset_unix * 1000).toLocaleDateString("pt-PT")}` : ""}` : "sem chave da API"}</small></div>
        <div className={`kpi kpi-static ${wa && (wa.equipa.falhas + wa.clientes.falhas) ? "kpi-alert" : ""}`}><span>WhatsApp (30 dias)</span><strong>{wa === undefined ? "…" : wa ? `${wa.equipa.falhas + wa.clientes.falhas} falhas` : "—"}</strong><small>{wa ? `equipa ${wa.equipa.enviados}/${wa.equipa.total} · clientes ${wa.clientes.enviados}/${wa.clientes.total - wa.clientes.saltados} enviados` : "sem dados"}</small></div>
        <div className="kpi kpi-static"><span>Imagens Muse (mês)</span><strong>{muse.filter((m) => day(m.created_at).startsWith(month)).length}</strong><small>{muse.filter((m) => !m.ok).length} falharam (30 dias)</small></div>
      </div>

      <section className="rh-panel">
        <h2>Saúde dos automatismos</h2>
        <ul className="obs-health">
          <li className={syncLate ? "bad" : "ok"}>Importação de conversas: {health.lastSync ? `última a ${when(health.lastSync)}` : "nunca"}{syncLate ? " · verificar (corre a cada 5 min quando há conversas)" : ""}</li>
          <li className={!rls || rls.failed || Date.now() - new Date(rls.ran_at).getTime() > 36 * 3_600_000 ? "bad" : "ok"}>
            Testes de permissões: {rls ? `${rls.passed} passaram${rls.failed ? `, ${rls.failed} FALHARAM` : ""} · último a ${when(rls.ran_at)}` : "ainda não correram"}{" "}
            {rls && <button className="link-btn" onClick={() => setShowRls(!showRls)}>{showRls ? "esconder" : "ver detalhe"}</button>}
          </li>
          <li className="ok">Avisos fora do horário à espera: {health.outbox}{health.outboxNext ? ` · saem a ${when(health.outboxNext)}` : ""}</li>
        </ul>
        {showRls && rls && (
          <ul className="rh-events">
            {rls.results.map((x, i) => <li key={i}>{x.ok ? "✅" : "❌"} {x.teste}{x.detalhe && !x.ok ? <small> · {x.detalhe}</small> : null}</li>)}
          </ul>
        )}
        <p className="staff-note">Os testes de permissões correm todos os dias às 6h: simulam um visitante anónimo, o administrador, um funcionário, um responsável de secção e um administrador desactivado, e confirmam que cada um só vê e altera o que lhe é permitido. Os dados de teste são apagados no fim.</p>
      </section>

      <section className="rh-panel">
        <h2>WhatsApp: avisos à equipa e aos clientes (30 dias)</h2>
        {wa === undefined ? <p className="staff-note">A carregar…</p> : !wa ? <p className="staff-note">Sem dados.</p> : (<>
          <ul className="obs-health">
            <li className={wa.equipa.falhas ? "bad" : "ok"}>Equipa: {wa.equipa.enviados} enviados de {wa.equipa.total}{Object.entries(wa.equipa.porEstado).length ? ` · ${Object.entries(wa.equipa.porEstado).map(([k, v]) => `${k} ${v}`).join(" · ")}` : ""}</li>
            <li className={wa.clientes.falhas ? "bad" : "ok"}>Clientes: {wa.clientes.enviados} enviados, {wa.clientes.falhas} falhados, {wa.clientes.saltados} não enviados de propósito (modo teste, opt-out, modelo inactivo ou agrupado)</li>
          </ul>
          {wa.falhas.length === 0 ? <p className="staff-note">Sem falhas. 👍</p> : (
            <div className="rh-scroll"><table className="rh-table">
              <thead><tr><th>Quando</th><th>Onde</th><th>Modelo</th><th>Estado</th><th>Motivo</th><th>Destino</th></tr></thead>
              <tbody>{wa.falhas.map((f, i) => (
                <tr key={i}><td>{when(f.at)}</td><td>{f.onde}</td><td><code>{f.modelo ?? "—"}</code></td><td>{f.estado}</td>
                  <td className="fin-desc"><code className="obs-msg">{f.motivo ?? "—"}</code></td><td>{f.destino ?? "—"}</td></tr>
              ))}</tbody>
            </table></div>
          )}
          <p className="staff-note">Cada falha também aparece em «Erros e falhas» (onde: «whatsapp equipa» ou «whatsapp cliente»), com o motivo da Meta ou da ElevenLabs. Nada é reenviado sozinho: um aviso falhado à equipa segue pelo Telegram ou fica pendente com alerta à administração.</p>
        </>)}
      </section>

      <section className="rh-panel">
        <h2>Custos do agente por dia (últimos 14 dias)</h2>
        <div className="rh-scroll"><table className="rh-table">
          <thead><tr><th>Dia</th><th>Conversas</th><th>Custo</th><th></th><th>Créditos</th><th>Tokens</th><th>Imagens</th></tr></thead>
          <tbody>{perDay.map((x) => (
            <tr key={x.d}><td>{x.d.split("-").reverse().join("/")}</td><td>{x.n}</td><td>{usd(x.usd)}</td>
              <td className="obs-bar"><span style={{ width: `${Math.round((x.usd / maxUsd) * 100)}%` }} /></td>
              <td>{nf(x.credits)}</td><td>{nf(x.tokens)}</td><td>{x.muse}</td></tr>
          ))}</tbody>
        </table></div>
        <p className="staff-note">Custos lidos de cada conversa na ElevenLabs (modelo, tokens e créditos). As imagens Muse contam-se aqui; o preço por imagem vê-se na conta da Meta.</p>
      </section>

      <section className="rh-panel">
        <h2>Erros e falhas</h2>
        <label><input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} /> Mostrar resolvidos</label>
        {shown.length === 0 ? <p className="staff-note">Sem erros registados. 👍</p> : (
          <div className="rh-scroll"><table className="rh-table">
            <thead><tr><th>Onde</th><th>Erro</th><th>Vezes</th><th>Primeira</th><th>Última</th><th></th></tr></thead>
            <tbody>{shown.map((e) => (
              <tr key={e.id} className={e.resolved_at ? "cat-off" : ""}>
                <td>{e.source}</td><td className="fin-desc"><code className="obs-msg">{e.message}</code>{e.detail ? <small><br />{JSON.stringify(e.detail).slice(0, 200)}</small> : null}</td>
                <td>{e.count}</td><td>{when(e.first_at)}</td><td>{when(e.last_at)}</td>
                <td>{!e.resolved_at && <button className="btn btn-sm btn-ghost" onClick={() => resolve(e)}>Resolvido</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </section>

      <section className="rh-panel">
        <h2>Relatórios no Telegram</h2>
        <p className="staff-note">Saem sozinhos para quem tem «Relatórios» marcado em Equipa → Telegram: <b>dia</b> às 17h (segunda a sábado; o de segunda inclui o domingo), <b>semana</b> ao sábado às 17h15 e <b>mês</b> no dia 1 às 8h (mês anterior).</p>
        <div className="esc-actions">
          {[["dia", "Dia"], ["semana", "Semana"], ["mes", "Mês anterior"]].map(([p, l]) => <button key={p} className="btn btn-sm btn-ghost" onClick={() => preview(p)}>Ver {l.toLowerCase()}</button>)}
          {report && <button className="btn btn-sm btn-primary" onClick={() => confirm("Enviar este relatório agora no Telegram?") && preview(report.p, true)}>Enviar agora</button>}
        </div>
        {report && <pre className="obs-report">{report.text.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")}</pre>}
      </section>
    </div>
  );
}
