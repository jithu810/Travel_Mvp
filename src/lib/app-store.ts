import { helloEmail } from './contact';

export const testerEmailUrl = `mailto:${helloEmail}?subject=Journey%20Buddy%20tester`;

/** Set NEXT_PUBLIC_PLAY_STORE_URL on launch day; until then the landing page recruits testers. */
export function playStoreUrl(value = process.env.NEXT_PUBLIC_PLAY_STORE_URL): string | null {
  try {
    const url = new URL(value?.trim() || '');
    return url.protocol === 'https:' && url.hostname === 'play.google.com' && url.pathname === '/store/apps/details' && url.searchParams.get('id') ? url.href : null;
  } catch { return null; }
}
