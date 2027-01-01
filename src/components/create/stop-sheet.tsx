'use client';

import { useEffect, useRef, useState } from 'react';
import type { JourneyEditorState } from '@/components/journey/use-journey-editor';
import { StopLocationPicker } from '@/components/journey/stop-location-picker';
import { PlaceSearch, type Place } from '@/components/map/place-search';
import { durationIssue, fillDestination, isNearStop, resequence } from '@/lib/journey/create-destination';
import { currentStopLocation } from '@/lib/journey/current-location';
import type { EditorStop } from '@/lib/journey/editor';
import { Feedback, PhotoField, publishUpload } from './photo-field';
import { Confirm, Sheet } from './sheet';
import styles from './phone-editor.module.css';

/** Adds or edits one stop. Nothing is saved until Save stop, or until a photo is chosen. */
export function StopSheet({ editor }: { editor: JourneyEditorState }) {
  const { form, editing, busy, destination, stopDraft, setStopDraft, setError } = editor;
  const [picker, setPicker] = useState<Place | null>(null);
  const [locating, setLocating] = useState(false);
  const [near, setNear] = useState<{ file?: File } | null>(null);
  const [consent, setConsent] = useState<File | null>(null);
  const [discard, setDiscard] = useState(false);
  const locationRequest = useRef(0);
  // GPS answers late, so it reads the name as it is then.
  const typedName = useRef('');
  useEffect(() => { typedName.current = stopDraft?.value.name ?? ''; });
  useEffect(() => () => { locationRequest.current++; }, []);
  if (!stopDraft) return null;
  const { value, baseline, isNew } = stopDraft;
  const located = value.latitude !== null && value.longitude !== null;

  function patch(change: Partial<EditorStop>) {
    setStopDraft(draft => draft && { ...draft, value: { ...draft.value, ...change } });
    setError(''); setNear(null);
  }
  function openPicker(place: Partial<Place> = {}) {
    locationRequest.current++; setLocating(false);
    setPicker({ name: typedName.current, latitude: value.latitude ?? destination?.latitude ?? 8.74, longitude: value.longitude ?? destination?.longitude ?? 76.72, mapboxId: null, ...place });
  }
  async function locate() {
    if (locating) return;
    const request = ++locationRequest.current;
    setLocating(true); setError('');
    try { const point = await currentStopLocation(); if (request === locationRequest.current) openPicker(point); }
    catch (cause) { if (request === locationRequest.current) { setError(cause instanceof Error ? cause.message : 'Location unavailable. Pick on map.'); setLocating(false); } }
  }

  async function commit(file?: File, allowNear = false, allowPublish = false) {
    if (busy) return;
    setNear(null); setConsent(null);
    if (!value.name.trim()) { setError('Enter a stop name.'); return; }
    const moved = isNew || value.latitude !== baseline.latitude || value.longitude !== baseline.longitude;
    if (!allowNear && moved && form.stops.some(stop => stop.id !== value.id && isNearStop(stop, value))) { setNear({ file }); return; }
    if (file && editing && !allowPublish) { setConsent(file); return; }
    const existing = form.stops.find(stop => stop.id === value.id);
    if (!existing && !isNew) { setError('This stop was removed from the journey. Close this editor.'); return; }
    // Only what was changed here is applied, so edits made elsewhere to the same stop stay.
    const edits = Object.fromEntries(Object.entries(value).filter(([field, item]) => item !== baseline[field as keyof EditorStop]));
    if ('latitude' in edits || 'longitude' in edits) Object.assign(edits, { latitude: value.latitude, longitude: value.longitude });
    const merged: EditorStop = existing ? { ...existing, ...edits } : value;
    const stops = resequence(existing ? form.stops.map(stop => stop.id === value.id ? merged : stop) : [...form.stops, merged]);
    let next = fillDestination({ ...form, stops });
    const issue = durationIssue(next);
    if (issue) { setError(issue); return; }
    editor.setSelected(value.id);
    if (!file) {
      // Published journeys change only when republished.
      if (editing) { editor.update(() => next); setError(''); editor.setMessage('Edits kept on this page. Republish to update your journey.'); setStopDraft(null); }
      else if (await editor.save('draft', next)) setStopDraft(null);
      return;
    }
    if (editing) editor.update(() => next);
    else {
      const saved = await editor.save('draft', next);
      if (!saved) return;
      next = saved;
    }
    // The stop now lives in the journey, so a failed upload cannot lose its note or location.
    setStopDraft({ value: merged, baseline: merged, isNew: false });
    const result = await editor.upload(file, value.id, next);
    if (result.path) {
      const photo = { photo_path: result.path };
      setStopDraft(draft => draft && { ...draft, value: { ...draft.value, ...photo }, baseline: { ...draft.baseline, ...photo } });
    }
    if (result.saved && editing) editor.setMessage('Photo uploaded. Your journey is updated.');
  }

  function close() {
    if (busy) return;
    if (JSON.stringify(value) !== JSON.stringify(baseline)) { setDiscard(true); return; }
    setStopDraft(null);
  }

  const days = Math.min(365, Math.max(1, form.duration_days || 1, value.day_number ?? 1));
  return <>
    <Sheet title={isNew ? 'Add stop' : 'Edit stop'} closeLabel="Close stop editor" busy={busy} onClose={close} footer={<>
      <Feedback editor={editor} />
      {near && <><p role="alert" className={styles.alert}>Another stop is very close. Add anyway?</p><button type="button" disabled={busy} className={styles.secondary} onClick={() => void commit(near.file, true)}>Add anyway</button></>}
      <button type="button" disabled={busy || locating} className={styles.primary} onClick={() => void commit()}>{busy ? 'Saving…' : 'Save stop'}</button>
      <p className={styles.hint}>{editing ? 'Keeps changes on this page until you republish.' : 'Saves this stop and all current journey changes privately.'}</p>
    </>}>
      <fieldset disabled={busy} className={styles.fields}>
        <label className={styles.field}>Stop name · required<input value={value.name} maxLength={200} placeholder="A quiet beach, a roadside café…" onChange={event => patch({ name: event.target.value })} /></label>
        <label className={styles.field}>Note<textarea rows={3} maxLength={1000} value={value.description} placeholder="What would you like to remember?" onChange={event => patch({ description: event.target.value })} /></label>
        <div role="group" aria-label="Location" className={styles.field}>
          <span>Location</span>
          <PlaceSearch onPick={(center, name) => openPicker({ ...center, name: value.name.trim() ? value.name : name })} latitude={destination?.latitude || 8.74} longitude={destination?.longitude || 76.72} disabled={busy} />
          <div className={styles.pair}>
            <button type="button" disabled={locating} className={styles.secondary} onClick={() => void locate()}>{locating ? 'Getting location…' : 'Use my current location'}</button>
            <button type="button" className={styles.secondary} onClick={() => openPicker()}>{located ? 'Adjust pin' : 'Pick on map'}</button>
          </div>
          <p className={styles.hint}>{located ? `Location selected · ${value.latitude!.toFixed(4)}, ${value.longitude!.toFixed(4)}` : 'A draft can be saved without a location. Add one before publishing.'}</p>
        </div>
        <PhotoField editor={editor} label="Stop photo (optional)" alt={`${value.name || 'Stop'} photo preview`} path={value.photo_path} onFile={file => void commit(file)} onRemove={() => patch({ photo_path: null })} />
        <details className={styles.more}>
          <summary>More</summary>
          <div className={styles.pair}>
            <label className={styles.field}>Day<select value={value.day_number ?? ''} onChange={event => patch({ day_number: event.target.value ? Number(event.target.value) : null })}><option value="">Not specified</option>{Array.from({ length: days }, (_, day) => <option key={day} value={day + 1}>Day {day + 1}</option>)}</select></label>
            <label className={styles.field}>Rating (optional)<input type="number" inputMode="decimal" min={0} max={5} step={0.1} value={value.rating ?? ''} onChange={event => patch({ rating: event.target.value ? Number(event.target.value) : null })} /></label>
          </div>
        </details>
      </fieldset>
    </Sheet>
    {picker && <StopLocationPicker initial={picker} onClose={() => setPicker(null)} onSave={place => { patch({ name: place.name, latitude: place.latitude, longitude: place.longitude, mapbox_place_id: null }); return true; }} />}
    {consent && <Confirm {...publishUpload} onCancel={() => setConsent(null)} onConfirm={() => void commit(consent, true, true)} />}
    {discard && <Confirm title="Discard stop changes?" message="Unsaved stop edits will be discarded. Saved photos stay unchanged." confirm="Discard" onCancel={() => setDiscard(false)} onConfirm={() => { setError(''); setStopDraft(null); }} />}
  </>;
}
