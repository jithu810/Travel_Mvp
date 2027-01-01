"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Link from 'next/link';
import { createClient, isAuthRetryableFetchError, isAuthSessionMissingError, type SupabaseClient } from '@supabase/supabase-js';
import { requireSupabaseConfig } from '@/lib/env';
import { newPasswordProblem } from '@/lib/auth/password';
import { clearUnsavedCopies } from '@/components/create/unsaved-changes';
import { NewPasswordFields } from './new-password-fields';
import phone from './phone-auth.module.css';

const button = 'flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-sm font-semibold text-white disabled:opacity-60';
const titles = { form: 'Choose a new password', invalid: 'This link can’t be used', done: 'Your password is changed' };

const endedSession = ['session_not_found', 'session_expired', 'bad_jwt', 'refresh_token_not_found', 'refresh_token_already_used'];

const tokenPrefix = '#token_hash=';
let tokenFragment = '';
// Other fragments, such as the "Skip to content" link's, must not drop the token.
function currentFragment() {
  const hash = window.location.hash;
  if (!hash || hash.startsWith(tokenPrefix)) tokenFragment = hash;
  return tokenFragment;
}

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function ResetPasswordForm() {
  // The token is in the fragment, which browsers never send to a server, so it cannot reach request logs.
  const fragment = useSyncExternalStore(subscribe, currentFragment, () => null);
  const tokenHash = fragment?.match(/^#token_hash=([\w-]{1,200})$/)?.[1] ?? null;
  const [outcome, setOutcome] = useState<'invalid' | 'done' | null>(null);
  const [opened, setOpened] = useState(false);
  const view = outcome ?? (fragment === null || tokenHash || opened ? 'form' : 'invalid');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(true);
  const verified = useRef<SupabaseClient | null>(null);
  // A password whose reply was lost: the server may already have saved it.
  const unanswered = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (outcome) heading.current?.focus(); }, [outcome]);
  // A newer link opened in this tab starts again.
  useEffect(() => subscribe(() => {
    if (!window.location.hash.startsWith(tokenPrefix)) return;
    verified.current = null; unanswered.current = null;
    setOpened(false); setOutcome(null); setError('');
  }), []);

  async function save(password: string, confirmation: string) {
    setPassword(password); setConfirmation(confirmation);
    const problem = newPasswordProblem(password, confirmation);
    if (problem || (!tokenHash && !verified.current)) { setError(problem ?? ''); return; }
    setBusy(true); setError('');
    try {
      let client = verified.current;
      if (!client) {
        const { url, key } = requireSupabaseConfig();
        // In-memory client: resetting must not sign this browser in or replace an account already signed in here.
        client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
        // The token is used only now, because mail scanners open links.
        const { error } = await client.auth.verifyOtp({ type: 'recovery', token_hash: tokenHash! });
        if (error?.code === 'otp_expired') { setOutcome('invalid'); return; }
        if (error) throw error;
        // Kept, so a rejected password can be corrected without a new email.
        verified.current = client;
        setOpened(true);
        window.history.replaceState(null, '', '/reset-password');
      }
      const { error } = await client.auth.updateUser({ password });
      const alreadySaved = error?.code === 'same_password' && unanswered.current === password;
      if (isAuthRetryableFetchError(error)) unanswered.current = password;
      if (error && !alreadySaved) throw error;
      // Whoever knew the old password must not stay signed in.
      const { error: signOutError } = await client.auth.signOut({ scope: 'global' });
      if (!signOutError) clearUnsavedCopies();
      setSignedOut(!signOutError);
      setPassword(''); setConfirmation('');
      setOutcome('done');
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : '';
      if (isAuthSessionMissingError(cause) || endedSession.includes(String(code))) setOutcome('invalid');
      else setError(code === 'same_password' ? 'Choose a password that is different from your old one.'
        : code === 'weak_password' ? 'Choose a stronger password.'
        : code === 'over_request_rate_limit' ? 'Too many attempts. Please wait a little before trying again.'
        : 'We couldn’t change your password. Check your connection and try again.');
    } finally { setBusy(false); }
  }

  return <>
    <h1 ref={heading} tabIndex={-1} className={`${phone.heading} text-3xl font-semibold tracking-tight text-foreground outline-none`}>{titles[view]}</h1>
    {view === 'form' && <form method="post" className={`${phone.form} space-y-4`} onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); void save(String(values.get('password')), String(values.get('confirmation'))); }}>
      <NewPasswordFields label="New password" disabled={fragment === null} password={password} confirmation={confirmation} onPassword={setPassword} onConfirmation={setConfirmation}/>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <button disabled={busy || fragment === null} className={`${phone.submit} ${button}`}>{busy ? 'Please wait…' : 'Save password'}</button>
    </form>}
    {view === 'invalid' && <><p className={phone.body}>It may be incomplete, too old or already used. Ask for a new link and open the newest email.</p><Link href="/forgot-password" className={`${phone.linkButton} ${button}`}>Send a new link</Link></>}
    {view === 'done' && <><p className={phone.body}>{signedOut ? 'We signed you out on your other devices. This can take up to an hour.' : 'Your new password works, but we couldn’t sign you out on your other devices.'} Log in with your new password here or in the Journey Buddy app.</p><Link href="/login" className={`${phone.linkButton} ${button}`}>Log in</Link></>}
  </>;
}
