begin;

-- access_submissions has no active application caller; retain existing data and
-- service_role access, but remove the public write path (including column grants).
drop policy if exists "Anonymous visitors may submit access form" on public.access_submissions;
revoke all on table public.access_submissions from public, anon, authenticated;

-- Revoke the legacy schema-local grants to API roles. Existing objects are
-- handled explicitly below; this leaves other schemas and services untouched.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated;
-- PostgreSQL's built-in PUBLIC EXECUTE default is intentionally left unchanged
-- project-wide to avoid affecting other schemas/services. Explicitly revoke
-- PUBLIC from each O-CLOÜD function that must not be callable through PostgREST.

revoke all on function public.rls_auto_enable() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.handle_new_auth_user() from public, anon, authenticated;

-- 3D model uploads were removed from the application. Keep existing objects,
-- while restricting future uploads to the image formats and 10 MiB UI limit.
update storage.buckets
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'garments';

update storage.buckets
set public = false,
    file_size_limit = 10485760,
    allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
where id = 'private-photos';

do $bucket_check$
begin
  if (select count(*) from storage.buckets where id in ('garments', 'private-photos')) <> 2 then
    raise exception 'Required O-CLOÜD Storage buckets are missing; no limits were applied.';
  end if;
end;
$bucket_check$;

-- Enforce both per-file and per-user byte quotas for direct Storage API writes.
-- Existing objects are not deleted or rewritten. Generous aggregate quotas:
-- garments 1 GiB/user; private photos 256 MiB/user.
create function public.enforce_ocloud_storage_limits()
returns trigger
language plpgsql
-- See the table's current committed usage again after waiting on the quota lock.
volatile
security definer
set search_path = pg_catalog
as $function$
declare
  v_user_folder text;
  v_file_size bigint;
  v_used_bytes bigint;
  v_unknown_sizes bigint;
  v_file_limit bigint := 10485760;
  v_total_limit bigint;
begin
  if new.bucket_id not in ('garments', 'private-photos') then
    return new;
  end if;

  v_user_folder := pg_catalog.split_part(new.name, '/', 1);
  if v_user_folder !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
    raise exception using errcode = '42501', message = 'storage_owner_path_invalid';
  end if;

  -- Updating metadata or moving an object without increasing its byte count
  -- does not consume additional quota. Preserve these operations even when
  -- legacy usage is already over the new cap.
  if tg_op = 'UPDATE'
     and new.bucket_id = old.bucket_id
     and pg_catalog.split_part(old.name, '/', 1) = v_user_folder
     and coalesce(nullif(old.metadata ->> 'size', ''), old.metadata ->> 'contentLength', '') ~ '^[0-9]+$'
     and coalesce(nullif(new.metadata ->> 'size', ''), new.metadata ->> 'contentLength', '') ~ '^[0-9]+$'
     and coalesce(nullif(new.metadata ->> 'size', ''), new.metadata ->> 'contentLength')::bigint
       <= coalesce(nullif(old.metadata ->> 'size', ''), old.metadata ->> 'contentLength')::bigint then
    return new;
  end if;

  if new.metadata is null
     or coalesce(nullif(new.metadata ->> 'size', ''), new.metadata ->> 'contentLength', '') !~ '^[0-9]+$' then
    raise exception using errcode = '54000', message = 'storage_size_metadata_unavailable';
  end if;
  v_file_size := coalesce(nullif(new.metadata ->> 'size', ''), new.metadata ->> 'contentLength')::bigint;
  if v_file_size <= 0 or v_file_size > v_file_limit then
    raise exception using errcode = '54000', message = 'storage_file_size_limit_exceeded';
  end if;

  if new.bucket_id = 'garments' then
    v_total_limit := 1073741824; -- 1 GiB per user
  else
    v_total_limit := 268435456; -- 256 MiB per user
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ocloud-storage:' || v_user_folder || ':' || new.bucket_id, 0)
  );

  select
    coalesce(sum(case
      when coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength', '') ~ '^[0-9]+$'
        then coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength')::bigint
      else 0
    end), 0)::bigint,
    count(*) filter (where coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength', '') !~ '^[0-9]+$')::bigint
  into v_used_bytes, v_unknown_sizes
  from storage.objects
  where bucket_id = new.bucket_id
    and pg_catalog.split_part(name, '/', 1) = v_user_folder
    and id is distinct from new.id;

  if v_unknown_sizes > 0 then
    raise exception using errcode = '54000', message = 'storage_existing_usage_unverifiable';
  end if;
  if v_used_bytes > v_total_limit - v_file_size then
    raise exception using errcode = '54000', message = 'storage_user_quota_exceeded';
  end if;

  return new;
end;
$function$;

revoke all on function public.enforce_ocloud_storage_limits() from public, anon, authenticated;

-- Storage's HTTP API may collapse trigger failures into a generic 500. Give
-- trusted server code a read-only way to distinguish an aggregate quota
-- rejection from unrelated Storage failures without weakening the trigger.
create function public.is_ocloud_storage_user_quota_exceeded(
  p_user_id uuid,
  p_bucket_id text,
  p_file_size bigint
)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog
as $function$
declare
  v_total_limit bigint;
  v_used_bytes bigint;
  v_unknown_sizes bigint;
begin
  if p_user_id is null or p_bucket_id is null or p_bucket_id not in ('garments', 'private-photos')
     or p_file_size is null or p_file_size <= 0 or p_file_size > 10485760 then
    return false;
  end if;

  if p_bucket_id = 'garments' then
    v_total_limit := 1073741824;
  else
    v_total_limit := 268435456;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('ocloud-storage:' || p_user_id::text || ':' || p_bucket_id, 0)
  );

  select
    coalesce(sum(case
      when coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength', '') ~ '^[0-9]+$'
        then coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength')::bigint
      else 0
    end), 0)::bigint,
    count(*) filter (where coalesce(nullif(metadata ->> 'size', ''), metadata ->> 'contentLength', '') !~ '^[0-9]+$')::bigint
  into v_used_bytes, v_unknown_sizes
  from storage.objects
  where bucket_id = p_bucket_id
    and pg_catalog.split_part(name, '/', 1) = p_user_id::text;

  return v_unknown_sizes = 0 and v_used_bytes > v_total_limit - p_file_size;
end;
$function$;

revoke all on function public.is_ocloud_storage_user_quota_exceeded(uuid, text, bigint) from public, anon, authenticated;
grant execute on function public.is_ocloud_storage_user_quota_exceeded(uuid, text, bigint) to service_role;

do $trigger_check$
begin
  if exists (
    select 1 from pg_catalog.pg_trigger
    where tgrelid = 'storage.objects'::regclass
      and tgname in ('ocloud_storage_limits_insert', 'ocloud_storage_limits_update')
      and not tgisinternal
  ) then
    raise exception 'An O-CLOÜD Storage limits trigger name is already in use.';
  end if;
end;
$trigger_check$;

create trigger ocloud_storage_limits_insert
before insert on storage.objects
for each row execute function public.enforce_ocloud_storage_limits();

create trigger ocloud_storage_limits_update
before update of bucket_id, name, metadata on storage.objects
for each row execute function public.enforce_ocloud_storage_limits();

commit;
