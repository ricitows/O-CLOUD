import assert from 'node:assert/strict';
import test from 'node:test';
import { recommendOutfit } from '../src/lib/stylist/fallback.ts';

let counter = 0;
const garment = (category, name, extra = {}) => ({ id: `g${++counter}`, name, category, subcategory: null, color: null, is_favorite: false, ...extra });
const mild = { temperature: 22, apparentTemperature: 22, precipitation: 0, code: 0, label: 'despejado' };
const cold = { temperature: 8, apparentTemperature: 5, precipitation: 0, code: 3, label: 'parcialmente nublado' };
const rain = { temperature: 17, apparentTemperature: 16, precipitation: 2.4, code: 63, label: 'lluvia' };

const closet = () => [
  garment('Parte superior', 'Blusa blanca', { subcategory: 'Blusas' }),
  garment('Parte superior', 'Chamarra negra', { subcategory: 'Chamarras' }),
  garment('Parte inferior', 'Jeans azules'),
  garment('Calzado', 'Botines'),
  garment('Ropa de dormir', 'Pijama'),
  garment('Ropa interior', 'Básicos'),
];

test('only returns garments that exist in the closet and never sleepwear or underwear', () => {
  const garments = closet();
  const result = recommendOutfit(garments, mild, 'Casual');
  const ids = new Set(garments.map(item => item.id));
  assert.ok(result.items.length >= 3);
  for (const item of result.items) assert.ok(ids.has(item.id));
  assert.ok(!result.items.some(item => ['Ropa de dormir', 'Ropa interior'].includes(item.category)));
  assert.equal(new Set(result.items.map(item => item.id)).size, result.items.length);
});

test('builds a top + bottom + shoes look and mentions only registered garment names', () => {
  const result = recommendOutfit(closet(), mild, 'Trabajo');
  const categories = result.items.map(item => item.category);
  assert.ok(categories.includes('Parte superior') && categories.includes('Parte inferior') && categories.includes('Calzado'));
  assert.ok(result.explanation.includes('22°') && result.explanation.includes('despejado') && result.explanation.includes('trabajo'));
  for (const item of result.items) assert.ok(result.explanation.includes(item.name));
});

test('adds an outer layer from the closet when it is cold and keeps a base top', () => {
  const result = recommendOutfit(closet(), cold);
  const names = result.items.map(item => item.name);
  assert.ok(names.includes('Chamarra negra'));
  assert.ok(names.includes('Blusa blanca'));
  assert.match(result.explanation, /frío/);
});

test('prefers a rain layer when it is raining and does not invent one when missing', () => {
  assert.ok(recommendOutfit(closet(), rain).items.some(item => item.name === 'Chamarra negra'));
  const noLayers = closet().filter(item => item.name !== 'Chamarra negra');
  const result = recommendOutfit(noLayers, rain);
  assert.ok(result.items.every(item => noLayers.some(owned => owned.id === item.id)));
  assert.doesNotMatch(result.explanation, /capa exterior/);
});

test('uses a complete garment instead of top + bottom, and sports gear for Deporte', () => {
  const garments = [...closet(), garment('Prendas completas', 'Vestido floral'), garment('Ropa deportiva', 'Leggings deportivos'), garment('Calzado', 'Tenis running')];
  const dress = recommendOutfit(garments, mild, 'Evento');
  assert.ok(dress.items.some(item => item.name === 'Vestido floral'));
  assert.ok(!dress.items.some(item => item.category === 'Parte inferior'));
  const sport = recommendOutfit(garments, mild, 'Deporte');
  assert.ok(sport.items.some(item => item.name === 'Leggings deportivos'));
  assert.ok(sport.items.some(item => item.name === 'Tenis running'));
});

test('returns null when the closet only has sleepwear or underwear', () => {
  assert.equal(recommendOutfit([garment('Ropa de dormir', 'Pijama')], mild), null);
});
