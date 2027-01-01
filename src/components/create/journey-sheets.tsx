'use client';

import { useState } from 'react';
import { DestinationPicker } from '@/components/journey/destination-picker';
import type { JourneyEditorState } from '@/components/journey/use-journey-editor';
import { travelerTypes } from '@/lib/journey/create-guide';
import { destinationName, destinationSlug, durationIssue, fillDestination } from '@/lib/journey/create-destination';
import { Feedback, PhotoField, publishUpload } from './photo-field';
import { Confirm, Sheet } from './sheet';
import styles from './phone-editor.module.css';

/** Edits apply to the journey as they are typed; closing keeps them unsaved. */
export function SettingsSheet({ editor, onClose }: { editor: JourneyEditorState; onClose: () => void }) {
  const { form, editing, busy, change, chooseDestination, setError } = editor;
  const days = form.duration_days;
  async function save() {
    const issue = durationIssue(form);
    if (issue) { setError(issue); return; }
    const next = fillDestination(form);
    if (editing) { editor.update(() => next); setError(''); editor.setMessage('Edits kept on this page. Republish to update your journey.'); onClose(); }
    else if (await editor.save('draft', next)) onClose();
  }
  const setDays = (value: number) => { change({ duration_days: value }); setError(''); };
  return <Sheet title="Edit Journey" closeLabel="Close journey settings" busy={busy} onClose={onClose} footer={<>
    <Feedback editor={editor} />
    <button type="button" disabled={busy} className={styles.primary} onClick={() => void save()}>{busy ? 'Saving…' : 'Save Changes'}</button>
    <p className={styles.hint}>{editing ? 'Keeps changes on this page until you republish.' : 'Saves all current journey changes privately.'}</p>
  </>}>
    <p className={styles.note}>Update your journey details. Close keeps unsaved edits.</p>
    <fieldset disabled={busy} className={styles.fields}>
      <label className={styles.field}>Journey title<input value={form.title} maxLength={200} placeholder="Your journey title" onChange={event => change({ title: event.target.value })} /></label>
      <DestinationPicker name={destinationName(form)} onSelect={chooseDestination} />
      <div role="group" aria-label="Who’s travelling?" className={styles.field}>
        <span>Who’s travelling? · required</span>
        <div className={styles.chips}>{travelerTypes.map(type => <button key={type} type="button" aria-pressed={form.traveler_type === type} onClick={() => change({ traveler_type: type })}>{type.charAt(0).toUpperCase() + type.slice(1)}</button>)}</div>
      </div>
      <div className={styles.duration}>
        <span>Duration</span>
        <div>
          <button type="button" aria-label="One fewer day" disabled={days <= 1} onClick={() => setDays(days - 1)}>−</button>
          <input type="number" inputMode="numeric" min={1} max={365} aria-label="Duration in days" value={days || ''} onChange={event => setDays(Number(event.target.value.slice(0, 3)))} />
          <button type="button" aria-label="One more day" disabled={days >= 365} onClick={() => setDays(days + 1)}>+</button>
        </div>
      </div>
      <label className={styles.field}>Journey description (optional)<textarea rows={4} maxLength={5000} value={form.description} placeholder="What made this journey special?" onChange={event => change({ description: event.target.value })} /></label>
    </fieldset>
  </Sheet>;
}

export function CoverSheet({ editor, onClose }: { editor: JourneyEditorState; onClose: () => void }) {
  const { form, editing, busy } = editor;
  const [consent, setConsent] = useState<File | null>(null);
  async function send(file: File) {
    setConsent(null);
    const result = await editor.upload(file, undefined, fillDestination(form));
    if (result.saved && editing) editor.setMessage('Photo uploaded. Your journey is updated.');
  }
  return <>
    <Sheet title="Journey cover" closeLabel="Close cover photo options" busy={busy} onClose={onClose} footer={<Feedback editor={editor} />}>
      <PhotoField editor={editor} label="Cover image (optional)" alt="Journey cover preview" path={form.cover_image_path} onFile={file => { if (editing) setConsent(file); else void send(file); }} onRemove={() => editor.change({ cover_image_path: null })} />
    </Sheet>
    {consent && <Confirm {...publishUpload} onCancel={() => setConsent(null)} onConfirm={() => void send(consent)} />}
  </>;
}

/** The last look at the two public words before a first publish. Only Publish sends anything. */
export function PublishSheet({ editor }: { editor: JourneyEditorState }) {
  const { form, review, setReview, busy } = editor;
  if (!review) return null;
  const { title, place } = review;
  function publish() {
    const filled = fillDestination(form);
    const name = place.trim();
    // Only the words change; the coordinates stay where they were.
    const renamed = name !== destinationName(filled).trim();
    const reviewed = { ...filled, title: title.trim(), ...(renamed ? { destination_name: name, destination_slug: destinationSlug(name), destination_latitude: filled.destination_latitude ?? editor.destination?.latitude, destination_longitude: filled.destination_longitude ?? editor.destination?.longitude } : {}) };
    if (renamed) editor.typedPlace(name);
    // Keep the reviewed words, so a failed publish does not lose them.
    editor.update(() => reviewed);
    setReview(null);
    void editor.save('published', reviewed);
  }
  return <Sheet title="Ready to publish?" closeLabel="Keep editing" busy={busy} onClose={() => setReview(null)} footer={<button type="button" disabled={busy || !title.trim() || !place.trim()} className={styles.primary} onClick={publish}>Publish</button>}>
    <p className={styles.note}>Everyone will see this title and place.</p>
    <label className={styles.field}>Title<input aria-label="Public journey title" value={title} maxLength={200} onChange={event => setReview({ title: event.target.value, place })} /></label>
    <label className={styles.field}>Place<input aria-label="Public journey place" value={place} maxLength={200} onChange={event => setReview({ title, place: event.target.value })} /></label>
  </Sheet>;
}
