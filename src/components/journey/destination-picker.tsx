'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { getMapboxToken } from '@/lib/env';
import { searchMapboxPlaces } from '@/lib/mapbox/geocoding';
import { destinationFromFeature, destinationSearchTypes, type SelectedDestination } from '@/lib/discovery/selected-destination';
import { searchDestinations } from '@/lib/discovery/destinations';
import { StopLocationPicker } from './stop-location-picker';

// Own-catalog matches are storable (name, slug, coordinates). Mapbox results only
// position the pin dialog: the saved name is the user's text and the saved point is their pin.
type Item = { kind: 'catalog' | 'mapbox'; place: SelectedDestination; slug?: string };

export function DestinationPicker({ name, onSelect, onPinOpen }: { name: string; onSelect: (place: SelectedDestination, slug?: string) => void; onPinOpen?: () => void }) {
  const id = useId(), generation = useRef(0), input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(''), [results, setResults] = useState<Item[]>([]);
  const [active, setActive] = useState(0), [loading, setLoading] = useState(false), [error, setError] = useState('');
  const [pin, setPin] = useState<{ name: string; latitude: number; longitude: number } | null>(null);
  const token = getMapboxToken();
  useEffect(() => {
    const current = ++generation.current;
    if (query.trim().length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      const catalog: Item[] = searchDestinations(query).map(item => ({ kind: 'catalog', slug: item.slug, place: { name: item.name, label: `${item.name}, ${item.region}`, mapboxId: item.slug, latitude: item.latitude, longitude: item.longitude, type: 'place' } }));
      let mapbox: Item[] = [], failed = false;
      if (token) {
        try { mapbox = (await searchMapboxPlaces(query, token, { types: destinationSearchTypes, language: 'en' }, controller.signal)).map(destinationFromFeature).filter((item): item is SelectedDestination => !!item).map(place => ({ kind: 'mapbox' as const, place })); }
        catch { failed = true; }
      }
      try {
        if (controller.signal.aborted || current !== generation.current) return;
        // Region-only matches ("Kerala" -> Varkala) go last, so Enter never saves a place the user did not name.
        const typed = query.trim().toLowerCase(), named = (item: Item) => item.place.name.toLowerCase().includes(typed) || (item.slug === 'thenkasi' && 'tenkasi'.includes(typed));
        const places = [...catalog.filter(named), ...mapbox, ...catalog.filter(item => !named(item))];
        setResults(places);
        setError(places.length ? '' : failed ? 'Destination search is unavailable. Try again.' : 'No destinations found. Try adding a country or region.');
      } finally { if (current === generation.current && !controller.signal.aborted) setLoading(false); }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, token]);
  function choose(item: Item) {
    ++generation.current;
    const typed = query.trim();
    input.current?.focus({ preventScroll: true }); // the clicked option disappears; the pin dialog returns focus here
    setQuery(''); setResults([]); setLoading(false); setError('');
    if (item.kind === 'catalog') onSelect(item.place, item.slug);
    else { onPinOpen?.(); setPin({ name: typed, latitude: item.place.latitude, longitude: item.place.longitude }); }
  }
  return <div className="text-sm"><label className="block font-medium" htmlFor={id}>Destination</label><input ref={input} id={id} role="combobox" aria-expanded={!!results.length} aria-controls={`${id}-options`} aria-autocomplete="list" aria-activedescendant={results[active] ? `${id}-${active}` : undefined} value={query} placeholder="🔎 Search destination..." autoComplete="off" maxLength={200} onChange={event => { ++generation.current; setQuery(event.target.value); setResults([]); setActive(0); setLoading(false); setError(''); }} onKeyDown={event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setActive(value => results.length ? (value + (event.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length : 0); }
    if (event.key === 'Enter') { event.preventDefault(); if (results[active]) choose(results[active]); }
    if (event.key === 'Escape') { ++generation.current; setResults([]); setLoading(false); }
  }} className="mt-2 min-h-12 w-full rounded-xl border border-line px-3"/>
    {name && <p className="mt-2 font-semibold text-accent">Selected destination: {name} <span className="font-normal">· Search to change</span></p>}
    {loading && <p role="status">Searching destinations…</p>}{error && <p role="alert" className="mt-2 text-danger">{error}</p>}
    {!!results.length && <ul id={`${id}-options`} role="listbox" aria-label="Destination suggestions" className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-line">{results.map((item, index) => <li key={`${item.kind}-${item.place.mapboxId}`} role="none"><button id={`${id}-${index}`} type="button" role="option" aria-selected={active === index} onClick={() => choose(item)} className={`min-h-12 w-full p-3 text-left ${active === index ? 'bg-inset' : ''}`}>{item.place.label}{item.kind === 'mapbox' && <span className="mt-1 block text-xs text-muted">Map search result · you will place the pin</span>}</button></li>)}</ul>}
    {token ? <p className="mt-2 text-xs text-muted">Search results © Mapbox. Choose one, then place the pin.</p> : <p className="mt-2 text-xs text-muted">Worldwide search needs Mapbox. Existing destinations are available while disconnected.</p>}
    {pin && <StopLocationPicker initial={{ ...pin, mapboxId: null }} title="Choose destination location" intro="Tap the map or drag the pin to the destination. Enter the name you want to share." nameLabel="Destination name" saveLabel="Save destination" onClose={() => setPin(null)} onSave={place => { onSelect({ name: place.name, label: place.name, mapboxId: 'pin', latitude: place.latitude, longitude: place.longitude, type: 'place' }); return true; }}/>}
  </div>;
}
