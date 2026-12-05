// Ciclo do canal email: para cada caixa, retentar falhas → ler emails novos → filtrar → agente → responder.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppConfig, MailboxConfig } from "./env";
import { db } from "./db";
import { fetchNew, imapClient, sendReply, type FetchedMail } from "./mail";
import { askAgent, buildEmailPrompt, TransientError } from "./agent";
import { isValidEmail, replyLooksUnsafe, replySubject, skipReason, stripQuoted, threadKey } from "./filters";

const MAX_REPLIES_PER_THREAD = 8;      // depois disto o fio passa a humano
const MAX_REPLIES_PER_SENDER_24H = 5;  // protege contra loops que criam fios novos e contra From forjado
const MAX_REPLIES_GLOBAL_24H = 150;    // tecto de segurança do canal
const MAX_ATTEMPTS = 3;
const STUCK_PROCESSING_MS = 10 * 60_000;
const RUN_BUDGET_MS = 200_000;         // pára de iniciar trabalho novo (maxDuration da função = 300 s)
const AGENT_TIMEOUT_MS = 60_000;

export interface RunResult {
  mailbox: string;
  status: "ok" | "no_credentials" | "disabled" | "error";
  baseline?: boolean;
  processed: { uid?: number; outcome: string }[];
  stoppedForTime?: boolean;
}

type Supa = SupabaseClient;
const nowIso = () => new Date().toISOString();

class Budget {
  private start = Date.now();
  remaining() { return RUN_BUDGET_MS - (Date.now() - this.start); }
  canStart() { return this.remaining() > AGENT_TIMEOUT_MS / 2; }
  agentTimeout() { return Math.max(15_000, Math.min(AGENT_TIMEOUT_MS, this.remaining())); }
}

async function must<T>(p: PromiseLike<{ data: T; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`Supabase (${what}): ${error.message}`);
  return data;
}

export async function runEmailChannel(cfg: AppConfig): Promise<RunResult[]> {
  const supa = db(cfg);
  const budget = new Budget();
  const results: RunResult[] = [];
  // Ordem fixa: comercial primeiro; um email em CC às duas caixas é respondido só por uma.
  for (const mb of cfg.mailboxes) results.push(await runMailbox(cfg, supa, mb, budget));
  return results;
}

async function runMailbox(cfg: AppConfig, supa: Supa, mb: MailboxConfig, budget: Budget): Promise<RunResult> {
  const res: RunResult = { mailbox: mb.address, status: "ok", processed: [] };
  if (!mb.password) return { ...res, status: "no_credentials" };

  const { data: state, error: stErr } = await supa.from("email_mailboxes").select("*").eq("address", mb.address).single();
  if (stErr || !state) return { ...res, status: "error" };
  if (!state.enabled) return { ...res, status: "disabled" };

  const imap = imapClient(cfg, mb.address, mb.password);
  try {
    await imap.connect();

    // 1) Retentativas: falhas transitórias e linhas presas em 'processing'.
    await retryPending(cfg, supa, imap, mb, budget, res);

    // 2) Emails novos.
    if (!budget.canStart()) { res.stoppedForTime = true; return res; }
    const fetched = await fetchNew(imap, { uidValidity: state.uid_validity, lastUid: state.last_uid }, cfg.maxPerRun);

    if (fetched.baselineUid !== null) {
      await must(supa.from("email_mailboxes").update({
        uid_validity: fetched.uidValidity, last_uid: fetched.baselineUid,
        last_polled_at: nowIso(), last_error: null, updated_at: nowIso(),
      }).eq("address", mb.address), "baseline");
      return { ...res, baseline: true };
    }

    for (const mail of fetched.mails) {
      if (!budget.canStart()) { res.stoppedForTime = true; break; } // cursor não avança: fica para a próxima
      const outcome = await handleNew(cfg, supa, imap, mb, mail, fetched.uidValidity, budget);
      res.processed.push({ uid: mail.uid, outcome });
      // Cursor só avança (nunca recua, mesmo com execuções sobrepostas).
      await must(supa.from("email_mailboxes").update({ last_uid: mail.uid, updated_at: nowIso() })
        .eq("address", mb.address).lt("last_uid", mail.uid), "cursor");
    }

    await supa.from("email_mailboxes").update({ last_polled_at: nowIso(), last_error: null }).eq("address", mb.address);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`email[${mb.address}] erro:`, msg);
    await supa.from("email_mailboxes").update({ last_error: msg.slice(0, 500) }).eq("address", mb.address);
    return { ...res, status: "error" };
  } finally {
    try { await imap.logout(); } catch { /* ignorar */ }
  }
  return res;
}

