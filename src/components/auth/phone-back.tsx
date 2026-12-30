'use client';

import { useRouter } from 'next/navigation';
import styles from './phone-auth.module.css';

/** Phones hide the website header on the login page, so it brings the app's round back button. */
export function PhoneBack() {
  const router = useRouter();
  return <button type="button" aria-label="Go back" onClick={() => { if (window.history.length > 1) router.back(); else router.push('/discover'); }} className={`${styles.phoneOnly} ${styles.back}`}>
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5-7 7 7 7" /></svg>
  </button>;
}
