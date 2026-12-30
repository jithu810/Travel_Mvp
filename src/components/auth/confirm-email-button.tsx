"use client";

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@supabase/supabase-js';
import { requireSupabaseConfig } from '@/lib/env';
import phone from './phone-auth.module.css';

export function ConfirmEmailButton({ tokenHash }: { tokenHash: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function confirm() {
    setBusy(true); setFailed(false);
    try {
      const { url, key } = requireSupabaseConfig();
      // In-memory client: confirming must not sign this browser in or replace an account already signed in here.
      const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      const { error } = await client.auth.verifyOtp({ type: 'email', token_hash: tokenHash });
      if (error && error.code !== 'otp_expired') throw error;
      // Do not wait: a slow sign-out must not hide a successful confirmation.
      if (!error) void client.auth.signOut({ scope: 'local' }).catch(() => undefined);
      // Replace, so the token does not stay in the browser history.
      router.replace(error ? '/email-confirmed?error_code=otp_expired' : '/email-confirmed');
    } catch { setFailed(true); setBusy(false); }
  }

  return <div className={`${phone.action} space-y-3`}>
    <button type="button" disabled={busy} onClick={confirm} className="min-h-12 w-full rounded-full bg-brand px-6 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Please wait…' : 'Confirm my email'}</button>
    {failed && <p role="alert" className="text-sm text-danger">Something went wrong. Wait a moment and try again, or try signing in: your email may already be confirmed.</p>}
  </div>;
}
