-- Atomic per-user API limits. Rows are private and RPC is callable only with service_role.
create table if not exists private.api_rate_limits (
  scope text not null,
  subject_id uuid not null,
  window_started_at timestamptz not null,
  request_count integer not null check (request_count > 0),
  primary key (scope, subject_id)
);
alter table private.api_rate_limits enable row level security;
revoke all on table private.api_rate_limits from public, anon, authenticated;

create or replace function public.consume_api_rate_limit(
  p_scope text,
  p_subject_id uuid,
  p_limit integer,
  p_window_seconds integer
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, private, auth
as $$
declare
  v_started timestamptz;
  v_count integer;
  v_retry integer;
begin
  if auth.jwt()->>'role' is distinct from 'service_role' then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_scope is null or p_scope !~ '^(garments:create|stylist:recommend|collage:create|profile:update|outfits:create)$'
    or p_subject_id is null or p_limit not between 1 and 1000
    or p_window_seconds not between 1 and 86400 then
    raise exception 'invalid rate limit parameters' using errcode = '22023';
  end if;

  insert into private.api_rate_limits(scope, subject_id, window_started_at, request_count)
    values (p_scope, p_subject_id, clock_timestamp(), 1)
  on conflict (scope, subject_id) do update
    set window_started_at = case
          when private.api_rate_limits.window_started_at <= clock_timestamp() - make_interval(secs => p_window_seconds)
            then clock_timestamp()
          else private.api_rate_limits.window_started_at
        end,
        request_count = case
          when private.api_rate_limits.window_started_at <= clock_timestamp() - make_interval(secs => p_window_seconds)
            then 1
          else private.api_rate_limits.request_count + 1
        end
  returning window_started_at, request_count into v_started, v_count;

  v_retry := greatest(1, ceil(extract(epoch from (v_started + make_interval(secs => p_window_seconds) - clock_timestamp())))::integer);
  return jsonb_build_object('allowed', v_count <= p_limit, 'limit', p_limit, 'remaining', greatest(0, p_limit - v_count), 'retry_after', v_retry);
end;
$$;

revoke all on function public.consume_api_rate_limit(text, uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_api_rate_limit(text, uuid, integer, integer) to service_role;
comment on function public.consume_api_rate_limit(text, uuid, integer, integer) is
  'Atomic server-only fixed-window API rate limit per authenticated user and route.';
