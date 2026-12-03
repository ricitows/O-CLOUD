import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';

const exists = path => access(new URL(path, import.meta.url)).then(() => true, () => false);

test('3D modeling and paid background-removal entry points are absent from active source', async () => {
  for (const path of [
    '../src/app/api/garments/[id]/model/route.ts',
    '../src/lib/tripo/polling.ts',
    '../supabase/functions/generate-3d/index.ts',
    '../supabase/functions/remove-background/index.ts',
    '../supabase/functions/remove-background/image-validation.ts',
    '../src/components/outfits/VirtualTryOn.tsx',
    '../src/app/api/try-on/route.ts',
  ]) assert.equal(await exists(path), false, `${path} should be removed`);

  const closet = await readFile(new URL('../src/components/garments/GarmentCloset.tsx', import.meta.url), 'utf8');
  const garments = await readFile(new URL('../src/app/api/garments/route.ts', import.meta.url), 'utf8');
  const collage = await readFile(new URL('../src/app/api/collage/route.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(closet, /Tripo|model_3d_path|Generar 3D|ESTIMACIÓN 3D/);
  assert.doesNotMatch(garments, /remove-background|Clipdrop|model_3d_path|allow_paid/);
  assert.doesNotMatch(collage, /remove-background|Clipdrop|allow_paid|diagnostic_mode/);
  assert.match(collage, /composeCollage\(photos\)/);
  const config = await readFile(new URL('../supabase/config.toml', import.meta.url), 'utf8');
  const envExample = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
  assert.doesNotMatch(config, /remove-background/);
  assert.doesNotMatch(envExample, /Clipdrop|CLIPDROP_API_KEY|Tripo|FASHN/);
});
