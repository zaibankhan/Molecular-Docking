-- Molecular Docking Platform initial schema
-- Apply in Supabase SQL editor or via supabase db push.

create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.docking_jobs (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  input_payload jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  result_summary jsonb,
  error text,
  out_dir text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create table if not exists public.docking_results (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique references public.docking_jobs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  affinity double precision,
  poses jsonb not null default '[]'::jsonb,
  interactions jsonb not null default '[]'::jsonb,
  admet jsonb not null default '{}'::jsonb,
  result_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.uploaded_files (
  id uuid primary key default gen_random_uuid(),
  job_id uuid references public.docking_jobs(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  filename text not null,
  storage_path text,
  local_path text,
  size_bytes bigint,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.user_activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_docking_jobs_user_created on public.docking_jobs(user_id, created_at desc);
create index if not exists idx_docking_jobs_status on public.docking_jobs(status, created_at desc);
create index if not exists idx_docking_results_user_created on public.docking_results(user_id, created_at desc);
create index if not exists idx_uploaded_files_user_created on public.uploaded_files(user_id, created_at desc);
create index if not exists idx_user_activity_user_created on public.user_activity(user_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists trg_docking_jobs_updated_at on public.docking_jobs;
create trigger trg_docking_jobs_updated_at before update on public.docking_jobs
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.docking_jobs enable row level security;
alter table public.docking_results enable row level security;
alter table public.uploaded_files enable row level security;
alter table public.user_activity enable row level security;

-- Profiles: owner only
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own" on public.profiles for select using (auth.uid() = id);
drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles for insert with check (auth.uid() = id);
drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

-- Docking jobs: owner only
drop policy if exists "docking_jobs_select_own" on public.docking_jobs;
create policy "docking_jobs_select_own" on public.docking_jobs for select using (auth.uid() = user_id);
drop policy if exists "docking_jobs_insert_own" on public.docking_jobs;
create policy "docking_jobs_insert_own" on public.docking_jobs for insert with check (auth.uid() = user_id);
drop policy if exists "docking_jobs_update_own" on public.docking_jobs;
create policy "docking_jobs_update_own" on public.docking_jobs for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Docking results: owner only
drop policy if exists "docking_results_select_own" on public.docking_results;
create policy "docking_results_select_own" on public.docking_results for select using (auth.uid() = user_id);
drop policy if exists "docking_results_insert_own" on public.docking_results;
create policy "docking_results_insert_own" on public.docking_results for insert with check (auth.uid() = user_id);

-- Uploaded files: owner only
drop policy if exists "uploaded_files_select_own" on public.uploaded_files;
create policy "uploaded_files_select_own" on public.uploaded_files for select using (auth.uid() = user_id);
drop policy if exists "uploaded_files_insert_own" on public.uploaded_files;
create policy "uploaded_files_insert_own" on public.uploaded_files for insert with check (auth.uid() = user_id);

-- User activity: owner only
drop policy if exists "user_activity_select_own" on public.user_activity;
create policy "user_activity_select_own" on public.user_activity for select using (auth.uid() = user_id);
drop policy if exists "user_activity_insert_own" on public.user_activity;
create policy "user_activity_insert_own" on public.user_activity for insert with check (auth.uid() = user_id);

-- Storage bucket (private). Run in Supabase SQL editor; adjust if bucket already exists.
insert into storage.buckets (id, name, public)
values ('docking-files', 'docking-files', false)
on conflict (id) do nothing;

-- Storage object policies: users may manage only their own folder prefix {user_id}/...
drop policy if exists "docking_files_select_own" on storage.objects;
create policy "docking_files_select_own" on storage.objects
for select using (bucket_id = 'docking-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "docking_files_insert_own" on storage.objects;
create policy "docking_files_insert_own" on storage.objects
for insert with check (bucket_id = 'docking-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "docking_files_update_own" on storage.objects;
create policy "docking_files_update_own" on storage.objects
for update using (bucket_id = 'docking-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "docking_files_delete_own" on storage.objects;
create policy "docking_files_delete_own" on storage.objects
for delete using (bucket_id = 'docking-files' and (storage.foldername(name))[1] = auth.uid()::text);
