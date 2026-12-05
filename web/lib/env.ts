// Leitura centralizada das variáveis de ambiente. Nunca registar os valores em logs.

export type ReplyMode = "off" | "dry_run" | "live";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente em falta: ${name}`);
  return v;
}

export interface MailboxConfig {
  address: string;
  password: string | undefined; // undefined = caixa ainda sem credencial → ignorada
}

export function getConfig() {
  const mode = (process.env.EMAIL_REPLY_MODE ?? "dry_run") as ReplyMode;
  if (!["off", "dry_run", "live"].includes(mode)) {
    throw new Error("EMAIL_REPLY_MODE inválido (off | dry_run | live)");
  }
  const allowlist = (process.env.EMAIL_TEST_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const mailboxes: MailboxConfig[] = [
    { address: "comercial@luenadesign.com", password: process.env.MAILBOX_COMERCIAL_PASSWORD },
    { address: "geral@luenadesign.com", password: process.env.MAILBOX_GERAL_PASSWORD },
  ];

  return {
    supabaseUrl: required("SUPABASE_URL"),
    supabaseServiceKey: required("SUPABASE_SERVICE_ROLE_KEY"),
    elevenApiKey: required("ELEVENLABS_API_KEY"),
    agentId: required("ELEVENLABS_AGENT_ID"),
    imapHost: process.env.MAIL_IMAP_HOST ?? "imap.hostinger.com",
    imapPort: Number(process.env.MAIL_IMAP_PORT ?? 993),
    smtpHost: process.env.MAIL_SMTP_HOST ?? "smtp.hostinger.com",
    smtpPort: Number(process.env.MAIL_SMTP_PORT ?? 465),
    ownDomain: "luenadesign.com",
    mode,
    allowlist,
    mailboxes,
    maxPerRun: 10,
  };
}

export type AppConfig = ReturnType<typeof getConfig>;
