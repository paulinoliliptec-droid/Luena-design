# Plano: Criativo 2D, Pró-forma por Telegram e Afiliados (18/12/2026)

Spec: Drive «SPEC Luena Design - Criativo 2D, Pro-forma e Afiliados» (1DZ6P4kBeW6qrOm9ijdedqJ4TuLN0hgfGnWiwDJc32a8).
Ordem: B → A → C. Tudo atrás de interruptores desligados; testes só com números de teste (WHATSAPP_CLIENT_NOTIFY=test).

## B. Preço negociado e pró-forma por Telegram

Já existe (relato da chamada, 16/12): nota de voz → ElevenLabs scribe_v2 → campos; resumo com Confirmar/Corrigir;
quem pode dar preço (`telegram_recipients.can_price`, ≥ 1 M só o Elísio); escolha do cliente quando a mensagem vem
solta; proposta WhatsApp `luena_proposta_orcamento`; produtos `quote_only` sem preço automático; escalada com cartão.

Falta e vai ser feito:
1. Cartão de confirmação com valores em algarismos **e por extenso** (`lib/kz-extenso.ts`, inverso do que
   `quote-parse.ts` já lê) e botão ❌ Cancelar. Altera `lib/quotes.ts`, `lib/quote-flow.ts`.
2. Várias linhas por orçamento (itens + desconto) e o campo «pedir pró-forma» na extracção. Altera
   `lib/quote-parse.ts` (json_schema), migração `quote_items` + `quotes.discount_kz`, `quotes.wants_proforma`.
3. Cliente: pesquisa aproximada no CRM; 0 ou >1 resultados → botões; 0 → «criar cliente novo?». Altera
   `lib/post-call-flow.ts`.
4. Utilizador sem permissão: recusa e regista em `audit_logs` (`pricing.denied`). Altera `app/api/telegram/webhook/route.ts`.
5. Histórico: `quote_price_history` (quem, quando, transcrição, ficheiro de voz, preço anterior).
6. Pró-forma PDF (`lib/proforma.ts`, pdfkit, mesmo desenho da pró-forma LilipTech da Sofia; logótipo
   `brand/logo_luena.svg`, morada e contactos do site, IBAN BAI e titular de `lib/payments.ts`, NIF em
   `LUENA_NIF` (configuração), numeração `PF 2026/0001` por contador na BD, versões `-v2` com a anterior
   «substituída», menção «Este documento não serve de fatura.»). Guardada no Supabase Storage ligada ao orçamento.
   Envio WhatsApp: documento dentro das 24 h; fora, modelo `luena_proforma_enviada` (a submeter à Meta).
   Ponto de integração vazio `lib/invoicing.ts` para o software certificado AGT.
7. Testes `lib/proforma.test.ts`, `lib/kz-extenso.test.ts`, extensões de `quotes.test.ts`, `permissions.test.ts`,
   incluindo o áudio de teste da Maria Santos (texto transcrito → cartão correcto).

## A. Botão «Gerar criativo 2D»

O Muse (Meta Model API `muse-image-1.0` ou Vercel AI Gateway, formato OpenAI Images) só devolve 1024×1024 e
não aceita seed nem tamanho de impressão: o 300 DPI exige upscale à parte. vtracer, Inkscape, LittleCMS e as
fontes não correm numa função Vercel: proposta de **worker em Cloud Run** (contentor com vtracer, inkscape,
imagemagick+lcms, fonttools, Black Ops One/Stardos Stencil OFL) chamado por uma fila (tabela `creative_jobs`).
- Arte sem texto pelo Muse → upscale (Real-ESRGAN no worker) → vtracer com paleta de 6–10 cores → texto em
  paths por fonttools (arco e vertical) → SVG com camadas nomeadas → PNG 300 DPI, PDF e EPS (Inkscape), CMYK por
  perfil ICC configurável → preflight (DPI, cores, tamanho do SVG, texto = briefing).
- Back-office: botão na encomenda com RGB / CMYK / Ambos, estado a gerar → pronto / erro, downloads, Telegram
  à produção, regenerar só o texto.
- Primeira fase: 2D a partir das referências + briefing, com aviso de que pode diferir do mockup aprovado.
  Inverter a ordem (mockup a partir do 2D) fica para depois de o 2D estar provado.
Ficheiros: `worker-criativo/` (novo), `lib/creative-2d.ts`, `app/api/criativos/2d/route.ts`, painel da encomenda.

## C. Afiliados

Novo: tabelas `affiliates`, `affiliate_clicks`, `affiliate_attributions`, `affiliate_commissions`; páginas
`/afiliados` (registo com 3 campos + termos), `/r/[codigo]` (regista clique e redirecciona para o wa.me com o
código), `/afiliados/painel` (link mágico); leitura do código na 1.ª mensagem (webhook ElevenLabs →
`lib/affiliates.ts`); regras first-touch, janela, cliente pré-existente e auto-indicação bloqueados; comissão
pendente → disponível → paga, anulada se cancelada; admin no portal (lista, reclamações, CSV); 5 modelos Meta.
Só começa depois das respostas do Elísio (abaixo).

## Perguntas em aberto

Respondidas pelo código:
1. Muse: Meta Model API `https://api.meta.ai/v1`, modelo `muse-image-1.0` (alternativa Vercel AI Gateway
   `meta/muse-image-1.0`), `/images/generations` e `/images/edits` com até 6 referências, 1024×1024, base64, JPEG;
   o projecto não usa seed.
4. Dados da Luena: logótipo `brand/logo_luena.svg`; morada Luanda, Bairro Mártires de Kifangondo, Rua Nº 1;
   WhatsApp +244 944 692 292; comercial@ e geral@luenadesign.com; conta BAI …004000006111572710149, titular
   «Luena Design». O NIF 5417289736 vai para `LUENA_NIF`. Falta o IBAN completo com o prefixo AO06 confirmado.

Para o Garcia / Elísio:
2. Medidas finais de impressão por produto (regata, t-shirt, frente/costas).
3. Validade da pró-forma (os orçamentos usam 7 dias; a spec sugere 15) e limites de escalada além dos actuais
   (`quote_only`, quente ≥ 100 000 Kz, ≥ 1 000 000 Kz só o Elísio).
5. Afiliados: base do 1 %, primeira compra ou todas, janela, prazo e mínimo, forma de pagamento.
6. Regime de IVA da Luena (o que a pró-forma mostra em «impostos»).
7. Para o A: aprovar um worker em Cloud Run (custo pequeno, só corre quando se carrega no botão) e o perfil ICC
   CMYK da gráfica (ex.: FOGRA39 ou o do fornecedor de sublimação).
