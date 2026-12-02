import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { hasSupabaseConfig } from '@/lib/supabase/env';
import { normalizeGarmentImage } from '@/lib/images/normalize-garment-image';
import { garmentImagePath } from '@/lib/images/garment-image-path';
import { resolveSignedImageUrl, SIGNED_IMAGE_TTL_SECONDS } from '@/lib/images/signed-image';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function databaseFailure(operation: string, cause: { code?: unknown; status?: unknown; statusCode?: unknown }) {
  const requestId = crypto.randomUUID();
  const code = typeof cause.code === 'string' && /^[A-Z0-9]{3,12}$/i.test(cause.code) ? cause.code : null;
  const status = Number(cause.statusCode ?? cause.status);
  console.error('[garments-db] Supabase request failed', { requestId, operation, code, status: Number.isFinite(status) ? status : null });

  if (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(code || '')) {
    return NextResponse.json({
      error: 'El esquema de Supabase no está actualizado para las subidas idempotentes del Closet. Se requiere la migración de prendas correspondiente.',
      code,
      requestId,
    }, { status: 503 });
  }
  if (code === '42501' || status === 401 || status === 403) {
    return NextResponse.json({
      error: 'Supabase rechazó el acceso al Closet. Comprueba la sesión y las políticas RLS de tus prendas.',
      code,
      requestId,
    }, { status: 403 });
  }
  return NextResponse.json({
    error: `Supabase no pudo completar la operación del Closet. Referencia: ${requestId}.`,
    code,
    requestId,
  }, { status: 500 });
}

async function sha256(value: string | Uint8Array) {
  const bytes = typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value);
  const digest = await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer);
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

function unavailable() {
  return NextResponse.json({ error: 'Configura Supabase para guardar prendas en tu Closet.' }, { status: 503 });
}

export async function GET() {
  if (!hasSupabaseConfig()) return unavailable();
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Inicia sesión para consultar tu Closet.' }, { status: 401 });

  const { data: garments, error } = await supabase
    .from('garments')
    .select('id,name,category,subcategory,color,original_path,processed_path,processing_status,is_favorite,created_at')
    .eq('user_id', user.id)
    .order('created_at', { ascending: false });
  if (error) return databaseFailure('closet-read', error);

  const items = await Promise.all((garments ?? []).map(async garment => {
    const path = garmentImagePath(garment.processed_path, garment.original_path);
    if (!path) return { ...garment, image_url: null, image_error: 'La prenda no tiene una fotografía guardada.' };
    const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(path, SIGNED_IMAGE_TTL_SECONDS));
    return { ...garment, image_url: signed.url, image_error: signed.error };
  }));
  return NextResponse.json({ garments: items });
}

