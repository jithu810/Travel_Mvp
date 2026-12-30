import { helloEmail } from './contact';

export const testerEmailUrl = `mailto:${helloEmail}?subject=Journey%20Buddy%20tester`;

/** Set NEXT_PUBLIC_PLAY_STORE_URL on launch day; until then the landing page recruits testers. */
export function playStoreUrl(value = process.env.NEXT_PUBLIC_PLAY_STORE_URL): string | null {
  try {
    const url = new URL(value?.trim() || '');
    return url.protocol === 'https:' && url.hostname === 'play.google.com' && url.pathname === '/store/apps/details' && url.searchParams.get('id') ? url.href : null;
  } catch { return null; }
}

const packageId = 'site.journeycreator.app';
export const playTestUrls = {
  optIn: `https://play.google.com/apps/testing/${packageId}`,
  install: `https://play.google.com/store/apps/details?id=${packageId}`,
};

/** Set NEXT_PUBLIC_TESTER_GROUP_URL to the tester Google Group; until then the tester page asks for an email. */
export function testerGroupUrl(value = process.env.NEXT_PUBLIC_TESTER_GROUP_URL): string | null {
  try {
    const url = new URL(value?.trim() || '');
    return url.protocol === 'https:' && url.hostname === 'groups.google.com' && /^\/g\/[^/]+\/?$/.test(url.pathname) ? url.href : null;
  } catch { return null; }
}

/** Set NEXT_PUBLIC_PLAY_TEST_OPEN to "true" once the closed test is live in Play Console. */
export function playTestOpen(value = process.env.NEXT_PUBLIC_PLAY_TEST_OPEN): boolean {
  return value?.trim() === 'true';
}
