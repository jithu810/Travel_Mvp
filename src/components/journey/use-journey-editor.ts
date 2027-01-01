'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { getDestination } from '@/lib/discovery/destinations';
import { destinationSlug, releaseDestination, type DestinationOrigin } from '@/lib/journey/create-destination';
import { draftList } from '@/lib/journey/create-guide';
import { validateJourney, type EditorStop, type JourneyInput } from '@/lib/journey/editor';
import { optimizeJourneyImage } from '@/lib/journey/optimize-image';
import { createStopId } from '@/lib/journey/stop-id';
import { shareJourneyUrl } from '@/lib/seo/site';
import { createClient } from '@/lib/supabase/client';
import type { Place } from '@/components/map/place-search';
import type { JourneyStop } from '@/lib/journey/types';

export type JourneyEditorProps = { owner: string; initial: JourneyInput; images?: Record<string,string>; editingPublished?: boolean };
/** A stop being added or edited in the phone editor's sheet. */
export type StopDraft = { value: EditorStop; baseline: EditorStop; isNew: boolean };
export type UnsavedCopy = { form: JourneyInput; stopDraft: StopDraft | null; origin: DestinationOrigin };

/** What a journey says, as the database stores it: to tell this page's save from another tab's. */
function fingerprint(journey: Omit<JourneyInput,'id' | 'updated_at' | 'stops'>, stops: Omit<EditorStop,'sequence' | 'mapbox_place_id'>[]) {
  return JSON.stringify([journey.status,journey.title.trim(),journey.description || '',journey.destination_slug || '',journey.destination_name?.trim() ?? null,journey.destination_latitude ?? null,journey.destination_longitude ?? null,journey.traveler_type,journey.duration_days,journey.cover_image_path,
    stops.map(stop => [stop.id,stop.name.trim(),stop.description || '',stop.latitude,stop.longitude,stop.photo_path,stop.rating === null ? null : Number(stop.rating).toFixed(1),stop.day_number])]);
}

/** The server's journey after a save that got no usable answer. Undefined when it could not be read. */
async function readSaved(id: string, owner: string) {
  try {
    const client = createClient();
    const { data: row,error } = await client.from('journeys').select('status,updated_at,title,description,destination_slug,destination_name,destination_latitude,destination_longitude,traveler_type,duration_days,cover_image_path').eq('id',id).eq('user_id',owner).maybeSingle();
    if (error) return undefined;
    if (!row) return null;
    const { data: stops,error: stopError } = await client.from('journey_stops').select('id,name,description,latitude,longitude,photo_path,rating,day_number').eq('journey_id',id).order('sequence');
    if (stopError) return undefined;
    return { status: row.status as JourneyInput['status'],updated_at: row.updated_at,content: fingerprint(row as unknown as JourneyInput,stops as unknown as EditorStop[]) };
  } catch { return undefined; }
}

