'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import type { Journey } from '@/lib/discovery/types';
import { PhoneProfileBar } from './phone-profile-bar';
import { PhoneTile } from './phone-tile';
import styles from './phone-profile.module.css';

export function PhoneSaved({ journeys, empty }: { journeys: Journey[]; empty: ReactNode }) {
  const router = useRouter();
  // Keeps the list from when the page opened: a removed journey stays, dimmed, so a wrong tap can be undone.
  const [list] = useState(journeys);
  const [removed, setRemoved] = useState<string[]>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const [message, setMessage] = useState({ text: '', failed: false });
  useEffect(() => {
    if (!message.text) return;
    const timer = setTimeout(() => setMessage({ text: '', failed: false }), 6000);
    return () => clearTimeout(timer);
  }, [message]);
  const count = list.length - removed.length;

  async function toggle({ id, title }: Journey) {
    const enabled = removed.includes(id);
    setBusy(ids => [...ids, id]); setMessage({ text: '', failed: false });
    try {
      const response = await fetch(`/api/journeys/${id}/actions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'save', enabled }) });
      if (response.status === 401) { router.push('/login?next=/saved'); return; }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setRemoved(ids => enabled ? ids.filter(item => item !== id) : [...ids, id]);
      setMessage({ text: enabled ? `Saved ${title} again.` : `Removed ${title}. Tap its bookmark to save it again.`, failed: false });
      router.refresh(); // Leaving and coming back then shows the current list.
    } catch (cause) { setMessage({ text: cause instanceof Error && cause.message || 'Please try again.', failed: true }); }
    finally { setBusy(ids => ids.filter(item => item !== id)); }
  }

  return <div data-phone-screen className={styles.screen}>
    <PhoneProfileBar owner />
    <div className={styles.savedHeading}>
      <div role="heading" aria-level={1} className={styles.savedTitle}>Saved journeys</div>
      <p className={styles.handle}>Only you can see this list{list.length > 0 && ` · ${count} ${count === 1 ? 'journey' : 'journeys'}`}</p>
    </div>
    {list.length ? <div className={styles.tiles}>{list.map(journey => {
      const gone = removed.includes(journey.id);
      return <div key={journey.id} className={gone ? `${styles.savedTile} ${styles.gone}` : styles.savedTile}>
        <PhoneTile journey={journey} />
        <button type="button" disabled={busy.includes(journey.id)} aria-label={`${gone ? 'Save' : 'Remove saved'} ${journey.title}`} onClick={() => toggle(journey)} className={styles.bookmark}>
          <span><svg width="17" height="17" viewBox="0 0 24 24" fill={gone ? 'none' : 'currentColor'} aria-hidden="true" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M6 3h12v18l-6-4-6 4V3Z" /></svg></span>
        </button>
      </div>;
    })}</div> : <div className={styles.message}>{empty}</div>}
    {message.text && <p role={message.failed ? 'alert' : 'status'} className={styles.toast}>{message.text}</p>}
  </div>;
}
