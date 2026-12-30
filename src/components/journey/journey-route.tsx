"use client";

import { useMemo, useState, type ReactNode } from "react";
import { JourneyMap } from "@/components/map/journey-map";
import { StopPhoto } from './stop-photo';
import { orderedStops } from "@/lib/journey/map-data";
import { useIsPhone } from "@/lib/use-phone";
import type { JourneyStop } from "@/lib/journey/types";

export function JourneyRoute({ stops, children, controls }: { stops: JourneyStop[]; children?: ReactNode; controls?: ReactNode }) {
  // Phones show PhoneJourney instead: never load a second, hidden map there.
  const isPhone = useIsPhone();
  const [selected, setSelected] = useState<string | null>(null);
  const sorted = useMemo(() => orderedStops(stops), [stops]);
  function selectFromMap(id: string) {
    setSelected(id);
    const element = document.getElementById(`story-stop-${id}`);
    element?.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    element?.focus({ preventScroll: true });
  }
  return <div className="space-y-10 sm:space-y-14">
    <section id="journey-route" aria-label="Journey map overview" className="scroll-mt-6">{!isPhone && <JourneyMap stops={stops} selectedId={selected} onSelect={selectFromMap} story />}

    </section>
    {children}
    <section aria-labelledby="route-stops" className="mx-auto max-w-3xl">
      <p className="text-xs font-semibold tracking-[0.18em] text-accent uppercase">Journey story</p><h2 id="route-stops" className="mt-3 mb-8 text-2xl font-semibold tracking-tight sm:text-3xl">The places along the way</h2>
      {!sorted.length && <p className="py-6 text-sm text-muted">The creator has not added stops yet.</p>}
      <ol>{sorted.map((stop, index) => <li key={stop.id} id={`story-stop-${stop.id}`} tabIndex={-1} data-testid="journey-stop" data-sequence={stop.sequence} className={`relative scroll-mb-24 pb-10 pl-14 outline-route sm:pb-14 sm:pl-20 ${selected === stop.id ? 'rounded-2xl bg-inset/50' : ''}`}>
        {index < sorted.length - 1 && <div aria-hidden="true" className="absolute top-12 bottom-0 left-5 w-px bg-line sm:left-6" />}
        <button type="button" aria-label={`Select stop ${index + 1}: ${stop.name}`} aria-pressed={selected === stop.id} onClick={() => setSelected(stop.id)} className={`absolute top-0 left-0 flex h-11 w-11 items-center justify-center rounded-full text-sm font-bold sm:h-12 sm:w-12 ${selected === stop.id ? 'bg-amber-600 text-white' : 'bg-brand text-white'}`}>{index + 1}</button>
        {stop.dayNumber != null && (index === 0 || sorted[index - 1].dayNumber !== stop.dayNumber) && <p data-testid="story-day" className="mb-4 border-b border-line pb-3 text-sm font-semibold tracking-wider text-accent uppercase">Day {stop.dayNumber}</p>}
        <div className="min-w-0 break-words pt-1 pr-3"><p className="text-xs font-semibold tracking-wider text-accent uppercase">{stop.dayNumber != null ? `Day ${stop.dayNumber} · Stop ${index + 1}` : `Stop ${index + 1}`}</p>
          <h3 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl"><button type="button" onClick={() => setSelected(stop.id)} className="min-h-11 text-left">{stop.name}</button></h3>
          {stop.photo && <StopPhoto key={stop.photo} src={stop.photo} name={stop.name} />}
          {stop.description && <p className="mt-3 whitespace-pre-line text-base leading-7 text-muted">{stop.description}</p>}
          {stop.rating != null && Number.isFinite(stop.rating) && <p className="mt-4 text-xs text-muted">Stop rating: {stop.rating.toFixed(1)} / 5</p>}
        </div>
      </li>)}</ol>
    </section>
    <section aria-label="Journey actions" className="border-t border-line pt-6">{!isPhone && controls}</section>
  </div>;
}
