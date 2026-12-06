// Leitura de extractos bancários em CSV (BAI e outros): separador ; , ou tab; datas dd/mm/aaaa ou aaaa-mm-dd;
// valores «1.234,56», «1234.56» ou «-1 234,56»; colunas Débito/Crédito separadas ou uma só coluna de montante.
export type StatementRow = { date: string; description: string; amount: number; ref: string | null };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

function splitLine(line: string, sep: string): string[] {
  const out: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
    else if (c === sep && !q) { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export function parseAmount(raw: string): number | null {
  let s = raw.replace(/\s|Kz|AOA| /gi, "");
  if (!s) return null;
  const neg = /^-|^\(.*\)$|-$/.test(s);
  s = s.replace(/[()\-+]/g, "");
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const n = Number(s);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

export function parseDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s);
  if (m) { const y = m[3].length === 2 ? `20${m[3]}` : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  return null;
}

export function parseStatement(text: string): { rows: StatementRow[]; skipped: number; error?: string } {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return { rows: [], skipped: 0, error: "O ficheiro está vazio." };
  const sample = lines.slice(0, 10).join("\n");
  const sep = [";", "\t", ","].sort((a, b) => sample.split(b).length - sample.split(a).length)[0];
  // Cabeçalho: primeira linha que tenha «data» e (montante|valor|debito|credito).
  const hi = lines.findIndex((l) => { const n = norm(l); return n.includes("data") && /(montante|valor|importancia|debito|credito)/.test(n); });
  if (hi < 0) return { rows: [], skipped: 0, error: "Não encontrei o cabeçalho (colunas Data e Valor/Débito/Crédito)." };
  const head = splitLine(lines[hi], sep).map(norm);
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const cDate = col(/^data( (mov|movimento|operacao|valor))?$|^data/);
  const cDesc = col(/descri|historico|movimento|detalhe|narrativa|observ/);
  const cDeb = col(/debito/), cCred = col(/credito/);
  const cAmt = col(/montante|valor|importancia/);
  const cRef = col(/refer|documento|n\.? ?doc/);
  if (cDate < 0 || (cAmt < 0 && cDeb < 0 && cCred < 0)) return { rows: [], skipped: 0, error: "Faltam as colunas de data ou de valor." };
  const rows: StatementRow[] = []; let skipped = 0;
  for (const line of lines.slice(hi + 1)) {
    const f = splitLine(line, sep);
    const date = parseDate(f[cDate] ?? "");
    let amount: number | null = null;
    if (cDeb >= 0 || cCred >= 0) {
      const d = cDeb >= 0 ? parseAmount(f[cDeb] ?? "") : null, c = cCred >= 0 ? parseAmount(f[cCred] ?? "") : null;
      if (c) amount = Math.abs(c); else if (d) amount = -Math.abs(d);
    }
    if (amount === null && cAmt >= 0 && cAmt !== cDate) amount = parseAmount(f[cAmt] ?? "");
    if (!date || amount === null || amount === 0) { skipped++; continue; }
    rows.push({ date, description: (cDesc >= 0 ? f[cDesc] : "")?.slice(0, 300) || "Movimento bancário", amount, ref: cRef >= 0 ? f[cRef] || null : null });
  }
  return { rows, skipped };
}