// ---------- emails novos ----------

async function handleNew(
  cfg: AppConfig, supa: Supa, imap: ReturnType<typeof imapClient>, mb: MailboxConfig,
  mail: FetchedMail, uidValidity: number, budget: Budget,
): Promise<string> {
  const p = mail.parsed;
  const from = p?.from?.value?.[0] ?? mail.envelopeFrom;
  const fromAddress = (from?.address ?? "").toLowerCase();
  const messageId = p?.messageId ?? mail.envelopeMessageId ?? `<uid-${mail.uid}-v${uidValidity}@${mb.address}>`;
  const inReplyTo = typeof p?.inReplyTo === "string" ? p.inReplyTo : undefined;
  const references = Array.isArray(p?.references) ? p!.references.join(" ") : (p?.references as string | undefined);
  const subject = p?.subject ?? mail.envelopeSubject ?? null;
  const bodyText = (p?.text ?? "").trim();
  const replyToRaw = p?.replyTo?.value?.[0]?.address?.toLowerCase();
  const replyTo = isValidEmail(replyToRaw) && !replyToRaw!.endsWith(`@${cfg.ownDomain}`) ? replyToRaw : null;

  // Filtros antes de criar fio (spam não cria fios nem sobrescreve donos de fios).
  const reason = mail.tooLarge ? "too_large" : skipReason(
    { fromAddress, headers: mail.headers, bodyText }, { ownDomain: cfg.ownDomain, allowlist: cfg.allowlist },
  );

  const key = threadKey(messageId, inReplyTo, references);
  const thread = await getOrCreateThread(supa, mb.address, key, fromAddress || "desconhecido", from?.name ?? null, subject);

  // Inserção = trinco: se já existe (outra execução apanhou), não faz nada.
  const { data: row, error: insErr } = await supa.from("email_messages").insert({
    thread_id: thread.id, mailbox: mb.address, direction: "inbound", message_id: messageId,
    imap_uid: mail.uid, from_address: fromAddress || "desconhecido", from_name: from?.name || null,
    reply_to_address: replyTo, to_address: mb.address, subject, body_text: bodyText.slice(0, 20000),
    in_reply_to: inReplyTo ?? null, references_header: references ?? null,
    status: reason ? "skipped" : "processing", skip_reason: reason, attempts: reason ? 0 : 1,
    processed_at: reason ? nowIso() : null,
  }).select().single();
  if (insErr) return insErr.code === "23505" ? "duplicado" : "erro_registo";

  if (reason) {
    if (reason === "too_large") await setThreadStatus(supa, thread.id, "handoff");
    return `ignorado:${reason}`;
  }
  return await answer(cfg, supa, imap, mb, row, thread, budget);
}

async function getOrCreateThread(supa: Supa, mailbox: string, key: string, email: string, name: string | null, subject: string | null) {
  // Não sobrescreve dono/assunto de um fio existente.
  await supa.from("email_threads").upsert(
    { mailbox, thread_key: key, customer_email: email, customer_name: name, subject },
    { onConflict: "mailbox,thread_key", ignoreDuplicates: true },
  );
  return await must(supa.from("email_threads").select("*").eq("mailbox", mailbox).eq("thread_key", key).single(), "fio");
}

async function setThreadStatus(supa: Supa, id: string, status: "handoff" | "ignored" | "open") {
  await must(supa.from("email_threads").update({ status, updated_at: nowIso() }).eq("id", id), "estado do fio");
}

// ---------- retentativas ----------

