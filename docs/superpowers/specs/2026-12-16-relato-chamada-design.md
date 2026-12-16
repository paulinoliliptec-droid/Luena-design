# Relato da chamada e preço do consultor — desenho

Data: 16/12/2026 · Estado: APROVADO pelo Garcia (16/12), com as decisões 1–4 abaixo

## Porquê
O agente escala os pedidos fora do catálogo (abadás, futebol 11, basquetebol, fitas, rashguard…) e um consultor liga ao cliente. Hoje o que se combina ao telefone, a começar pelo preço, não fica em lado nenhum: o botão «Resolvido» fecha a escalada sem nota, o agente não sabe o preço se o cliente voltar, o CRM fica em «novo» e não se cria encomenda. Além disso, ~9 de 15 conversas com «seguimento amanhã» nunca viraram escalada (dados de 15–16/12).

## Objectivos
1. O consultor relata a chamada de forma simples: nota de voz ou texto, a responder à escalada no Telegram.
2. O preço só é oficial quando dado ou aprovado por alguém autorizado (Elísio + delegados).
3. O preço oficial fica no histórico do cliente/CRM e o agente usa-o quando o cliente volta (a).
4. Quando o modelo da Meta estiver aprovado, o agente envia logo a proposta ao cliente e cria a encomenda provisória (b).
5. Todas as promessas de «seguimento» geram escalada.

## Não-objectivos
- Gravar ou transcrever a própria chamada telefónica.
- Negociação de preço pelo agente: o agente nunca inventa nem altera um preço de orçamento à medida.
- Facturas/proformas formais (continuam manuais).

## Anti-objectivos (falha mesmo que funcione)
- Um preço chegar ao cliente sem aprovação de um autorizado.
- Um número mal lido da nota de voz ficar oficial sem confirmação humana.
- O consultor ter de sair do Telegram ou preencher um formulário longo — deixa de usar.

## Abordagens consideradas
1. **Nota de voz/texto livre a responder à escalada, estruturada automaticamente, com Confirmar/Corrigir** — ESCOLHIDA como modo principal (Garcia, 16/12): o mais rápido depois de desligar; a confirmação obrigatória cobre o risco de leitura errada.
2. **Perguntas guiadas no Telegram, campo a campo** — ESCOLHIDA também, como alternativa à escolha do consultor (Garcia, 16/12): botão «📝 Responder por perguntas»; e, no modo 1, o bot pergunta só os campos que faltarem.
3. Formulário no portal por link — estruturado, mas obriga a sair do Telegram.

## Decisões do Garcia
- Preço: só o Elísio, que pode delegar outras pessoas.
- Depois do preço oficial: **a) e b)**. A) já; b) quando o modelo WhatsApp for aprovado na Meta (pedido ao Muse).
- Canal: Telegram (centro de operações).

## Como funciona
**Relato — o consultor escolhe o modo.** Depois de «Eu trato», a mensagem da escalada mostra: «🎤 Responda a esta mensagem com voz ou texto» e o botão «📝 Responder por perguntas».
- Modo perguntas: o bot pergunta um campo de cada vez (resultado → produto → quantidade → preço total → prazo → próximo passo/nota), com botões onde dá (ganho/perdido/pendente; «saltar» nos opcionais), e termina no mesmo resumo com Confirmar/Corrigir.
- Modo livre: o consultor responde (reply) à mensagem da escalada com voz ou texto. Voz → transcrição (ElevenLabs speech-to-text, a chave já está na Vercel). O texto é arrumado em: preço total (Kz), preço unitário, quantidade, produto/descrição, prazo, próximo passo, resultado (ganho / perdido / pendente) e nota livre. Se faltar um campo obrigatório (resultado; e, se ganho/pendente, preço e quantidade), o bot pergunta só esse. O bot devolve o resumo com **Confirmar** / **Corrigir** (Corrigir = mandar outra nota, que substitui). Sem confirmação nada fica registado como oficial.

