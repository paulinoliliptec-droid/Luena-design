// Ciclo do canal email: para cada caixa, ler emails novos → filtrar → perguntar ao agente → responder.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AppConfig, MailboxConfig } from "./env";
import { db } from "./db";
import { fetchNew, imapClient, sendReply, type FetchedMail } from "./mail";
import { askAgent, buildEmailPrompt } from "./agent";
import { replySubject, skipReason, stripQuoted, threadKey } from "./filters";

const MAX_REPLIES_PER_THREAD = 8; // depois disto a conversa passa a humano (protecção contra loops)

export interface RunResult {
  mailbox: string;
  status: "ok" | "no_credentials" | "disabled" | "error";
  baseline?: boolean;
  processed: { messageId: string; outcome: string }[];
  error?: string;
}

export async function runEmailChannel(cfg: AppConfig): Promise<RunResult[]> {
  const supa = db(cfg);
  const results: RunResult[] = [];
  for (const mb of cfg.mailboxes) {
    results.push(await runMailbox(cfg, supa, mb));
  }
  return results;
}

async function runMailbox(cfg: AppConfig, supa: SupabaseClient, mb: MailboxConfig): Promise<RunResult> {
  const res: RunResult = { mailbox: mb.address, status: "ok", processed: [] };
  if (!mb.password) return { ...res, status: "no_credentials" };

  const { data: state, error: stErr } = await supa
    .from("email_mailboxes").select("*").eq("address", mb.address).single();
  if (stErr || !state) return { ...res, status: "error", error: "caixa não registada na base de dados" };
  if (!state.enabled) return { ...res, status: "disabled" };

  const imap = imapClient(cfg, mb.address, mb.password);
  try {
    await imap.connect();
    const fetched = await fetchNew(
      imap,
      { uidValidity: state.uid_validity, lastUid: state.last_uid },
      cfg.maxPerRun,
    );

    if (fetched.baselineUid !== null) {
      await supa.from("email_mailboxes").update({
        uid_validity: fetched.uidValidity, last_uid: fetched.baselineUid,
        last_polled_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString(),
      }).eq("address", mb.address);
      return { ...res, baseline: true };
    }

    for (const mail of fetched.mails) {
      const outcome = await handleMail(cfg, supa, imap, mb, mail);
      res.processed.push(outcome);
      // Avança o cursor mesmo em falha: as falhas ficam na tabela para revisão, não bloqueiam a caixa.
      await supa.from("email_mailboxes").update({
        last_uid: mail.uid, updated_at: new Date().toISOString(),
      }).eq("address", mb.address);
    }

    await supa.from("email_mailboxes").update({
      last_polled_at: new Date().toISOString(), last_error: null,
    }).eq("address", mb.address);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await supa.from("email_mailboxes").update({ last_error: msg.slice(0, 500) }).eq("address", mb.address);
    return { ...res, status: "error", error: msg };
  } finally {
    try { await imap.logout(); } catch { /* ignorar */ }
  }
  return res;
}

