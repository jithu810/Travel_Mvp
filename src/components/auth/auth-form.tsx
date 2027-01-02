"use client";

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { getSupabaseConfig } from '@/lib/env';
import { safeNext } from '@/lib/auth/redirect';
import { newPasswordProblem } from '@/lib/auth/password';
import { CurrentPasswordField, NewPasswordFields } from './new-password-fields';
import { GoogleButton } from './google-button';
import Link from 'next/link';
import styles from './auth-signup.module.css';
import phone from './phone-auth.module.css';

/** `keepPage`: no refresh after login, for a caller that would lose its open form and refreshes later itself. */
export function AuthForm({ next = '/profile', onLogin, keepPage = false }: { next?: string; onLogin?: () => void; keepPage?: boolean }) {
  const router = useRouter();
  const [signup, setSignup] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  if (!getSupabaseConfig()) return <p className="mt-5 rounded-xl bg-inset p-4 text-sm">Account actions are not available in this unconnected preview. You can keep exploring public journeys.</p>;
  return <form method="post" className={`mt-5 space-y-4 ${phone.form} ${signup ? `${styles.signup} ${phone.signup}` : ''}`} onSubmit={async event => {
    event.preventDefault(); setError(''); setMessage('');
    // Read from the form: fields filled before the page was ready are not in the state yet.
    const values = new FormData(event.currentTarget);
    const email = String(values.get('email')).trim();
    const password = String(values.get('password'));
    setPassword(password);
    if (signup) {
      const repeated = String(values.get('confirmation'));
      setConfirmation(repeated);
      const problem = newPasswordProblem(password, repeated);
      if (problem) { setError(problem); return; }
    }
    setBusy(true);
    try {
      const client = createClient();
      if (signup) {
        const { data, error } = await client.auth.signUp({ email, password, options: { data: { display_name: String(values.get('name')).trim() }, emailRedirectTo: `${window.location.origin}/auth/callback?next=${encodeURIComponent(safeNext(next))}` } });
        if (error) throw error;
        if (!data.session) { setMessage('Check your email to confirm your account, then log in.'); return; }
      } else {
        const { error } = await client.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
      if (onLogin) onLogin(); else router.replace(safeNext(next));
      if (!keepPage) router.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Authentication is unavailable. Please try again.'); }
    finally { setBusy(false); }
  }}>
    {signup && <div className={`${styles.intro} ${phone.intro}`}>
      <p className={`${styles.eyebrow} ${phone.eyebrow}`}>Your next chapter</p>
      <h2 className={phone.heading}>Create an account.</h2>
      <p>Keep journeys for later and make a private remix.</p>
    </div>}
    {signup && <div>
      <label className="block text-sm font-medium">Display name<input name="name" autoComplete="nickname" maxLength={80} required aria-describedby="signup-name-note" className="mt-2 min-h-12 w-full rounded-xl border border-line px-3"/></label>
      <p id="signup-name-note" className="mt-1 text-xs">Shown publicly on your profile.</p>
    </div>}
    <label className="block text-sm font-medium">Email<input name="email" type="email" autoComplete="email" required className="mt-2 min-h-12 w-full rounded-xl border border-line px-3"/></label>
    {signup
      ? <NewPasswordFields password={password} confirmation={confirmation} onPassword={setPassword} onConfirmation={setConfirmation}/>
      : <div>
        <CurrentPasswordField password={password} onPassword={setPassword}/>
        <Link href="/forgot-password" className={`${phone.forgot} -mb-3 ml-auto flex min-h-11 w-fit items-center text-sm font-medium text-accent underline underline-offset-4`}>Forgot password?</Link>
      </div>}
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {message && <p role="status" className="text-sm text-accent">{message}</p>}
    <button disabled={busy} className={`${phone.submit} min-h-12 w-full rounded-full bg-brand text-sm font-semibold text-white disabled:opacity-60`}>{busy ? 'Please wait…' : signup ? 'Sign up' : 'Log in'}</button>
    <GoogleButton next={next} disabled={busy}/>
    <p className={`${phone.phoneOnly} ${phone.terms}`}>By continuing you agree to the <Link href="/terms">Terms of Service</Link> and <Link href="/privacy">Privacy Policy</Link>.</p>
    <button type="button" disabled={busy} onClick={() => { setSignup(!signup); setConfirmation(''); setError(''); setMessage(''); }} className={`${phone.switch} min-h-11 w-full text-sm underline underline-offset-4`}>{signup ? 'Already have an account? Log in' : 'New to Journey? Sign up'}</button>
  </form>;
}
