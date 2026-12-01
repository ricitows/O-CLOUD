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

test('candidate admin config requires its own private key and never falls back to a legacy key', () => {
  assert.equal(selection.selectAdminKey('candidate', undefined, 'old-service-role', 'old-secret'), undefined);
  assert.equal(selection.selectAdminKey('candidate', 'candidate-secret', 'old-service-role', 'old-secret'), 'candidate-secret');
});

test('default admin config preserves the existing service-role-first priority', () => {
  assert.equal(selection.selectAdminKey('default', 'candidate-secret', 'old-service-role', 'default-secret'), 'old-service-role');
  assert.equal(selection.selectAdminKey('default', undefined, undefined, 'default-secret'), 'default-secret');
});

test('returns no config when neither candidate nor default values are present', () => {
  assert.equal(selection.selectSupabaseConfig({}), undefined);
});