async function retryPending(
  cfg: AppConfig, supa: Supa, imap: ReturnType<typeof imapClient>, mb: MailboxConfig, budget: Budget, res: RunResult,
) {
  const stuckBefore = new Date(Date.now() - STUCK_PROCESSING_MS).toISOString();
  const { data: rows } = await supa.from("email_messages").select("*")
    .eq("mailbox", mb.address).eq("direction", "inbound").lt("attempts", MAX_ATTEMPTS)
    .or(`and(status.eq.failed,next_attempt_at.lte.${nowIso()}),and(status.eq.processing,created_at.lt.${stuckBefore})`)
    .order("created_at", { ascending: true }).limit(3);

  for (const row of rows ?? []) {
    if (!budget.canStart()) { res.stoppedForTime = true; return; }
    // Reclama a linha (evita duas execuções em simultâneo sobre a mesma retentativa).
    const { data: claimed } = await supa.from("email_messages")
      .update({ status: "processing", attempts: row.attempts + 1, error: null })
      .eq("id", row.id).eq("attempts", row.attempts).select().maybeSingle();
    if (!claimed) continue;
    const thread = await must(supa.from("email_threads").select("*").eq("id", row.thread_id).single(), "fio");
    const outcome = await answer(cfg, supa, imap, mb, claimed, thread, budget);
    res.processed.push({ uid: row.imap_uid ?? undefined, outcome: `retry:${outcome}` });
  }
}

// ---------- resposta (comum a novos e retentativas) ----------

