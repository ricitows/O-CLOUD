-- Paridad repo ↔ Production: la política DELETE de `garments` excluye processing/models,
-- igual que INSERT/UPDATE. Production ya tenía esta definición; la migración es idempotente.
begin;

drop policy if exists garments_storage_delete_own on storage.objects;
create policy garments_storage_delete_own on storage.objects for delete to authenticated
using (
  bucket_id = 'garments'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and not (storage.foldername(name) && array['processing', 'models']::text[])
);

commit;
