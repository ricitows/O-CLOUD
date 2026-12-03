const PRODUCTION_HOST = 'o-cloud.vercel.app';
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost']);

export function resolveStagingAppTarget(rawUrl, authorizedPreviewHost) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Staging app URL must be a valid absolute URL.');
  }

  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
    throw new Error('Staging app URL must contain only an authorized origin.');
  }

  if (LOCAL_HOSTS.has(parsed.hostname)) {
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Local staging URL must use HTTP or HTTPS.');
    return { kind: 'local', origin: parsed.origin };
  }

  if (parsed.hostname === PRODUCTION_HOST) {
    throw new Error('Production host is never allowed for staging E2E.');
  }

  const allowedHost = typeof authorizedPreviewHost === 'string' ? authorizedPreviewHost.trim().toLowerCase() : '';
  if (
    parsed.protocol !== 'https:'
    || !allowedHost
    || parsed.hostname !== allowedHost
    || !parsed.hostname.endsWith('.vercel.app')
  ) {
    throw new Error('Only the explicitly authorized HTTPS Vercel Preview host is allowed.');
  }

  return { kind: 'preview', origin: parsed.origin };
}
