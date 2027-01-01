"use client";

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseConfig, requireSupabaseConfig } from '@/lib/env';
import phone from './phone-auth.module.css';

export function ForgotPasswordForm() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const notice = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (sent) notice.current?.focus(); }, [sent]);
  if (!getSupabaseConfig()) return <p className="rounded-xl bg-inset p-4 text-sm">Account actions are not available in this unconnected preview.</p>;

  async function send(address: string) {
    setEmail(address); setBusy(true); setError('');
    try {
      const { url, key } = requireSupabaseConfig();
      // In-memory client: the emailed token works on any device, so nothing is kept in this browser.
      const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
      const { error } = await client.auth.resetPasswordForEmail(address);
      // The email limit is only reached for addresses with an account, so it must look like any other request.
      if (error && error.code !== 'over_email_send_rate_limit') throw error;
      setSent(true);
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : '';
      setError(code === 'over_request_rate_limit' ? 'Too many attempts. Please wait a little before trying again.' : 'We couldn’t send the link. Check your connection and try again.');
    } finally { setBusy(false); }
  }

  if (sent) return <div className={`${phone.form} space-y-4`}>
    <p ref={notice} tabIndex={-1} role="status" className="outline-none text-base leading-7">If this email has an account, a reset link is on its way. It can take a few minutes, so check your spam folder too.</p>
    <button type="button" onClick={() => setSent(false)} className={`${phone.switch} min-h-11 text-sm font-medium text-accent underline underline-offset-4`}>Send it again or use another email</button>
  </div>;
  return <form method="post" className={`${phone.form} space-y-4`} onSubmit={event => { event.preventDefault(); void send(String(new FormData(event.currentTarget).get('email')).trim()); }}>
    <label className="block text-sm font-medium">Email<input name="email" type="email" autoComplete="email" maxLength={254} required value={email} onChange={event => setEmail(event.target.value)} className="mt-2 min-h-12 w-full rounded-xl border border-line px-3"/></label>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    <button disabled={busy} className={`${phone.submit} min-h-12 w-full rounded-full bg-brand text-sm font-semibold text-white disabled:opacity-60`}>{busy ? 'Please wait…' : 'Send reset link'}</button>
  </form>;
}
