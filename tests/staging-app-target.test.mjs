import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveStagingAppTarget } from '../scripts/staging-app-target.mjs';

test('allows local E2E targets', () => {
  assert.deepEqual(resolveStagingAppTarget('http://127.0.0.1:3000', undefined), {
    kind: 'local',
    origin: 'http://127.0.0.1:3000',
  });
  assert.deepEqual(resolveStagingAppTarget('https://localhost:3443', undefined), {
    kind: 'local',
    origin: 'https://localhost:3443',
  });
});

test('allows only the explicitly authorized HTTPS Vercel Preview host', () => {
  assert.deepEqual(resolveStagingAppTarget(
    'https://o-cloud-git-upload-e2e-example.vercel.app',
    'o-cloud-git-upload-e2e-example.vercel.app',
  ), {
    kind: 'preview',
    origin: 'https://o-cloud-git-upload-e2e-example.vercel.app',
  });
});

test('always blocks the Production domain, even if it is allowlisted', () => {
  assert.throws(
    () => resolveStagingAppTarget('https://o-cloud.vercel.app', 'o-cloud.vercel.app'),
    /Production host is never allowed/,
  );
});

test('blocks unauthorized hosts, non-HTTPS previews, and non-Vercel domains', () => {
  assert.throws(
    () => resolveStagingAppTarget('https://another-project.vercel.app', 'o-cloud-git-upload-e2e-example.vercel.app'),
    /explicitly authorized HTTPS Vercel Preview host/,
  );
  assert.throws(
    () => resolveStagingAppTarget('http://o-cloud-git-upload-e2e-example.vercel.app', 'o-cloud-git-upload-e2e-example.vercel.app'),
    /explicitly authorized HTTPS Vercel Preview host/,
  );
  assert.throws(
    () => resolveStagingAppTarget('https://o-cloud-preview.example.com', 'o-cloud-preview.example.com'),
    /explicitly authorized HTTPS Vercel Preview host/,
  );
  assert.throws(
    () => resolveStagingAppTarget('https://o-cloud-git-upload-e2e-example.vercel.app', undefined),
    /explicitly authorized HTTPS Vercel Preview host/,
  );
});

test('rejects URL credentials, paths, queries, and fragments', () => {
  assert.throws(
    () => resolveStagingAppTarget('https://user:password@o-cloud-git-upload-e2e-example.vercel.app', 'o-cloud-git-upload-e2e-example.vercel.app'),
    /only an authorized origin/,
  );
  assert.throws(
    () => resolveStagingAppTarget('https://o-cloud-git-upload-e2e-example.vercel.app/api', 'o-cloud-git-upload-e2e-example.vercel.app'),
    /only an authorized origin/,
  );
  assert.throws(
    () => resolveStagingAppTarget('https://o-cloud-git-upload-e2e-example.vercel.app/?x=1', 'o-cloud-git-upload-e2e-example.vercel.app'),
    /only an authorized origin/,
  );
});
