// Ponto de integração com o software de faturação certificado pela AGT (spec 18/12, «Nota fiscal»).
// A plataforma só emite pró-formas: a fatura tem de sair de software certificado. Quando a Luena escolher o software,
// implementa-se aqui `emitInvoice` e chama-se depois de um pagamento validado (decideProof em payments.ts).
export type InvoiceRequest = {
  orderCode: string; proformaNumber: string | null;
  customer: { name: string; nif: string | null; phone: string | null };
  lines: { descricao: string; quantidade: number; preco_unitario_kz: number }[];
  discountKz: number; totalKz: number; paidOn: string | null;
};
export type InvoiceResult = { ok: true; number: string; pdfUrl: string | null } | { ok: false; reason: "nao_configurado" | "erro"; detail?: string };

/** Ainda sem software certificado ligado: devolve «não configurado» e nada é emitido. */
export async function emitInvoice(_req: InvoiceRequest): Promise<InvoiceResult> {
  return { ok: false, reason: "nao_configurado" };
}
