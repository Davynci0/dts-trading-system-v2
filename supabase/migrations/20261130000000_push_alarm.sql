-- The trade alarm on the phone (lib/push.ts): the server's Web Push key pair and the devices that turned alarms on.
-- Both tables are read and written by the server only (service role); row level security is on and no policy is given.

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
  -- the trade whose alarm was last tapped on this device: its repeats stop there
  acked_signal uuid
);

alter table public.push_config enable row level security;
alter table public.push_subscriptions enable row level security;
