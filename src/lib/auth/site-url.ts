type SiteUrlEnvironment = {
  NEXT_PUBLIC_SITE_URL?: string;
  VERCEL?: string;
  [key: string]: string | undefined;
};

export function getAuthSiteUrl(env: SiteUrlEnvironment = process.env) {
  if (env.NEXT_PUBLIC_SITE_URL) return env.NEXT_PUBLIC_SITE_URL;
  if (env.VERCEL) return 'https://o-cloud.vercel.app';
  return 'http://localhost:3000';
}
