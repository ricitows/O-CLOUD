import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { reserveProcessingJob, updateProcessingJob, canStartProviderCall } from '../supabase/functions/_shared/processing.ts';
import { garmentImagePath } from '../src/lib/images/garment-image-path.ts';
import { fallbackPick } from '../src/lib/stylist/fallback.ts';

const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const hash = n => String(n).padStart(64, 'a').slice(-64);

function mockAtomicStore({ limit = 10 } = {}) {
  const jobs = new Map();
  const mutexes = new Map();
  const lock = key => {
    const previous = mutexes.get(key) || Promise.resolve();
    let release;
    const current = new Promise(resolve => { release = resolve; });
    mutexes.set(key, previous.then(() => current));
    return previous.then(() => release);
  };
  return {
    jobs,
    async rpc(name, args) {
      if (name === 'update_processing_job') {
        const job = jobs.get(args.p_job_id);
        if (!job || job.user_id !== args.p_user_id || !job.server_reserved_at) return { data: null, error: new Error('not found') };
        Object.assign(job, { status: args.p_status, provider_reference: args.p_provider_reference || job.provider_reference });
        return { data: job, error: null };
      }
      if (name !== 'reserve_processing_job') throw new Error(`Unexpected RPC ${name}`);
      const releaseId = await lock(`id:${args.p_job_id}`);
      try {
        const existing = jobs.get(args.p_job_id);
        if (existing) {
          if (existing.user_id !== args.p_user_id || existing.job_type !== args.p_job_type || existing.garment_id !== args.p_garment_id || existing.request_hash !== args.p_request_hash) {
            return { data: { outcome: 'idempotency_conflict' }, error: null };
          }
          return { data: { outcome: 'existing', job: existing }, error: null };
        }
        const releaseQuota = await lock(`quota:${args.p_user_id}:${args.p_job_type}`);
        try {
          const charged = [...jobs.values()].filter(job => job.user_id === args.p_user_id && job.job_type === args.p_job_type).length;
          if (charged >= limit) return { data: { outcome: 'daily_limit', limit, retry_at: new Date(Date.now() + 86400000).toISOString() }, error: null };
          const job = { id: args.p_job_id, user_id: args.p_user_id, job_type: args.p_job_type, garment_id: args.p_garment_id, request_hash: args.p_request_hash, status: 'pending', server_reserved_at: new Date().toISOString() };
          jobs.set(job.id, job);
          return { data: { outcome: 'reserved', job }, error: null };
        } finally { releaseQuota(); }
      } finally { releaseId(); }
    },
  };
}

const reserve = (client, n, userId = uuid(1), jobType = 'garment_analysis', garmentId = null) => reserveProcessingJob(client, {
  userId, jobId: uuid(n), jobType, garmentId, requestHash: hash(n),
});

test('processing job update errors are surfaced to callers', async () => {
  const result = await updateProcessingJob({ rpc: async () => ({ data: null, error: new Error('database unavailable') }) }, {
    userId: uuid(1), jobId: uuid(2), status: 'processing',
  });
  assert.equal(result.job, null);
  assert.match(result.error.message, /database unavailable/);
});

test('concurrent reservations cannot exceed the per-user mock quota', async () => {
  const store = mockAtomicStore({ limit: 10 });
  const results = await Promise.all(Array.from({ length: 16 }, (_, index) => reserve(store, index + 1)));
  assert.equal(results.filter(result => result.reservation?.outcome === 'reserved').length, 10);
  assert.equal(results.filter(result => result.reservation?.outcome === 'daily_limit').length, 6);
});

test('same idempotency key replays without authorizing a second provider call', async () => {
  const store = mockAtomicStore();
  const first = await reserve(store, 3);
  const replay = await reserve(store, 3);
  assert.equal(first.reservation.outcome, 'reserved');
  assert.equal(replay.reservation.outcome, 'existing');
  assert.equal(canStartProviderCall(first.reservation), true);
  assert.equal(canStartProviderCall(replay.reservation), false);
  assert.equal(store.jobs.size, 1);
});

test('another user cannot reuse an idempotency key to read or alter a job', async () => {
  const store = mockAtomicStore();
  const first = await reserve(store, 4, uuid(1));
  const misuse = await reserve(store, 4, uuid(2));
  const update = await updateProcessingJob(store, { userId: uuid(2), jobId: uuid(4), status: 'completed' });
  assert.equal(first.reservation.outcome, 'reserved');
  assert.equal(misuse.reservation.outcome, 'idempotency_conflict');
  assert.equal(update.job, null);
  assert.ok(update.error);
  assert.equal(store.jobs.get(uuid(4)).status, 'pending');
});

