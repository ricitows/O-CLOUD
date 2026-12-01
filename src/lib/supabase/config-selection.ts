export type SupabaseConfigValues = {
  candidateUrl?: string;
  candidateKey?: string;
  defaultUrl?: string;
  defaultKey?: string;
};

export type SelectedSupabaseConfig = {
  url: string;
  key: string;
  source: 'candidate' | 'default';
};

export function selectSupabaseConfig(values: SupabaseConfigValues): SelectedSupabaseConfig | undefined {
  const hasCandidateValue = Boolean(values.candidateUrl || values.candidateKey);

  if (hasCandidateValue) {
    if (!values.candidateUrl || !values.candidateKey) {
      throw new Error('La configuración candidata de Supabase está incompleta.');
    }

    return { url: values.candidateUrl, key: values.candidateKey, source: 'candidate' };
  }

  if (values.defaultUrl && values.defaultKey) {
    return { url: values.defaultUrl, key: values.defaultKey, source: 'default' };
  }

  return undefined;
}

export function selectAdminKey(
  source: SelectedSupabaseConfig['source'],
  candidateSecretKey?: string,
  serviceRoleKey?: string,
  secretKey?: string,
): string | undefined {
  if (source === 'candidate') return candidateSecretKey;
  return serviceRoleKey || secretKey;
}
