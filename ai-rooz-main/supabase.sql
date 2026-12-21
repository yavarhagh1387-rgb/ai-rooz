-- AI Rooz user preferences & favorites table
create table if not exists public.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  interests jsonb not null default '{"general":0,"video":0,"image":0,"news":0}'::jsonb,
  queries jsonb not null default '[]'::jsonb,
  favorites jsonb not null default '[]'::jsonb,
  notify_email boolean not null default true,
  updated_at timestamptz not null default now(),
  last_notified_at timestamptz
);

alter table public.user_preferences enable row level security;

drop policy if exists "users read own preferences" on public.user_preferences;
create policy "users read own preferences"
on public.user_preferences for select
using (auth.uid() = user_id);

drop policy if exists "users insert own preferences" on public.user_preferences;
create policy "users insert own preferences"
on public.user_preferences for insert
with check (auth.uid() = user_id);

drop policy if exists "users update own preferences" on public.user_preferences;
create policy "users update own preferences"
on public.user_preferences for update
using (auth.uid() = user_id)
with check (auth.uid() = user_id);

drop policy if exists "users delete own preferences" on public.user_preferences;
create policy "users delete own preferences"
on public.user_preferences for delete
using (auth.uid() = user_id);
