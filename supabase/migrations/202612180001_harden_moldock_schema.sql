-- MOLDOCK hardened schema for a fresh, independent Supabase project.
-- Backend-managed job, result, file, and activity writes use the service_role.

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
  status text not null check (
    status in ('queued', 'running', 'completed', 'failed', 'cancelled')
  ),
  input_payload jsonb not null default '{}'::jsonb,
  config jsonb not null default '{}'::jsonb,
  result_summary jsonb,
  error text,
  out_dir text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  constraint docking_jobs_id_user_id_key unique (id, user_id)
);

create table if not exists public.docking_results (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  affinity double precision,
  poses jsonb not null default '[]'::jsonb,
  interactions jsonb not null default '[]'::jsonb,
  admet jsonb not null default '{}'::jsonb,
  result_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint docking_results_job_owner_fkey
    foreign key (job_id, user_id)
    references public.docking_jobs(id, user_id)
    on delete cascade
);

create table if not exists public.uploaded_files (
  id uuid primary key default gen_random_uuid(),
  job_id uuid,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  filename text not null,
  storage_path text,
  local_path text,
  size_bytes bigint,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint uploaded_files_job_owner_fkey
    foreign key (job_id, user_id)
    references public.docking_jobs(id, user_id)
    on delete cascade
);

create table if not exists public.user_activity (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Upgrade the original migration's job-only foreign keys to owner-matching keys.
alter table public.docking_jobs
  drop constraint if exists docking_jobs_id_user_id_key;
alter table public.docking_jobs
  add constraint docking_jobs_id_user_id_key unique (id, user_id);

alter table public.docking_results
  drop constraint if exists docking_results_job_id_fkey;
alter table public.docking_results
  drop constraint if exists docking_results_job_owner_fkey;
alter table public.docking_results
  add constraint docking_results_job_owner_fkey
  foreign key (job_id, user_id)
  references public.docking_jobs(id, user_id)
  on delete cascade;

alter table public.uploaded_files
  drop constraint if exists uploaded_files_job_id_fkey;
alter table public.uploaded_files
  drop constraint if exists uploaded_files_job_owner_fkey;
alter table public.uploaded_files
  add constraint uploaded_files_job_owner_fkey
  foreign key (job_id, user_id)
  references public.docking_jobs(id, user_id)
  on delete cascade;

create index if not exists idx_docking_jobs_user_created
  on public.docking_jobs(user_id, created_at desc);
create index if not exists idx_docking_jobs_status
  on public.docking_jobs(status, created_at desc);
create index if not exists idx_docking_results_user_created
  on public.docking_results(user_id, created_at desc);
create index if not exists idx_uploaded_files_user_created
  on public.uploaded_files(user_id, created_at desc);
create index if not exists idx_uploaded_files_job_owner
  on public.uploaded_files(job_id, user_id)
  where job_id is not null;
create index if not exists idx_user_activity_user_created
  on public.user_activity(user_id, created_at desc);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

drop trigger if exists trg_docking_jobs_updated_at on public.docking_jobs;
create trigger trg_docking_jobs_updated_at
before update on public.docking_jobs
for each row execute function public.set_updated_at();

alter table public.profiles enable row level security;
alter table public.docking_jobs enable row level security;
alter table public.docking_results enable row level security;
alter table public.uploaded_files enable row level security;
alter table public.user_activity enable row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own
on public.profiles for select to authenticated
using (auth.uid() = id);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own
on public.profiles for insert to authenticated
with check (auth.uid() = id);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own
on public.profiles for update to authenticated
using (auth.uid() = id)
with check (auth.uid() = id);

-- Authenticated clients can read their own jobs but cannot forge lifecycle state.
drop policy if exists docking_jobs_select_own on public.docking_jobs;
drop policy if exists docking_jobs_insert_own on public.docking_jobs;
drop policy if exists docking_jobs_update_own on public.docking_jobs;
create policy docking_jobs_select_own
on public.docking_jobs for select to authenticated
using (auth.uid() = user_id);

drop policy if exists docking_results_select_own on public.docking_results;
drop policy if exists docking_results_insert_own on public.docking_results;
create policy docking_results_select_own
on public.docking_results for select to authenticated
using (auth.uid() = user_id);

drop policy if exists uploaded_files_select_own on public.uploaded_files;
drop policy if exists uploaded_files_insert_own on public.uploaded_files;
create policy uploaded_files_select_own
on public.uploaded_files for select to authenticated
using (auth.uid() = user_id);

-- Activity and all backend-managed inserts/updates are service-role-only.
drop policy if exists user_activity_select_own on public.user_activity;
drop policy if exists user_activity_insert_own on public.user_activity;
create policy user_activity_select_own
on public.user_activity for select to authenticated
using (auth.uid() = user_id);

drop policy if exists docking_jobs_service_role_all on public.docking_jobs;
create policy docking_jobs_service_role_all
on public.docking_jobs for all to service_role
using (true)
with check (true);

drop policy if exists docking_results_service_role_all on public.docking_results;
create policy docking_results_service_role_all
on public.docking_results for all to service_role
using (true)
with check (true);

drop policy if exists uploaded_files_service_role_all on public.uploaded_files;
create policy uploaded_files_service_role_all
on public.uploaded_files for all to service_role
using (true)
with check (true);

drop policy if exists user_activity_service_role_all on public.user_activity;
create policy user_activity_service_role_all
on public.user_activity for all to service_role
using (true)
with check (true);

grant usage on schema public to authenticated, service_role;

revoke all privileges on table
  public.profiles,
  public.docking_jobs,
  public.docking_results,
  public.uploaded_files,
  public.user_activity
from anon, authenticated, service_role;

grant select, insert, update
  on public.profiles to authenticated;

-- Avoid exposing internal paths, raw worker errors, and configuration JSON to clients.
grant select (
  id, user_id, status, result_summary, created_at, updated_at, started_at, finished_at
) on public.docking_jobs to authenticated;

grant select
  on public.docking_results to authenticated;

-- local_path is deliberately excluded from authenticated access.
grant select (
  id, job_id, user_id, kind, filename, storage_path, size_bytes, metadata, created_at
) on public.uploaded_files to authenticated;

grant all privileges
  on public.profiles,
     public.docking_jobs,
     public.docking_results,
     public.uploaded_files,
     public.user_activity
  to service_role;

-- Private bucket. Backend writes use user_id/job_id/filename object names.
insert into storage.buckets (id, name, public)
values ('docking-files', 'docking-files', false)
on conflict (id) do update
set name = excluded.name,
    public = false;

drop policy if exists docking_files_select_own on storage.objects;
drop policy if exists docking_files_insert_own on storage.objects;
drop policy if exists docking_files_update_own on storage.objects;
drop policy if exists docking_files_delete_own on storage.objects;
create policy docking_files_select_own
on storage.objects for select to authenticated
using (
  bucket_id = 'docking-files'
  and (storage.foldername(name))[1] = auth.uid()::text
);

drop policy if exists docking_files_service_role_all on storage.objects;
create policy docking_files_service_role_all
on storage.objects for all to service_role
using (true)
with check (true);
