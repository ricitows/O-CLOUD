-- Privilegios mínimos sobre las tablas privadas de O-CLOÜD.
-- Ya aplicada en Production (2026-12-02) con este mismo contenido; idempotente.
-- Principio: privilegios de tabla ⊆ superficie definida por las políticas RLS.
--   · anon: ningún privilegio sobre las tablas privadas.
--   · authenticated: solo el DML que sus políticas contemplan; nunca TRUNCATE/REFERENCES/TRIGGER.
--   · processing_jobs: SELECT únicamente (toda escritura va por RPC de service_role).
--   · service_role no se toca.
-- Reversión documentada en docs/security/202612010001_rollback.sql
begin;

do $precheck$
declare t text;
begin
  foreach t in array array['profiles','garments','outfits','outfit_items','outfit_calendar',
                           'body_profiles','processing_jobs','virtual_try_ons','access_submissions'] loop
    if to_regclass('public.' || t) is null then
      raise exception 'Falta la tabla public.%; no se cambió ningún privilegio.', t;
    end if;
  end loop;
end;
$precheck$;

-- 1) Partir de cero (REVOKE ALL sobre la tabla también retira los privilegios por columna).
revoke all on table
  public.profiles, public.garments, public.outfits, public.outfit_items, public.outfit_calendar,
  public.body_profiles, public.processing_jobs, public.virtual_try_ons, public.access_submissions
from public, anon, authenticated;

-- 2) authenticated: exactamente lo que las políticas permiten.
grant select, insert, update          on table public.profiles        to authenticated; -- sin política DELETE
grant select, insert, update, delete  on table public.garments        to authenticated;
grant select, insert, update, delete  on table public.outfits         to authenticated;
grant select, insert, update, delete  on table public.outfit_items    to authenticated;
grant select, insert, update, delete  on table public.outfit_calendar to authenticated;
grant select, insert, update, delete  on table public.body_profiles   to authenticated;
grant select, insert, update, delete  on table public.virtual_try_ons to authenticated;
grant select                          on table public.processing_jobs to authenticated;

-- 3) Autoverificación: si el resultado no es el previsto, se revierte todo.
do $postcheck$
declare
  t text;
  p text;
begin
  foreach t in array array['profiles','garments','outfits','outfit_items','outfit_calendar',
                           'body_profiles','processing_jobs','virtual_try_ons','access_submissions'] loop
    foreach p in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege('anon', 'public.' || t, p) then
        raise exception 'anon conserva % sobre public.%', p, t;
      end if;
    end loop;
    foreach p in array array['TRUNCATE','REFERENCES','TRIGGER'] loop
      if has_table_privilege('authenticated', 'public.' || t, p) then
        raise exception 'authenticated conserva % sobre public.%', p, t;
      end if;
    end loop;
  end loop;
  foreach p in array array['INSERT','UPDATE','DELETE'] loop
    if has_table_privilege('authenticated', 'public.processing_jobs', p) then
      raise exception 'authenticated puede escribir en processing_jobs (%)', p;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.access_submissions', 'SELECT') then
    raise exception 'authenticated puede leer access_submissions';
  end if;
end;
$postcheck$;

commit;
