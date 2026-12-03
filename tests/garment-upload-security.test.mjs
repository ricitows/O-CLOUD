import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { normalizeGarmentImage } from '../src/lib/images/normalize-garment-image.ts';

test('accepts a fully decodable image when content, MIME, and extension agree', async () => {
  const bytes = await sharp({ create: { width: 12, height: 10, channels: 3, background: '#85435f' } }).jpeg().toBuffer();
  const file = new File([bytes], 'coat.jpg', { type: 'image/jpeg' });
  assert.equal(await normalizeGarmentImage(file), file);
});

test('rejects a valid image whose claimed MIME or extension disagrees with its bytes', async () => {
  const bytes = await sharp({ create: { width: 12, height: 10, channels: 4, background: '#85435f' } }).png().toBuffer();
  const forgedMime = new File([bytes], 'coat.jpg', { type: 'image/jpeg' });
  const forgedExtension = new File([bytes], 'coat.jpg', { type: 'image/png' });
  await assert.rejects(normalizeGarmentImage(forgedMime), /no coincide/);
  await assert.rejects(normalizeGarmentImage(forgedExtension), /no coincide/);
});

test('rejects truncated/corrupt image bytes and images larger than 10 MiB', async () => {
  const truncated = new File([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0])], 'broken.png', { type: 'image/png' });
  const oversized = new File([Buffer.alloc(10 * 1024 * 1024 + 1)], 'large.png', { type: 'image/png' });
  await assert.rejects(normalizeGarmentImage(truncated), /dañada/);
  await assert.rejects(normalizeGarmentImage(oversized), /10 MB/);
});

test('upload boundary requires service-only write RPCs, blocks direct Storage writes, and verifies final objects', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203034838_garment_upload_write_boundary.sql', import.meta.url), 'utf8');
  const route = await readFile(new URL('../src/app/api/garments/route.ts', import.meta.url), 'utf8');
  assert.match(sql, /revoke insert on table public\.garments from public, anon, authenticated/i);
  assert.match(sql, /drop policy if exists garments_insert_own on public\.garments/i);
  assert.match(sql, /drop policy if exists garments_storage_insert_own on storage\.objects/i);
  assert.match(sql, /drop policy if exists garments_storage_update_own on storage\.objects/i);
  assert.match(sql, /grant execute on function public\.reserve_garment_upload[^;]+to service_role/i);
  assert.match(sql, /grant execute on function public\.complete_garment_upload[^;]+to service_role/i);
  assert.match(sql, /o\.bucket_id = 'garments' and o\.name = v_reservation\.object_path/i);
  assert.match(sql, /v_user_metadata->>'sha256' <> v_reservation\.content_hash/i);
  assert.match(route, /const uploadAdmin = createAdminClient\(\)/);
  assert.match(route, /metadata: uploadMetadata/);
  assert.match(route, /const storedHash = await sha256/);
});
