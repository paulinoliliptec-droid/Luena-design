-- Programa de afiliados (spec Luena, funcionalidade C). Aplicada como migração «afiliados» no Supabase.
-- Só o servidor (service_role) escreve; o admin lê pelo portal. O afiliado nunca lê tabelas directamente
-- (o painel dele é servido pelo servidor com o link mágico).

create table if not exists public.affiliates (
  id bigint generated always as identity primary key,
  code text not null unique,                       -- LUE-1234
  name text not null,
  email text not null,
  phone text not null unique,                      -- 244XXXXXXXXX, só dígitos
  iban text,                                       -- pedido no registo (decisão do Garcia, 19/12)
  mcx_express text,                                -- número Multicaixa Express
  status text not null default 'por_verificar' check (status in ('por_verificar','activo','suspenso')),
  rate_pct numeric check (rate_pct is null or (rate_pct >= 0 and rate_pct <= 100)), -- null = taxa global
  terms_version text not null,
  terms_accepted_at timestamptz not null,
  phone_code_hash text,
  phone_code_expires timestamptz,
  phone_code_tries smallint not null default 0,
  phone_verified_at timestamptz,
  panel_token_hash text,
  panel_token_expires timestamptz,
  notes text,
  activated_by text,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.affiliate_clicks (
  id bigint generated always as identity primary key,
  affiliate_id bigint references public.affiliates(id) on delete cascade,
  code text not null,
  ua_hash text,
  created_at timestamptz not null default now()
);
create index if not exists affiliate_clicks_aff on public.affiliate_clicks(affiliate_id, created_at desc);

-- Um cliente só pode estar ligado a um afiliado (first-touch: o primeiro fica).
create table if not exists public.affiliate_customers (
  id bigint generated always as identity primary key,
  affiliate_id bigint not null references public.affiliates(id) on delete cascade,
  customer_id uuid references public.crm_customers(id) on delete set null,
  claim_phone text,                                 -- reclamação manual: número indicado pelo afiliado
  source text not null check (source in ('codigo','reclamacao')),
  status text not null default 'ligado' check (status in ('ligado','por_aprovar','rejeitado')),
  el_conversation_id text,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists affiliate_customers_one on public.affiliate_customers(customer_id) where status = 'ligado';

create table if not exists public.affiliate_commissions (
  id bigint generated always as identity primary key,
  affiliate_id bigint not null references public.affiliates(id) on delete restrict,
  customer_id uuid references public.crm_customers(id) on delete set null,
  proof_id bigint not null unique references public.payment_proofs(id) on delete restrict,
  order_id bigint references public.orders(id) on delete set null,
  paid_kz numeric not null,                         -- valor pago pelo cliente
  base_kz numeric not null,                         -- base antes do desconto
  rate_pct numeric not null,
  amount_kz numeric not null,
  status text not null default 'pendente' check (status in ('pendente','disponivel','paga','anulada')),
  available_at timestamptz,
  pay_by date,                                      -- prazo de pagamento (dias úteis)
  paid_at timestamptz,
  paid_by text,
  payment_ref text,
  void_reason text,
  created_at timestamptz not null default now()
);
create index if not exists affiliate_commissions_aff on public.affiliate_commissions(affiliate_id, status);

alter table public.affiliates enable row level security;
alter table public.affiliate_clicks enable row level security;
alter table public.affiliate_customers enable row level security;
alter table public.affiliate_commissions enable row level security;

create policy "admin vê afiliados" on public.affiliates for select using ((select is_admin()));
create policy "admin vê cliques" on public.affiliate_clicks for select using ((select is_admin()));
create policy "admin vê clientes de afiliados" on public.affiliate_customers for select using ((select is_admin()));
create policy "admin vê comissões" on public.affiliate_commissions for select using ((select is_admin()));

-- Definições (editáveis no portal). Começa DESLIGADO até o Garcia aprovar o texto de privacidade.
insert into public.app_settings(key, value, updated_by)
values ('afiliados', '{"enabled": false, "rate_pct": 1, "base": "antes_do_desconto", "pay_within_working_days": 5, "hold_days": 0, "attribution_window_days": null, "min_payout_kz": null, "notify_proforma": false}'::jsonb, 'migração afiliados')
on conflict (key) do nothing;

-- 19/12: botão «Solicitar pagamento» no painel do afiliado (migração «afiliados_pedido_pagamento»).
alter table public.affiliates add column if not exists payout_requested_at timestamptz;
