'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { JourneyEditorState } from '@/components/journey/use-journey-editor';
import { destinationName, durationIssue, fillDestination, publicationIssue, resequence } from '@/lib/journey/create-destination';
import type { EditorStop, JourneyInput } from '@/lib/journey/editor';
import { hasCoordinates } from '@/lib/journey/map-data';
import { createStopId } from '@/lib/journey/stop-id';
import { shareJourneyUrl } from '@/lib/seo/site';
import { BuddyScene } from './buddy-scene';
import { CoverSheet, PublishSheet, SettingsSheet } from './journey-sheets';
import { Confirm } from './sheet';
import { StopDeck } from './stop-deck';
import { StopSheet } from './stop-sheet';
import { SwipeAction } from './swipe-action';
import { leaveMessage } from './unsaved-changes';
import styles from './phone-editor.module.css';

const PhoneJourneyMap = dynamic(() => import('@/components/journey/phone-journey-map').then(module => module.PhoneJourneyMap), { ssr: false });

const icons = {
  back: 'm15 5-7 7 7 7',
  fit: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  cover: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
  add: 'M12 5v14M5 12h14',
  save: 'M5 4h11l3 3v13H5zM8 4v5h7V4M8 20v-6h8v6',
  settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 5v4h4V5zM6 15v4h4v-4z',
};
function Icon({ name }: { name: keyof typeof icons }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={icons[name]} /></svg>;
}

function Published({ editor }: { editor: JourneyEditorState }) {
  const { form, destination, message, error, share } = editor;
  return <section className={styles.published}>
    <p className={styles.eyebrow}>Journey published</p>
    <h2>{form.title}</h2>
    <p className={styles.note}>Your route is now public and appears in {destination?.name} discovery.</p>
    <label className={styles.field}>Public journey URL<input readOnly value={shareJourneyUrl(form.id, window.location.origin)} /></label>
    <Link href={`/journey/${form.id}`} className={styles.primary}>View Journey</Link>
    <button type="button" onClick={share} className={styles.secondary}>Share Journey</button>
    <Link href="/create" className={styles.textButton}>Create another journey</Link>
    {message && <p role="status" className={styles.status}>{message}</p>}
    {error && <p role="alert" className={styles.alert}>{error}</p>}
  </section>;
}

