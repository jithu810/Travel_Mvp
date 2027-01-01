'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { nextAutomaticTitle, travelerTypes, draftList, type Traveler } from '@/lib/journey/create-guide';
import { validateJourney, type JourneyInput } from '@/lib/journey/editor';
import { createStopId } from '@/lib/journey/stop-id';
import { useIsPhone } from '@/lib/use-phone';
import { PhoneCreateGlobe } from './phone-create-globe';
import styles from './phone-create.module.css';

const icons = {
  solo: 'M5 21v-2a7 7 0 0 1 14 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  couple: 'M12 20s-9-5.5-9-11.5A4.5 4.5 0 0 1 12 6a4.5 4.5 0 0 1 9 2.5C21 14.5 12 20 12 20Z',
  friends: 'M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM16 3a4 4 0 0 1 0 8M22 21v-2a5 5 0 0 0-3-4.6',
  family: 'm3 10 9-7 9 7v11H3ZM9 21v-8h6v8',
};
export function PhoneCreate({ drafts, titles }: { drafts: { id: string; title: string }[] | null; titles: string[] | null }) {
  const router = useRouter();
  const phone = useIsPhone();
  const [traveler, setTraveler] = useState<Traveler>('');
  const [days, setDays] = useState('1');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [unconfirmed, setUnconfirmed] = useState(false);
  const busy = useRef(false);
  // Kept across retries, so a repeated request can never make a second draft.
  const id = useRef(''), lost = useRef(false);
  const count = Number(days), whole = Number.isInteger(count);

  // Not with a journey open: refreshing /create?draft= would replace the form on screen.
  useEffect(() => { if (draftList.stale && !window.location.search) { draftList.stale = false; router.refresh(); } }, [router]);

  async function create() {
    if (busy.current) return;
    setUnconfirmed(false);
    if (!traveler) { setError('Select a traveler type.'); return; }
    id.current ||= createStopId();
    const draft: JourneyInput = { id: id.current, title: nextAutomaticTitle(titles), description: '', destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null, traveler_type: traveler, duration_days: count, cover_image_path: null, status: 'draft', updated_at: null, stops: [] };
    const invalid = validateJourney(draft);
    setError(invalid || '');
    if (invalid) return;
    busy.current = true; setSaving(true);
    try {
      const response = await fetch('/api/journeys', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(draft) });
      // A conflict after a lost answer means the earlier request did create this draft.
      if (response.status === 409 && lost.current) {
        draftList.stale = true;
        router.push(`/create?draft=${id.current}`);
        return;
      }
      const result = await response.json();
      if (response.ok && result.id && result.updated_at) {
        // The button stays busy until the editor replaces this screen.
        draftList.stale = true;
        router.push(`/create?draft=${result.id}`);
        return;
      }
      if (!response.ok && result.error) {
        // A server failure can hide a draft that was saved.
        if (response.status >= 500) lost.current = true;
        setError(result.error);
      }
      else { lost.current = true; setUnconfirmed(true); }
    } catch { lost.current = true; setUnconfirmed(true); }
    busy.current = false; setSaving(false);
  }

  return <div data-phone-screen className={styles.screen}>
    <p role="heading" aria-level={1} className="sr-only">Create Journey</p>
    {/* Only phones create the map; a hidden one would still load on wide screens. */}
    {phone ? <PhoneCreateGlobe traveler={traveler} days={days} saving={saving} /> : <div className={styles.hero} />}
    <div className={styles.body}>
      <form className={styles.setup} noValidate onSubmit={event => { event.preventDefault(); void create(); }}>
        <div role="group" aria-labelledby="create-traveler" className={styles.field}>
          <p id="create-traveler" className={styles.label}>Who’s travelling? · required</p>
          <div className={styles.chips}>{travelerTypes.map(type => <button key={type} type="button" aria-pressed={traveler === type} disabled={saving} className={styles.chip} onClick={() => { setTraveler(type); setError(''); }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={icons[type]} /></svg>
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>)}</div>
        </div>
        <div className={styles.duration}>
          <span className={styles.label}>Duration</span>
          <div className={styles.stepper}>
            <button type="button" aria-label="One fewer day" disabled={saving || !whole || count <= 1} className={styles.step} onClick={() => { setDays(String(count - 1)); setError(''); }}>−</button>
            <input type="number" inputMode="numeric" min={1} max={365} aria-label="Duration in days" disabled={saving} value={days} className={styles.days} onChange={event => { setDays(event.target.value.slice(0, 3)); setError(''); }} />
            <button type="button" aria-label="One more day" disabled={saving || !whole || count < 1 || count >= 365} className={styles.step} onClick={() => { setDays(String(count + 1)); setError(''); }}>+</button>
          </div>
        </div>
        {error && <p role="alert" className={styles.alert}>{error}</p>}
        {unconfirmed && <div role="alert" className={styles.alert}>
          <p>We couldn’t confirm that your journey was saved. Check your drafts before trying again.</p>
          <a href="#your-drafts" onClick={() => router.refresh()}>Check your drafts</a>
        </div>}
        <button type="submit" disabled={saving} className={`${styles.start} bg-brand`}>{saving ? 'Saving…' : 'Create my journey'}</button>
      </form>
      <section id="your-drafts" aria-labelledby="create-drafts" className={styles.drafts}>
        <h2 id="create-drafts">Your drafts</h2>
        {!drafts ? <p className="text-sm text-danger">Drafts could not be loaded. Try refreshing.</p> : drafts.length ? <ul className={styles.cards}>{drafts.map(draft => <li key={draft.id}>
          <Link href={`/create?draft=${draft.id}`} prefetch={false} aria-label={`Continue: ${draft.title}`} className={styles.card}>
            <span aria-hidden="true" className={styles.icon}>↗</span>
            <span className={styles.copy}><strong>{draft.title}</strong><span>Private draft · Continue editing</span></span>
            <span aria-hidden="true" className={styles.arrow}>›</span>
          </Link>
        </li>)}</ul> : <p className="text-sm text-muted">Saved drafts will appear here so you can finish them later.</p>}
      </section>
    </div>
  </div>;
}
