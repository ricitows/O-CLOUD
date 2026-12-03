import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import sharp from 'sharp';
import { randomUUID } from 'node:crypto';

const stagingRef = 'wjrgoivjswgcdmblbrqn';
const supabaseUrl = process.env.OCLOUD_STAGING_URL;
const anonKey = process.env.OCLOUD_STAGING_ANON_KEY;
const serviceRoleKey = process.env.OCLOUD_STAGING_SERVICE_ROLE_KEY;
const appUrl = process.env.OCLOUD_STAGING_APP_URL;

if (!supabaseUrl || !anonKey || !serviceRoleKey || !appUrl) throw new Error('Staging test environment is incomplete.');
if (new URL(supabaseUrl).hostname !== `${stagingRef}.supabase.co`) throw new Error('Refusing to run against a non-staging Supabase project.');
if (!['127.0.0.1', 'localhost'].includes(new URL(appUrl).hostname)) throw new Error('The test application must run locally.');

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
  return fetch(new URL('/api/garments', appUrl), {
    method: 'POST',
    headers: { cookie: account.cookie },
    body: makeForm(bytes, requestId, options),
  });
}

async function garmentRows(userId, requestId) {
  let query = admin.from('garments').select('id,upload_request_id,upload_request_hash,original_path,user_id').eq('user_id', userId);
  if (requestId) query = query.eq('upload_request_id', requestId);
  const { data, error } = await query;
  if (error) throw new Error('Could not inspect disposable garment rows.');
  return data ?? [];
}

async function reservationRows(requestId) {
  const { data, error } = await admin.from('garment_upload_reservations').select('request_id,status').eq('request_id', requestId);
  if (error) throw new Error('Could not inspect disposable reservation rows.');
  return data ?? [];
}

async function uploadFiles(userId) {
  const { data, error } = await admin.storage.from('garments').list(`${userId}/uploads`, { limit: 100 });
  if (error) throw new Error('Could not inspect disposable Storage objects.');
  return (data ?? []).filter(file => file.id && file.name);
}

