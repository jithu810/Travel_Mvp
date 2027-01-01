import { NextResponse, type NextRequest } from 'next/server';
import { getSupabaseConfig } from '@/lib/env';
import { isAllowedRequestOrigin } from '@/lib/request-origin';
import { reportDetailsLimit, reportReasons } from '@/lib/safety/report';
import { createClient } from '@/lib/supabase/server';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** Reports a published journey. The database checks the sender, repeats and the hourly limit. Report text is never logged. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!isAllowedRequestOrigin(request)) return reply({ error: 'Invalid request origin.' }, 403);
  const { id } = await params;
  if (!uuid.test(id)) return reply({ error: 'This journey can’t be reported.' }, 400);
  if (!getSupabaseConfig()) return reply({ error: 'Reporting is unavailable right now.' }, 503);
  let body: { reason?: unknown; details?: unknown } | null;
  try { body = await request.json(); } catch { body = null; }
  const reason = reportReasons.find(item => item.value === body?.reason)?.value, details = body?.details ?? null;
  if (!reason || (details !== null && (typeof details !== 'string' || details.length > reportDetailsLimit))) return reply({ error: 'Choose a reason and keep the details short.' }, 400);
  try {
    const client = await createClient();
    const { data: { user }, error: authError } = await client.auth.getUser();
    if (authError?.name === 'AuthRetryableFetchError') return reply({ error: 'Couldn’t send the report. Please try again.' }, 503);
    if (authError || !user) return reply({ error: 'Please log in to continue.' }, 401);
    const { data, error } = await client.rpc('report_content', { kind: 'journey', target_id: id, reason, details: details?.trim() || null });
    if (error?.code === '28000') return reply({ error: 'Please log in to continue.' }, 401);
    if (error?.code === '22023') return reply({ error: 'You can’t report your own journey.' }, 400);
    if (error?.code === '42501') return reply({ error: 'This journey is no longer available.' }, 404);
    if (error?.code === '54000') return reply({ error: 'You’ve sent a lot of reports. Please try again later.' }, 429);
    if (error || (data as { reported?: unknown } | null)?.reported !== true) return reply({ error: 'Couldn’t send the report. Please try again.' }, 503);
    return reply({ reported: true });
  } catch { return reply({ error: 'Couldn’t send the report. Please try again.' }, 503); }
}
