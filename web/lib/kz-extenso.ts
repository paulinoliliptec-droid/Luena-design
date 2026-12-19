// Valores em Kwanzas por extenso («150 000 Kz (cento e cinquenta mil kwanzas)»), para o cartão de confirmação:
// a transcrição de números por voz falha, por isso quem confirma vê o valor das duas formas.

const UNI = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze",
  "catorze", "quinze", "dezasseis", "dezassete", "dezoito", "dezanove"];
const DEZ = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const CEN = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];

/** 1–999 por extenso. */
function ate999(n: number): string {
  if (n === 100) return "cem";
  const c = Math.floor(n / 100), r = n % 100;
  const parts: string[] = [];
  if (c) parts.push(CEN[c]);
  if (r) parts.push(r < 20 ? UNI[r] : DEZ[Math.floor(r / 10)] + (r % 10 ? ` e ${UNI[r % 10]}` : ""));
  return parts.join(" e ");
}

/** Inteiro ≥ 0 por extenso (até 999 999 999 999). Regra do «e»: antes do último grupo se for < 100 ou centena redonda. */
export function numeroPorExtenso(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 999_999_999_999) throw new Error("valor inválido");
  n = Math.round(n);
  if (n === 0) return "zero";
  const g = [Math.floor(n / 1e9), Math.floor(n / 1e6) % 1000, Math.floor(n / 1e3) % 1000, n % 1000];
  const names = (v: number, i: number) =>
    i === 0 ? `${v === 1 ? "mil" : `${ate999(v)} mil`} milhões`
      : i === 1 ? `${ate999(v)} ${v === 1 ? "milhão" : "milhões"}`
        : i === 2 ? (v === 1 ? "mil" : `${ate999(v)} mil`)
          : ate999(v);
  const idx = g.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  const words = idx.map((i) => names(g[i], i));
  if (words.length === 1) return words[0];
  const last = g[idx[idx.length - 1]];
  const sep = last < 100 || last % 100 === 0 ? " e " : " ";
  return words.slice(0, -1).join(" ") + sep + words[words.length - 1];
}

/** «cento e cinquenta mil kwanzas»; «um milhão de kwanzas»; «um kwanza». */
export function kzPorExtenso(n: number): string {
  const r = Math.round(n);
  const w = numeroPorExtenso(r);
  return `${w}${/(milhão|milhões)$/.test(w) ? " de" : ""} ${r === 1 ? "kwanza" : "kwanzas"}`;
}

/** Algarismos com espaço de milhares: 150000 → «150 000». */
export const kzDigits = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");

/** «150 000 Kz (cento e cinquenta mil kwanzas)» */
export const kzDuasFormas = (n: number) => `${kzDigits(n)} Kz (${kzPorExtenso(n)})`;