test('missing processed image keeps the original garment image path', () => {
  assert.equal(garmentImagePath(null, 'user-1/original.jpg'), 'user-1/original.jpg');
  assert.equal(garmentImagePath('user-1/processed.png', 'user-1/original.jpg'), 'user-1/processed.png');
});

test('JavaScript stylist fallback only returns garments from the supplied real catalog', () => {
  const catalog = [
    { id: 'top', name: 'Camisa', category: 'Parte superior', subcategory: null, color: null, is_favorite: false },
    { id: 'bottom', name: 'Pantalón', category: 'Parte inferior', subcategory: null, color: null, is_favorite: false },
    { id: 'shoes', name: 'Zapatos', category: 'Calzado', subcategory: null, color: null, is_favorite: false },
  ];
  const picks = fallbackPick(catalog, { temperature: 20, apparentTemperature: 20, precipitation: 0, code: 0, label: 'despejado' });
  assert.ok(picks.length > 0);
  assert.ok(picks.every(item => catalog.some(owned => owned.id === item.id)));
});

test('local SQL migration contains server-only atomic reservation and ownership locks', async () => {
  const sql = await readFile(new URL('../supabase/migrations/202611060001_atomic_processing_jobs.sql', import.meta.url), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /when 'garment_analysis' then 20/);
  assert.match(sql, /auth\.role\(\) is distinct from 'service_role'/);
  assert.match(sql, /g\.id = p_garment_id and g\.user_id = p_user_id/);
  assert.match(sql, /grant execute on function public\.reserve_processing_job[^;]+to service_role/s);
});

test('garment upload migration leases request ids and completes the garment atomically', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203002043_atomic_garment_upload_reservations.sql', import.meta.url), 'utf8');
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\('garment-upload:'/);
  assert.match(sql, /idempotency_conflict/);
  assert.match(sql, /already_running/);
  assert.match(sql, /lease_expires_at/);
  assert.match(sql, /insert into public\.garments[\s\S]*update public\.garment_upload_reservations set status = 'completed'/i);
  assert.match(sql, /auth\.uid\(\) is distinct from p_user_id/);
  assert.match(sql, /grant execute on function public\.complete_garment_upload[^;]+to authenticated/i);
});

test('server-only migration removes client write paths and ignores legacy untrusted rows', async () => {
  const sql = await readFile(new URL('../supabase/migrations/202611060002_secure_processing_job_writes.sql', import.meta.url), 'utf8');
  assert.match(sql, /drop policy if exists processing_jobs_insert_own/i);
  assert.match(sql, /revoke insert, update, delete, truncate, references, trigger on table public\.processing_jobs from public, anon, authenticated/i);
  assert.match(sql, /server_reserved_at is null[\s\S]*idempotency_conflict/i);
  assert.match(sql, /server_reserved_at is not null[\s\S]*created_at >= now\(\) - interval '24 hours'/i);
  assert.match(sql, /when 'model_3d' then 3/i);
  assert.match(sql, /p_status not in \('pending', 'processing', 'completed', 'failed', 'cancelled'\)/i);
  assert.match(sql, /not \(storage\.foldername\(name\) && array\['processing', 'models'\]::text\[\]\)/i);
  assert.match(sql, /revoke insert \(%1\$I\), update \(%1\$I\)[\s\S]*from public, anon, authenticated/i);
});

test('retirement migration removes only exclusive processing resources', async () => {
  const sql = await readFile(new URL('../supabase/migrations/202612020001_retire_3d_fashn.sql', import.meta.url), 'utf8');
  assert.match(sql, /delete from public\.processing_jobs where job_type in \('virtual_try_on', 'model_3d'\)/i);
  assert.match(sql, /drop table public\.virtual_try_ons/i);
  assert.match(sql, /drop column model_3d_path/i);
  assert.match(sql, /check \(job_type in \('background_removal', 'garment_analysis'\)\)/i);
  assert.doesNotMatch(sql, /drop table public\.(?!virtual_try_ons)/i);
  assert.doesNotMatch(sql, /drop (?:bucket|storage\.bucket)/i);
});

test('background-removal retirement backs up and removes only its jobs and quota type', async () => {
  const sql = await readFile(new URL('../supabase/migrations/20261203002053_retire_background_removal.sql', import.meta.url), 'utf8');
  assert.match(sql, /private\.retired_background_removal_jobs_20261202/i);
  assert.match(sql, /backup incomplete/i);
  assert.match(sql, /delete from public\.processing_jobs where job_type = 'background_removal'/i);
  assert.match(sql, /check \(job_type = 'garment_analysis'\)/i);
  assert.doesNotMatch(sql, /drop table public\.garments|drop table public\.outfits|drop table public\.profiles|drop (?:bucket|storage\.bucket)/i);
});
