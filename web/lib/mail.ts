// IMAP (ler a caixa, sem alterar flags) e SMTP (responder + guardar cópia em Enviados).
import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import type { AppConfig } from "./env";

export const MAX_MESSAGE_BYTES = 5 * 1024 * 1024; // acima disto não descarregamos (anexos grandes → humano)

export interface FetchedMail {
  uid: number;
  size: number;
  tooLarge: boolean;
  parsed: ParsedMail | null; // null quando tooLarge
  headers: Map<string, string>;
  envelopeFrom?: { name?: string; address?: string };
  envelopeSubject?: string;
  envelopeMessageId?: string;
}

export function imapClient(cfg: AppConfig, user: string, pass: string) {
  return new ImapFlow({
    host: cfg.imapHost,
    port: cfg.imapPort,
    secure: true,
    auth: { user, pass },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

// Lê os emails com UID > lastUid. Na primeira execução (ou se UIDVALIDITY mudou) só devolve
// o ponto de partida, sem emails: o agente não responde ao histórico antigo da caixa.
export async function fetchNew(
  client: ImapFlow,
  state: { uidValidity: number | null; lastUid: number | null },
  limit: number,
): Promise<{ uidValidity: number; baselineUid: number | null; mails: FetchedMail[] }> {
  const lock = await client.getMailboxLock("INBOX", { readOnly: true });
  try {
    const box = client.mailbox;
    if (!box || typeof box === "boolean") throw new Error("Não foi possível abrir INBOX");
    const uidValidity = Number(box.uidValidity);
    const uidNext = Number(box.uidNext);

    if (state.uidValidity !== uidValidity || state.lastUid == null) {
      return { uidValidity, baselineUid: uidNext - 1, mails: [] };
    }
    if (uidNext - 1 <= state.lastUid) return { uidValidity, baselineUid: null, mails: [] };

    // 1.º passo: só metadados (tamanho + envelope), para não descarregar anexos enormes.
    const metas: { uid: number; size: number; env: any }[] = [];
    for await (const m of client.fetch(`${state.lastUid + 1}:*`, { uid: true, size: true, envelope: true }, { uid: true })) {
      if (m.uid <= state.lastUid) continue; // "n:*" pode devolver o último mesmo se n > max
      metas.push({ uid: m.uid, size: m.size ?? 0, env: m.envelope });
    }
    metas.sort((a, b) => a.uid - b.uid);

    const mails: FetchedMail[] = [];
    for (const meta of metas.slice(0, limit)) {
      const envFrom = meta.env?.from?.[0];
      const base = {
        uid: meta.uid,
        size: meta.size,
        envelopeFrom: envFrom ? { name: envFrom.name, address: envFrom.address } : undefined,
        envelopeSubject: meta.env?.subject,
        envelopeMessageId: meta.env?.messageId,
      };
      if (meta.size > MAX_MESSAGE_BYTES) {
        mails.push({ ...base, tooLarge: true, parsed: null, headers: new Map() });
        continue;
      }
      const msg = await client.fetchOne(String(meta.uid), { source: true }, { uid: true });
      if (!msg || !msg.source) continue;
      const parsed = await simpleParser(msg.source);
      const headers = new Map<string, string>();
      for (const [k, v] of parsed.headers) headers.set(k.toLowerCase(), headerToString(v));
      mails.push({ ...base, tooLarge: false, parsed, headers });
    }
    return { uidValidity, baselineUid: null, mails };
  } finally {
    lock.release();
  }
}

function headerToString(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(headerToString).join(", ");
  if (typeof v === "object" && "value" in (v as any)) {
    const o = v as { value: unknown; params?: Record<string, string> };
    const params = o.params ? Object.entries(o.params).map(([k, p]) => `; ${k}=${p}`).join("") : "";
    return `${String(o.value)}${params}`;
  }
  if (typeof v === "object" && "text" in (v as any)) return String((v as any).text);
  return String(v);
}

export async function sendReply(opts: {
  cfg: AppConfig;
  imap: ImapFlow;
  mailbox: string;
  password: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo: string;
  references: string;
}): Promise<{ messageId: string; sentCopy: boolean }> {
  const mail = {
    from: { name: "Luena Design", address: opts.mailbox },
    to: opts.to,
    subject: opts.subject,
    text: opts.text,
    inReplyTo: opts.inReplyTo,
    references: opts.references,
    headers: { "Auto-Submitted": "auto-replied" }, // evita loops com outros respondedores automáticos
  };
  const raw = await new MailComposer(mail).compile().build();
  const messageId = /^Message-ID:\s*(<[^>]+>)/im.exec(raw.toString("utf8"))?.[1] ?? "";

  const transport = nodemailer.createTransport({
    host: opts.cfg.smtpHost,
    port: opts.cfg.smtpPort,
    secure: opts.cfg.smtpPort === 465,
    auth: { user: opts.mailbox, pass: opts.password },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 45_000,
  });
  await transport.sendMail({ envelope: { from: opts.mailbox, to: [opts.to] }, raw });

  // Cópia em "Enviados" para a equipa ver a resposta na própria caixa. Falha aqui não é fatal.
  let sentCopy = false;
  try {
    const boxes = await opts.imap.list();
    const sent = boxes.find((b) => b.specialUse === "\\Sent")?.path
      ?? boxes.find((b) => /^(inbox\.)?(sent|enviados?)$/i.test(b.path))?.path;
    if (sent) { await opts.imap.append(sent, raw, ["\\Seen"]); sentCopy = true; }
  } catch {
    /* sem cópia em Enviados; a resposta foi enviada */
  }
  return { messageId, sentCopy };
}
