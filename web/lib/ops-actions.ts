// Acções feitas a partir do botão do modelo WhatsApp (/equipa/a/<token>). Mesmas regras dos botões do Telegram:
// as permissões são lidas de novo a cada acção (flags da pessoa que recebeu o aviso).
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideProof, type Proof } from "./payments.ts";
import { afterProofValidated, decideProvisional, parseFee, setDeliveryFee, setOrderStatus } from "./orders.ts";
import { actOnTask, tgMayAct } from "./production.ts";
import { updateEscalation } from "./escalations.ts";
import { whoFor, type ActionLink, type OpsKind, type Who } from "./ops-channel.ts";

export type ActionId = "tsk_start" | "tsk_done" | "pay_ok" | "pay_no" | "ord_val" | "ord_rej" | "esc_take" | "esc_done" | "ord_done" | "fee";

export const KIND_TITLE: Record<OpsKind, string> = {
  etapa: "Etapa de produção", comprovativo: "Comprovativo de pagamento", provisoria: "Encomenda provisória",
  consultor: "Cliente precisa de consultor", pronta: "Encomenda pronta", taxa: "Taxa de entrega",
  alerta: "Aviso", relatorio: "Relatório",
};

/** Quem pode fazer cada acção (igual ao webhook do Telegram). */
export function mayDo(action: ActionId, who: Who | null, taskDept: string | null = null): boolean {
  if (!who || who.status !== "approved") return false;
  switch (action) {
    case "tsk_start": case "tsk_done": return tgMayAct(who, taskDept);
    case "esc_take": case "esc_done": return who.notify_handoff;
    default: return who.notify_payments; // pagamentos, validação, entregue e taxa: administração
  }
}

export type View = { title: string; status: string | null; actions: { id: ActionId; label: string; primary?: boolean }[]; fee?: boolean; dept?: string | null };

/** Estado actual do alvo e as acções possíveis agora. */
export async function viewFor(supa: SupabaseClient, l: ActionLink): Promise<View> {
  const title = KIND_TITLE[l.kind];
  if (l.kind === "etapa" && l.target_id) {
    const { data: t } = await supa.from("production_tasks").select("status, label, department, blocked").eq("id", l.target_id).maybeSingle();
    if (!t) return { title, status: "Etapa não encontrada.", actions: [] };
    const actions: View["actions"] = t.blocked ? [] : t.status === "pendente" ? [{ id: "tsk_start", label: `▶️ Iniciar ${t.label}` }, { id: "tsk_done", label: "✅ Concluir", primary: true }]
      : t.status === "em_curso" ? [{ id: "tsk_done", label: `✅ Concluir ${t.label}`, primary: true }] : [];
    return { title, status: t.blocked ? "Bloqueada" : t.status === "concluida" ? "Concluída" : t.status === "em_curso" ? "Em curso" : "Por iniciar", actions, dept: t.department };
  }
  if (l.kind === "comprovativo" && l.target_id) {
    const { data: p } = await supa.from("payment_proofs").select("status, reviewed_by").eq("id", l.target_id).maybeSingle();
    if (!p) return { title, status: "Comprovativo não encontrado.", actions: [] };
    return { title, status: p.status === "pendente" ? "Por validar" : `${p.status} por ${p.reviewed_by ?? "—"}`,
      actions: p.status === "pendente" ? [{ id: "pay_ok", label: "✅ Validar pagamento", primary: true }, { id: "pay_no", label: "❌ Rejeitar" }] : [] };
  }
  if ((l.kind === "provisoria" || l.kind === "pronta" || l.kind === "taxa") && l.target_id) {
    const { data: o } = await supa.from("orders").select("status, delivery_fee_kz, delivery_method").eq("id", l.target_id).maybeSingle();
    if (!o) return { title, status: "Encomenda não encontrada.", actions: [] };
    if (l.kind === "provisoria") return { title, status: o.status === "provisoria" ? "Por validar" : o.status,
      actions: o.status === "provisoria" ? [{ id: "ord_val", label: "✅ Validar encomenda", primary: true }, { id: "ord_rej", label: "❌ Recusar" }] : [] };
    if (l.kind === "pronta") return { title, status: o.status === "pronta" ? "Pronta: ligar ao cliente" : o.status,
      actions: o.status === "pronta" ? [{ id: "ord_done", label: "✅ Entregue / levantada", primary: true }] : [] };
    return { title, status: o.delivery_fee_kz != null ? `Taxa definida: ${o.delivery_fee_kz} Kz` : "Taxa por definir", actions: [], fee: o.delivery_method === "domicilio" && o.status !== "cancelada" };
  }
  if (l.kind === "consultor" && l.target_id) {
    const { data: e } = await supa.from("escalations").select("status, taken_by").eq("id", l.target_id).maybeSingle();
    if (!e) return { title, status: "Escalada não encontrada.", actions: [] };
    const actions: View["actions"] = e.status === "aberta" ? [{ id: "esc_take", label: "📞 Eu trato / vou ligar", primary: true }, { id: "esc_done", label: "✅ Resolvido" }]
      : e.status !== "resolvida" ? [{ id: "esc_done", label: "✅ Resolvido", primary: true }] : [];
    return { title, status: e.status === "aberta" ? "Por atribuir" : e.status === "resolvida" ? "Resolvida" : `Com ${e.taken_by ?? "—"}`, actions };
  }
  return { title, status: null, actions: [] };
}

