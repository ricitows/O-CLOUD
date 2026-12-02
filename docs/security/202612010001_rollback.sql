-- REVERSIÓN de 202612010001 (candidata): restaura el estado previo OBSERVADO en la cadena
-- de migraciones (privilegios por defecto de Supabase: ALL para anon y authenticated;
-- processing_jobs solo SELECT tras 202611060002).
-- IMPORTANTE: antes de aplicar la migración en Production, guarda la salida de la consulta A
-- de production-readonly-extra-checks.sql: es la fuente autoritativa del estado previo real.
-- Esta reversión reabre privilegios; úsala solo si la migración rompe un flujo legítimo.
begin;

grant all on table
  public.profiles, public.garments, public.outfits, public.outfit_items, public.outfit_calendar,
  public.body_profiles, public.virtual_try_ons
to anon, authenticated;

grant select on table public.processing_jobs to anon, authenticated;

commit;
