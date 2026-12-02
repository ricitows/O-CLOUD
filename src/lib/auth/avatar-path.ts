const AVATAR_FILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

export type AvatarMime = 'image/jpeg' | 'image/png' | 'image/webp';

/**
 * A profile avatar lives at exactly `<userId>/avatars/<uuid>.<jpg|png|webp>`.
 * Anything with extra, empty or traversal segments is rejected, so a stored or
 * submitted path can never address another object than the one the app created.
 */
export function parseOwnAvatarPath(userId: string, path: unknown): { mime: AvatarMime } | null {
  if (typeof path !== 'string') return null;
  const parts = path.split('/');
  if (parts.length !== 3) return null;
  const [ownerId, folder, fileName] = parts;
  if (ownerId !== userId || folder !== 'avatars' || !AVATAR_FILE.test(fileName)) return null;
  const extension = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
  return { mime: extension === 'png' ? 'image/png' : extension === 'webp' ? 'image/webp' : 'image/jpeg' };
}