/** Executa a acção. Devolve a mensagem a mostrar. */
export async function runAction(supa: SupabaseClient, l: ActionLink, action: ActionId, origin: string, feeText?: string | null): Promise<{ ok: boolean; message: string }> {
  const who = await whoFor(supa, l.recipient_ref);
  const view = await viewFor(supa, l);
  const allowedHere = action === "fee" ? !!view.fee : view.actions.some((a) => a.id === action);
  if (!allowedHere) return { ok: false, message: "Esta acção já não está disponível (alguém já tratou ou o estado mudou)." };
  if (!mayDo(action, who, view.dept ?? null)) return { ok: false, message: "Sem permissão para esta acção. Fale com a administração." };
  const actor = `${who!.name ?? l.recipient_name ?? "Equipa"} (WhatsApp)`;
  const id = l.target_id!;
  let res: { ok: boolean; message: string };
  switch (action) {
    case "tsk_start": case "tsk_done": {
      const r = await actOnTask(supa, id, action === "tsk_start" ? "start" : "done", actor, origin);
      res = !r.ok ? { ok: false, message: r.reason } : { ok: true, message: action === "tsk_start" ? `${r.code}: «${r.task.label}» iniciada.` : r.next ? `${r.code}: concluída. Avisada a etapa «${r.next.label}».` : `${r.code}: produção terminada. Encomenda pronta.` };
      break;
    }
    case "pay_ok": case "pay_no": {
      const r = await decideProof(supa, id, action === "pay_ok", actor);
      if (!r.ok) res = { ok: false, message: r.reason === "already_decided" ? `Já foi decidido: ${r.proof?.status} por ${r.proof?.reviewed_by ?? "—"}.` : "Comprovativo não encontrado." };
      else if (action === "pay_ok") {
        const a = await afterProofValidated(supa, r.proof as Proof, origin, actor);
        res = { ok: true, message: a.order ? `Validado. Encomenda ${a.order.code} criada; produção avisada (${a.productionNotified}).` : "Validado." };
      } else res = { ok: true, message: "Comprovativo rejeitado." };
      break;
    }
    case "ord_val": case "ord_rej": {
      const r = await decideProvisional(supa, id, action === "ord_val", actor, origin);
      res = !r.ok ? { ok: false, message: r.reason } : { ok: true, message: action === "ord_val" ? (r.autoSent ? `${r.order.code} validada. Cliente avisado no WhatsApp.` : `${r.order.code} validada. Envie os dados de pagamento ao cliente.`) : `${r.order.code} recusada.` };
      break;
    }
    case "ord_done": {
      const r = await setOrderStatus(supa, id, "entregue", actor, origin);
      res = r.ok ? { ok: true, message: `${r.order.code}: entregue.` } : { ok: false, message: r.reason };
      break;
    }
    case "esc_take": case "esc_done": {
      const r = await updateEscalation(supa, id, action === "esc_take" ? "take" : "done", actor);
      res = r.ok ? { ok: true, message: action === "esc_take" ? "Ficou consigo. Ligue ao cliente." : "Marcado como resolvido." } : { ok: false, message: r.reason };
      break;
    }
    case "fee": {
      const fee = parseFee(feeText ?? "");
      if (fee === null) return { ok: false, message: "Escreva só o valor, por exemplo: 5000" };
      const o = await setDeliveryFee(supa, l.target_code ?? "", fee, actor);
      res = o ? { ok: true, message: `Taxa de entrega de ${o.code} definida.` } : { ok: false, message: "Não encontrei a encomenda com entrega ao domicílio." };
      break;
    }
  }
  const { data: u } = await supa.from("ops_action_links").select("uses").eq("id", l.id).maybeSingle();
  await supa.from("ops_action_links").update({ last_used_at: new Date().toISOString(), uses: Number(u?.uses ?? 0) + 1 }).eq("id", l.id);
  await supa.from("audit_logs").insert({ actor, action: `ops_whatsapp.${action}`, target: l.target_code ?? String(l.target_id ?? ""), details: { link: l.id, ok: res.ok } });
  return res;
}


// ---------------- Ficheiros do comprovativo na página da acção ----------------

/** Validade dos links assinados das imagens do comprovativo na página do botão WhatsApp (decisão do Garcia, 14/12: 24 h). */
export const PROOF_URL_TTL_S = 24 * 60 * 60;

/** Caminhos do Storage válidos (sem «..» nem caminhos absolutos) e o tipo de cada um. */
export function proofFileKinds(paths: unknown): { path: string; pdf: boolean }[] {
  if (!Array.isArray(paths)) return [];
  return paths
    .filter((x): x is string => typeof x === "string" && x.length > 0 && x.length < 300 && !x.startsWith("/") && !x.includes(".."))
    .map((path) => ({ path, pdf: path.toLowerCase().endsWith(".pdf") }));
}

/** Links assinados (24 h) para os ficheiros do comprovativo deste aviso. Só para avisos de comprovativo com alvo. */
export async function proofFilesFor(supa: SupabaseClient, l: ActionLink): Promise<{ url: string; pdf: boolean }[]> {
  if (l.kind !== "comprovativo" || !l.target_id) return [];
  const { data } = await supa.from("payment_proofs").select("storage_paths").eq("id", l.target_id).maybeSingle();
  const files = proofFileKinds(data?.storage_paths);
  const out: { url: string; pdf: boolean }[] = [];
  for (const f of files) {
    const { data: s } = await supa.storage.from("comprovativos").createSignedUrl(f.path, PROOF_URL_TTL_S);
    if (s?.signedUrl) out.push({ url: s.signedUrl, pdf: f.pdf });
  }
  return out;
}
