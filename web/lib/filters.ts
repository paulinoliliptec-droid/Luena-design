// Decide se um email recebido deve ser respondido pelo agente.
// Funções puras (sem I/O) para poderem ser testadas.

export interface InboundSummary {
  fromAddress: string;
  headers: Map<string, string>; // nomes em minúsculas
  bodyText: string;
}

export type SkipReason =
  | "own_domain"
  | "automated_sender"
  | "auto_reply"
  | "mailing_list"
  | "bounce"
  | "empty_body"
  | "not_in_allowlist";

const AUTOMATED_LOCALPART = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?|newsletter|news|marketing)([+._-]|$)/i;

export function skipReason(
  msg: InboundSummary,
  opts: { ownDomain: string; allowlist: string[] },
): SkipReason | null {
  const from = msg.fromAddress.toLowerCase();
  const [local = "", domain = ""] = from.split("@");
  const h = (k: string) => (msg.headers.get(k) ?? "").toLowerCase();

  if (domain === opts.ownDomain.toLowerCase()) return "own_domain";
  if (AUTOMATED_LOCALPART.test(local)) return "automated_sender";

  const autoSubmitted = h("auto-submitted");
  if ((autoSubmitted && autoSubmitted !== "no") || h("x-autoreply") || h("x-autorespond") ||
      h("x-auto-response-suppress").includes("all") || h("x-auto-response-suppress").includes("autoreply")) {
    return "auto_reply";
  }
  const precedence = h("precedence");
  if (["bulk", "junk", "list", "auto_reply"].includes(precedence) || h("list-id") || h("list-unsubscribe")) {
    return "mailing_list";
  }
  if (h("content-type").includes("multipart/report") || h("return-path") === "<>") return "bounce";

  if (opts.allowlist.length > 0 && !opts.allowlist.includes(from)) return "not_in_allowlist";
  if (stripQuoted(msg.bodyText).trim().length === 0) return "empty_body";
  return null;
}

// Remove o texto citado de respostas ("> ...", "Em ... escreveu:", "On ... wrote:") e assinaturas "-- ".
export function stripQuoted(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^(em|on|le|el)\b.{0,200}(escreveu|wrote|a écrit|escribió)\s*:?\s*$/i.test(t)) break;
    if (/^-{2,}\s*(original message|mensagem original|forwarded message)/i.test(t)) break;
    if (/^de:\s.+/i.test(t) && out.length > 0 && /^\s*$/.test(out[out.length - 1] ?? "")) break;
    if (t === "--" || t === "-- ") break;
    if (t.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function replySubject(subject: string | undefined): string {
  const s = (subject ?? "").trim() || "O seu pedido à Luena Design";
  return /^(re|res|resp)\s*:/i.test(s) ? s : `Re: ${s}`;
}

// Raiz do fio: primeiro Message-ID em References, senão In-Reply-To, senão o próprio.
export function threadKey(messageId: string, inReplyTo?: string, references?: string): string {
  const refs = (references ?? "").match(/<[^>]+>/g);
  if (refs && refs.length > 0) return refs[0];
  const irt = (inReplyTo ?? "").match(/<[^>]+>/);
  if (irt) return irt[0];
  return messageId;
}
