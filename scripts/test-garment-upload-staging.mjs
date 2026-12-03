import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import sharp from 'sharp';
import { resolveStagingAppTarget } from './staging-app-target.mjs';

const stagingRef = 'wjrgoivjswgcdmblbrqn';
const supabaseUrl = process.env.OCLOUD_STAGING_URL;
const anonKey = process.env.OCLOUD_STAGING_ANON_KEY;
const serviceRoleKey = process.env.OCLOUD_STAGING_SERVICE_ROLE_KEY;
const appUrl = process.env.OCLOUD_STAGING_APP_URL;
const authorizedPreviewHost = process.env.OCLOUD_STAGING_PREVIEW_HOST;
const vercelBypassSecret = process.env.OCLOUD_STAGING_VERCEL_BYPASS_SECRET;

if (!supabaseUrl || !anonKey || !serviceRoleKey || !appUrl) throw new Error('Staging test environment is incomplete.');
if (new URL(supabaseUrl).hostname !== `${stagingRef}.supabase.co`) throw new Error('Refusing to run against a non-staging Supabase project.');
const appTarget = resolveStagingAppTarget(appUrl, authorizedPreviewHost);
if (appTarget.kind === 'preview' && !vercelBypassSecret) {
  throw new Error('Authorized Preview tests require the Vercel protection bypass secret.');
}
const vercelHeaders = appTarget.kind === 'preview'
  ? { 'x-vercel-protection-bypass': vercelBypassSecret }
  : {};

const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
const createdUsers = [];
const results = [];
let allChecksPassed = false;

async function createTestAccount() {
  const email = `upload-boundary-${randomUUID()}@example.invalid`;
  const password = `T-${randomUUID()}-aA9!`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw new Error('Could not create a disposable staging account.');
  createdUsers.push(data.user.id);
  const client = createClient(supabaseUrl, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: sessionData, error: signInError } = await client.auth.signInWithPassword({ email, password });
  if (signInError || !sessionData.session) throw new Error('Could not sign in to the disposable staging account.');

  const cookieValues = new Map();
  const cookieClient = createServerClient(supabaseUrl, anonKey, {
    cookies: {
      getAll: () => [...cookieValues].map(([name, value]) => ({ name, value })),
      setAll: values => {
        for (const { name, value, options } of values) {
          if (options?.maxAge === 0) cookieValues.delete(name);
          else cookieValues.set(name, value);
        }
      },
    },
  });
  const { error: cookieError } = await cookieClient.auth.setSession({
    access_token: sessionData.session.access_token,
    refresh_token: sessionData.session.refresh_token,
  });
  if (cookieError || !cookieValues.size) throw new Error('Could not create the disposable server session cookie.');
  const cookie = [...cookieValues].map(([name, value]) => `${name}=${value}`).join('; ');
  return { id: data.user.id, client, cookie };
}

async function makePng(color) {
  return sharp({ create: { width: 16, height: 12, channels: 4, background: color } }).png().toBuffer();
}

function makeForm(bytes, requestId, { type = 'image/png', name = 'garment.png' } = {}) {
  const form = new FormData();
  form.set('image', new File([bytes], name, { type }));
  form.set('name', 'Staging disposable garment');
  form.set('category', 'Prueba');
  form.set('subcategory', '');
  form.set('color', 'violeta');
  form.set('processing_job_id', requestId);
  return form;
}

