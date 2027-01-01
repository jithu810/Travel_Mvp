'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { arriveAt, holdProgress, progressState, subscribeProgress } from '@/lib/navigation/progress';

/** Decorative: the loading screens announce themselves to screen readers. */
export function LoadingBar() {
  const pathname = usePathname(), search = useSearchParams().toString();
  const state = useSyncExternalStore(subscribeProgress, progressState, () => 'idle' as const);
  useEffect(() => { arriveAt(pathname, search); }, [pathname, search]);
  return <div aria-hidden="true" data-testid="loading-bar" data-state={state} className="loading-bar" />;
}

/** Put this in every loading.tsx: the bar keeps running until the real page replaces the loading screen. */
export function HoldLoadingBar() {
  useEffect(() => holdProgress(), []);
  return null;
}
