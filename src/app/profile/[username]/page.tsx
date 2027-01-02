import Link from 'next/link';
import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { getSupabaseConfig } from '@/lib/env';
import { accountJourneys, publicProfile, profileStats } from '@/lib/profile/queries';
import { CreatorAvatar } from '@/components/journey/creator-avatar';
import { JourneyGrid } from '@/components/journey/journey-grid';
import { loginName } from '@/lib/profile/login-name';
import { PhoneProfile } from '@/components/profile/phone-profile';
import { publicProfileSeo } from '@/lib/seo/public-data';
import { publicMetadata, privateMetadata, plainDescription } from '@/lib/seo/metadata';
import { siteUrl } from '@/lib/seo/site';
import { JsonLd } from '@/components/seo/json-ld';
import { EmptyState } from '@/components/ui/empty-state';

export async function generateMetadata({ params,searchParams }: { params: Promise<{ username: string }>; searchParams: Promise<{ tab?: string }> }) {
  if ((await searchParams).tab === 'drafts') return privateMetadata('Private profile drafts');
  const profile = await publicProfileSeo((await params).username).catch(() => null);
  return profile ? publicMetadata(`Travel Journeys by @${profile.username}`, plainDescription(profile.bio || '', `Explore published travel journeys shared by ${profile.display_name || `@${profile.username}`} on Journey.`), `/profile/${encodeURIComponent(profile.username)}`) : privateMetadata('Profile not found');
}
export default async function PublicProfilePage({ params,searchParams }: { params: Promise<{ username: string }>; searchParams: Promise<{ tab?: string; updated?: string; deleted?: string }> }) {
  if (!getSupabaseConfig()) notFound();
  const client = await createClient();
  const { username } = await params;
  const profile = await publicProfile(client,username);
  if (!profile) notFound();
  const { data: { user },error } = await client.auth.getUser();
  if (error && error.name !== 'AuthSessionMissingError') throw new Error('Unable to verify your session.');
  const owner = user?.id === profile.id;
  // Without a saved name, only the owner sees the login's name here. Everyone else and the page data get the username.
  const name = profile.display_name || (owner && loginName(user?.user_metadata)) || profile.username;
  const query = await searchParams;
  const drafts = owner && query.tab === 'drafts';
  const [journeys, stats] = await Promise.all([accountJourneys(client,drafts ? 'drafts' : 'published',profile.id), profileStats(client,profile.id)]);
  // Shared by the phone and website layouts.
  const notice = owner && (query.updated || query.deleted) && <p role="status" className="text-sm text-accent">{query.deleted ? 'Journey deleted. Remixed copies are unaffected.' : 'Profile saved.'}</p>;
  const empty = <EmptyState title={drafts ? 'No drafts yet.' : 'No public journeys yet.'}><p>{owner ? 'Your journeys will appear here. Create your first journey and share your route with other travelers.' : 'This traveler hasn’t shared a journey yet. Explore other destinations and routes in the meantime.'}</p><Link href={owner ? '/create' : '/explore'} className="mt-4 inline-flex min-h-11 items-center rounded-full bg-brand px-5 font-semibold text-white">{owner ? 'Create Journey' : 'Explore Journeys'}</Link></EmptyState>;
  return <>
    {!drafts && query.tab !== 'drafts' && siteUrl('/') && <JsonLd data={{ '@context': 'https://schema.org', '@type': 'ProfilePage',
      url: siteUrl(`/profile/${encodeURIComponent(profile.username)}`), name: `Travel Journeys by @${profile.username}`,
      mainEntity: { '@type': 'Person', name: profile.display_name || profile.username, alternateName: `@${profile.username}`, ...(profile.bio ? { description: profile.bio } : {}) },
    }} />}
    {/* Phones get the mobile app's profile screen; wider screens keep the website layout. */}
    <PhoneProfile profile={profile} name={name} stats={stats} journeys={journeys} owner={owner} drafts={drafts} notice={notice} empty={empty} />
    <div className="hidden space-y-8 wide:block">
    {notice}
    <section aria-label="Traveler profile" className="flex flex-col items-start gap-4 border-b border-line pb-6 sm:flex-row sm:gap-6">
      <CreatorAvatar name={name} src={profile.avatar_path} size="profile"/>
      <div className="min-w-0 space-y-3 break-words">
      <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{name}</h1>
      <p className="text-sm text-muted">@{profile.username}</p>
      {profile.bio && <p className="max-w-2xl whitespace-pre-wrap break-words text-muted">{profile.bio}</p>}
      <p className="text-sm font-semibold text-accent">{profile.published_count} public {profile.published_count === 1 ? 'journey' : 'journeys'}</p>
      {owner && <Link href="/profile/edit" className="inline-flex min-h-11 items-center text-sm font-semibold underline">Edit Profile</Link>}
      </div>
    </section>
    <h2 className="break-words text-xl font-semibold">{drafts ? "Your drafts" : `${name}’s Journeys`}</h2>
    {owner && <nav aria-label="Profile journeys" className="flex gap-3">
      <Link aria-current={!drafts ? 'page' : undefined} href={`/profile/${profile.username}`} className={`min-h-11 rounded-full px-5 py-3 text-sm ${!drafts ? 'bg-brand text-white' : 'bg-inset'}`}>Published</Link>
      {owner && <Link aria-current={drafts ? 'page' : undefined} href={`/profile/${profile.username}?tab=drafts`} className={`min-h-11 rounded-full px-5 py-3 text-sm ${drafts ? 'bg-brand text-white' : 'bg-inset'}`}>Drafts</Link>}
    </nav>}
    {journeys.length ? <JourneyGrid journeys={journeys}/> : empty}
    </div>
  </>;
}
