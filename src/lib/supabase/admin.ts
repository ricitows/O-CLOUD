import 'server-only';
import { createClient as createSupabaseClient } from '@supabase/supabase-js';
import { selectAdminKey } from './config-selection';
import { getSupabaseEnv } from './env';

/**
 * Server-only helper. Import this module only from route handlers or server code.
 * The secret key is never read by a client component and must not use a NEXT_PUBLIC_ name.
 */
export function createAdminClient() {
  const { url, source } = getSupabaseEnv();
  const key = selectAdminKey(
    source,
    process.env.OCLOUD_CANDIDATE_SUPABASE_SECRET_KEY,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    process.env.SUPABASE_SECRET_KEY,
    { selectedUrl: url, defaultUrl: process.env.NEXT_PUBLIC_SUPABASE_URL },
  );
  if (!key) throw new Error('Falta una credencial privada de Supabase para procesar trabajos.');
  return createSupabaseClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
