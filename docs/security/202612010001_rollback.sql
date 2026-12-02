-- REVERSIÓN de 202612010001 (candidata): restaura el estado previo OBSERVADO en la cadena
-- de migraciones (privilegios por defecto de Supabase: ALL para anon y authenticated;
-- processing_jobs solo SELECT tras 202611060002).
-- Este rollback solo se puede usar antes de 202612020001_retire_3d_fashn.sql.
-- Tras esa migración, virtual_try_ons ya no existe y este rollback queda obsoleto.
-- La reversión reabre privilegios; úsala solo si la migración rompe un flujo legítimo.
begin;

grant all on table
  public.profiles, public.garments, public.outfits, public.outfit_items, public.outfit_calendar,
  public.body_profiles
to anon, authenticated;

grant select on table public.processing_jobs to anon, authenticated;

commit;