**Regra do preço.**
- Lista «autorizados a dar preço»: Elísio sempre; ele liga/desliga outras pessoas no separador Consultores (registado em audit_logs).
- Relato de autorizado + Confirmar → preço oficial.
- Relato de não-autorizado → «por aprovar»: os autorizados recebem no Telegram **Aprovar** / **Ajustar** (Ajustar = responder com o valor certo); o primeiro decide.
- ≥ 1.000.000 Kz exige sempre o Elísio (aprovado), coerente com a escalada de valor alto.

**Depois do preço oficial.**
- (a) Fica no histórico do cliente (crm_activities), cria/actualiza o negócio no CRM com valor e estado, fecha a escalada com a nota, e a ferramenta consultar_memoria_cliente passa a devolver «orçamento aprovado» (valor, quantidade, prazo, válido até). O agente apresenta-o como está e não o altera.
- (b) Com o modelo `luena_proposta_orcamento` activo: envio imediato ao cliente; se a janela de 24 h estiver aberta pode ir como mensagem normal, senão vai pelo modelo. Botão «Aceitar proposta» → encomenda provisória com o valor oficial → segue o fluxo existente (dados de pagamento → comprovativo → validação → produção). «Falar com consultor» → volta à escalada. Interruptor próprio (off/test/live) como os outros avisos.

**Comprovativo de um orçamento (decisão do Garcia).** O cliente envia o comprovativo ao agente (fluxo registar_comprovativo existente, ligado ao orçamento/encomenda pelo cliente). Se o cliente o mandar ao consultor (WhatsApp pessoal, por exemplo), o consultor tem de o reencaminhar ao bot do Telegram em resposta à escalada/orçamento; entra como comprovativo dessa encomenda e segue a validação normal (botões Validar/Recusar). A mensagem ao consultor depois de «Aceitar proposta» lembra-o disto.

**Dados para precificação futura (decisão do Garcia).** Os orçamentos ficam numa tabela própria e guardam, além do preço, os factores que o explicam, para mais tarde treinar um pequeno modelo de precificação: produto/categoria, técnica (sublimação, estampagem, bordado…), tecido, quantidade, preço unitário e total, prazo pedido e se houve urgência, quem deu o preço, resultado (aceite/recusado/expirado e motivo se perdido), e ligação à encomenda para cruzar com o custo e a margem reais (order_costs/order_margins). Nenhum modelo de ML nesta fase; só a recolha limpa.

**Seguimento garantido.** Na sincronização das conversas, se a conversa tem needs_human = true e não há escalada aberta para esse cliente, cria-se uma escalada automaticamente (motivo «seguimento»), respeitando a fila de fora de horário.

## Restrições
- Telegram é o canal principal; o WhatsApp da equipa continua só para valor alto.
- Testes só com +351961767411 antes de live; live só com «aprovado» do Garcia.
- Publicar via git + create_deployment; segredos só em env vars.
- Preço/IBAN nunca inventados pelo agente.

## Decisões aprovadas (16/12)
1. ≥ 1.000.000 Kz → sempre o Elísio.
2. Validade por omissão do orçamento: 7 dias.
3. Aceite → encomenda directamente em aguarda_pagamento; comprovativo ao agente, ou ao consultor que o passa pelo Telegram.
4. Tabela própria de orçamentos, preparada para ML de precificação no futuro.

## Deixado ao construtor
- Modelo de texto usado para estruturar o relato (Gemini/AI Gateway) e o formato exacto do resumo.
- Esquema da tabela `quotes` (ligada a escalation/cliente/negócio/encomenda; estados por_aprovar/oficial/enviado/aceite/recusado/expirado) e como extrair técnica/tecido do relato.

## À parte (bug visto nos leads)
Edgar Pombal (criativo 13, 16/12 08:03): o agente não conseguiu registar a alteração ao criativo aprovado («sistema falhou») → escalada 5. Investigar separadamente.