async function answer(
  cfg: AppConfig, supa: Supa, imap: ReturnType<typeof imapClient>, mb: MailboxConfig,
  row: any, thread: any, budget: Budget,
): Promise<string> {
  const mark = (fields: Record<string, unknown>) =>
    must(supa.from("email_messages").update({ ...fields, processed_at: nowIso() }).eq("id", row.id), "marcar mensagem");
  const replyAddress: string = row.reply_to_address || row.from_address;

  try {
    if (thread.status === "handoff") {
      await mark({ status: "skipped", skip_reason: "thread_handoff" });
      return "ignorado:thread_handoff";
    }
    if (cfg.mode === "off") {
      await mark({ status: "skipped", skip_reason: "mode_off" });
      return "ignorado:mode_off";
    }

    // Mesmo email em CC às duas caixas: só uma responde.
    const { data: other } = await supa.from("email_messages").select("id")
      .eq("message_id", row.message_id).neq("mailbox", mb.address).eq("direction", "inbound")
      .in("status", ["processing", "replied", "dry_run"]).limit(1);
    if (other && other.length) {
      await mark({ status: "skipped", skip_reason: "answered_by_other_mailbox" });
      return "ignorado:outra_caixa";
    }

    // Limites: por remetente (24 h) e global (24 h). Em dry_run contam as respostas geradas.
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const answeredStatuses = cfg.mode === "dry_run" ? ["dry_run"] : ["replied"];
    const { count: perSender } = await supa.from("email_messages").select("id", { count: "exact", head: true })
      .eq("direction", "inbound").in("status", answeredStatuses).gte("processed_at", since)
      .or(`from_address.eq.${row.from_address},reply_to_address.eq.${replyAddress}`);
    if ((perSender ?? 0) >= MAX_REPLIES_PER_SENDER_24H) {
      await setThreadStatus(supa, thread.id, "handoff");
      await mark({ status: "skipped", skip_reason: "sender_rate_limit" });
      return "ignorado:limite_remetente";
    }
    const { count: global } = await supa.from("email_messages").select("id", { count: "exact", head: true })
      .eq("direction", "inbound").in("status", answeredStatuses).gte("processed_at", since);
    if ((global ?? 0) >= MAX_REPLIES_GLOBAL_24H) {
      await mark({ status: "failed", error: "limite global diário", next_attempt_at: new Date(Date.now() + 3600_000).toISOString() });
      return "adiado:limite_global";
    }

    // Histórico do fio: as 12 mais recentes, em ordem cronológica.
    const { data: histDesc } = await supa.from("email_messages")
      .select("direction, body_text, status, created_at")
      .eq("thread_id", thread.id).neq("id", row.id)
      .in("status", ["replied", "dry_run", "sent"])
      .order("created_at", { ascending: false }).limit(12);
    const history = (histDesc ?? []).reverse().map((h) => ({
      direction: h.direction as "inbound" | "outbound",
      text: stripQuoted(h.body_text ?? "").slice(0, 1500),
    }));
    const { count: repliesInThread } = await supa.from("email_messages").select("id", { count: "exact", head: true })
      .eq("thread_id", thread.id).eq("direction", "outbound");
    if ((repliesInThread ?? 0) >= MAX_REPLIES_PER_THREAD) {
      await setThreadStatus(supa, thread.id, "handoff");
      await mark({ status: "skipped", skip_reason: "max_replies_handoff" });
      return "ignorado:max_respostas_fio";
    }

    const reply = await askAgent({
      apiKey: cfg.elevenApiKey,
      agentId: cfg.agentId,
      timeoutMs: budget.agentTimeout(),
      userText: buildEmailPrompt({
        mailbox: mb.address, fromName: row.from_name, fromAddress: row.from_address, subject: row.subject,
        history, latest: stripQuoted(row.body_text ?? ""),
      }),
    });

    if (!reply.text || /^\s*IGNORAR\s*\.?\s*$/i.test(reply.text)) {
      await mark({ status: "ignored", skip_reason: "agent_ignorar", el_conversation_id: reply.conversationId });
      return "ignorado:agente";
    }
    const unsafe = replyLooksUnsafe(reply.text, replyAddress);
    if (unsafe) {
      await setThreadStatus(supa, thread.id, "handoff");
      await mark({ status: "skipped", skip_reason: `unsafe_reply:${unsafe}`, reply_text: reply.text, el_conversation_id: reply.conversationId });
      return `bloqueado:${unsafe}`;
    }

    if (cfg.mode === "dry_run") {
      await mark({ status: "dry_run", reply_text: reply.text, el_conversation_id: reply.conversationId });
      return "dry_run";
    }

    const refs = [row.references_header, row.message_id].filter(Boolean).join(" ");
    const sent = await sendReply({
      cfg, imap, mailbox: mb.address, password: mb.password!, to: replyAddress,
      subject: replySubject(row.subject ?? undefined), text: reply.text, inReplyTo: row.message_id, references: refs,
    });

    // A partir daqui o email JÁ FOI ENVIADO: nunca marcar como 'failed' (evita reenvio).
    const { error: outErr } = await supa.from("email_messages").insert({
      thread_id: thread.id, mailbox: mb.address, direction: "outbound", message_id: sent.messageId || `<out-${row.id}>`,
      from_address: mb.address, to_address: replyAddress, subject: replySubject(row.subject ?? undefined),
      body_text: reply.text, status: "sent", el_conversation_id: reply.conversationId,
      in_reply_to: row.message_id, references_header: refs, processed_at: nowIso(),
    });
    await mark({
      status: "replied", reply_text: reply.text, el_conversation_id: reply.conversationId,
      error: outErr ? `enviado; registo outbound falhou: ${outErr.message}`.slice(0, 500) : (sent.sentCopy ? null : "enviado; sem cópia em Enviados"),
    });
    return "respondido";
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`email[${mb.address}] ${row.message_id}:`, msg);
    const transient = e instanceof TransientError || /ETIMEDOUT|ECONNRESET|ESOCKET|EAI_AGAIN|timeout/i.test(msg);
    const attempts = row.attempts ?? 1;
    const retry = transient && attempts < MAX_ATTEMPTS;
    await supa.from("email_messages").update({
      status: "failed", error: msg.slice(0, 500), processed_at: nowIso(),
      attempts: retry ? attempts : MAX_ATTEMPTS,
      next_attempt_at: retry ? new Date(Date.now() + attempts * 5 * 60_000).toISOString() : null,
    }).eq("id", row.id);
    if (!retry) await supa.from("email_threads").update({ status: "handoff", updated_at: nowIso() }).eq("id", thread.id);
    return retry ? "falhou:vai_retentar" : "falhou:passa_a_humano";
  }
}
