import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');
test('garment upload stores its private original without calling a background-removal provider', async () => {
  const ui = await read('../src/components/garments/GarmentCloset.tsx');
  const route = await read('../src/app/api/garments/route.ts');
  assert.match(ui, /setNotice\(savedGarment\.image_error \|\| 'Prenda guardada\.'\)/);
  assert.doesNotMatch(ui, /La prenda se guardó|allow_paid|Clipdrop|Tripo|3D/);
  assert.doesNotMatch(route, /remove-background|Clipdrop|allow_paid|processing_warning/);
  assert.match(route, /storage\.from\('garments'\)\.upload\(objectPath/);
  assert.match(route, /upsert:\s*false/);
  assert.match(route, /upload_request_hash/);
  assert.match(route, /priorGarment\.upload_request_hash !== uploadRequestHash/);
  assert.match(route, /existingHash === imageHash/);
  assert.match(route, /Este archivo ya existe con contenido distinto/);
  assert.match(route, /processing_status:\s*'ready'/);
  assert.match(route, /createSignedUrl/);
});
test('outfit composition always uses the local free compositor and permits original backgrounds', async () => {
  const ui = await read('../src/components/outfits/OutfitComposer.tsx');
  const route = await read('../src/app/api/collage/route.ts');
  assert.match(ui, /fetch\('\/api\/collage'/);
  assert.match(ui, /body: JSON\.stringify\(\{ outfit_id: outfitId \}\)/);
  assert.match(ui, /X-Collage-Mode/);
  assert.doesNotMatch(ui, /allow_paid|diagnostic_mode|Vista gratuita|Clipdrop/);
  assert.match(route, /composeCollage\(photos\)/);
  assert.match(route, /X-Collage-Mode': 'free'/);
  assert.doesNotMatch(route, /remove-background|Clipdrop|allow_paid|diagnostic_mode|No pudimos preparar los fondos/);
  assert.match(route, /photo\.transparent/);
});
test('unrelated stylist keeps its existing consent checks', async () => {
  const stylistUi = await read('../src/components/stylist/WeatherStylist.tsx');
  const stylistRoute = await read('../src/app/api/stylist/route.ts');
  assert.match(stylistUi, /allow_paid: true/);
  assert.match(stylistRoute, /if \(!allowPaid\)/);
  assert.match(stylistRoute, /fallbackPick\(garments, weather\)/);
});
