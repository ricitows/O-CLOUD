import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('../src/lib/auth/site-url.ts', import.meta.url), 'utf8');
const compiled = ts.transpile(source, { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 });
const { getAuthSiteUrl } = await import(`data:text/javascript;base64,${Buffer.from(compiled).toString('base64')}`);

test('configured public site URL takes precedence', () => {
  assert.equal(getAuthSiteUrl({ NEXT_PUBLIC_SITE_URL: 'https://wardrobe.example', VERCEL: '1' }), 'https://wardrobe.example');
});

test('Vercel deployments never fall back to localhost for auth callbacks', () => {
  assert.equal(getAuthSiteUrl({ VERCEL: '1' }), 'https://o-cloud.vercel.app');
});

test('local development keeps the localhost callback URL', () => {
  assert.equal(getAuthSiteUrl({}), 'http://localhost:3000');
});
