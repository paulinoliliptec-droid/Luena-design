# Testes automáticos de permissões

Duas camadas, ambas automáticas:

1. **Código (servidor)** — `web/lib/permissions.test.ts`, corre com `npm test`.
   - Mapa de permissões: cada rota de `app/api` tem de estar classificada (admin, equipa por secção, agente, cron, webhook, link de acesso) e ter a protecção correspondente no código. Uma rota nova sem classificação faz o teste falhar.
   - Nenhum componente do navegador refere segredos; nenhuma variável `NEXT_PUBLIC_` tem nome de segredo.
   - Isolamento entre secções na Produção: `staffMayAct`, `visibleOrdersFor`, `mayAssign`.

2. **Base de dados (RLS)** — função `private.rls_selftest()` no Supabase, corrida todos os dias às 05:00 UTC
   (06:00 Luanda) pelo cron `luena-testes-permissoes` através de `private.rls_selftest_run()`.
   - Estrutura: RLS ligado em todas as tabelas de `public`; buckets privados; nenhuma regra aberta a `anon` ou `true`;
     funções SECURITY DEFINER fechadas a anónimos e, para a equipa, só `is_admin` e `receive_purchase` (que verifica `is_admin`).
   - Leitura: simula anónimo, administrador, funcionário, responsável de secção e administrador desactivado e compara,
     tabela a tabela, o que cada um vê com o que devia ver.
   - Escrita: um funcionário tenta promover-se, mudar valores pagos, lançar custos, mexer no catálogo, ponto, auditoria,
     finanças, custos previstos, funções de admin e o rastreio directo — tudo tem de ser recusado. Controlo: o admin consegue.
   - Os dados de teste (utilizadores `*@teste.invalid`, encomenda `LD-RLSTST`) são criados e desfeitos numa subtransacção.
   - Resultado guardado em `public.rls_test_runs` (portal → Sistema → Observabilidade). Falhas vão para `app_errors`.

Correr à mão (SQL Editor): `select * from private.rls_selftest();`
Ver o código: `select pg_get_functiondef('private.rls_selftest()'::regprocedure);`

Ao criar uma tabela nova: ligar RLS e, se for lida pela equipa ou só pelo próprio, juntá-la a `team_read` ou `own_only`
na função; caso contrário o teste assume que só o administrador a lê.