async function upload(account, bytes, requestId, options) {
  return fetch(new URL('/api/garments', appTarget.origin), {
    method: 'POST',
    headers: { cookie: account.cookie, ...vercelHeaders },
    body: makeForm(bytes, requestId, options),
  });
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function expectedObjectPath(userId, requestId, bytes) {
  const imageHash = sha256(bytes);
  const requestHash = sha256(JSON.stringify({
    imageHash,
    name: 'Staging disposable garment',
    category: 'Prueba',
    subcategory: '',
    color: 'violeta',
  }));
  return {
    imageHash,
    requestHash,
    objectPath: `${userId}/uploads/${requestId}-${requestHash}.png`,
  };
}

async function garmentRows(userId, requestId) {
  let query = admin.from('garments').select('id,upload_request_id,upload_request_hash,original_path,user_id').eq('user_id', userId);
  if (requestId) query = query.eq('upload_request_id', requestId);
  const { data, error } = await query;
  if (error) throw new Error('Could not inspect disposable garment rows.');
  return data ?? [];
}

async function reservationRows(requestId) {
  const { data, error } = await admin.from('garment_upload_reservations')
    .select('request_id,status,user_id,object_path')
    .eq('request_id', requestId);
  if (error) throw new Error('Could not inspect disposable reservation rows.');
  return data ?? [];
}

async function userReservations(userId) {
  const { data, error } = await admin.from('garment_upload_reservations')
    .select('request_id,status,object_path')
    .eq('user_id', userId);
  if (error) throw new Error('Could not inspect disposable user reservations.');
  return data ?? [];
}

async function uploadFiles(userId) {
  const { data, error } = await admin.storage.from('garments').list(`${userId}/uploads`, { limit: 100 });
  if (error) throw new Error('Could not inspect disposable Storage objects.');
  return (data ?? []).filter(file => file.id && file.name);
}

async function assertNoOrphans(account) {
  const [rows, reservations, files] = await Promise.all([
    garmentRows(account.id),
    userReservations(account.id),
    uploadFiles(account.id),
  ]);
  assert.equal(reservations.length, rows.length, 'every disposable reservation maps to one garment');
  assert.ok(reservations.every(reservation => reservation.status === 'completed'), 'all disposable reservations are completed');
  const expectedNames = new Set(rows.map(row => row.original_path?.split('/').at(-1)).filter(Boolean));
  assert.deepEqual(new Set(files.map(file => file.name)), expectedNames, 'Storage contains no unassociated objects');
}

try {
  const appResponse = await fetch(new URL('/login', appTarget.origin), { headers: vercelHeaders });
  assert.equal(appResponse.status, 200, 'local staging build is serving');
  const accountA = await createTestAccount();
  const accountB = await createTestAccount();
  const validA = await makePng('#9a4667');
  const validB = await makePng('#304e94');

  // Invalid input must be rejected before creating reservations, rows, or objects.
  const malformedId = randomUUID();
  const mismatchResponse = await upload(accountA, validA, malformedId, { type: 'image/jpeg', name: 'forged.jpg' });
  assert.equal(mismatchResponse.status, 400, 'forged MIME and extension are rejected');
  assert.equal((await garmentRows(accountA.id, malformedId)).length, 0);
  assert.equal((await reservationRows(malformedId)).length, 0);

  const corruptId = randomUUID();
  const truncated = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0]);
  const corruptResponse = await upload(accountA, truncated, corruptId);
  assert.equal(corruptResponse.status, 400, 'truncated image is rejected');
  assert.equal((await garmentRows(accountA.id, corruptId)).length, 0);
  assert.equal((await reservationRows(corruptId)).length, 0);

  const largeId = randomUUID();
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
  const largeResponse = await upload(accountA, oversized, largeId);
  assert.ok([400, 413].includes(largeResponse.status), 'image over 10 MiB is rejected');
  assert.equal((await garmentRows(accountA.id, largeId)).length, 0);
  assert.equal((await reservationRows(largeId)).length, 0);
  results.push('forged MIME, truncated data, and oversized image rejected before reservation');

  // A direct INSERT with otherwise valid required fields must fail for privilege reasons.
  const directInsertId = randomUUID();
  const directRow = await accountA.client.from('garments').insert({
    user_id: accountA.id,
    upload_request_id: directInsertId,
    name: 'Must not persist',
    category: 'Prueba',
    original_path: null,
    processing_status: 'ready',
  });
  assert.equal(directRow.error?.code, '42501', 'direct authenticated INSERT is denied by SQL privileges');
  assert.equal((await garmentRows(accountA.id, directInsertId)).length, 0, 'denied INSERT created no row');
  results.push('direct authenticated INSERT denied with SQLSTATE 42501');

  const directReservation = await accountA.client.rpc('reserve_garment_upload', {
    p_user_id: accountA.id,
    p_request_id: randomUUID(),
    p_request_hash: 'a'.repeat(64),
    p_content_hash: 'b'.repeat(64),
    p_object_path: `${accountA.id}/uploads/direct-${'a'.repeat(64)}.png`,
  });
  assert.ok(directReservation.error, 'authenticated role cannot reserve directly');

  const directPath = `${accountA.id}/uploads/direct-${randomUUID()}.png`;
  const directUpload = await accountA.client.storage.from('garments').upload(directPath, validA, { contentType: 'image/png' });
  assert.ok(directUpload.error, 'direct authenticated Storage INSERT is rejected');
  assert.equal((await uploadFiles(accountA.id)).some(file => file.name === directPath.split('/').at(-1)), false);
  results.push('direct reservation RPC and direct Storage upload rejected');

  // A valid single upload succeeds; retrying after completion returns the same row.
  const validId = randomUUID();
  const validResponse = await upload(accountA, validA, validId);
  assert.equal(validResponse.status, 201, 'valid upload succeeds through the normal route');
  const validPayload = await validResponse.json();
  const validRows = await garmentRows(accountA.id, validId);
  assert.equal(validRows.length, 1);
  assert.equal(validPayload.garment.id, validRows[0].id);
  assert.equal((await reservationRows(validId))[0]?.status, 'completed');
  const completedRetry = await upload(accountA, validA, validId);
  assert.equal(completedRetry.status, 200, 'retry after finalization is idempotent');
  assert.equal((await completedRetry.json()).garment.id, validRows[0].id);
  assert.equal((await garmentRows(accountA.id, validId)).length, 1, 'completed retry creates no duplicate garment');
  results.push('valid upload succeeds; replay after finalization returns the original garment');

  // Model an ambiguous Storage result: bytes exist, but the route call must
  // recover by receiving a duplicate-object response and verifying the bytes.
  const storageRetryId = randomUUID();
  const storageRetry = expectedObjectPath(accountA.id, storageRetryId, validA);
  const seedResult = await admin.storage.from('garments').upload(storageRetry.objectPath, validA, {
    contentType: 'image/png',
    cacheControl: '3600',
    upsert: false,
    metadata: { sha256: storageRetry.imageHash, request_hash: storageRetry.requestHash, user_id: accountA.id },
  });
  assert.ifError(seedResult.error);
  const storageRetryResponse = await upload(accountA, validA, storageRetryId);
  assert.equal(storageRetryResponse.status, 201, 'retry recovers from an ambiguous prior Storage success');
  assert.equal((await garmentRows(accountA.id, storageRetryId)).length, 1);
  assert.equal((await reservationRows(storageRetryId))[0]?.status, 'completed');
  const recoveredObject = await admin.storage.from('garments').download(storageRetry.objectPath);
  assert.ok(recoveredObject.data && !recoveredObject.error);
  assert.deepEqual(Buffer.from(await recoveredObject.data.arrayBuffer()), validA);
  results.push('retry recovers from Storage duplicate response after verifying stored bytes');

  // Same user and ID: equal bytes are idempotent; differing bytes conflict.
  const sameHashId = randomUUID();
  const sameHashResponses = await Promise.all(Array.from({ length: 3 }, () => upload(accountA, validA, sameHashId)));
  assert.ok(sameHashResponses.every(response => [200, 201, 202].includes(response.status)));
  assert.equal(sameHashResponses.filter(response => response.status === 201).length, 1);
  const sameHashRows = await garmentRows(accountA.id, sameHashId);
  assert.equal(sameHashRows.length, 1);
  assert.equal((await reservationRows(sameHashId)).length, 1);
  assert.equal((await reservationRows(sameHashId))[0]?.status, 'completed');
  const overwrite = await accountA.client.storage.from('garments').upload(sameHashRows[0].original_path, validB, { contentType: 'image/png', upsert: true });
  assert.ok(overwrite.error, 'authenticated upsert cannot overwrite a validated garment image');
  const readBack = await admin.storage.from('garments').download(sameHashRows[0].original_path);
  assert.ok(readBack.data && !readBack.error);
  assert.deepEqual(Buffer.from(await readBack.data.arrayBuffer()), validA, 'blocked overwrite left the validated bytes unchanged');

  const sameUserDifferentId = randomUUID();
  const differentHashResponses = await Promise.all([
    upload(accountA, validA, sameUserDifferentId),
    upload(accountA, validB, sameUserDifferentId),
  ]);
  assert.equal(differentHashResponses.filter(response => response.status === 201).length, 1);
  assert.equal(differentHashResponses.filter(response => response.status === 409).length, 1);
  assert.equal((await garmentRows(accountA.id, sameUserDifferentId)).length, 1);
  assert.equal((await reservationRows(sameUserDifferentId)).length, 1);
  results.push('same-user concurrent uploads: equal hash idempotent; different hash conflicts');

  // Reuse IDs across users; only one owner may reserve or produce an object.
  const crossUserEqualId = randomUUID();
  const crossUserEqual = await Promise.all([
    upload(accountA, validA, crossUserEqualId),
    upload(accountB, validA, crossUserEqualId),
  ]);
  assert.equal(crossUserEqual.filter(response => response.status === 201).length, 1);
  assert.equal(crossUserEqual.filter(response => response.status === 409).length, 1);
  const equalRows = [...await garmentRows(accountA.id, crossUserEqualId), ...await garmentRows(accountB.id, crossUserEqualId)];
  assert.equal(equalRows.length, 1, 'same ID across users creates only one owner row');
  assert.equal((await reservationRows(crossUserEqualId)).length, 1, 'same ID across users creates only one reservation');
  const equalWinner = equalRows[0].user_id === accountA.id ? accountA : accountB;
  const equalLoser = equalWinner.id === accountA.id ? accountB : accountA;
  const equalForeignRow = await equalLoser.client.from('garments').select('id').eq('id', equalRows[0].id).maybeSingle();
  assert.ifError(equalForeignRow.error);
  assert.equal(equalForeignRow.data, null, 'losing account cannot read the winner garment row');
  const equalForeignRead = await equalLoser.client.storage.from('garments').download(equalRows[0].original_path);
  assert.ok(equalForeignRead.error, 'losing account cannot access same-ID winner object');

  const crossUserDifferentId = randomUUID();
  const crossUserDifferent = await Promise.all([
    upload(accountA, validA, crossUserDifferentId),
    upload(accountB, validB, crossUserDifferentId),
  ]);
  assert.equal(crossUserDifferent.filter(response => response.status === 201).length, 1);
  assert.equal(crossUserDifferent.filter(response => response.status === 409).length, 1);
  const differentOwnerRows = [...await garmentRows(accountA.id, crossUserDifferentId), ...await garmentRows(accountB.id, crossUserDifferentId)];
  assert.equal(differentOwnerRows.length, 1, 'different ID content across users creates only one owner row');
  assert.equal((await reservationRows(crossUserDifferentId)).length, 1, 'different ID content across users creates only one reservation');
  const differentWinner = differentOwnerRows[0].user_id === accountA.id ? accountA : accountB;
  const differentLoser = differentWinner.id === accountA.id ? accountB : accountA;
  const differentForeignRow = await differentLoser.client.from('garments').select('id').eq('id', differentOwnerRows[0].id).maybeSingle();
  assert.ifError(differentForeignRow.error);
  assert.equal(differentForeignRow.data, null, 'losing account cannot read the different-content winner row');
  const differentForeignRead = await differentLoser.client.storage.from('garments').download(differentOwnerRows[0].original_path);
  assert.ok(differentForeignRead.error, 'losing account cannot access different-content winner object');

  // No object may remain unless a completed garment row owns it.
  await Promise.all([assertNoOrphans(accountA), assertNoOrphans(accountB)]);
  results.push('same request ID across users is owner-bound; cross-account reads denied; no orphan objects');

  const authExecute = await accountA.client.rpc('complete_garment_upload', {
    p_user_id: accountA.id,
    p_request_id: randomUUID(),
    p_request_hash: 'a'.repeat(64),
    p_content_hash: 'b'.repeat(64),
    p_lease_id: randomUUID(),
    p_name: 'x',
    p_category: 'x',
    p_subcategory: null,
    p_color: null,
  });
  assert.ok(authExecute.error, 'authenticated role cannot call the finalizer');

  allChecksPassed = true;
} finally {
  const cleanupErrors = [];
  for (const userId of createdUsers) {
    const { data: files, error: listError } = await admin.storage.from('garments').list(`${userId}/uploads`, { limit: 100 });
    if (listError) cleanupErrors.push('could not list disposable objects');
    const paths = (files ?? []).filter(file => file.id && file.name).map(file => `${userId}/uploads/${file.name}`);
    if (paths.length) {
      const { error: removeError } = await admin.storage.from('garments').remove(paths);
      if (removeError) cleanupErrors.push('could not remove disposable objects');
    }
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (deleteError) cleanupErrors.push('could not delete a disposable auth account');
  }
  if (createdUsers.length) {
    const remaining = await admin.from('garments').select('id', { count: 'exact', head: true }).in('user_id', createdUsers);
    const remainingReservations = await admin.from('garment_upload_reservations').select('request_id', { count: 'exact', head: true }).in('user_id', createdUsers);
    const remainingObjects = await Promise.all(createdUsers.map(async userId => {
      const { data, error } = await admin.storage.from('garments').list(`${userId}/uploads`, { limit: 100 });
      if (error) cleanupErrors.push('could not verify Storage cleanup');
      return (data ?? []).filter(file => file.id && file.name);
    }));
    if (remaining.error || (remaining.count ?? 0) !== 0) cleanupErrors.push('disposable garment rows remain');
    if (remainingReservations.error || (remainingReservations.count ?? 0) !== 0) cleanupErrors.push('disposable reservations remain');
    if (remainingObjects.flat().length !== 0) cleanupErrors.push('disposable Storage objects remain');
  }
  if (cleanupErrors.length) throw new Error(`Staging cleanup did not fully pass: ${[...new Set(cleanupErrors)].join('; ')}.`);
}

if (allChecksPassed) process.stdout.write(`${JSON.stringify({ status: 'passed', checks: results, cleanup: 'passed' })}\n`);
