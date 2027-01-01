"use client";

import { useId, useState, useSyncExternalStore } from 'react';
import { minPasswordLength, passwordStrength } from '@/lib/auth/password';
import styles from './new-password.module.css';

const input = `${styles.input} mt-2 min-h-12 w-full rounded-xl border border-line px-3`;

const never = () => () => {};

/** Does nothing before the page is running, so it is left out of the server's page. That also keeps the login
 * page small enough to be sent in one piece: a larger one stays hidden until a script reveals it. */
function PasswordEye({ shown, what, onToggle }: { shown: boolean; what: string; onToggle: () => void }) {
  const ready = useSyncExternalStore(never, () => true, () => false);
  if (!ready) return null;
  return <button type="button" aria-label={`${shown ? 'Hide' : 'Show'} ${what}`} onClick={onToggle} className={styles.toggle}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12Z"/><circle cx="12" cy="12" r="3"/>{shown && <path d="M2 2l20 20"/>}</svg></button>;
}

/** The sign-in password. Unmounting on a switch to sign-up hides it again. */
export function CurrentPasswordField({ password, onPassword }: { password: string; onPassword: (value: string) => void }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return <div className={styles.field}>
    <label htmlFor={id} className="block text-sm font-medium">Password</label>
    <input id={id} name="password" type={shown ? 'text' : 'password'} value={password} onChange={event => onPassword(event.target.value)} autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password" required className={input}/>
    <PasswordEye shown={shown} what="password" onToggle={() => setShown(!shown)}/>
  </div>;
}

/** Password, strength guide and confirmation, shared by sign-up and password reset. */
export function NewPasswordFields({ password, confirmation, onPassword, onConfirmation, label = 'Password', disabled = false }: { password: string; confirmation: string; onPassword: (value: string) => void; onConfirmation: (value: string) => void; label?: string; disabled?: boolean }) {
  const id = useId();
  const [shown, setShown] = useState(false);
  const strength = passwordStrength(password);
  const matched = password.length >= minPasswordLength && password === confirmation;
  const type = shown ? 'text' : 'password';
  const plain = { autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false, disabled } as const;
  return <>
    <div>
      <div className={styles.field}>
        <label htmlFor={`${id}-new`} className="block text-sm font-medium">{label}</label>
        <input {...plain} id={`${id}-new`} name="password" type={type} value={password} onChange={event => onPassword(event.target.value)} minLength={minPasswordLength} autoComplete="new-password" required aria-describedby={`${id}-strength`} className={input}/>
        <PasswordEye shown={shown} what="passwords" onToggle={() => setShown(!shown)}/>
      </div>
      <div className={styles.meter} data-score={strength.score}>
        <div aria-hidden="true" className={styles.bars}><span/><span/><span/><span/></div>
        <span id={`${id}-strength`} aria-live="polite" className={strength.label ? styles.label : undefined}>{strength.label ? <><span className="sr-only">Password strength: </span>{strength.label}</> : `At least ${minPasswordLength} characters`}</span>
      </div>
    </div>
    <div>
      <label htmlFor={`${id}-confirm`} className="block text-sm font-medium">Confirm password</label>
      <input {...plain} id={`${id}-confirm`} name="confirmation" type={type} value={confirmation} onChange={event => onConfirmation(event.target.value)} autoComplete="new-password" required aria-describedby={`${id}-match`} className={`${input} ${matched ? styles.matched : ''}`}/>
      <p id={`${id}-match`} aria-live="polite" className={confirmation ? `${styles.hint} ${matched ? styles.matchedHint : ''}` : undefined}>{confirmation && (password === confirmation ? '✓ Passwords match' : 'Passwords don’t match yet')}</p>
    </div>
  </>;
}