/** The app's saved-draft editor: map on top, one swipeable card per stop, publish below. */
export function PhoneEditor({ editor, copied, held, onDiscard }: { editor: JourneyEditorState; copied: boolean; held: boolean; onDiscard: () => void }) {
  const router = useRouter();
  const { form, editing, busy, photoStage, unsaved, unconfirmed, error, message, conflict, stopDraft, review, mapStops } = editor;
  const [sheet, setSheet] = useState<'cover' | 'settings' | null>(null);
  const [removing, setRemoving] = useState<EditorStop | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [republishing, setRepublishing] = useState(false);
  const [notice, setNotice] = useState(copied);
  const [fitVersion, setFitVersion] = useState(0);

  const count = form.stops.length;
  const index = Math.max(0, form.stops.findIndex(stop => stop.id === editor.selected));
  const stop = form.stops[index];
  const published = form.status === 'published' && !editing;
  const located = !published && mapStops.some(hasCoordinates);
  const filled = fillDestination(form);
  const readiness = publicationIssue(filled);
  const status = photoStage ? 'Preparing photo…' : busy ? 'Saving…' : unconfirmed ? 'Save not confirmed' : unsaved ? 'Unsaved changes' : editing ? 'Published, edits stay on this page' : 'Saved privately';
  const sheetOpen = !!(sheet || stopDraft || review);

  function open(next: 'cover' | 'settings') { editor.setError(''); editor.setMessage(''); setSheet(next); }
  function openStop(current?: EditorStop) {
    if (busy || (!current && count >= 50)) return;
    editor.setError(''); editor.setMessage('');
    const value: EditorStop = current ?? { id: createStopId(), sequence: count + 1, name: '', description: '', latitude: null, longitude: null, mapbox_place_id: null, photo_path: null, rating: null, day_number: null };
    editor.setStopDraft({ value, baseline: value, isNew: !current });
  }
  function reorder(stops: (current: JourneyInput) => EditorStop[]) {
    editor.update(current => ({ ...current, stops: resequence(stops(current)) }));
    editor.setError('');
  }
  function move(offset: 1 | -1) {
    editor.setSelected(stop.id);
    reorder(current => {
      const stops = [...current.stops];
      [stops[index], stops[index + offset]] = [stops[index + offset], stops[index]];
      return stops;
    });
  }
  function remove(removed: EditorStop) {
    editor.setSelected(form.stops[index + 1]?.id ?? form.stops[index - 1]?.id ?? null);
    reorder(current => current.stops.filter(item => item.id !== removed.id));
    setRemoving(null);
  }
  function saveDraft() {
    const issue = durationIssue(form);
    if (issue) { editor.setError(issue); return; }
    // Published journeys change only when republished.
    if (editing) { editor.update(() => filled); editor.setError(''); editor.setMessage('Edits kept on this page. Republish to update your journey.'); }
    else void editor.save('draft', filled);
  }
  function leave() { if (window.history.length > 1) router.back(); else router.push('/create'); }
  function publish() {
    editor.setError('');
    if (editing) setRepublishing(true);
    else editor.setReview({ title: filled.title, place: destinationName(filled) });
  }

  const action = (name: keyof typeof icons, label: string, onClick: () => void, off = false) => <button type="button" disabled={busy || off} onClick={onClick}><Icon name={name} /><span>{label}</span></button>;
  const saveLabel = editing ? 'Save edits' : 'Save draft';

  return <div data-phone-screen className={held ? `${styles.screen} ${styles.held}` : styles.screen}>
    <div className={styles.body}>
      <div className={published ? `${styles.map} ${styles.bar}` : styles.map}>
        {located && <PhoneJourneyMap stops={mapStops} selectedId={stop?.id ?? null} onSelect={editor.setSelected} fitVersion={fitVersion} />}
        {!located && !published && <div className={styles.adventure}>
          {!count && <BuddyScene />}
          <p>{count ? 'Your route takes shape here' : 'Your next adventure starts here'}</p>
          <span>{count ? 'Add a location to a stop to see your route. Named stops can still be saved privately.' : 'Every journey begins with one place.'}</span>
        </div>}
        <div className={styles.shade} />
        <div className={styles.top}>
          <button type="button" aria-label="Go back" onClick={() => { if (unsaved && !published) setLeaving(true); else leave(); }}><span><Icon name="back" /></span></button>
          <p role="heading" aria-level={1} className={styles.title}>{form.title}</p>
          {located ? <button type="button" aria-label="Show the whole journey on the map" onClick={() => setFitVersion(version => version + 1)}><span><Icon name="fit" /></span></button> : <i />}
        </div>
      </div>
      {published ? <Published editor={editor} /> : <section aria-label="Journey stops" aria-busy={busy} className={styles.stops}>
        {notice && <div className={styles.notice}><p role="status">Private copy created. Edit your version below; the original journey is unchanged.</p><button type="button" aria-label="Dismiss notice" onClick={() => setNotice(false)}>×</button></div>}
        {stop ? <StopDeck stops={form.stops} index={index} photo={editor.photo} disabled={busy} status={status} onSelect={editor.setSelected} onEdit={openStop} onMove={move} onRemove={setRemoving}
          actions={<div role="group" aria-label="Journey actions" className={styles.rail}>
            {action('cover', 'Cover', () => open('cover'))}
            {action('add', 'Add stop', () => openStop(), count >= 50)}
            {action('save', saveLabel, saveDraft)}
            {action('settings', 'Settings', () => open('settings'))}
          </div>} />
          : <div className={styles.first}>
            <h2>Where does your journey begin?</h2>
            <p>Add a place or name a moment. You can add its location later and keep it private.</p>
            <button type="button" disabled={busy} className={styles.primary} onClick={() => openStop()}>+ Add your first stop</button>
            <div className={styles.row}>
              {action('cover', 'Cover photo', () => open('cover'))}
              {action('settings', 'Settings', () => open('settings'))}
              {action('save', saveLabel, saveDraft)}
            </div>
          </div>}
      </section>}
    </div>
    {!published && <div className={styles.foot}>
      {!sheetOpen && error && <p role="alert" className={styles.alert}>{error}</p>}
      {!sheetOpen && conflict && <button type="button" className={styles.secondary} onClick={() => window.location.reload()}>Reload</button>}
      {!sheetOpen && message && <p role="status" className={styles.status}>{message}</p>}
      {!count ? <p className={styles.guide}>Add a stop to start building your journey.</p> : <>
        {readiness && <p role="status" className={styles.reason}>{readiness}</p>}
        <p className={styles.guide}>{editing ? 'Review your edits. Swipe below to republish.' : 'Swipe cards to review. Swipe below to publish.'}</p>
        <SwipeAction label={editing ? 'Swipe to republish journey' : 'Swipe to publish journey'} hint={editing ? 'Update your published journey' : 'Make this journey public'} disabled={busy || sheetOpen || !!readiness} onComplete={publish} />
      </>}
    </div>}
    {stopDraft && <StopSheet key={stopDraft.value.id} editor={editor} />}
    {sheet === 'settings' && <SettingsSheet editor={editor} onClose={() => setSheet(null)} />}
    {sheet === 'cover' && <CoverSheet editor={editor} onClose={() => setSheet(null)} />}
    {review && <PublishSheet editor={editor} />}
    {removing && <Confirm title="Remove this stop?" message={`${removing.name} will be removed when you ${editing ? 'republish' : 'save'} the journey. Existing photo files will not be deleted.`} cancel="Cancel" confirm="Remove" onCancel={() => setRemoving(null)} onConfirm={() => remove(removing)} />}
    {leaving && <Confirm title="Discard unsaved changes?" message={leaveMessage(editor)} confirm="Discard" onCancel={() => setLeaving(false)} onConfirm={() => { setLeaving(false); onDiscard(); editor.setStopDraft(null); leave(); }} />}
    {republishing && <Confirm title="Republish journey?" message={`Your changes will replace this journey’s published details and stops. Everyone will see “${filled.title}” in ${destinationName(filled)}. The existing journey stays public until you confirm.`} confirm="Republish" onCancel={() => setRepublishing(false)} onConfirm={() => { setRepublishing(false); void editor.save('published', filled); }} />}
  </div>;
}
