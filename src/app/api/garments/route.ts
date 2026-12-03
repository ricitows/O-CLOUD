import { enforceUserRateLimit } from '@/lib/security/rate-limit';
import { NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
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
  const rateLimitResponse = await enforceUserRateLimit(user.id, { scope: 'garments:create', limit: 8, windowSeconds: 600 });
  if (rateLimitResponse) return rateLimitResponse;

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
  // Include the request hash in the path so a reused request id with different
  // content cannot overwrite an existing owner's image, even during a race.
  const objectPath = `${user.id}/uploads/${processingJobId}-${uploadRequestHash}.${MIME_EXTENSIONS[file.type]}`;
  // All write-side operations use the server key after the request has been
  // authenticated and the bytes have been decoded and hashed. Authenticated
  // clients cannot invoke these RPCs or write directly to the bucket/table.
  const uploadAdmin = createAdminClient();
  const { data: reservation, error: reservationError } = await uploadAdmin.rpc('reserve_garment_upload', {
    p_user_id: user.id,
    p_request_id: processingJobId,
    p_request_hash: uploadRequestHash,
    p_content_hash: imageHash,
    p_object_path: objectPath,
  });
  if (reservationError) return databaseFailure('upload-reservation', reservationError);
  const outcome = reservation?.outcome;
  if (outcome === 'invalid_request') return NextResponse.json({ error: 'No se pudo reservar esta subida.' }, { status: 400 });
  if (outcome === 'idempotency_conflict') return NextResponse.json({ error: 'Este identificador ya corresponde a otra subida.' }, { status: 409 });
  if (outcome === 'already_running') return NextResponse.json({ status: 'processing', request_id: processingJobId }, { status: 202 });
  if (!['reserved', 'existing'].includes(outcome)) return databaseFailure('upload-reservation', { code: 'PGRST116' });
  const leaseId = reservation?.reservation?.lease_id;
  if (typeof leaseId !== 'string') return databaseFailure('upload-reservation', { code: 'PGRST116' });
  if (outcome === 'existing' && reservation.reservation?.status === 'completed') {
    const completedGarmentId = reservation.reservation.garment_id;
    if (!completedGarmentId) return NextResponse.json({ error: 'La subida ya se completó, pero la prenda ya no existe. Inicia una solicitud nueva.' }, { status: 409 });
    const { data: completedGarment, error: completedLookupError } = await supabase.from('garments')
      .select('id,name,category,subcategory,color,original_path,processed_path,processing_status,is_favorite,created_at,upload_request_hash')
      .eq('id', completedGarmentId).eq('user_id', user.id).maybeSingle();
    if (completedLookupError) return databaseFailure('upload-completed-lookup', completedLookupError);
    if (!completedGarment || completedGarment.upload_request_hash !== uploadRequestHash) return NextResponse.json({ error: 'No se pudo verificar la prenda de esta subida.' }, { status: 409 });
    const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(completedGarment.processed_path || completedGarment.original_path, SIGNED_IMAGE_TTL_SECONDS));
    return NextResponse.json({ garment: { ...completedGarment, image_url: signed.url, image_error: signed.error } }, { status: 200 });
  }

  const uploadMetadata = { sha256: imageHash, request_hash: uploadRequestHash, user_id: user.id };
  const { error: uploadError } = await uploadAdmin.storage.from('garments').upload(objectPath, file, {
    contentType: file.type,
    cacheControl: '3600',
    upsert: false,
    metadata: uploadMetadata,
  });
  if (uploadError) {
    const requestId = crypto.randomUUID();
    const storageStatus = Number(uploadError.statusCode);
    console.error('Private garment image upload failed', { requestId, storageStatus: Number.isFinite(storageStatus) ? storageStatus : null });

    // A prior attempt may have uploaded the file and failed before inserting
    // the row. Reuse it only after verifying its bytes; never overwrite it.
    if (storageStatus === 409) {
      const { data: existingObject, error: existingObjectError } = await uploadAdmin.storage.from('garments').download(objectPath);
      if (!existingObjectError && existingObject) {
        const existingHash = await sha256(new Uint8Array(await existingObject.arrayBuffer()));
        if (existingHash === imageHash) {
          const { error: metadataError } = await uploadAdmin.storage.from('garments').update(objectPath, file, {
            contentType: file.type,
            cacheControl: '3600',
            metadata: uploadMetadata,
          });
          if (metadataError) {
            await uploadAdmin.rpc('fail_garment_upload', {
              p_user_id: user.id,
              p_request_id: processingJobId,
              p_request_hash: uploadRequestHash,
              p_content_hash: imageHash,
              p_lease_id: leaseId,
            });
            return NextResponse.json({ error: 'No se pudo verificar el archivo guardado para reintentar la carga.' }, { status: 502 });
          }
        } else {
          return NextResponse.json({ error: 'Este archivo ya existe con contenido distinto. No se sobrescribió; vuelve a seleccionar la foto para iniciar otra subida.', requestId }, { status: 409 });
        }
      } else {
        return NextResponse.json({ error: 'Storage encontró un archivo de esta subida, pero no fue posible verificarlo de forma segura. No se sobrescribió.', requestId }, { status: 409 });
      }
    } else {
      await uploadAdmin.rpc('fail_garment_upload', {
        p_user_id: user.id,
        p_request_id: processingJobId,
        p_request_hash: uploadRequestHash,
        p_content_hash: imageHash,
        p_lease_id: leaseId,
      });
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

  // Verify the bytes and server-written metadata from Storage itself before
  // allowing the database function to create a visible garment row.
  const { data: storedObject, error: storedObjectError } = await uploadAdmin.storage.from('garments').download(objectPath);
  if (storedObjectError || !storedObject) {
    await uploadAdmin.rpc('fail_garment_upload', {
      p_user_id: user.id,
      p_request_id: processingJobId,
      p_request_hash: uploadRequestHash,
      p_content_hash: imageHash,
      p_lease_id: leaseId,
    });
    return NextResponse.json({ error: 'No se pudo verificar el archivo guardado.' }, { status: 502 });
  }
  const storedHash = await sha256(new Uint8Array(await storedObject.arrayBuffer()));
  if (storedHash !== imageHash) {
    await uploadAdmin.rpc('fail_garment_upload', {
      p_user_id: user.id,
      p_request_id: processingJobId,
      p_request_hash: uploadRequestHash,
      p_content_hash: imageHash,
      p_lease_id: leaseId,
    });
    return NextResponse.json({ error: 'El archivo guardado no coincide con la imagen validada.' }, { status: 409 });
  }

  // Keep the uploaded private original and finish synchronously. No
  // background-removal provider is called during upload.
  const { data: completed, error: completionError } = await uploadAdmin.rpc('complete_garment_upload', {
    p_user_id: user.id,
    p_request_id: processingJobId,
    p_request_hash: uploadRequestHash,
    p_content_hash: imageHash,
    p_lease_id: leaseId,
    p_name: name,
    p_category: category,
    p_subcategory: subcategory || null,
    p_color: color || null,
  });
  if (completionError) return databaseFailure('upload-reservation-completion', completionError);
  if (!['completed', 'existing'].includes(completed?.outcome) || !completed?.garment) return NextResponse.json({ error: 'No se pudo completar de forma segura la subida. Reintenta con el mismo identificador.' }, { status: 503 });
  const garment = completed.garment;
  const signed = await resolveSignedImageUrl(() => supabase.storage.from('garments').createSignedUrl(garmentImagePath(garment.processed_path, garment.original_path)!, SIGNED_IMAGE_TTL_SECONDS));
  return NextResponse.json({ garment: { ...garment, image_url: signed.url, image_error: signed.error } }, { status: completed.outcome === 'existing' ? 200 : 201 });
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
