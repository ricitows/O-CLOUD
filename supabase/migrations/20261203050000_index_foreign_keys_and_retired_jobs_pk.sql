-- Cover the six foreign keys flagged by the Supabase performance advisor.
CREATE INDEX IF NOT EXISTS garment_upload_reservations_garment_id_idx
  ON public.garment_upload_reservations (garment_id);
CREATE INDEX IF NOT EXISTS garment_upload_reservations_user_id_idx
  ON public.garment_upload_reservations (user_id);
CREATE INDEX IF NOT EXISTS outfit_calendar_outfit_user_idx
  ON public.outfit_calendar (outfit_id, user_id);
CREATE INDEX IF NOT EXISTS outfit_items_garment_user_fk_idx
  ON public.outfit_items (garment_id, user_id);
CREATE INDEX IF NOT EXISTS outfit_items_outfit_user_fk_idx
  ON public.outfit_items (outfit_id, user_id);
CREATE INDEX IF NOT EXISTS processing_jobs_garment_user_fk_idx
  ON public.processing_jobs (garment_id, user_id);

-- Preserve the retired table's data and promote its verified unique id index.
ALTER TABLE private.retired_background_removal_jobs_20261202
  ALTER COLUMN id SET NOT NULL;
ALTER TABLE private.retired_background_removal_jobs_20261202
  ADD CONSTRAINT retired_background_removal_jobs_20261202_pkey
  PRIMARY KEY USING INDEX retired_background_removal_jobs_20261202_id_uidx;
