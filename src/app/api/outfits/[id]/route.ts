import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasSupabaseConfig } from '@/lib/supabase/env';

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!hasSupabaseConfig()) return NextResponse.json({ error: 'Supabase no está configurado.' }, { status: 503 });
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Inicia sesión para editar un outfit.' }, { status: 401 });
  let body: Record<string, unknown>;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'La solicitud no tiene un formato válido.' }, { status: 400 }); }
  const patch: Record<string, string | boolean | null> = {};
  for (const key of ['name', 'description', 'occasion', 'season'] as const) {
    if (!(key in body)) continue;
    if (typeof body[key] !== 'string') return NextResponse.json({ error: 'Revisa los datos del outfit.' }, { status: 400 });
    const value = (body[key] as string).trim();
    const max = key === 'name' ? 100 : key === 'description' ? 500 : key === 'occasion' ? 80 : 40;
    if (value.length > max || (key === 'name' && !value)) return NextResponse.json({ error: 'Revisa los datos del outfit.' }, { status: 400 });
    patch[key] = value || null;
  }
  if ('is_favorite' in body) {
    if (typeof body.is_favorite !== 'boolean') return NextResponse.json({ error: 'El favorito no es válido.' }, { status: 400 });
    patch.is_favorite = body.is_favorite;
  }
  const hasGarmentIds = 'garment_ids' in body;
  let garmentIds: string[] | null = null;
  if (hasGarmentIds) {
    if (!Array.isArray(body.garment_ids)) return NextResponse.json({ error: 'La selección de prendas no es válida.' }, { status: 400 });
    const values = [...new Set(body.garment_ids)];
    if (values.length < 1 || values.length > 12 || values.some(value => typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))) return NextResponse.json({ error: 'Elige entre 1 y 12 prendas válidas de tu Closet.' }, { status: 400 });
    const { data: owned, error: ownedError } = await supabase.from('garments').select('id').eq('user_id', user.id).in('id', values as string[]);
    if (ownedError) return NextResponse.json({ error: 'No se pudo validar la selección.' }, { status: 500 });
    if ((owned ?? []).length !== values.length) return NextResponse.json({ error: 'Todas las prendas deben pertenecer a tu Closet.' }, { status: 403 });
    garmentIds = values as string[];
  }
  if (!Object.keys(patch).length && !hasGarmentIds) return NextResponse.json({ error: 'No hay cambios para guardar.' }, { status: 400 });
  const { id } = await params;
  if (Object.keys(patch).length) {
    const { data, error } = await supabase.from('outfits').update(patch).eq('id', id).eq('user_id', user.id).select('id').maybeSingle();
    if (error) return NextResponse.json({ error: 'No se pudo actualizar el outfit.' }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'No se encontró ese outfit.' }, { status: 404 });
  } else {
    const { data, error } = await supabase.from('outfits').select('id').eq('id', id).eq('user_id', user.id).maybeSingle();
    if (error) return NextResponse.json({ error: 'No se pudo consultar el outfit.' }, { status: 500 });
    if (!data) return NextResponse.json({ error: 'No se encontró ese outfit.' }, { status: 404 });
  }
  if (garmentIds) {
    const { data: previous, error: previousError } = await supabase.from('outfit_items').select('garment_id,sort_order').eq('outfit_id', id).eq('user_id', user.id).order('sort_order');
    if (previousError) return NextResponse.json({ error: 'No se pudieron consultar las prendas actuales.' }, { status: 500 });
    const { error: deleteError } = await supabase.from('outfit_items').delete().eq('outfit_id', id).eq('user_id', user.id);
    if (deleteError) return NextResponse.json({ error: 'No se pudieron actualizar las prendas.' }, { status: 500 });
    const rows = garmentIds.map((garmentId, index) => ({ user_id: user.id, outfit_id: id, garment_id: garmentId, sort_order: index }));
    const { error: insertError } = await supabase.from('outfit_items').insert(rows);
    if (insertError) {
      const rollback = (previous ?? []).map(item => ({ user_id: user.id, outfit_id: id, garment_id: item.garment_id, sort_order: item.sort_order }));
      if (rollback.length) await supabase.from('outfit_items').insert(rollback);
      return NextResponse.json({ error: 'No se pudieron guardar las prendas nuevas; se restauró la selección anterior.' }, { status: 500 });
    }
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!hasSupabaseConfig()) return NextResponse.json({ error: 'Supabase no está configurado.' }, { status: 503 });
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Inicia sesión para eliminar un outfit.' }, { status: 401 });
  const { id } = await params;
  const { data, error } = await supabase.from('outfits').delete().eq('id', id).eq('user_id', user.id).select('id').maybeSingle();
  if (error) return NextResponse.json({ error: 'No se pudo eliminar el outfit.' }, { status: 500 });
  if (!data) return NextResponse.json({ error: 'No se encontró ese outfit.' }, { status: 404 });
  return new NextResponse(null, { status: 204 });
}
