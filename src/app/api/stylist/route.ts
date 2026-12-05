import { enforceUserRateLimit } from '@/lib/security/rate-limit';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasSupabaseConfig } from '@/lib/supabase/env';
import { recommendOutfit } from '@/lib/stylist/fallback';
import { resolveSignedImageUrl, SIGNED_IMAGE_TTL_SECONDS } from '@/lib/images/signed-image';

type Garment = { id: string; name: string; category: string; subcategory: string | null; color: string | null; is_favorite: boolean; original_path: string | null; processed_path: string | null };
type Weather = { temperature: number; apparentTemperature: number; precipitation: number; code: number; label: string };

function weatherLabel(code: number) {
  if (code === 0) return 'despejado';
  if ([1, 2, 3].includes(code)) return 'parcialmente nublado';
  if ([45, 48].includes(code)) return 'con niebla';
  if ([51, 53, 55, 56, 57].includes(code)) return 'llovizna';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return 'lluvia';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'nieve';
  if ([95, 96, 99].includes(code)) return 'tormenta';
  return 'variable';
}

export async function POST(request: Request) {
  if (!hasSupabaseConfig()) return NextResponse.json({ error: 'Supabase no está configurado.' }, { status: 503 });
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Inicia sesión para recibir una sugerencia.' }, { status: 401 });
  const rateLimitResponse = await enforceUserRateLimit(user.id, { scope: 'stylist:recommend', limit: 5, windowSeconds: 600 });
  if (rateLimitResponse) return rateLimitResponse;
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'La solicitud no tiene un formato válido.' }, { status: 400 }); }
  const latitude = typeof body.latitude === 'number' ? body.latitude : NaN; const longitude = typeof body.longitude === 'number' ? body.longitude : NaN;
  const occasion = typeof body.occasion === 'string' ? body.occasion.trim().slice(0, 80) : '';
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return NextResponse.json({ error: 'Comparte tu ubicación desde el dispositivo para consultar el clima.' }, { status: 400 });
  }

  // Free weather source: Open-Meteo needs no API key for regular non-commercial use.
  const weatherUrl = new URL('https://api.open-meteo.com/v1/forecast');
  weatherUrl.search = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), current: 'temperature_2m,apparent_temperature,precipitation,weather_code', timezone: 'auto', forecast_days: '1' }).toString();
  let current: { temperature_2m?: number; apparent_temperature?: number; precipitation?: number; weather_code?: number };
  try {
    const response = await fetch(weatherUrl, { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
    if (!response.ok) throw new Error('weather provider');
    const data = await response.json(); current = data?.current ?? {};
  } catch { return NextResponse.json({ error: 'El servicio del clima no está disponible ahora. Inténtalo más tarde.' }, { status: 502 }); }
  if (!Number.isFinite(current.temperature_2m) || !Number.isFinite(current.weather_code)) return NextResponse.json({ error: 'El servicio del clima devolvió datos incompletos.' }, { status: 502 });
  const weather: Weather = { temperature: current.temperature_2m!, apparentTemperature: current.apparent_temperature ?? current.temperature_2m!, precipitation: current.precipitation ?? 0, code: current.weather_code!, label: weatherLabel(current.weather_code!) };

  const { data: garments, error: garmentError } = await supabase.from('garments')
    .select('id,name,category,subcategory,color,is_favorite,original_path,processed_path').eq('user_id', user.id).order('created_at', { ascending: false }).limit(100);
  if (garmentError) return NextResponse.json({ error: 'No se pudo consultar tu Closet.' }, { status: 500 });
  if (!garments?.length) return NextResponse.json({ error: 'Añade prendas a tu Closet antes de pedir una recomendación.' }, { status: 409 });

  // Deterministic, free recommendation built only from the user's own garments.
  const recommendation = recommendOutfit(garments as Garment[], weather, occasion);
  if (!recommendation) return NextResponse.json({ error: 'No encontramos prendas de tu Closet adecuadas para esta sugerencia. Añade prendas de uso diario e inténtalo de nuevo.' }, { status: 409 });

  const items = await Promise.all(recommendation.items.map(async item => {
    const garment = item as Garment;
    const path = garment.processed_path || garment.original_path;
    const signed = path
      ? await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(path, SIGNED_IMAGE_TTL_SECONDS))
      : { url: null, error: 'Esta prenda no tiene una fotografía guardada.' };
    return { id: garment.id, name: garment.name, category: garment.category, subcategory: garment.subcategory, color: garment.color, image_url: signed.url, image_error: signed.error };
  }));
  return NextResponse.json({ weather, occasion, source: 'rules', explanation: recommendation.explanation, items });
}
