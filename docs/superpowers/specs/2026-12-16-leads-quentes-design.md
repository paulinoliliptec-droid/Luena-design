# Qualificação de leads quentes — desenho curto (16/12/2026, aprovado pelo Garcia: «ok»)

## Porquê
O Elísio quer que o consultor só seja chamado por quem está pronto a comprar. Hoje (escaladas #3–#10) só 2 de 8 eram
quentes; o resto eram 1–5 peças, «quanto custa», reuniões e parcerias. A escalada automática (16/12) aumenta o ruído.

## Regras (decididas)
- **Quente** = tem quantidade E pelo menos um sinal: prazo definido, desenho aprovado, pede proforma ou dados de
  pagamento, enviou comprovativo; OU total estimado ≥ limite (`LEAD_HOT_KZ`, por omissão 100.000 Kz).
- **Morno** = interesse real mas falta quantidade ou prazo/sinal.
- **Frio** = só preço, sem dados, ou fora do âmbito (reuniões, parcerias, «criar marca»).
- Passam SEMPRE (como quentes): reclamação, encomenda existente, valor alto (≥ 1M), urgência marcada.
- Quente → alerta imediato como hoje, com 🔥 e o motivo da classificação.
- Morno → TAMBÉM escala, mas abaixo do quente (correcção do Garcia, 16/12: «o morno pode escalar mas fica abaixo do
  quente»): aviso no Telegram sem som, marcado «🌤 atender depois dos quentes», sem WhatsApp; no portal aparece depois
  dos quentes; enquanto ninguém o pegar, repete na lista «Leads mornos» das 8h (seg–sáb). O agente pede o que falta;
  se o cliente responder e o agente voltar a chamar escalar_consultor, a escalada sobe a quente e sai o alerta 🔥.
- Frio → fica registado (CRM/portal), sem alerta e fora da lista diária.
- A escalada automática (conversas com «precisa de humano») usa a mesma classificação.
- Portal: coluna 🔥/🌤/❄️ nas escaladas e filtro.

## Abordagens consideradas
A) agente continua sozinho + lista diária (ESCOLHIDA); B) tudo ao consultor com etiqueta (continua a interromper);
C) mornos não vão a ninguém (perde clientes).

## Como (decisões do construtor)
- A classificação é feita no servidor (função pura testada), não pelo modelo: o agente só envia sinais
  (quantidade, prazo, valor estimado, sinais) na ferramenta escalar_consultor.
- Coluna `escalations.temperature` (quente/morno/frio) + `notified_at`; a lista diária usa o agendador existente
  (private.luena_report com período «leads»).
