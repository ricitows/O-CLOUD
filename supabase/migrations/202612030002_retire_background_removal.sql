-- Keep an access-restricted database backup before retiring exclusive jobs.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.retired_background_removal_jobs_20261202 as
  select * from public.processing_jobs with no data;
alter table private.retired_background_removal_jobs_20261202 enable row level security;
revoke all on table private.retired_background_removal_jobs_20261202 from public, anon, authenticated;
create unique index if not exists retired_background_removal_jobs_20261202_id_uidx
  on private.retired_background_removal_jobs_20261202(id);

insert into private.retired_background_removal_jobs_20261202
  select * from public.processing_jobs where job_type = 'background_removal'
  on conflict (id) do nothing;

do $backup_check$
declare
  v_live_count bigint;
  v_backup_count bigint;
begin
  select count(*) into v_live_count from public.processing_jobs where job_type = 'background_removal';
  select count(*) into v_backup_count from private.retired_background_removal_jobs_20261202;
  if v_backup_count < v_live_count then
    raise exception 'Background-removal job backup incomplete: active %, backed up %', v_live_count, v_backup_count;
  end if;
end;
$backup_check$;

delete from public.processing_jobs where job_type = 'background_removal';
alter table public.processing_jobs drop constraint if exists processing_jobs_job_type_check;
alter table public.processing_jobs add constraint processing_jobs_job_type_check check (job_type = 'garment_analysis');

create or replace function public.reserve_processing_job(
  p_user_id uuid,
  p_job_id uuid,
  p_job_type text,
  p_garment_id uuid,
  p_request_hash text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_count bigint;
  v_oldest timestamptz;
  v_existing public.processing_jobs%rowtype;
  v_job public.processing_jobs%rowtype;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_user_id is null or p_job_id is null or p_job_type <> 'garment_analysis'
    or p_request_hash is null or p_request_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;
  if p_garment_id is not null and not exists (
    select 1 from public.garments g where g.id = p_garment_id and g.user_id = p_user_id
  ) then
    return jsonb_build_object('outcome', 'not_found');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('processing-id:' || p_job_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('processing-quota:' || p_user_id::text || ':' || p_job_type, 0));
  select * into v_existing from public.processing_jobs j where j.id = p_job_id for update;
  if found then
    if v_existing.server_reserved_at is null or v_existing.user_id <> p_user_id
      or v_existing.job_type <> p_job_type or v_existing.garment_id is distinct from p_garment_id
      or v_existing.request_hash is distinct from p_request_hash then
      return jsonb_build_object('outcome', 'idempotency_conflict');
    end if;
    if v_existing.status in ('pending', 'processing')
      and coalesce(v_existing.lease_expires_at, v_existing.created_at + interval '30 minutes') <= now() then
      update public.processing_jobs set status = 'failed', safe_error = 'La operación expiró antes de poder confirmar su resultado.', lease_expires_at = null
        where id = p_job_id and user_id = p_user_id returning * into v_existing;
    end if;
    return jsonb_build_object('outcome', 'existing', 'job', to_jsonb(v_existing));
  end if;

  select count(*), min(j.created_at) into v_count, v_oldest
    from public.processing_jobs j where j.user_id = p_user_id and j.job_type = p_job_type
      and j.quota_charged and j.server_reserved_at is not null and j.created_at >= now() - interval '24 hours';
  if v_count >= 20 then
    return jsonb_build_object('outcome', 'daily_limit', 'limit', 20, 'retry_at', v_oldest + interval '24 hours');
  end if;
  insert into public.processing_jobs(id, user_id, job_type, status, garment_id, request_hash, lease_expires_at, server_reserved_at)
    values (p_job_id, p_user_id, p_job_type, 'pending', p_garment_id, p_request_hash, now() + interval '30 minutes', now())
    returning * into v_job;
  return jsonb_build_object('outcome', 'reserved', 'job', to_jsonb(v_job), 'limit', 20);
end;
$$;

revoke all on function public.reserve_processing_job(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.reserve_processing_job(uuid, uuid, text, uuid, text) to service_role;
comment on function public.reserve_processing_job(uuid, uuid, text, uuid, text) is
  'Atomically reserves garment-analysis operations and their daily quota. Service-role only.';
