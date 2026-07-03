-- =====================================================================
-- 0001_init_schema.sql  — profiles, style_presets, orders,
-- generation_jobs, credits_ledger + RLS + balance/broadcast triggers.
-- Tables declared in dependency order so inline FKs resolve:
--   profiles -> style_presets -> orders -> generation_jobs -> credits_ledger.
-- All money/job/order writes are server-side (sb_secret_ key) only.
-- =====================================================================

-- ---------- profiles ----------
create table public.profiles (
  id             uuid primary key references auth.users (id) on delete cascade,
  display_name   text,
  avatar_url     text,
  locale         text not null default 'ko',
  credit_balance int  not null default 0,   -- CACHE, maintained by trigger from credits_ledger
  created_at     timestamptz not null default now()
);

-- Auto-create a profile row when an auth user is created.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  insert into public.profiles (id, display_name, avatar_url, locale)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'name', new.raw_user_meta_data ->> 'full_name'),
    new.raw_user_meta_data ->> 'avatar_url',
    coalesce(new.raw_user_meta_data ->> 'locale', 'ko')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- style_presets ----------
create table public.style_presets (
  id              uuid primary key default gen_random_uuid(),
  slug            text unique not null,
  name_ko         text not null,
  name_en         text,
  intent          text,                             -- 'trendy' | 'corporate' | 'seasonal' ...
  prompt_template text not null,
  preview_url     text,
  default_model   text not null default 'gpt_image_2'
                    check (default_model in ('gpt_image_2','nano_banana_pro','nano_banana_flash')),
  credits_cost    int  not null default 1,
  is_active       boolean not null default true,
  sort_order      int not null default 0
);

-- ---------- orders ----------
create table public.orders (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  provider            text not null check (provider in ('payapp','portone')),
  provider_payment_id text not null,               -- PayApp mul_no
  amount_minor        int  not null,               -- KRW is integer-valued; store won amount
  currency            text not null default 'KRW',
  credits_granted     int  not null,
  status              text not null default 'pending'
                        check (status in ('pending','paid','failed','refunded')),
  raw_payload         jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint orders_provider_payment_key unique (provider, provider_payment_id)
);

create index orders_user_id_idx on public.orders (user_id);

-- ---------- generation_jobs ----------
create table public.generation_jobs (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references auth.users (id) on delete cascade,
  status              text not null default 'queued'
                        check (status in ('queued','processing','done','failed')),
  model               text not null
                        check (model in ('gpt_image_2','nano_banana_pro','nano_banana_flash')),
  quality             text not null default 'medium'
                        check (quality in ('low','medium','high')),
  style_preset_id     uuid references public.style_presets (id),
  aspect_ratio        text check (aspect_ratio in ('1:1','4:5')),
  image_count         int  not null default 1,
  source_object_paths text[] not null default '{}',
  output_object_paths text[] not null default '{}',
  credits_cost        int  not null,
  is_preview          boolean not null default false,
  error               text,
  created_at          timestamptz not null default now(),
  started_at          timestamptz,
  completed_at        timestamptz
);

create index generation_jobs_user_id_idx on public.generation_jobs (user_id);
create index generation_jobs_status_idx  on public.generation_jobs (status);

-- Realtime: broadcast job changes to the owner's private channel.
create or replace function public.broadcast_generation_job()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  perform realtime.broadcast_changes(
    'job:' || coalesce(new.user_id, old.user_id)::text, -- topic (private channel)
    tg_op,                                              -- event
    tg_op,                                              -- operation
    tg_table_name,                                      -- table
    tg_table_schema,                                    -- schema
    new,                                                -- new record
    old                                                 -- old record
  );
  return null;
end;
$$;

create trigger trg_generation_jobs_broadcast
  after insert or update on public.generation_jobs
  for each row execute function public.broadcast_generation_job();

-- ---------- credits_ledger (append-only, source of truth) ----------
create table public.credits_ledger (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null references auth.users (id) on delete cascade,
  delta               int  not null,   -- +purchase/+bonus, -debit, +refund
  reason              text not null check (reason in
                        ('purchase','generation_debit','refund','signup_bonus','admin_adjust')),
  job_id              uuid null references public.generation_jobs (id),
  order_id            uuid null references public.orders (id),
  provider_payment_id text null,        -- payment idempotency key (PayApp mul_no)
  created_at          timestamptz not null default now(),
  constraint credits_ledger_provider_payment_id_key unique (provider_payment_id)
);

create index credits_ledger_user_id_idx on public.credits_ledger (user_id);

-- BEFORE INSERT balance guard: reject any row that would drive balance < 0.
create or replace function public.enforce_credit_balance()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
declare
  current_balance int;
begin
  -- Serialize per-user within this transaction: without this, two concurrent
  -- debit inserts for the same user can both read a stale balance under
  -- READ COMMITTED, both pass the check, and both commit (double-spend).
  -- Free when uncontended; blocks concurrent same-user debits until the
  -- first commits/rolls back.
  perform pg_advisory_xact_lock(hashtextextended(new.user_id::text, 0));

  select coalesce(sum(delta), 0) into current_balance
  from public.credits_ledger
  where user_id = new.user_id;

  if current_balance + new.delta < 0 then
    raise exception 'insufficient_credits: balance % + delta % < 0',
      current_balance, new.delta
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger trg_credits_ledger_guard
  before insert on public.credits_ledger
  for each row execute function public.enforce_credit_balance();

-- AFTER INSERT: maintain profiles.credit_balance cache.
create or replace function public.sync_credit_balance()
returns trigger
language plpgsql
security definer set search_path = ''
as $$
begin
  update public.profiles
  set credit_balance = credit_balance + new.delta
  where id = new.user_id;
  return new;
end;
$$;

create trigger trg_credits_ledger_sync
  after insert on public.credits_ledger
  for each row execute function public.sync_credit_balance();

-- =====================================================================
-- Row Level Security
-- =====================================================================
alter table public.profiles        enable row level security;
alter table public.style_presets   enable row level security;
alter table public.orders          enable row level security;
alter table public.generation_jobs enable row level security;
alter table public.credits_ledger  enable row level security;

-- profiles: owner may SELECT + UPDATE own display fields; no INSERT/DELETE from client.
create policy "profiles_select_own" on public.profiles
  for select using ((select auth.uid()) = id);
create policy "profiles_update_own" on public.profiles
  for update using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

-- profiles: clients may update only these safe columns; credit_balance/id/created_at
-- stay server/trigger-controlled (RLS is row-level, not column-level).
revoke update on public.profiles from anon, authenticated;
grant  update (display_name, avatar_url, locale) on public.profiles to authenticated;

-- style_presets: active presets are publicly readable.
create policy "presets_select_active" on public.style_presets
  for select using (is_active = true);

-- credits_ledger: SELECT own only. No client writes (server secret key bypasses RLS).
create policy "ledger_select_own" on public.credits_ledger
  for select using ((select auth.uid()) = user_id);

-- generation_jobs: SELECT own only. No client writes.
create policy "jobs_select_own" on public.generation_jobs
  for select using ((select auth.uid()) = user_id);

-- orders: SELECT own only. No client writes.
create policy "orders_select_own" on public.orders
  for select using ((select auth.uid()) = user_id);

-- NOTE: No INSERT/UPDATE/DELETE policies on ledger/jobs/orders/presets => RLS denies
-- all client writes. The server uses the sb_secret_ key which bypasses RLS entirely.
-- Realtime: the job:{user_id} topic is a PRIVATE channel; RLS on realtime.messages
-- (Supabase authorization) restricts each user to their own topic (configured in P2).
