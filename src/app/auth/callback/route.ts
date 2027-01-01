import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { safeNext } from '@/lib/auth/redirect';
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const code = params.get('code');
  const next = safeNext(params.get('next'));
  if (code) {
    try {
      const client = await createClient();
      const { error } = await client.auth.exchangeCodeForSession(code);
      if (!error) return NextResponse.redirect(new URL(next, request.url));
    } catch { /* Show a recoverable login error without exposing the code. */ }
  }
  // A cancelled Google login also ends here, without a code.
  const failed = params.get('from') === 'google' ? `/login?error=google&next=${encodeURIComponent(next)}` : '/login?error=confirmation';
  return NextResponse.redirect(new URL(failed, request.url));
}
