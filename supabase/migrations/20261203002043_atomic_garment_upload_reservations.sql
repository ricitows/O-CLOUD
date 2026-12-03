-- Atomically reserve a garment upload before touching Storage and complete
-- the garment row in the same transaction that closes the reservation.
create table if not exists public.garment_upload_reservations (
  request_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  object_path text not null unique,
  status text not null default 'reserved' check (status in ('reserved', 'completed', 'failed')),
  garment_id uuid references public.garments(id) on delete set null,
  lease_id uuid,
  lease_expires_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.garment_upload_reservations
  add column if not exists lease_id uuid,
  add column if not exists lease_expires_at timestamptz;
alter table public.garment_upload_reservations enable row level security;
revoke all on table public.garment_upload_reservations from public, anon, authenticated;

create unique index if not exists garments_upload_request_id_uidx
  on public.garments(upload_request_id) where upload_request_id is not null;

drop function if exists public.complete_garment_upload(uuid, uuid, text, uuid);
create or replace function public.reserve_garment_upload(
  p_user_id uuid,
  p_request_id uuid,
  p_request_hash text,
  p_object_path text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_existing public.garment_upload_reservations%rowtype;
  v_lease_id uuid;
begin
  if auth.uid() is distinct from p_user_id then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_user_id is null or p_request_id is null or p_request_hash is null or p_object_path is null
    or p_request_hash !~ '^[0-9a-f]{64}$'
    or p_object_path !~ ('^' || p_user_id::text || '/uploads/' || p_request_id::text || '-' || p_request_hash || '[.](jpg|png|webp)$') then
    return jsonb_build_object('outcome', 'invalid_request');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('garment-upload:' || p_request_id::text, 0));
  select * into v_existing from public.garment_upload_reservations r where r.request_id = p_request_id for update;
  if found then
    if v_existing.user_id <> p_user_id or v_existing.request_hash <> p_request_hash or v_existing.object_path <> p_object_path then
      return jsonb_build_object('outcome', 'idempotency_conflict');
    end if;
    if v_existing.status = 'completed' then
      return jsonb_build_object('outcome', 'existing', 'reservation', to_jsonb(v_existing));
    end if;
    if v_existing.status = 'reserved' and v_existing.lease_expires_at > now() then
      return jsonb_build_object('outcome', 'already_running', 'reservation', to_jsonb(v_existing));
    end if;
    v_lease_id := gen_random_uuid();
    update public.garment_upload_reservations
      set status = 'reserved', lease_id = v_lease_id, lease_expires_at = now() + interval '5 minutes', updated_at = now()
      where request_id = p_request_id returning * into v_existing;
    return jsonb_build_object('outcome', 'reserved', 'reservation', to_jsonb(v_existing));
  end if;

  v_lease_id := gen_random_uuid();
  insert into public.garment_upload_reservations(user_id, request_id, request_hash, object_path, lease_id, lease_expires_at)
    values (p_user_id, p_request_id, p_request_hash, p_object_path, v_lease_id, now() + interval '5 minutes')
    returning * into v_existing;
  return jsonb_build_object('outcome', 'reserved', 'reservation', to_jsonb(v_existing));
end;
$$;

create or replace function public.complete_garment_upload(
  p_user_id uuid,
  p_request_id uuid,
  p_request_hash text,
  p_lease_id uuid,
  p_name text,
  p_category text,
  p_subcategory text,
  p_color text
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
declare
  v_reservation public.garment_upload_reservations%rowtype;
  v_garment public.garments%rowtype;
begin
  if auth.uid() is distinct from p_user_id then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_name is null or length(trim(p_name)) not between 1 and 100 or p_category is null or length(trim(p_category)) not between 1 and 80
    or length(coalesce(p_subcategory, '')) > 80 or length(coalesce(p_color, '')) > 60 then
    raise exception 'invalid garment metadata' using errcode = '22023';
  end if;
  select * into v_reservation from public.garment_upload_reservations r where r.request_id = p_request_id for update;
  if not found or v_reservation.user_id <> p_user_id or v_reservation.request_hash <> p_request_hash then
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_reservation.status = 'completed' then
    select * into v_garment from public.garments g where g.id = v_reservation.garment_id and g.user_id = p_user_id;
    if found then return jsonb_build_object('outcome', 'existing', 'garment', to_jsonb(v_garment)); end if;
    return jsonb_build_object('outcome', 'not_found');
  end if;
  if v_reservation.status <> 'reserved' or v_reservation.lease_id is distinct from p_lease_id or v_reservation.lease_expires_at <= now() then
    return jsonb_build_object('outcome', 'lease_expired');
  end if;

  insert into public.garments(user_id, upload_request_id, upload_request_hash, name, category, subcategory, color, original_path, processed_path, processing_status)
    values (p_user_id, p_request_id, p_request_hash, trim(p_name), trim(p_category), nullif(trim(p_subcategory), ''), nullif(trim(p_color), ''), v_reservation.object_path, null, 'ready')
    on conflict (upload_request_id) where upload_request_id is not null do nothing
    returning * into v_garment;
  if not found then
    select * into v_garment from public.garments g where g.upload_request_id = p_request_id and g.user_id = p_user_id and g.upload_request_hash = p_request_hash and g.original_path = v_reservation.object_path;
    if not found then return jsonb_build_object('outcome', 'idempotency_conflict'); end if;
  end if;
  update public.garment_upload_reservations set status = 'completed', garment_id = v_garment.id, updated_at = now()
    where request_id = p_request_id returning * into v_reservation;
  return jsonb_build_object('outcome', 'completed', 'garment', to_jsonb(v_garment), 'reservation', to_jsonb(v_reservation));
end;
$$;

create or replace function public.fail_garment_upload(p_user_id uuid, p_request_id uuid, p_request_hash text, p_lease_id uuid)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, auth
as $$
begin
  if auth.uid() is distinct from p_user_id then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  update public.garment_upload_reservations set status = 'failed', lease_expires_at = null, updated_at = now()
    where request_id = p_request_id and user_id = p_user_id and request_hash = p_request_hash and lease_id = p_lease_id and status = 'reserved';
  return found;
end;
$$;

revoke all on function public.reserve_garment_upload(uuid, uuid, text, text) from public, anon;
revoke all on function public.complete_garment_upload(uuid, uuid, text, uuid, text, text, text, text) from public, anon;
revoke all on function public.fail_garment_upload(uuid, uuid, text, uuid) from public, anon;
grant execute on function public.reserve_garment_upload(uuid, uuid, text, text) to authenticated;
grant execute on function public.complete_garment_upload(uuid, uuid, text, uuid, text, text, text, text) to authenticated;
grant execute on function public.fail_garment_upload(uuid, uuid, text, uuid) to authenticated;

comment on function public.reserve_garment_upload(uuid, uuid, text, text) is
  'Reserves one owner-scoped upload ID and content hash before Storage; uses a short fencing lease.';
comment on function public.complete_garment_upload(uuid, uuid, text, uuid, text, text, text, text) is
  'Atomically inserts the garment and completes its matching upload reservation.';
