import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getJourneyDetail } from '@/lib/journey/detail';
import { stopsFromLink } from '@/lib/journey/pick-stops';
import { privateMetadata } from '@/lib/seo/metadata';
import { TravelMode } from '@/components/travel/travel-mode';

export const metadata = privateMetadata('Travel Mode preview');

export default async function TravelPage({ params, searchParams }: { params: Promise<{ journeyId: string }>; searchParams: Promise<{ stops?: string | string[] }> }) {
  const { journeyId } = await params;
  const journey = await getJourneyDetail(journeyId);
  if (!journey || journey.status !== 'published') notFound();
  const chosen = stopsFromLink(journey.stops, (await searchParams).stops);
  if (chosen && !chosen.picked.length) return <article className="mx-auto max-w-lg space-y-4">
    <h1 className="text-2xl font-semibold tracking-tight">Your stops aren’t in this journey</h1>
    <p className="leading-7 text-muted">The creator may have changed it. Open the journey and pick your stops again.</p>
    <Link href={`/journey/${encodeURIComponent(journey.id)}`} className="inline-flex min-h-12 items-center rounded-full bg-brand px-6 text-sm font-semibold text-white">Back to Journey</Link>
  </article>;
  return <TravelMode key={`${journey.id}:${chosen?.picked.map(stop => stop.id) ?? ''}`} journey={journey} picked={chosen?.picked} missing={chosen?.missing} />;
}
