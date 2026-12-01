import { selectSupabaseConfig } from './config-selection';

function getSelectedSupabaseConfig() {
  return selectSupabaseConfig({
    candidateUrl: process.env.NEXT_PUBLIC_OCLOUD_CANDIDATE_SUPABASE_URL,
    candidateKey: process.env.NEXT_PUBLIC_OCLOUD_CANDIDATE_SUPABASE_PUBLISHABLE_KEY,
    defaultUrl: process.env.NEXT_PUBLIC_SUPABASE_URL,
    defaultKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  });
}

export function hasSupabaseConfig() {
  return Boolean(getSelectedSupabaseConfig());
}

export function getSupabaseEnv() {
  const config = getSelectedSupabaseConfig();
  if (!config) {
    throw new Error('Configura las variables candidatas de Supabase o NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY.');
  }
  return config;
}
