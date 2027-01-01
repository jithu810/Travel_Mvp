"use client";

import { useEffect, useState } from 'react';
import Image from 'next/image';
import { createClient } from '@/lib/supabase/client';
import { safeNext } from '@/lib/auth/redirect';
import styles from './auth-signup.module.css';

/** Leaves for Google's own page; /auth/callback finishes the login and returns to `next`. */
export function GoogleButton({ next, disabled }: { next: string; disabled: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // Going back from Google can restore this page exactly as it was left.
  useEffect(() => {
    const restore = (event: PageTransitionEvent) => { if (event.persisted) setBusy(false); };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, []);

  // Stopping the page load gives no event, so the button also comes back by itself.
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setBusy(false), 10000);
    return () => clearTimeout(timer);
  }, [busy]);

  async function start() {
    setBusy(true); setFailed(false);
    try {
      const redirectTo = `${window.location.origin}/auth/callback?from=google&next=${encodeURIComponent(safeNext(next))}`;
      const { error } = await createClient().auth.signInWithOAuth({ provider: 'google', options: { redirectTo, queryParams: { prompt: 'select_account' } } });
      if (error) throw error;
      // Stays busy for now: the browser is on its way to Google.
    } catch { setFailed(true); setBusy(false); }
  }

  return <div className={styles.googleOption}>
    <button type="button" disabled={disabled || busy} onClick={start} className={styles.googleButton}>
      <Image src="/images/google-g.png" alt="" width={24} height={24} unoptimized />
      {busy ? 'Opening Google…' : 'Continue with Google'}
    </button>
    {failed && <p role="alert">We couldn’t open Google. Check your connection and try again.</p>}
  </div>;
}
