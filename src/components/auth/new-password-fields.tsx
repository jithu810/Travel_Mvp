"use client";

import { useId, useState } from 'react';
import { minPasswordLength, passwordStrength } from '@/lib/auth/password';
import styles from './new-password.module.css';

const input = `${styles.input} mt-2 min-h-12 w-full rounded-xl border border-line px-3`;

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
        <button type="button" aria-label={shown ? 'Hide passwords' : 'Show passwords'} onClick={() => setShown(!shown)} className={styles.toggle}>{shown ? 'Hide' : 'Show'}</button>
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
