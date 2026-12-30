'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useLogout } from '@/components/auth/use-logout';
import { supportEmail } from '@/lib/contact';
import styles from './phone-profile.module.css';

/** Phones hide the website header and footer here, so Logout and the legal links live behind the settings button. */
export function PhoneProfileBar({ owner }: { owner: boolean }) {
  const router = useRouter();
  const menu = useRef<HTMLDetailsElement>(null);
  const { busy, error, logout } = useLogout();
  useEffect(() => {
    const close = () => { if (menu.current) menu.current.open = false; };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !menu.current?.contains(event.target)) close(); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && menu.current?.open) { close(); menu.current.querySelector('summary')?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, []);
  return <div className={styles.bar}>
    <button type="button" aria-label="Go back" onClick={() => { if (window.history.length > 1) router.back(); else router.push('/discover'); }} className={styles.tool}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5-7 7 7 7" /></svg></button>
    <Image src="/images/app/logo.png" alt="" width={28} height={28} />
    <span className={styles.brand}>Journey Buddy</span>
    <details ref={menu} className={styles.settings}>
      <summary aria-label={owner ? 'Account settings' : 'More options'} className={styles.tool}><svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{owner ? <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="3" /><circle cx="8" cy="17" r="3" /></> : <path strokeWidth="3" d="M5 12h.01M12 12h.01M19 12h.01" />}</svg></summary>
      <div className={styles.menu}>
        {owner && <Link href="/profile/edit">Edit Profile</Link>}
        <Link href="/">Get the app</Link>
        <Link href="/privacy">Privacy Policy</Link>
        <Link href="/terms">Terms of Service</Link>
        <a href={`mailto:${supportEmail}`}>Contact support</a>
        {owner && <Link href="/delete-account">Request account deletion</Link>}
        {owner && <button type="button" disabled={busy} onClick={logout}>{busy ? 'Logging out…' : 'Logout'}</button>}
        {error && <p role="alert">{error}</p>}
      </div>
    </details>
  </div>;
}
