"use client";
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getDestination } from '@/lib/discovery/destinations';
import { DestinationPicker } from './destination-picker';
import { StopLocationPicker } from './stop-location-picker';
import { currentStopLocation } from '@/lib/journey/current-location';
import { JourneyMap } from '@/components/map/journey-map';
import { PlaceSearch, type Place } from '@/components/map/place-search';
import { TravelImage } from '@/components/ui/travel-image';
import { validateJourney, type EditorStop, type JourneyInput } from '@/lib/journey/editor';
import { optimizeJourneyImage, journeyPhotoAccept } from '@/lib/journey/optimize-image';
import { createStopId } from '@/lib/journey/stop-id';
import { shareJourneyUrl } from '@/lib/seo/site';
import type { JourneyStop } from '@/lib/journey/types';

const inputClass = 'mt-2 min-h-12 w-full rounded-xl border border-line bg-surface px-3';
type Saved = { id: string; status: 'draft' | 'published'; updated_at: string };
export function JourneyBuilder({ initial, images = {}, editingPublished = false }: { initial: JourneyInput; images?: Record<string,string>; editingPublished?: boolean }) {
  const [editing,setEditing] = useState(editingPublished);
  const [form,setForm] = useState(initial);
  const [previews,setPreviews] = useState(images);
  const [selected,setSelected] = useState<string | null>(null);
  const [activeStop, setActiveStop] = useState<string | null>(null);
  const stopCards = useRef(new Map<string, HTMLLIElement>());
  const pendingFocus = useRef<string | null>(null);
  const [busy,setBusy] = useState(false);
  const uploadInFlight = useRef(false);
  const [photoStage, setPhotoStage] = useState<'optimizing' | 'uploading' | null>(null);
  const [dirty,setDirty] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationPicker, setLocationPicker] = useState<{ stopId?: string; place: Place; fromSearch?: boolean } | null>(null);
  const [searchStatus, setSearchStatus] = useState('');
  const locationRequest = useRef(0);
  useEffect(() => () => { locationRequest.current++; }, []);
  useEffect(() => {
    if (locationPicker || !activeStop || pendingFocus.current !== activeStop) return;
    // Wait until the pin dialog restores its trigger, then focus the new editor.
    const frame = requestAnimationFrame(() => {
      const card = stopCards.current.get(activeStop);
      if (!card) return;
      const details = card.querySelector('details');
      if (details) details.open = true;
      card.querySelector<HTMLInputElement>('input[data-stop-name]')?.focus({ preventScroll: true });
      card.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      pendingFocus.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [activeStop, locationPicker]);
  const destination = form.destination_name ? { name: form.destination_name, latitude: form.destination_latitude!, longitude: form.destination_longitude! } : getDestination(form.destination_slug);
  function pickLocation(stop?: EditorStop) {
    locationRequest.current++; setLocationBusy(false);
    setLocationPicker({ stopId: stop?.id, place: { name: stop?.name || '', latitude: stop?.latitude ?? destination?.latitude ?? 8.74, longitude: stop?.longitude ?? destination?.longitude ?? 76.72, mapboxId: null } });
  }
  function pickFromSearch(center: { latitude: number; longitude: number },name: string) {
    locationRequest.current++; setLocationBusy(false); setSearchStatus('');
    setLocationPicker({ fromSearch: true,place: { name,latitude: center.latitude,longitude: center.longitude,mapboxId: null } });
  }
  async function captureLocation() {
    if (locationBusy) return;
    const request = ++locationRequest.current;
    setLocationBusy(true); setError('');
    try { const point = await currentStopLocation(); if (request === locationRequest.current) setLocationPicker({ place: { ...point, name: '', mapboxId: null } }); }
    catch (cause) { if (request === locationRequest.current) setError(cause instanceof Error ? cause.message : 'Location unavailable. Pick on map.'); }
    finally { if (request === locationRequest.current) setLocationBusy(false); }
  }
  // Typing descriptions/ratings must not recreate the existing Mapbox instance.
  const geometry = JSON.stringify(form.stops.map(stop => ({ id: stop.id,sequence: stop.sequence,name: stop.name,latitude: stop.latitude,longitude: stop.longitude,description: '',photo: null,rating: null,dayNumber: null })));
  const mapStops = useMemo(() => JSON.parse(geometry) as JourneyStop[],[geometry]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload',warn);
    return () => window.removeEventListener('beforeunload',warn);
  },[dirty]);
  function change(patch: Partial<JourneyInput>) { setForm(current => ({ ...current,...patch })); setDirty(true); setMessage(''); }
  function editStop(id: string,patch: Partial<EditorStop>) { change({ stops: form.stops.map(stop => stop.id === id ? { ...stop,...patch } : stop) }); }
  function reorder(stops: EditorStop[]) { change({ stops: stops.map((stop,index) => ({ ...stop,sequence: index + 1 })) }); }
  function move(index: number,offset: number) {
    const stops = [...form.stops];
    [stops[index],stops[index + offset]] = [stops[index + offset],stops[index]];
    reorder(stops);
  }
  function add(place: Place) {
    if (form.stops.some(stop => stop.latitude === place.latitude && stop.longitude === place.longitude)) return false;
    if (form.stops.length >= 50) { setError('A journey can have up to 50 stops.'); return false; }
    const stop: EditorStop = { id: createStopId(),sequence: form.stops.length + 1,name: place.name,description: '',latitude: place.latitude,longitude: place.longitude,mapbox_place_id: null,photo_path: null,rating: null,day_number: null };
    pendingFocus.current = stop.id;
    change({ stops: [...form.stops,stop] }); setSelected(stop.id); setActiveStop(stop.id); setError(''); return true;
  }
  async function persist(raw: JourneyInput): Promise<Saved> {
    // Mapbox place ids are never stored: legacy drafts load with one but save without it.
    const input: JourneyInput = { ...raw,stops: raw.stops.map(stop => ({ ...stop,mapbox_place_id: null })) };
    const invalid = validateJourney(input);
    if (invalid) throw new Error(invalid);
    const response = await fetch('/api/journeys',{ method: 'POST',headers: { 'Content-Type': 'application/json' },body: JSON.stringify(input) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Journey could not be saved.');
    if (!result.id || !result.updated_at) throw new Error('The save response was incomplete. Reload to check your draft.');
    setForm({ ...input,updated_at: result.updated_at }); setDirty(false);
    window.history.replaceState(null,'',`/create?${input.status === 'draft' ? 'draft' : 'published'}=${result.id}`);
    return result;
  }
  async function save(status: 'draft' | 'published') {
    setBusy(true); setError(''); setMessage('');
    try { await persist({ ...form,status }); if (status === 'published') setEditing(false); setMessage(status === 'published' ? 'Your journey is published.' : 'Draft saved. Only you can see it.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Please try again.'); }
    finally { setBusy(false); }
  }
  async function upload(file: File | undefined,stopId?: string) {
    if (!file || uploadInFlight.current || busy) return;
    uploadInFlight.current = true;
    setError(''); setMessage('');
    setBusy(true); setPhotoStage('optimizing');
    try {
      const optimized = await optimizeJourneyImage(file);
      setPhotoStage('uploading');
      const draft = { ...form };
      const saved = await persist(draft);
      if (editing) window.history.replaceState(null,'',`/create?edit=${form.id}`);
      const data = new FormData(); data.set('file',optimized); if (stopId) data.set('stop',stopId);
      const response = await fetch(`/api/journeys/${form.id}/images`,{ method: 'POST',body: data });
      const result = await response.json().catch(() => { throw new Error(response.status === 413 ? 'This photo is still too large to upload. Please try a smaller photo. Your draft is saved.' : 'Photo upload failed. Please try again. Your draft is saved.'); });
      if (!response.ok) throw new Error(result.error || 'Photo upload failed. Your draft is saved.');
      const updated = { ...draft,updated_at: saved.updated_at,...(stopId ? { stops: draft.stops.map(stop => stop.id === stopId ? { ...stop,photo_path: result.path } : stop) } : { cover_image_path: result.path }) };
      setForm(updated); setDirty(true);
      if (result.preview) setPreviews(current => ({ ...current,[result.path]: result.preview }));
      await persist(updated); if (editing) window.history.replaceState(null,'',`/create?edit=${form.id}`); setMessage('Photo uploaded and draft saved.');
    } catch (cause) { setError(cause instanceof TypeError ? 'Photo upload failed. Check your connection and try again. You can save without a photo.' : cause instanceof Error ? cause.message : 'Upload failed. You can save without a photo.'); }
    finally { uploadInFlight.current = false; setPhotoStage(null); setBusy(false); }
  }
  const photo = (path: string | null) => path ? previews[path] || (path.startsWith('/images/') || path.startsWith('https:') ? path : null) : null;
  async function share() {
    const url = shareJourneyUrl(form.id,window.location.origin);
    try {
      if (navigator.share) { try { await navigator.share({ title: form.title,url }); return; } catch (cause) { if (cause instanceof Error && cause.name === 'AbortError') return; } }
      await navigator.clipboard.writeText(url); setMessage('Public journey link copied.');
    } catch { setError('Sharing is unavailable. Copy the public URL below.'); }
  }
  if (form.status === 'published' && !editing) return <section className="space-y-4 rounded-3xl border border-line bg-surface p-6"><p className="text-sm font-semibold text-accent">Journey published</p><h2 className="text-3xl font-semibold">{form.title}</h2><p className="text-muted">Your route is now public and appears in {destination?.name} discovery.</p><label className="block text-sm">Public journey URL<input readOnly value={typeof window === 'undefined' ? `/journey/${form.id}` : shareJourneyUrl(form.id,window.location.origin)} className={inputClass}/></label><div className="flex flex-wrap gap-3"><Link href={`/journey/${form.id}`} className="inline-flex min-h-12 items-center rounded-full bg-brand px-6 text-sm font-semibold text-white">View Journey</Link><button type="button" onClick={share} className="min-h-12 rounded-full border border-line px-6 text-sm">Share Journey</button><Link href="/create" className="inline-flex min-h-12 items-center px-3 text-sm underline">Create another journey</Link></div>{message && <p role="status" className="text-sm text-accent">{message}</p>}{error && <p role="alert" className="text-sm text-danger">{error}</p>}</section>;
  return <form aria-busy={busy} className="space-y-6" onSubmit={event => event.preventDefault()}>
    {photoStage && <p role="status" data-testid="photo-progress" className="text-sm font-semibold text-accent">{photoStage === 'optimizing' ? 'Optimizing photo…' : 'Uploading photo…'}</p>}
    <fieldset disabled={busy} className="space-y-6 disabled:opacity-70">
      <section className="rounded-3xl border border-line bg-surface p-5 sm:p-6"><h2 className="text-xl font-semibold">Journey information</h2><div className="mt-5 grid gap-5 sm:grid-cols-2">
        <label className="block text-sm font-medium sm:col-span-2">Journey title<input value={form.title} required maxLength={200} onChange={event => change({ title: event.target.value })} placeholder="3 Days in Varkala" className={inputClass}/></label>
        <DestinationPicker name={destination?.name || ''} onPinOpen={() => { locationRequest.current++; setLocationBusy(false); }} onSelect={(place, slug) => change({ destination_slug: slug || place.name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'destination', destination_name: place.name, destination_latitude: place.latitude, destination_longitude: place.longitude })}/>
        <fieldset><legend className="text-sm font-medium">Who are you travelling with?</legend><div className="mt-2 grid grid-cols-2 gap-2">{[['solo','🧍 Solo'],['couple','❤️ Couple'],['friends','👥 Friends'],['family','👨‍👩‍👧‍👦 Family']].map(([value,label]) => <button key={value} type="button" aria-pressed={form.traveler_type === value} onClick={() => change({ traveler_type: value })} className={`min-h-12 rounded-xl border px-3 text-sm font-semibold ${form.traveler_type === value ? 'border-accent bg-brand text-white' : 'border-line bg-surface text-accent'}`}>{label}</button>)}</div></fieldset>
        <label className="block text-sm font-medium">Duration in days<input type="number" min={1} max={365} value={form.duration_days} onChange={event => change({ duration_days: Number(event.target.value) })} className={inputClass}/></label>
        <label className="block text-sm font-medium sm:col-span-2">Description<textarea rows={4} maxLength={5000} value={form.description} onChange={event => change({ description: event.target.value })} className={`${inputClass} py-3`}/></label>
        <div className="space-y-3 sm:col-span-2"><label className="block text-sm font-medium">Cover image (optional)<input type="file" accept={journeyPhotoAccept} className="mt-2 block w-full min-w-0 text-sm file:mr-3 file:min-h-11 file:rounded-full file:border-0 file:bg-inset file:px-4" onChange={event => { void upload(event.target.files?.[0]); event.target.value = ''; }}/></label><p className="text-xs text-muted">Photos up to 15 MB are prepared automatically. HEIC/HEIF needs browser support. Uploading saves your journey first.</p>{photo(form.cover_image_path) && <div className="relative aspect-video max-w-md overflow-hidden rounded-xl"><TravelImage src={photo(form.cover_image_path)!} alt="Journey cover preview" sizes="400px"/></div>}{form.cover_image_path && <button type="button" onClick={() => change({ cover_image_path: null })} className="min-h-11 text-sm underline">Remove cover image</button>}</div>
      </div></section>
      <section className="space-y-5 rounded-3xl border border-line bg-surface p-5 sm:p-6"><div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-semibold">Your stops</h2><span className="rounded-full bg-inset px-3 py-2 text-xs font-medium">{form.stops.length} / 50 places</span><p className="w-full text-sm text-muted">Add places in the order you visited. Use ↑ ↓ to adjust your route.</p></div>
        <PlaceSearch onPick={pickFromSearch} onQuery={() => setSearchStatus('')} status={searchStatus} latitude={destination?.latitude || 8.74} longitude={destination?.longitude || 76.72} disabled={busy || form.stops.length >= 50}/>
        <div className="flex flex-wrap gap-2"><button type="button" disabled={busy || locationBusy || form.stops.length >= 50} onClick={() => void captureLocation()} className="min-h-12 flex-1 rounded-xl border border-line px-3 text-sm font-semibold text-accent">{locationBusy ? 'Getting location…' : '📍 Use my current location'}</button><button type="button" disabled={busy || form.stops.length >= 50} onClick={() => pickLocation()} className="min-h-12 flex-1 rounded-xl border border-line px-3 text-sm font-semibold text-accent">🗺️ Pick on map</button></div>
        <p className="text-xs text-muted">Current location is requested once, only when you choose it. Search or pick on map if GPS is unavailable.</p>
        {!form.stops.length && <p className="rounded-xl bg-inset p-5 text-sm text-muted">No stops yet. Search above and select your first place.</p>}
        <ol className="space-y-4">{form.stops.map((stop,index) => <li key={stop.id} ref={card => { if (card) stopCards.current.set(stop.id, card); else stopCards.current.delete(stop.id); }} data-testid="editor-stop" data-stop-id={stop.id} data-active={activeStop === stop.id} data-sequence={stop.sequence} className={`capture-stop space-y-4 rounded-2xl border p-4 ${activeStop === stop.id ? 'border-accent bg-inset/30 ring-2 ring-accent/40' : 'border-line'}`}><div className="flex flex-wrap items-center justify-between gap-3"><h3 className="font-semibold">{index + 1}. {stop.name}</h3><div className="flex gap-2"><button type="button" disabled={index === 0 || busy} aria-label={`Move ${stop.name} up`} onClick={() => move(index,-1)} className="h-11 w-11 rounded-full bg-inset disabled:opacity-30">↑</button><button type="button" disabled={index === form.stops.length - 1 || busy} aria-label={`Move ${stop.name} down`} onClick={() => move(index,1)} className="h-11 w-11 rounded-full bg-inset disabled:opacity-30">↓</button><button type="button" aria-label={`Remove ${stop.name}`} onClick={() => { setSearchStatus(''); reorder(form.stops.filter(item => item.id !== stop.id)); if (selected === stop.id) setSelected(null); if (activeStop === stop.id) setActiveStop(null); }} className="min-h-11 px-2 text-sm text-danger">Remove</button></div></div>
          {activeStop === stop.id && <p role="status" className="text-xs font-semibold text-accent">Active stop · Add your photo and note here.</p>}
          <label className="block text-sm">Stop name<input data-stop-name value={stop.name} maxLength={200} onChange={event => editStop(stop.id,{ name: event.target.value })} className={inputClass}/></label>
          <div className="flex flex-wrap gap-2"><button type="button" onClick={() => pickLocation(stop)} className="min-h-11 rounded-full border border-line px-4 text-sm font-semibold text-accent">Edit location / Pick on map</button><button type="button" onClick={() => { setSelected(stop.id); document.getElementById('creation-map')?.scrollIntoView({ block: 'center' }); }} className="min-h-11 px-3 text-sm font-semibold text-accent">See on map</button></div>
          {stop.latitude != null && <p className="break-words text-xs text-muted">Location · {stop.latitude}, {stop.longitude}</p>}
          {stop.latitude == null && <p className="text-xs text-muted">Choose a location before publishing.</p>}
          <details><summary className="min-h-11 cursor-pointer text-sm font-medium text-muted">Details &amp; photo</summary><div className="space-y-4 pt-3">
          <label className="block text-sm">Stop description<textarea maxLength={1000} rows={2} value={stop.description} onChange={event => editStop(stop.id,{ description: event.target.value })} className={`${inputClass} py-3`}/></label>
          <div className="grid grid-cols-2 gap-3"><label className="text-sm">Day<select value={stop.day_number ?? ''} onChange={event => editStop(stop.id,{ day_number: event.target.value ? Number(event.target.value) : null })} className={inputClass}><option value="">Not specified</option>{Array.from({ length: Math.min(365,Math.max(1,form.duration_days || 1)) },(_,day) => <option key={day} value={day + 1}>Day {day + 1}</option>)}</select></label><label className="text-sm">Rating (optional)<input type="number" min={0} max={5} step={0.1} value={stop.rating ?? ''} onChange={event => editStop(stop.id,{ rating: event.target.value ? Number(event.target.value) : null })} className={inputClass}/></label></div>
          <label className="block text-sm">Stop photo (optional)<input type="file" accept={journeyPhotoAccept} className="mt-2 block w-full min-w-0 text-sm file:mr-2 file:min-h-11 file:rounded-full file:border-0 file:bg-inset file:px-3" onChange={event => { void upload(event.target.files?.[0],stop.id); event.target.value = ''; }}/></label>{photo(stop.photo_path) && <div className="relative aspect-video max-w-sm overflow-hidden rounded-xl"><TravelImage src={photo(stop.photo_path)!} alt={`${stop.name} photo preview`} sizes="350px"/></div>}{stop.photo_path && <button type="button" onClick={() => editStop(stop.id,{ photo_path: null })} className="min-h-11 text-sm underline">Remove stop photo</button>}
          </div></details>
          {activeStop === stop.id && <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={busy} onClick={() => void save(editing ? 'published' : 'draft')} className="min-h-12 rounded-full bg-brand px-5 text-sm font-semibold text-white">{busy ? 'Saving…' : 'Save stop'}</button><p className="text-xs text-muted">Saves this stop and your journey changes.</p>{message && <p role="status" className="w-full text-sm text-accent">{message}</p>}</div>}
        </li>)}</ol>
      </section>
      <section id="creation-map" className="space-y-3"><h2 className="text-xl font-semibold">Map preview</h2><JourneyMap stops={mapStops} selectedId={selected} onSelect={setSelected}/></section>
    </fieldset>
    {locationPicker && <StopLocationPicker initial={locationPicker.place} onClose={() => setLocationPicker(null)} onSave={place => {
      if (!locationPicker.stopId) { const added = add(place); if (added && locationPicker.fromSearch) setSearchStatus(`Added ${place.name}. Add your photo and note in the active stop.`); return added; }
      if (form.stops.some(stop => stop.id !== locationPicker.stopId && stop.latitude === place.latitude && stop.longitude === place.longitude)) return false;
      editStop(locationPicker.stopId, { name: place.name, latitude: place.latitude, longitude: place.longitude, mapbox_place_id: null }); setSelected(locationPicker.stopId); return true;
    }}/>}
    <div className="sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] z-10 space-y-3 rounded-2xl border border-line bg-surface p-4 shadow-lg wide:bottom-3"><p className="text-xs text-muted">{photoStage ? (photoStage === 'optimizing' ? 'Optimizing photo… Keep this page open.' : 'Uploading photo… Keep this page open.') : busy ? 'Saving… Keep this page open.' : dirty ? 'Unsaved changes. Save before leaving.' : form.updated_at ? (editing ? 'Your published journey is saved.' : 'Your draft is saved privately.') : 'Drafts are private. Publish when your route is ready.'}</p><div className="flex flex-wrap gap-3"><button type="button" disabled={busy} onClick={() => save(editing ? 'published' : 'draft')} className="min-h-12 flex-1 rounded-full border border-line px-5 text-sm font-semibold disabled:opacity-50">{editing ? 'Save Changes' : 'Save Draft'}</button>{!editing && <button type="button" disabled={busy} onClick={() => save('published')} className="min-h-12 flex-1 rounded-full bg-brand px-5 text-sm font-semibold text-white disabled:opacity-50">Publish Journey</button>}</div>{error && <p role="alert" className="text-sm text-danger">{error}</p>}{message && !activeStop && <p role="status" className="text-sm text-accent">{message}</p>}</div>
  </form>;
}
