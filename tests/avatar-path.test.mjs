import test from 'node:test';
import assert from 'node:assert/strict';
import { parseOwnAvatarPath } from '../src/lib/auth/avatar-path.ts';

const USER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const FILE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

test('accepts exactly the path the app generates and derives the MIME type', () => {
  assert.deepEqual(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE}.jpg`), { mime: 'image/jpeg' });
  assert.deepEqual(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE}.png`), { mime: 'image/png' });
  assert.deepEqual(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE}.webp`), { mime: 'image/webp' });
  assert.deepEqual(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE.toUpperCase()}.PNG`), { mime: 'image/png' });
});

test('rejects extra, empty and traversal segments', () => {
  for (const suffix of ['/extra', '/extra/segment', '/../../' + OTHER + '/x.png', '/']) {
    assert.equal(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE}.png${suffix}`), null, suffix);
  }
  assert.equal(parseOwnAvatarPath(USER, `${USER}/avatars/../${OTHER}/avatars/${FILE}.png`), null);
  assert.equal(parseOwnAvatarPath(USER, `${USER}//avatars/${FILE}.png`), null);
});

test('rejects another owner, another folder, bad file names and non-strings', () => {
  assert.equal(parseOwnAvatarPath(USER, `${OTHER}/avatars/${FILE}.png`), null);
  assert.equal(parseOwnAvatarPath(USER, `${USER}/uploads/${FILE}.png`), null);
  assert.equal(parseOwnAvatarPath(USER, `${USER}/avatars/${FILE}.gif`), null);
  assert.equal(parseOwnAvatarPath(USER, `${USER}/avatars/not-a-uuid.png`), null);
  assert.equal(parseOwnAvatarPath(USER, `${USER}/avatars/----------------------------------.png`), null);
  assert.equal(parseOwnAvatarPath(USER, ''), null);
  assert.equal(parseOwnAvatarPath(USER, undefined), null);
  assert.equal(parseOwnAvatarPath(USER, 42), null);
});
