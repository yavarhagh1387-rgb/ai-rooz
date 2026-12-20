-- AI Rooz user preferences table
create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  interests jsonb not null default '{"video":0,"image":0,"news":0}'::jsonb,
  queries jsonb not null default '[]'::jsonb,
  notify_email boolean not null default true,
  updated_at timestamptz not null default now(),
  last_notified_at timestamptz
);

alter table public.user_preferences enable row level security;

create policy "users read own preferences"
on public.user_preferences for select
using (auth.uid() = user_id);

create policy "users insert own preferences"
on public.user_preferences for insert
with check (auth.uid() = user_id);

create policy "users update own preferences"
on public.user_preferences for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);
