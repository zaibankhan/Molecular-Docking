alter table public.docking_jobs
  add column if not exists worker_id text,
  add column if not exists lease_until timestamptz,
  add column if not exists attempts integer not null default 0;

create index if not exists idx_docking_jobs_lease
  on public.docking_jobs(status, lease_until)
  where status = 'running';

create or replace function public.claim_docking_job(p_worker_id text, p_lease_seconds integer default 120)
returns setof public.docking_jobs
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare claimed public.docking_jobs;
begin
  select * into claimed
  from public.docking_jobs
  where status = 'queued'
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

create or replace function public.heartbeat_docking_job(
  p_job_id uuid, p_worker_id text, p_lease_seconds integer default 120
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  update public.docking_jobs
  set lease_until = now() + make_interval(secs => greatest(p_lease_seconds, 30)), updated_at = now()
  where id = p_job_id and status = 'running' and worker_id = p_worker_id
    and lease_until > now();
  return found;
end;
$$;

create or replace function public.recover_expired_docking_jobs(p_error text default 'Worker lease expired; job requeued.')
returns table(recovered integer)
language plpgsql
security definer
set search_path = public
as $$
declare changed integer;
begin
  update public.docking_jobs
  set status = 'queued', worker_id = null, lease_until = null, error = p_error, updated_at = now()
  where status = 'running'
    and (lease_until is null or lease_until <= now());
  get diagnostics changed = row_count;
  return query select changed;
end;
$$;

create or replace function public.finish_docking_job(
  p_job_id uuid, p_worker_id text, p_status text, p_error text default null, p_result jsonb default null
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare job public.docking_jobs;
begin
  if p_status not in ('completed', 'failed') then
    raise exception 'Invalid worker completion status: %', p_status;
  end if;
  if p_status = 'completed' and p_result is null then
    raise exception 'Completed docking jobs require a result payload.';
  end if;
  select * into job from public.docking_jobs
  where id = p_job_id and status = 'running' and worker_id = p_worker_id
    and lease_until > now()
  for update;
  if not found then return false; end if;
  if p_result is not null then
    insert into public.docking_results (
      job_id, user_id, affinity, poses, interactions, admet, result_json
    ) values (
      job.id, job.user_id,
      nullif(p_result #>> '{docking,best_pose,affinity_kcal_mol}', '')::double precision,
      coalesce(p_result #> '{docking,poses}', '[]'::jsonb),
      coalesce(p_result -> 'interactions', '[]'::jsonb),
      coalesce(p_result #> '{ligand,admet}', '{}'::jsonb), p_result
    )
    on conflict (job_id) do update set
      affinity = excluded.affinity, poses = excluded.poses,
      interactions = excluded.interactions, admet = excluded.admet,
      result_json = excluded.result_json;
  end if;
  update public.docking_jobs set
    status = p_status, error = p_error,
    result_summary = case when p_result is null then null else jsonb_build_object(
      'best_affinity', p_result #> '{docking,best_pose,affinity_kcal_mol}',
      'num_modes', p_result #> '{docking,num_modes}',
      'ligand_smiles', p_result #> '{ligand,canonical_smiles}'
    ) end,
    finished_at = now(), updated_at = now(), worker_id = null, lease_until = null
  where id = p_job_id;
  return true;
end;
$$;

revoke all on function public.claim_docking_job(text, integer) from public, anon, authenticated;
revoke all on function public.heartbeat_docking_job(uuid, text, integer) from public, anon, authenticated;
revoke all on function public.recover_expired_docking_jobs(text) from public, anon, authenticated;
revoke all on function public.finish_docking_job(uuid, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function public.claim_docking_job(text, integer) to service_role;
grant execute on function public.heartbeat_docking_job(uuid, text, integer) to service_role;
grant execute on function public.recover_expired_docking_jobs(text) to service_role;
grant execute on function public.finish_docking_job(uuid, text, text, text, jsonb) to service_role;