/** Form state and saving shared by the website builder and the phone editor, so switching views keeps unsaved edits. */
export function useJourneyEditor({ owner, initial, images = {}, editingPublished = false }: JourneyEditorProps, onSavedAfterLeaving?: (id: string) => void) {
  const [editing,setEditing] = useState(editingPublished);
  const [form,setForm] = useState(initial);
  const [previews,setPreviews] = useState(images);
  const [selected,setSelected] = useState<string | null>(null);
  const [activeStop, setActiveStop] = useState<string | null>(null);
  const [busy,setBusy] = useState(false);
  const inFlight = useRef(false);
  const [photoStage, setPhotoStage] = useState<'optimizing' | 'uploading' | null>(null);
  const [dirty,setDirty] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [conflict,setConflict] = useState(false);
  // True from a save with no usable answer until the server is heard from again.
  const [unconfirmed,setUnconfirmed] = useState(false);
  const lost = useRef<JourneyInput | null>(null);
  // A save can finish after the user has left: it must not change the next page's address.
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; },[]);
  function showAddress(query: string) { if (mounted.current) window.history.replaceState(null,'',`/create?${query}`); }
  // What the user picked or typed as the destination in this visit, which removing a stop must not undo.
  const [origin,setOrigin] = useState<DestinationOrigin>({});
  // The phone sheets keep their typed text here so that rotating a tablet does not drop it.
  const [stopDraft,setStopDraft] = useState<StopDraft | null>(null);
  const [review,setReview] = useState<{ title: string; place: string } | null>(null);
  const destination = form.destination_name ? { name: form.destination_name, latitude: form.destination_latitude!, longitude: form.destination_longitude! } : getDestination(form.destination_slug || '');
  // Typing descriptions/ratings must not recreate the existing Mapbox instance.
  const geometry = JSON.stringify(form.stops.map(stop => ({ id: stop.id,sequence: stop.sequence,name: stop.name,latitude: stop.latitude,longitude: stop.longitude,description: '',photo: null,rating: null,dayNumber: null })));
  const mapStops = useMemo(() => JSON.parse(geometry) as JourneyStop[],[geometry]);
  const draftChanged = !!stopDraft && JSON.stringify(stopDraft.value) !== JSON.stringify(stopDraft.baseline);
  const unsaved = dirty || draftChanged;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  },[unsaved]);
  // Published coordinates are public, so every change releases a destination taken from a removed or moved stop.
  function update(next: (current: JourneyInput) => JourneyInput) { setForm(current => releaseDestination(current,next(current),origin)); setDirty(true); setMessage(''); }
  function change(patch: Partial<JourneyInput>) { update(current => ({ ...current,...patch })); }
  function chooseDestination(place: { name: string; latitude: number; longitude: number }, slug?: string) {
    setOrigin({ point: { latitude: place.latitude,longitude: place.longitude } });
    change({ destination_slug: slug || destinationSlug(place.name),destination_name: place.name,destination_latitude: place.latitude,destination_longitude: place.longitude });
  }
  function typedPlace(name: string) { setOrigin(current => ({ ...current,name })); }
  function editStop(id: string,patch: Partial<EditorStop>) { change({ stops: form.stops.map(stop => stop.id === id ? { ...stop,...patch } : stop) }); }
  function reorder(stops: EditorStop[]) { change({ stops: stops.map((stop,index) => ({ ...stop,sequence: index + 1 })) }); }
  function move(index: number,offset: number) {
    const stops = [...form.stops];
    [stops[index],stops[index + offset]] = [stops[index + offset],stops[index]];
    reorder(stops);
  }
  /** Adds a located stop and returns its id, or null when it cannot be added. */
  function add(place: Place) {
    if (form.stops.some(stop => stop.latitude === place.latitude && stop.longitude === place.longitude)) return null;
    if (form.stops.length >= 50) { setError('A journey can have up to 50 stops.'); return null; }
    const stop: EditorStop = { id: createStopId(),sequence: form.stops.length + 1,name: place.name,description: '',latitude: place.latitude,longitude: place.longitude,mapbox_place_id: null,photo_path: null,rating: null,day_number: null };
    change({ stops: [...form.stops,stop] }); setSelected(stop.id); setActiveStop(stop.id); setError(''); return stop.id;
  }
  function restore(copy: UnsavedCopy, server: JourneyInput) {
    // The copy can be newer than a page the browser kept from before the last save.
    const newer = !!copy.form.updated_at && (!server.updated_at || Date.parse(copy.form.updated_at) > Date.parse(server.updated_at));
    const form = newer ? copy.form : { ...copy.form,status: server.status,updated_at: server.updated_at };
    setForm(form);
    // A first save may have arrived without this page hearing of it, so the next save checks.
    if (!form.updated_at) lost.current = form;
    setStopDraft(copy.stopDraft); setOrigin(copy.origin); setDirty(true);
  }
  function accept(saved: JourneyInput) {
    lost.current = null; setUnconfirmed(false);
    draftList.stale = true;
    setForm(saved); setDirty(false);
    showAddress(`${saved.status === 'draft' ? 'draft' : 'published'}=${saved.id}`);
    if (!mounted.current) onSavedAfterLeaving?.(saved.id);
    return saved;
  }
  /** After a lost answer: what the server saved when that is certain, 'unchanged' when it still has the version we sent from, or null when it cannot be read. */
  async function confirmSave(sent: JourneyInput): Promise<JourneyInput | 'unchanged' | null> {
    const row = await readSaved(sent.id,owner);
    if (row === undefined) return null;
    if (!row || (sent.updated_at && Date.parse(row.updated_at) === Date.parse(sent.updated_at))) return 'unchanged';
    const status = row.status;
    // Only this page knows a new journey's id. Otherwise the saved words, places and stops must be the ones we sent.
    if (!sent.updated_at || row.content === fingerprint(sent,sent.stops)) return { ...sent,status,updated_at: row.updated_at };
    lost.current = null; setUnconfirmed(true); setDirty(true); setConflict(true);
    throw new Error(status === 'published' ? 'This journey is published now. Reload to see it.' : 'We could not confirm your last save, and the saved journey has changed. Reload to check it.');
  }
  async function persist(raw: JourneyInput): Promise<JourneyInput> {
    // Mapbox place ids are never stored: legacy drafts load with one but save without it.
    let input: JourneyInput = { ...raw,destination_slug: raw.destination_slug || null,stops: raw.stops.map(stop => ({ ...stop,mapbox_place_id: null })) };
    const invalid = validateJourney(input);
    if (invalid) throw new Error(invalid);
    if (lost.current) {
      const answer = await confirmSave(lost.current);
      const earlier = answer === 'unchanged' ? null : answer;
      if (earlier?.status === 'published' && input.status === 'draft') {
        // Saving a draft now would take the published journey down again.
        lost.current = null; setUnconfirmed(false); setEditing(true);
        setForm({ ...input,status: 'published',updated_at: earlier.updated_at }); setDirty(true);
        throw new Error('Your journey is already published. Your newer changes are not public yet.');
      }
      if (earlier) input = { ...input,updated_at: earlier.updated_at };
    }
    let response: Response | undefined, result: { id?: string; updated_at?: string; error?: string } | undefined;
    try {
      response = await fetch('/api/journeys',{ method: 'POST',headers: { 'Content-Type': 'application/json' },body: JSON.stringify(input) });
      result = await response.json();
    } catch { result = undefined; }
    if (response?.status === 409) setConflict(true);
    const refused = result && !response!.ok ? new Error(result.error || 'Journey could not be saved.') : null;
    // A server failure can also hide a save that went through, so that one is checked below.
    if (refused && response!.status < 500) throw refused;
    if (!refused && result?.id && result.updated_at) return accept({ ...input,updated_at: result.updated_at });
    const confirmed = await confirmSave(input);
    if (confirmed === 'unchanged' && refused) throw refused;
    if (confirmed && confirmed !== 'unchanged') return accept(confirmed);
    lost.current = input; setUnconfirmed(true); setDirty(true);
    throw new Error(`We could not confirm that your ${input.status === 'published' ? 'changes were published' : 'journey was saved'}. Check your connection and try again.`);
  }
  /** Returns what was saved, or null when nothing was. */
  async function save(status: 'draft' | 'published', snapshot: JourneyInput = form) {
    if (inFlight.current) return null;
    inFlight.current = true;
    setBusy(true); setError(''); setMessage(''); setConflict(false);
    try {
      const saved = await persist(releaseDestination(form,{ ...snapshot,status },origin));
      if (saved.status === 'published') setEditing(false);
      setMessage(saved.status === 'published' ? 'Your journey is published.' : 'Draft saved. Only you can see it.');
      return saved;
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try again.'); return null; }
    finally { inFlight.current = false; setBusy(false); }
  }
  /** Saves the journey, uploads the photo, then saves it again. `path` is set once the photo is stored. */
  async function upload(file: File | undefined,stopId?: string,base: JourneyInput = form) {
    const outcome: { path: string | null; saved: boolean } = { path: null,saved: false };
    if (!file || inFlight.current || busy) return outcome;
    inFlight.current = true;
    setError(''); setMessage(''); setConflict(false);
    setBusy(true); setPhotoStage('optimizing');
    // Set once a published journey has been saved, so a later failure cannot be reported as a private draft.
    let madePublic = false;
    try {
      const optimized = await optimizeJourneyImage(file);
      setPhotoStage('uploading');
      const draft = releaseDestination(form,base,origin);
      const saved = await persist(draft);
      madePublic = saved.status === 'published';
      if (editing) showAddress(`edit=${draft.id}`);
      const data = new FormData(); data.set('file',optimized); if (stopId) data.set('stop',stopId);
      const response = await fetch(`/api/journeys/${draft.id}/images`,{ method: 'POST',body: data });
      const result = await response.json().catch(() => { throw new Error(response.status === 413 ? 'This photo is still too large to upload. Please try a smaller photo. Your draft is saved.' : 'Photo upload failed. Please try again. Your draft is saved.'); });
      if (!response.ok) throw new Error(result.error || 'Photo upload failed. Your draft is saved.');
      const updated = { ...draft,updated_at: saved.updated_at,...(stopId ? { stops: draft.stops.map(stop => stop.id === stopId ? { ...stop,photo_path: result.path } : stop) } : { cover_image_path: result.path }) };
      setForm(updated); setDirty(true);
      outcome.path = result.path;
      if (result.preview) setPreviews(current => ({ ...current,[result.path]: result.preview }));
      await persist(updated); if (editing) showAddress(`edit=${draft.id}`); setMessage('Photo uploaded and draft saved.');
      outcome.saved = true;
    } catch (cause) {
      if (madePublic && !lost.current) setError('Your changes are now public, but the photo was not added. Please try again.');
      else setError(cause instanceof TypeError ? 'Photo upload failed. Check your connection and try again. You can save without a photo.' : cause instanceof Error ? cause.message : 'Upload failed. You can save without a photo.');
    }
    finally { inFlight.current = false; setPhotoStage(null); setBusy(false); }
    return outcome;
  }
  const photo = (path: string | null) => path ? previews[path] || (path.startsWith('/images/') || path.startsWith('https:') ? path : null) : null;
  async function share() {
    const url = shareJourneyUrl(form.id,window.location.origin);
    try {
      if (navigator.share) { try { await navigator.share({ title: form.title,url }); return; } catch (cause) { if (cause instanceof Error && cause.name === 'AbortError') return; } }
      await navigator.clipboard.writeText(url); setMessage('Public journey link copied.');
    } catch { setError('Sharing is unavailable. Copy the public URL below.'); }
  }
  return { editing, form, selected, setSelected, activeStop, setActiveStop, busy, photoStage, dirty, unsaved, draftChanged, unconfirmed, origin, error, setError, message, setMessage, conflict, stopDraft, setStopDraft, review, setReview, destination, mapStops, update, change, chooseDestination, typedPlace, restore, editStop, reorder, move, add, save, upload, photo, share };
}

export type JourneyEditorState = ReturnType<typeof useJourneyEditor>;
