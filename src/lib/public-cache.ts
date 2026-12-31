import 'server-only';
import { revalidateTag, unstable_cache } from 'next/cache';
import { getSupabaseConfig } from './env';
import { timeSlot } from './fresh';

const tag = 'public-journeys';
// The browser suites change their fake backend between page loads and expect to see it at once.
const off = process.env.JOURNEY_CREATION_TEST === '1';

/**
 * Shares one answer between visitors for at most `limitSeconds`. Only for loaders that use the
 * anonymous client: never cache drafts, saves, sessions or anything else that depends on who is
 * asking, and never pass a user's id or lists as arguments (Next logs them when a load fails).
 * A loader that throws is not cached.
 * Entries survive a deployment: change the name when the shape of the answer changes. The
 * database address is part of the key, so answers of another project are never used.
 */
export function publicCache<A extends (string | number | null | string[])[], T>(name: string, load: (...args: A) => Promise<T>, limitSeconds: number) {
  const cached = unstable_cache(async (_slot: number, _source: string, ...args: A) => load(...args), [name], { tags: [tag], revalidate: limitSeconds });
  return (...args: A) => off ? load(...args) : cached(timeSlot(limitSeconds), getSupabaseConfig()?.url || '', ...args);
}

/** Call after a change to a journey or profile, so the next visitor sees it. */
export function refreshPublicJourneys() { revalidateTag(tag, { expire: 0 }); }
