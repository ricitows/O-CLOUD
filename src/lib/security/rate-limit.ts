import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';

type RateLimit = { scope: 'garments:create' | 'stylist:recommend' | 'collage:create' | 'profile:update' | 'outfits:create'; limit: number; windowSeconds: number };

export async function enforceUserRateLimit(userId: string, config: RateLimit): Promise<NextResponse | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.rpc('consume_api_rate_limit', {
      p_scope: config.scope,
      p_subject_id: userId,
      p_limit: config.limit,
      p_window_seconds: config.windowSeconds,
    });
    if (error || !data || typeof data.allowed !== 'boolean') {
      console.error('[api-rate-limit] backend unavailable', { scope: config.scope, code: error?.code ?? null });
      return NextResponse.json({ error: 'La protección de solicitudes no está disponible. Inténtalo más tarde.' }, { status: 503 });
    }
    if (!data.allowed) {
      const retryAfter = Number.isInteger(data.retry_after) ? Math.max(1, data.retry_after) : config.windowSeconds;
      return NextResponse.json(
        { error: 'Has alcanzado el límite temporal de solicitudes. Inténtalo más tarde.' },
        { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } },
      );
    }
    return null;
  } catch (error) {
    console.error('[api-rate-limit] unexpected failure', { scope: config.scope, errorType: error instanceof Error ? error.name : 'unknown' });
    return NextResponse.json({ error: 'La protección de solicitudes no está disponible. Inténtalo más tarde.' }, { status: 503 });
  }
}
