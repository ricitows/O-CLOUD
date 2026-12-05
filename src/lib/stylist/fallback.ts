export type FallbackGarment = {
  id: string;
  name: string;
  category: string;
  subcategory: string | null;
  color: string | null;
  is_favorite: boolean;
};

export type Weather = { temperature: number; apparentTemperature: number; precipitation: number; code: number; label: string };

export type LookRecommendation = { items: FallbackGarment[]; explanation: string };

// Free, deterministic stylist. It only ever returns garments that exist in the
// user's Closet and only reasons from fields the user registered (category,
// subcategory, name, favorite flag) plus the real weather reading.
const NEVER_SUGGESTED = new Set(['Ropa de dormir', 'Ropa interior']);
const OUTER = /abrigo|chamarra|chaqueta|sueter|cardigan|hoodie|sudadera|blazer|saco|gabardina|impermeable|rompevientos/;
const RAIN_LAYER = /impermeable|gabardina|chamarra|rompevientos|abrigo/;
const COLD_ACCESSORY = /bufanda|gorro|guantes|beanie/;
const RAIN_ACCESSORY = /paraguas|impermeable/;
const COMPLETE_FORMAL = /vestido|traje|mono|enterizo/;
const FORMAL_OCCASIONS = new Set(['formal', 'evento', 'trabajo']);
const MAX_ITEMS = 5;

function normalize(value: string | null | undefined) {
  return (value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleLowerCase('es').trim();
}

export function recommendOutfit(garments: FallbackGarment[], weather: Weather, occasionInput = ''): LookRecommendation | null {
  const occasion = normalize(occasionInput);
  const apparent = Number.isFinite(weather.apparentTemperature) ? weather.apparentTemperature : weather.temperature;
  const cold = Math.min(weather.temperature, apparent) < 16;
  const veryCold = Math.min(weather.temperature, apparent) < 12;
  const rainy = weather.precipitation > 0 || /lluvia|llovizna|tormenta|nieve/.test(normalize(weather.label));

  const pool = garments.filter(item => !NEVER_SUGGESTED.has(item.category));
  const text = (item: FallbackGarment) => normalize(`${item.name} ${item.subcategory ?? ''}`);
  const score = (item: FallbackGarment) => {
    let value = item.is_favorite ? 1 : 0;
    if (occasion === 'deporte') value += item.category === 'Ropa deportiva' ? 4 : 0;
    else if (item.category === 'Ropa deportiva') value -= 3;
    if (FORMAL_OCCASIONS.has(occasion) && item.category === 'Formal') value += 3;
    if (occasion === 'casual' && item.category === 'Formal') value -= 1;
    return value;
  };
  // Array.prototype.sort is stable, so ties keep the Closet order (newest first).
  const best = (candidates: FallbackGarment[]) => [...candidates].sort((a, b) => score(b) - score(a))[0];
  const used = new Set<string>();
  const selected: FallbackGarment[] = [];
  const add = (item: FallbackGarment | undefined) => {
    if (!item || used.has(item.id) || selected.length >= MAX_ITEMS) return false;
    used.add(item.id); selected.push(item); return true;
  };
  const isOuter = (item: FallbackGarment) => OUTER.test(text(item)) && ['Parte superior', 'Formal', 'Temporada'].includes(item.category);
  const notes: string[] = [];

  const sport = occasion === 'deporte' ? pool.filter(item => item.category === 'Ropa deportiva') : [];
  if (sport.length) {
    add(best(sport));
    add(best(sport.filter(item => !used.has(item.id))));
  } else {
    const complete = best(pool.filter(item => item.category === 'Prendas completas' || (item.category === 'Formal' && COMPLETE_FORMAL.test(text(item)))));
    if (complete) add(complete);
    else {
      const tops = pool.filter(item => item.category === 'Parte superior');
      const baseTops = tops.filter(item => !isOuter(item));
      add(best(baseTops.length ? baseTops : tops));
      add(best(pool.filter(item => item.category === 'Parte inferior')));
    }
    if (cold || rainy) {
      const layers = pool.filter(item => isOuter(item) && !used.has(item.id));
      const wanted = rainy ? layers.filter(item => RAIN_LAYER.test(text(item))) : layers;
      const layer = best(wanted.length ? wanted : layers);
      if (add(layer)) notes.push(rainy ? 'Incluye una capa exterior por la lluvia.' : 'Incluye una capa extra porque hace frío.');
    }
  }

  const shoes = pool.filter(item => item.category === 'Calzado');
  const sportShoes = occasion === 'deporte' ? shoes.filter(item => /tenis|deport|running/.test(text(item))) : [];
  add(best(sportShoes.length ? sportShoes : shoes));

  const accessories = pool.filter(item => item.category === 'Accesorios' && !used.has(item.id));
  const accessoryPattern = rainy ? RAIN_ACCESSORY : veryCold ? COLD_ACCESSORY : null;
  if (accessoryPattern && add(best(accessories.filter(item => accessoryPattern.test(text(item)))))) {
    notes.push(rainy ? 'Sumé un accesorio útil para la lluvia.' : 'Sumé un accesorio para el frío.');
  }

  if (selected.length < 2) {
    const fillers = pool.filter(item => !used.has(item.id) && item.category !== 'Accesorios');
    while (selected.length < 2 && fillers.length) add(fillers.splice(fillers.indexOf(best(fillers)), 1)[0]);
  }
  if (!selected.length) return null;

  const temperature = Math.round(weather.temperature);
  const feelsLike = Math.round(apparent);
  const feel = feelsLike !== temperature ? ` (sensación de ${feelsLike}°)` : '';
  const forOccasion = occasionInput.trim() ? ` para ${occasionInput.trim().toLocaleLowerCase('es')}` : '';
  const names = selected.map(item => item.name).join(', ');
  const explanation = `Con ${temperature}°${feel} y clima ${weather.label}${forOccasion}: ${names}. ${notes.join(' ')}`.trim();
  return { items: selected, explanation: explanation.length > 300 ? `${explanation.slice(0, 297)}…` : explanation };
}


// Backward-compatible helper retained for existing internal callers and tests.
// New stylist flows should use recommendOutfit so they can include the occasion
// and display the explanation alongside the selected real Closet items.
export function fallbackPick(garments: FallbackGarment[], weather: Weather): FallbackGarment[] {
  return recommendOutfit(garments, weather)?.items ?? [];
}
