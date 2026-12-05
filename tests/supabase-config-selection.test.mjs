import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/supabase/config-selection.ts', import.meta.url), 'utf8');
const compiled = ts.transpile(source, { module: ts.ModuleKind.ES2022 });
const selection = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('selects the candidate public config when both candidate values exist', () => {
  assert.deepEqual(selection.selectSupabaseConfig({
    candidateUrl: 'https://candidate.example',
    candidateKey: 'candidate-publishable',
    defaultUrl: 'https://production.example',
    defaultKey: 'production-publishable',
  }), {
    url: 'https://candidate.example',
    key: 'candidate-publishable',
    source: 'candidate',
  });
});

test('falls back to the existing public config when candidate values are absent', () => {
  assert.deepEqual(selection.selectSupabaseConfig({
    defaultUrl: 'https://production.example',
    defaultKey: 'production-publishable',
  }), {
    url: 'https://production.example',
    key: 'production-publishable',
    source: 'default',
  });
});

test('rejects partial candidate config instead of silently using the default project', () => {
  assert.throws(() => selection.selectSupabaseConfig({
    candidateUrl: 'https://candidate.example',
    defaultUrl: 'https://production.example',
    defaultKey: 'production-publishable',
  }), /candidata.*incompleta/i);
});

test('candidate admin config requires its own private key unless the legacy key belongs to the same project', () => {
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret'), undefined);
  assert.equal(selection.selectAdminKey('candidate', 'candidate-secret', 'old-service-role', 'old-secret'), 'candidate-secret');
  // Different project (e.g. staging candidate vs the integration's project): never fall back.
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret', { selectedUrl: 'https://staging.supabase.co', defaultUrl: 'https://production.supabase.co' }), undefined);
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret', { selectedUrl: 'https://staging.supabase.co' }), undefined);
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret', { selectedUrl: 'not a url', defaultUrl: 'not a url' }), undefined);
  // Same project URL: the integration's private key is the right one.
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret', { selectedUrl: 'https://prod.supabase.co', defaultUrl: 'https://PROD.supabase.co/' }), 'old-service-role');
  assert.equal(selection.selectAdminKey('candidate', undefined, undefined, 'old-secret', { selectedUrl: 'https://prod.supabase.co', defaultUrl: 'https://prod.supabase.co' }), 'old-secret');
});

test('default admin config preserves the existing service-role-first priority', () => {
  assert.equal(selection.selectAdminKey('default', 'candidate-secret', 'old-service-role', 'default-secret'), 'old-service-role');
  assert.equal(selection.selectAdminKey('default', undefined, undefined, 'default-secret'), 'default-secret');
});

test('returns no config when neither candidate nor default values are present', () => {
  assert.equal(selection.selectSupabaseConfig({}), undefined);
});
