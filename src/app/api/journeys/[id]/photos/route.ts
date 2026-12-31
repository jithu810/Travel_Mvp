import { NextResponse } from 'next/server';
import { publicStopPhotos } from '@/lib/discovery/queries';
import { UUID } from '@/lib/travel/track';

/** Small stop photos of a published journey, by stop id. Reads as an anonymous visitor, so drafts give an empty answer. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: 'Invalid journey.' }, { status: 400 });
  try { return NextResponse.json({ photos: await publicStopPhotos(id) }, { headers: { 'Cache-Control': 'private, max-age=60' } }); }
  catch { return NextResponse.json({ error: 'Photos are unavailable.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