async function handleMail(
  cfg: AppConfig,
  supa: SupabaseClient,
  imap: ReturnType<typeof imapClient>,
  mb: MailboxConfig,
  mail: FetchedMail,
): Promise<{ messageId: string; outcome: string }> {
  const p = mail.parsed;
  const from = p.from?.value?.[0];
  const fromAddress = (from?.address ?? "").toLowerCase();
  const messageId = p.messageId ?? `<uid-${mail.uid}@${mb.address}>`;
  const inReplyTo = typeof p.inReplyTo === "string" ? p.inReplyTo : undefined;
  const references = Array.isArray(p.references) ? p.references.join(" ") : p.references;
  const bodyText = (p.text ?? "").trim();
  const key = threadKey(messageId, inReplyTo, references);

  // Fio (cria se não existir)
  const { data: thread, error: thErr } = await supa.from("email_threads").upsert({
    mailbox: mb.address, thread_key: key, customer_email: fromAddress || "desconhecido",
    customer_name: from?.name || null, subject: p.subject ?? null, updated_at: new Date().toISOString(),
  }, { onConflict: "mailbox,thread_key" }).select().single();
  if (thErr || !thread) return { messageId, outcome: `erro_fio: ${thErr?.message}` };

  // Inserção = trinco: se já existe (outra execução apanhou), não faz nada.
  const { data: row, error: insErr } = await supa.from("email_messages").insert({
    thread_id: thread.id, mailbox: mb.address, direction: "inbound", message_id: messageId,
    imap_uid: mail.uid, from_address: fromAddress || "desconhecido", from_name: from?.name || null,
    to_address: mb.address, subject: p.subject ?? null, body_text: bodyText.slice(0, 20000),
    in_reply_to: inReplyTo ?? null, references_header: references ?? null, status: "processing", attempts: 1,
  }).select().single();
  if (insErr) {
    if (insErr.code === "23505") return { messageId, outcome: "duplicado" };
    return { messageId, outcome: `erro_insert: ${insErr.message}` };
  }

  const mark = (fields: Record<string, unknown>) =>
    supa.from("email_messages").update({ ...fields, processed_at: new Date().toISOString() }).eq("id", row.id);

  const reason = !fromAddress ? "automated_sender" : skipReason(
    { fromAddress, headers: mail.headers, bodyText },
    { ownDomain: cfg.ownDomain, allowlist: cfg.allowlist },
  );
  if (reason) {
    await mark({ status: "skipped", skip_reason: reason });
    return { messageId, outcome: `ignorado:${reason}` };
  }
  if (thread.status === "handoff" || thread.status === "ignored") {
    await mark({ status: "skipped", skip_reason: `thread_${thread.status}` });
    return { messageId, outcome: `ignorado:thread_${thread.status}` };
  }
  if (cfg.mode === "off") {
    await mark({ status: "skipped", skip_reason: "mode_off" });
    return { messageId, outcome: "ignorado:mode_off" };
  }

  // Histórico do fio (últimas mensagens, sem a actual)
  const { data: hist } = await supa.from("email_messages")
    .select("direction, body_text, reply_text, status")
    .eq("thread_id", thread.id).neq("id", row.id)
    .order("created_at", { ascending: true }).limit(12);
  const history = (hist ?? [])
    .filter((h) => h.direction === "outbound" || h.status === "replied")
    .map((h) => ({
      direction: h.direction as "inbound" | "outbound",
      text: stripQuoted(h.body_text ?? "").slice(0, 1500),
    }));
  const repliesSoFar = history.filter((h) => h.direction === "outbound").length;
  if (repliesSoFar >= MAX_REPLIES_PER_THREAD) {
    await supa.from("email_threads").update({ status: "handoff" }).eq("id", thread.id);
    await mark({ status: "skipped", skip_reason: "max_replies_handoff" });
    return { messageId, outcome: "ignorado:max_replies_handoff" };
  }

  try {
    const reply = await askAgent({
      apiKey: cfg.elevenApiKey,
      agentId: cfg.agentId,
      userText: buildEmailPrompt({
        mailbox: mb.address, fromName: from?.name, fromAddress, subject: p.subject,
        history, latest: stripQuoted(bodyText),
      }),
    });

    if (!reply.text || /^\s*IGNORAR\s*\.?\s*$/i.test(reply.text)) {
      await supa.from("email_threads").update({ status: "ignored" }).eq("id", thread.id);
      await mark({ status: "ignored", skip_reason: "agent_ignorar", el_conversation_id: reply.conversationId });
      return { messageId, outcome: "ignorado:agente" };
    }

    if (cfg.mode === "dry_run") {
      await mark({ status: "replied", reply_text: reply.text, el_conversation_id: reply.conversationId,
        skip_reason: "dry_run_nao_enviado" });
      return { messageId, outcome: "dry_run" };
    }

    const refs = [references, messageId].filter(Boolean).join(" ");
    const sent = await sendReply({
      cfg, imap, mailbox: mb.address, password: mb.password!, to: fromAddress,
      subject: replySubject(p.subject), text: reply.text, inReplyTo: messageId, references: refs,
    });
    await supa.from("email_messages").insert({
      thread_id: thread.id, mailbox: mb.address, direction: "outbound", message_id: sent.messageId || `<out-${row.id}>`,
      from_address: mb.address, to_address: fromAddress, subject: replySubject(p.subject),
      body_text: reply.text, status: "sent", el_conversation_id: reply.conversationId,
      in_reply_to: messageId, references_header: refs, processed_at: new Date().toISOString(),
    });
    await mark({ status: "replied", reply_text: reply.text, el_conversation_id: reply.conversationId });
    return { messageId, outcome: "respondido" };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await mark({ status: "failed", error: msg.slice(0, 500) });
    return { messageId, outcome: `falhou: ${msg.slice(0, 120)}` };
  }
}