try {
  const appResponse = await fetch(new URL('/login', appUrl));
  assert.equal(appResponse.status, 200, 'local staging build is serving');
  const accountA = await createTestAccount();
  const accountB = await createTestAccount();
  const validA = await makePng('#9a4667');
  const validB = await makePng('#304e94');

  const malformedId = randomUUID();
  const mismatchResponse = await upload(accountA, validA, malformedId, { type: 'image/jpeg', name: 'forged.jpg' });
  assert.equal(mismatchResponse.status, 400, 'forged MIME and extension are rejected');
  assert.equal((await garmentRows(accountA.id, malformedId)).length, 0);
  assert.equal((await reservationRows(malformedId)).length, 0);
  results.push('forged MIME rejected before reservation');

  const corruptId = randomUUID();
  const truncated = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0]);
  const corruptResponse = await upload(accountA, truncated, corruptId);
  assert.equal(corruptResponse.status, 400, 'truncated image is rejected');
  assert.equal((await garmentRows(accountA.id, corruptId)).length, 0);
  assert.equal((await reservationRows(corruptId)).length, 0);
  results.push('truncated image rejected before reservation');

  const largeId = randomUUID();
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 1);
  const largeResponse = await upload(accountA, oversized, largeId);
  assert.ok([400, 413].includes(largeResponse.status), 'image over 10 MiB is rejected');
  assert.equal((await garmentRows(accountA.id, largeId)).length, 0);
  assert.equal((await reservationRows(largeId)).length, 0);
  results.push(`oversized image rejected (${largeResponse.status}) before reservation`);

  const directRow = await accountA.client.from('garments').insert({
    user_id: accountA.id, name: 'Must not persist', category: 'Prueba', original_path: null, processing_status: 'ready',
  });
  assert.ok(directRow.error, 'direct authenticated garments INSERT is rejected');
  results.push('direct authenticated garments INSERT rejected');

  const directReservation = await accountA.client.rpc('reserve_garment_upload', {
    p_user_id: accountA.id, p_request_id: randomUUID(), p_request_hash: 'a'.repeat(64),
    p_content_hash: 'b'.repeat(64), p_object_path: `${accountA.id}/uploads/direct-${'a'.repeat(64)}.png`,
  });
  assert.ok(directReservation.error, 'authenticated role cannot reserve directly');
  results.push('direct reservation RPC rejected for authenticated role');

  const directPath = `${accountA.id}/uploads/direct-${randomUUID()}.png`;
  const directUpload = await accountA.client.storage.from('garments').upload(directPath, validA, { contentType: 'image/png' });
  assert.ok(directUpload.error, 'direct authenticated Storage INSERT is rejected');
  results.push('direct authenticated Storage upload rejected');

  const sameId = randomUUID();
  const sameHashResponses = await Promise.all(Array.from({ length: 3 }, () => upload(accountA, validA, sameId)));
  assert.ok(sameHashResponses.every(response => [200, 201, 202].includes(response.status)), 'same-hash concurrent retries are idempotent');
  assert.equal(sameHashResponses.filter(response => response.status === 201).length, 1, 'same-hash concurrency has one creator');
  const sameRows = await garmentRows(accountA.id, sameId);
  assert.equal(sameRows.length, 1, 'same-hash concurrency creates one garment');
  assert.equal((await admin.from('garment_upload_reservations').select('request_id,status,object_path').eq('request_id', sameId).single()).data?.status, 'completed');
  const overWrite = await accountA.client.storage.from('garments').upload(sameRows[0].original_path, validB, { contentType: 'image/png', upsert: true });
  assert.ok(overWrite.error, 'authenticated upsert cannot overwrite an existing garment image');
  const readBack = await admin.storage.from('garments').download(sameRows[0].original_path);
  assert.ok(readBack.data && !readBack.error);
  assert.deepEqual(Buffer.from(await readBack.data.arrayBuffer()), validA, 'blocked overwrite left the validated image unchanged');
  results.push('same-hash concurrency is idempotent; direct overwrite rejected');

  const differentId = randomUUID();
  const differentResponses = await Promise.all([upload(accountA, validA, differentId), upload(accountA, validB, differentId)]);
  assert.equal(differentResponses.filter(response => response.status === 409).length, 1, 'different hashes conflict');
  assert.equal(differentResponses.filter(response => response.status === 201).length, 1, 'one concurrent different-hash upload wins');
  const differentRows = await garmentRows(accountA.id, differentId);
  assert.equal(differentRows.length, 1, 'different-hash concurrency creates one garment');
  results.push('different-hash concurrency returns one success and one conflict');

  assert.equal((await garmentRows(accountA.id)).length, 2, 'no direct or duplicate garment rows exist');
  const aFiles = await uploadFiles(accountA.id);
  assert.equal(aFiles.length, 2, 'the only Storage objects for account A are the two completed uploads');
  const expectedPaths = new Set([sameRows[0].original_path, differentRows[0].original_path].map(path => path.split('/').at(-1)));
  assert.deepEqual(new Set(aFiles.map(file => file.name)), expectedPaths, 'no unassociated test objects remain');

  const foreignRead = await accountB.client.storage.from('garments').download(sameRows[0].original_path);
  assert.ok(foreignRead.error, 'account B cannot read account A private object');
  results.push('cross-account Storage read rejected');

  const authExecute = await accountA.client.rpc('complete_garment_upload', {
    p_user_id: accountA.id, p_request_id: randomUUID(), p_request_hash: 'a'.repeat(64),
    p_content_hash: 'b'.repeat(64), p_lease_id: randomUUID(), p_name: 'x', p_category: 'x',
    p_subcategory: null, p_color: null,
  });
  assert.ok(authExecute.error, 'authenticated role cannot call the finalizer');
  results.push('direct authenticated finalizer RPC rejected');

  allChecksPassed = true;
} finally {
  for (const userId of createdUsers) {
    const files = await admin.storage.from('garments').list(`${userId}/uploads`, { limit: 100 }).catch(() => ({ data: [] }));
    const paths = (files.data ?? []).filter(file => file.id && file.name).map(file => `${userId}/uploads/${file.name}`);
    if (paths.length) await admin.storage.from('garments').remove(paths);
    const { error: deleteError } = await admin.auth.admin.deleteUser(userId);
    if (deleteError) throw new Error('Could not delete a disposable staging account after the test.');
  }
  if (createdUsers.length) {
    const remaining = await admin.from('garments').select('id', { count: 'exact', head: true }).in('user_id', createdUsers);
    const remainingReservations = await admin.from('garment_upload_reservations').select('request_id', { count: 'exact', head: true }).in('user_id', createdUsers);
    const remainingObjects = await Promise.all(createdUsers.map(uploadFiles));
    assert.ifError(remaining.error);
    assert.ifError(remainingReservations.error);
    assert.equal(remaining.count ?? 0, 0, 'disposable garment rows were cleaned');
    assert.equal(remainingReservations.count ?? 0, 0, 'disposable reservations were cleaned');
    assert.equal(remainingObjects.flat().length, 0, 'disposable Storage objects were cleaned');
  }
}

if (allChecksPassed) process.stdout.write(`${JSON.stringify({ status: 'passed', checks: results })}\n`);
