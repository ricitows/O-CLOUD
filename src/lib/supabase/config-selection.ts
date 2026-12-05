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

function sameSupabaseProject(selectedUrl?: string, defaultUrl?: string) {
  if (!selectedUrl || !defaultUrl) return false;
  try {
    return new URL(selectedUrl).origin.toLowerCase() === new URL(defaultUrl).origin.toLowerCase();
  } catch {
    return false;
  }
}

export function selectAdminKey(
  source: SelectedSupabaseConfig['source'],
  candidateSecretKey?: string,
  serviceRoleKey?: string,
  secretKey?: string,
  projectUrls?: { selectedUrl?: string; defaultUrl?: string },
): string | undefined {
  if (source === 'candidate') {
    if (candidateSecretKey) return candidateSecretKey;
    // Production selects the candidate public config while its private key comes
    // from the Supabase integration. The legacy private key is used ONLY when the
    // integration's URL is exactly the selected project's URL, so a key from a
    // different project (staging, another candidate) can never be paired with it.
    return sameSupabaseProject(projectUrls?.selectedUrl, projectUrls?.defaultUrl) ? serviceRoleKey || secretKey : undefined;
  }
  return serviceRoleKey || secretKey;
}
