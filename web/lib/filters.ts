// Decide se um email recebido deve ser respondido pelo agente.
// Funções puras (sem I/O) para poderem ser testadas.

export interface InboundSummary {
  fromAddress: string;
  headers: Map<string, string>; // nomes em minúsculas
  bodyText: string;
}

export type SkipReason =
  | "invalid_sender"
  | "own_domain"
  | "automated_sender"
  | "auto_reply"
  | "mailing_list"
  | "bounce"
  | "spam"
  | "auth_fail"
  | "empty_body"
  | "not_in_allowlist";

const AUTOMATED_LOCALPART =
  /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|auto[-_.]?(reply|responder|mailer)|mailer[-_.]?daemon|postmaster|bounces?|notifications?|notify|alerts?|newsletters?|news|marketing|info[-_.]?noreply)([+._-]|\d|$)/i;

// Endereço simples e estrito (sem espaços, CR/LF, <>, aspas).
const EMAIL_RE = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/i;

export function isValidEmail(addr: string | undefined | null): addr is string {
  return !!addr && addr.length <= 254 && EMAIL_RE.test(addr);
}

export function skipReason(
  msg: InboundSummary,
  opts: { ownDomain: string; allowlist: string[] },
): SkipReason | null {
  const from = msg.fromAddress.toLowerCase();
  if (!isValidEmail(from)) return "invalid_sender";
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

  if (h("x-spam-flag").startsWith("yes") || h("x-spam-status").startsWith("yes")) return "spam";

  // Remetente forjado: só bloqueia quando o servidor diz explicitamente que falhou.
  const auth = h("authentication-results");
  if (/\bdmarc=fail\b/.test(auth) || (/\bspf=fail\b/.test(auth) && !/\bdkim=pass\b/.test(auth))) return "auth_fail";

  if (opts.allowlist.length > 0 && !opts.allowlist.includes(from)) return "not_in_allowlist";
  if (stripQuoted(msg.bodyText).trim().length === 0) return "empty_body";
  return null;
}

// Remove o texto citado de respostas ("> ...", "Em ... escreveu:", "On ... wrote:"),
// blocos de encaminhamento (De:/Para:/Assunto:) e assinaturas "-- ".
export function stripQuoted(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^(em|on|le|el)\b.{0,200}(escreveu|wrote|a écrit|escribió)\s*:?\s*$/i.test(t)) break;
    if (/^-{2,}\s*(original message|mensagem original|forwarded message|mensagem encaminhada)/i.test(t)) break;
    if (/^(de|from):\s.+/i.test(t)) {
      // Só é cabeçalho de encaminhamento se as linhas seguintes também o forem.
      const next = lines.slice(i + 1, i + 4).map((l) => l.trim());
      if (next.some((l) => /^(para|to|enviado|sent|data|date|assunto|subject):\s/i.test(l))) break;
    }
    if (t === "--") break;
    if (t.startsWith(">")) continue;
    out.push(lines[i]);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function replySubject(subject: string | undefined): string {
  const s = (subject ?? "").replace(/[\r\n]+/g, " ").trim() || "O seu pedido à Luena Design";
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

// Neutraliza tentativas de fechar o bloco de texto do cliente no prompt.
export function sanitizeForPrompt(text: string, max = 4000): string {
  return text
    .replace(/<<<|>>>/g, "« »")
    .replace(/\[CANAL:[^\]]*\]/gi, "[texto removido]")
    .slice(0, max);
}

// Verificação da resposta do agente antes de enviar por email.
// Bloqueia respostas que tentam levar o cliente para links/contactos fora da Luena Design.
const ALLOWED_LINK = /^(https?:\/\/)?(www\.)?(wa\.me\/244944692292|luenadesign\.com|luena-design\.vercel\.app)(\/|\b)/i;

export function replyLooksUnsafe(reply: string, customerEmail?: string): string | null {
  if (reply.length > 6000) return "too_long";
  const links = reply.match(/\bhttps?:\/\/[^\s)>\]]+|\bwww\.[^\s)>\]]+/gi) ?? [];
  if (links.some((l) => !ALLOWED_LINK.test(l))) return "external_link";
  const emails = reply.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) ?? [];
  const okEmail = (e: string) => {
    const x = e.toLowerCase();
    return x.endsWith("@luenadesign.com") || (!!customerEmail && x === customerEmail.toLowerCase());
  };
  if (emails.some((e) => !okEmail(e))) return "external_email";
  return null;
}
