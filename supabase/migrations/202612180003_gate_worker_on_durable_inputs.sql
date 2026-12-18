alter table public.docking_jobs
  add column if not exists ready_for_worker boolean not null default true;

create or replace function public.claim_docking_job(
  p_worker_id text, p_lease_seconds integer default 120
)
returns setof public.docking_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare claimed public.docking_jobs;
begin
  select * into claimed
  from public.docking_jobs
  where status = 'queued' and ready_for_worker
  order by created_at
  for update skip locked
  limit 1;
  if not found then return; end if;
  update public.docking_jobs
  set status = 'running', worker_id = p_worker_id,
      lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 30)),
      attempts = attempts + 1, started_at = coalesce(started_at, now()), updated_at = now()
  where id = claimed.id returning * into claimed;
  return next claimed;
end;
$$;

create or replace function public.recover_expired_docking_jobs(
  p_error text default 'Worker lease expired; job requeued.'
)
returns table(recovered integer)
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  changed integer;
  abandoned integer;
begin
  update public.docking_jobs
  set status = 'queued', worker_id = null, lease_until = null,
      error = p_error, updated_at = now()
  where status = 'running' and (lease_until is null or lease_until <= now());
  get diagnostics changed = row_count;

  update public.docking_jobs
  set status = 'failed', error = 'Submission did not finish persisting its input metadata.',
      finished_at = now(), updated_at = now()
  where status = 'queued' and not ready_for_worker
    and created_at < now() - interval '15 minutes';
  get diagnostics abandoned = row_count;
  return query select changed + abandoned;
end;
$$;

revoke all on function public.claim_docking_job(text, integer) from public, anon, authenticated;
grant execute on function public.claim_docking_job(text, integer) to service_role;
revoke all on function public.recover_expired_docking_jobs(text) from public, anon, authenticated;
grant execute on function public.recover_expired_docking_jobs(text) to service_role;
