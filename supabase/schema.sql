-- DTS — Forex Trading System schema
-- Run this in the Supabase SQL editor once per project.
-- Auth users are managed by Supabase Auth; these tables hang off that.

-- Final signals (and skipped-for-risk records), one row per event (Section 8).
create table if not exists public.signals (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  pair text not null,
  direction text not null check (direction in ('long', 'short')),
  strategy text not null check (strategy in ('trendline', 'structure', 'zones', 'setforget', 'fibonacci', 'breakout', 'sr', 'trend')),
  -- trend system: which entry type fired, and its trailing stop (no take-profit)
  variant text,
  trail_distance double precision,
  trail_stop double precision,
  trail_checked_at timestamptz,
  entry double precision not null,
  stop_loss double precision not null,
  take_profit double precision not null,
  r_multiple double precision,
  confidence int not null check (confidence between 0 and 20),
  confirmations jsonb not null default '{}'::jsonb,
  vision_note text,
  status text not null default 'active' check (status in ('active', 'closed', 'skipped')),
  skip_reason text,
  -- outcome scoring: did this (skipped or active) trade go on to hit TP or SL?
  outcome text check (outcome in ('win', 'loss', 'expired')),
  outcome_r double precision,
  outcome_at timestamptz,
  -- price at which TP/SL was hit, and the market structure each level was anchored to
  outcome_price double precision,
  sl_basis text,
  tp_basis text,
  -- a stale open trade retired by a newer, better setup on the same pair
  replaces uuid references public.signals (id) on delete set null,
  replace_reason text,
  superseded_by uuid references public.signals (id) on delete set null,
  superseded_at timestamptz
);

-- One row per backtest execution (Section 7).
create table if not exists public.backtest_runs (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  range_start timestamptz,
  range_end timestamptz,
  pairs text[] not null default '{}',
  timeframes text[] not null default '{}',
  config jsonb not null default '{}'::jsonb,
  notes text
);

-- Metrics rows per run: scope like 'combined', 'strategy:trendline', or 'pair:EUR_USD'.
create table if not exists public.backtest_results (
  id uuid primary key default gen_random_uuid(),
  run_id uuid not null references public.backtest_runs(id) on delete cascade,
  scope text not null,
  metrics jsonb not null,
  unique (run_id, scope)
);

-- Persisted detector state between runs: trendlines, zones, pivots, fib setups (Section 1).
create table if not exists public.market_state (
  id uuid primary key default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  pair text not null,
  timeframe text not null,
  kind text not null check (kind in ('trendline', 'zone', 'pivot', 'fib', 'setup')),
  dedupe_key text not null,
  payload jsonb not null,
  unique (pair, timeframe, kind, dedupe_key)
);

alter table public.signals enable row level security;
alter table public.backtest_runs enable row level security;
alter table public.backtest_results enable row level security;
alter table public.market_state enable row level security;

-- Any authenticated user can read/write their workspace data.
-- Tighten to per-user rows when multi-user scoping is added.
create policy "authenticated read/write signals"
  on public.signals for all to authenticated using (true) with check (true);
create policy "authenticated read/write backtest_runs"
  on public.backtest_runs for all to authenticated using (true) with check (true);
create policy "authenticated read/write backtest_results"
  on public.backtest_results for all to authenticated using (true) with check (true);
create policy "authenticated read/write market_state"
  on public.market_state for all to authenticated using (true) with check (true);

-- The trade alarm on the phone (lib/push.ts): server only, no policies.
create table if not exists public.push_config (
  id int primary key check (id = 1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  acked_signal uuid
);
alter table public.push_config enable row level security;
alter table public.push_subscriptions enable row level security;
