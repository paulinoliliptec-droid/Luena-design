import { normalizePhone } from "./memory.ts";

/** Um pedido de criativo pertence a quem fala se veio da mesma conversa ou do mesmo número de WhatsApp
 *  (o cliente pode voltar noutra conversa e responder à proposta que a memória lhe recordou). */
export function creativeBelongs(c: { el_conversation_id: string | null; customer_ref: string | null }, conversationId: string | null, caller: string | null): boolean {
  if (!c.el_conversation_id || !conversationId || c.el_conversation_id === conversationId) return true;
  const phone = normalizePhone(caller);
  return !!phone && normalizePhone(c.customer_ref) === phone;
}
