with required_relations(relation_name, relation_oid) as (
  values
    ('profiles', to_regclass('public.profiles')),
    ('docking_jobs', to_regclass('public.docking_jobs')),
    ('docking_results', to_regclass('public.docking_results')),
    ('uploaded_files', to_regclass('public.uploaded_files')),
    ('user_activity', to_regclass('public.user_activity'))
),
checks(check_name, passed, detail) as (
  select
    'table:' || relation_name,
    relation_oid is not null,
    case when relation_oid is null then 'missing' else 'present' end
  from required_relations
  union all
  select
    'rls:' || relation_name,
    coalesce((select relrowsecurity from pg_class where oid = relation_oid), false),
    case when coalesce(
      (select relrowsecurity from pg_class where oid = relation_oid), false
    ) then 'enabled' else 'disabled or table missing' end
  from required_relations
  union all
  select
    'worker-column:' || required.column_name,
    exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'docking_jobs'
        and column_name = required.column_name
    ),
    case when exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'docking_jobs'
        and column_name = required.column_name
    ) then 'present' else 'missing' end
  from (values
    ('worker_id'), ('lease_until'), ('attempts'), ('ready_for_worker')
  ) as required(column_name)
  union all
  select
    'storage-bucket:docking-files-private',
    coalesce((select not public from storage.buckets where id = 'docking-files'), false),
    coalesce(
      (select case when not public then 'private' else 'public' end
       from storage.buckets where id = 'docking-files'),
      'missing'
    )
  union all
  select
    'rls:storage.objects',
    coalesce((
      select relrowsecurity from pg_class
      where oid = to_regclass('storage.objects')
    ), false),
    case when coalesce((
      select relrowsecurity from pg_class
      where oid = to_regclass('storage.objects')
    ), false) then 'enabled' else 'disabled or table missing' end
  union all
  select
    'policy:' || required.table_name || '.' || required.policy_name,
    exists (
      select 1 from pg_policies
      where schemaname = required.schema_name
        and tablename = required.table_name
        and policyname = required.policy_name
    ),
    case when exists (
      select 1 from pg_policies
      where schemaname = required.schema_name
        and tablename = required.table_name
        and policyname = required.policy_name
    ) then 'present' else 'missing' end
  from (values
    ('public', 'profiles', 'profiles_select_own'),
    ('public', 'profiles', 'profiles_insert_own'),
    ('public', 'profiles', 'profiles_update_own'),
    ('public', 'docking_jobs', 'docking_jobs_select_own'),
    ('public', 'docking_jobs', 'docking_jobs_service_role_all'),
    ('public', 'docking_results', 'docking_results_select_own'),
    ('public', 'docking_results', 'docking_results_service_role_all'),
    ('public', 'uploaded_files', 'uploaded_files_select_own'),
    ('public', 'uploaded_files', 'uploaded_files_service_role_all'),
    ('public', 'user_activity', 'user_activity_select_own'),
    ('public', 'user_activity', 'user_activity_service_role_all'),
    ('storage', 'objects', 'docking_files_select_own'),
    ('storage', 'objects', 'docking_files_service_role_all')
  ) as required(schema_name, table_name, policy_name)
  union all
  select
    'storage-policy:owner-folder-restricted',
    exists (
      select 1 from pg_policies
      where schemaname = 'storage'
        and tablename = 'objects'
        and policyname = 'docking_files_select_own'
        and 'authenticated'::name = any(roles)
        and position('docking-files' in coalesce(qual, '')) > 0
        and position('foldername' in coalesce(qual, '')) > 0
        and position('auth.uid' in coalesce(qual, '')) > 0
    ),
    case when exists (
      select 1 from pg_policies
      where schemaname = 'storage'
        and tablename = 'objects'
        and policyname = 'docking_files_select_own'
        and 'authenticated'::name = any(roles)
        and position('docking-files' in coalesce(qual, '')) > 0
        and position('foldername' in coalesce(qual, '')) > 0
        and position('auth.uid' in coalesce(qual, '')) > 0
    ) then 'authenticated users limited to their own folder' else 'missing or incorrectly scoped' end
  union all
  select
    'storage-policy:service-role-only-writes',
    exists (
      select 1 from pg_policies
      where schemaname = 'storage'
        and tablename = 'objects'
        and policyname = 'docking_files_service_role_all'
        and cmd = 'ALL'
        and 'service_role'::name = any(roles)
    ),
    case when exists (
      select 1 from pg_policies
      where schemaname = 'storage'
        and tablename = 'objects'
        and policyname = 'docking_files_service_role_all'
        and cmd = 'ALL'
        and 'service_role'::name = any(roles)
    ) then 'backend service role' else 'missing or incorrectly scoped' end
  union all
  select
    'worker-rpc:' || required.function_name || ':service-role',
    coalesce(has_function_privilege(
      'service_role', to_regprocedure(required.function_signature), 'EXECUTE'
    ), false),
    case when coalesce(has_function_privilege(
      'service_role', to_regprocedure(required.function_signature), 'EXECUTE'
    ), false) then 'granted' else 'missing' end
  from (values
    ('claim_docking_job', 'public.claim_docking_job(text,integer)'),
    ('heartbeat_docking_job', 'public.heartbeat_docking_job(uuid,text,integer)'),
    ('recover_expired_docking_jobs', 'public.recover_expired_docking_jobs(text)'),
    ('finish_docking_job', 'public.finish_docking_job(uuid,text,text,text,jsonb)')
  ) as required(function_name, function_signature)
  union all
  select
    'worker-rpc:' || required.function_name || ':anon-denied',
    not coalesce(has_function_privilege(
      'anon', to_regprocedure(required.function_signature), 'EXECUTE'
    ), false),
    case when not coalesce(has_function_privilege(
      'anon', to_regprocedure(required.function_signature), 'EXECUTE'
    ), false) then 'denied' else 'unexpectedly granted' end
  from (values
    ('claim_docking_job', 'public.claim_docking_job(text,integer)'),
    ('heartbeat_docking_job', 'public.heartbeat_docking_job(uuid,text,integer)'),
    ('recover_expired_docking_jobs', 'public.recover_expired_docking_jobs(text)'),
    ('finish_docking_job', 'public.finish_docking_job(uuid,text,text,text,jsonb)')
  ) as required(function_name, function_signature)
)
select check_name, passed, detail
from checks
order by check_name;