async function createGarment(request: Request) {
  if (!hasSupabaseConfig()) return unavailable();
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_FILE_SIZE + 128 * 1024) {
    return NextResponse.json({ error: 'La solicitud supera el límite permitido de 10 MB.' }, { status: 413 });
  }
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return NextResponse.json({ error: 'Inicia sesión para guardar una prenda.' }, { status: 401 });

  let form: FormData;
  try { form = await request.formData(); }
  catch { return NextResponse.json({ error: 'No se pudo leer la imagen.' }, { status: 400 }); }

  const candidate = form.get('image');
  const name = String(form.get('name') || '').trim();
  const category = String(form.get('category') || '').trim();
  const subcategory = String(form.get('subcategory') || '').trim();
  const color = String(form.get('color') || '').trim();
  const requestedJobId = form.get('processing_job_id');
  if (!(candidate instanceof File) || candidate.size <= 0 || candidate.size > MAX_FILE_SIZE) {
    return NextResponse.json({ error: 'Elige una imagen JPG, PNG o WEBP de hasta 10 MB.' }, { status: 400 });
  }
  if (!name || name.length > 100 || !category || category.length > 80 || subcategory.length > 80 || color.length > 60) {
    return NextResponse.json({ error: 'Revisa el nombre, la categoría y los atributos de la prenda.' }, { status: 400 });
  }
  let file: File;
  try {
    file = await normalizeGarmentImage(candidate);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'La imagen no es válida.' },
      { status: 400 },
    );
  }

  if (typeof requestedJobId !== 'string' || !UUID.test(requestedJobId)) {
    return NextResponse.json({ error: 'No se pudo identificar de forma segura esta subida. Vuelve a seleccionar la foto.' }, { status: 400 });
  }
  const processingJobId = requestedJobId;
  const imageBytes = new Uint8Array(await file.arrayBuffer());
  const imageHash = await sha256(imageBytes);
  const uploadRequestHash = await sha256(JSON.stringify({ imageHash, name, category, subcategory, color }));
  const { data: priorGarment, error: priorError } = await supabase.from('garments')
    .select('id,name,category,subcategory,color,original_path,processed_path,processing_status,is_favorite,created_at,upload_request_hash')
    .eq('upload_request_id', processingJobId).eq('user_id', user.id).maybeSingle();
  if (priorError) return databaseFailure('upload-idempotency-check', priorError);
  if (priorGarment) {
    if (priorGarment.upload_request_hash !== uploadRequestHash) return NextResponse.json({ error: 'Este identificador ya corresponde a otra subida.' }, { status: 409 });
    const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(priorGarment.processed_path || priorGarment.original_path, SIGNED_IMAGE_TTL_SECONDS));
    return NextResponse.json({ garment: { ...priorGarment, image_url: signed.url, image_error: signed.error } }, { status: 200 });
  }

  // Include the request hash in the path so a reused request id with different
  // content cannot overwrite an existing owner's image, even during a race.
  const objectPath = `${user.id}/uploads/${processingJobId}-${uploadRequestHash}.${MIME_EXTENSIONS[file.type]}`;
  const { error: uploadError } = await supabase.storage.from('garments').upload(objectPath, file, {
    contentType: file.type,
    cacheControl: '3600',
    upsert: false,
  });
  if (uploadError) {
    const requestId = crypto.randomUUID();
    const storageStatus = Number(uploadError.statusCode);
    console.error('Private garment image upload failed', { requestId, storageStatus: Number.isFinite(storageStatus) ? storageStatus : null });

    // A prior attempt may have uploaded the file and failed before inserting
    // the row. Reuse it only after verifying its bytes; never overwrite it.
    if (storageStatus === 409) {
      const { data: existingObject, error: existingObjectError } = await supabase.storage.from('garments').download(objectPath);
      if (!existingObjectError && existingObject) {
        const existingHash = await sha256(new Uint8Array(await existingObject.arrayBuffer()));
        if (existingHash === imageHash) {
          // The exact same idempotent upload already exists; continue recovery.
        } else {
          return NextResponse.json({ error: 'Este archivo ya existe con contenido distinto. No se sobrescribió; vuelve a seleccionar la foto para iniciar otra subida.', requestId }, { status: 409 });
        }
      } else {
        return NextResponse.json({ error: 'Storage encontró un archivo de esta subida, pero no fue posible verificarlo de forma segura. No se sobrescribió.', requestId }, { status: 409 });
      }
    } else {
      let message = 'Supabase Storage no pudo guardar la imagen. Inténtalo de nuevo.';
      if (storageStatus === 401 || storageStatus === 403) {
        message = 'Supabase Storage rechazó la subida. Revisa la sesión y las políticas del bucket privado “garments”.';
      } else if (storageStatus === 404) {
        message = 'Supabase Storage no encontró “garments”. Comprueba que el entorno use el proyecto correcto y que el bucket exista.';
      } else if (storageStatus === 413) {
        message = 'La imagen supera el límite permitido por el almacenamiento. Elige una imagen menor de 10 MB.';
      } else if (storageStatus === 400) {
        message = 'Supabase Storage rechazó el formato de la imagen. Prueba con JPG, PNG o WEBP.';
      }
      return NextResponse.json({ error: message, requestId }, { status: 502 });
    }
  }

  // Keep the uploaded private original and finish synchronously. No
  // background-removal provider is called during upload.
  const processedPath: string | null = null;
  const { data: garment, error: insertError } = await supabase.from('garments').insert({
    user_id: user.id,
    upload_request_id: processingJobId,
    upload_request_hash: uploadRequestHash,
    name,
    category,
    subcategory: subcategory || null,
    color: color || null,
    original_path: objectPath,
    processed_path: processedPath,
    processing_status: 'ready',
  }).select('id,name,category,subcategory,color,original_path,processed_path,processing_status,is_favorite,created_at').single();

  if (insertError || !garment) {
    const { data: duplicate, error: duplicateLookupError } = await supabase.from('garments')
      .select('id,name,category,subcategory,color,original_path,processed_path,processing_status,is_favorite,created_at,upload_request_hash')
      .eq('upload_request_id', processingJobId).eq('user_id', user.id).maybeSingle();
    if (duplicateLookupError) return databaseFailure('upload-duplicate-check', duplicateLookupError);
    if (duplicate?.upload_request_hash === uploadRequestHash) {
      const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(duplicate.processed_path || duplicate.original_path, SIGNED_IMAGE_TTL_SECONDS));
      return NextResponse.json({ garment: { ...duplicate, image_url: signed.url, image_error: signed.error } }, { status: 200 });
    }
    return NextResponse.json({ error: 'No se pudo guardar el registro de la prenda. Comprueba la conexión e inténtalo de nuevo.' }, { status: 500 });
  }

  const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(garmentImagePath(processedPath, objectPath)!, SIGNED_IMAGE_TTL_SECONDS));
  return NextResponse.json({ garment: { ...garment, image_url: signed.url, image_error: signed.error } }, { status: 201 });
}

export async function POST(request: Request) {
  try {
    return await createGarment(request);
  } catch (error) {
    // A failure may happen after the original file or garment row was persisted.
    // Keep the response JSON-shaped and let retries reuse the same idempotency key.
    const requestId = crypto.randomUUID();
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    console.error('[garments-post] Unexpected failure', { requestId, errorName });
    return NextResponse.json(
      { error: 'Ocurrió un error inesperado al guardar la prenda. Actualiza el Closet antes de volver a intentarlo.', requestId },
      { status: 500 },
    );
  }
}
