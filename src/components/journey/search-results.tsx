'use client';

import type { ReactNode } from 'react';
import { rememberResults } from '@/lib/journey/search-feed';

/** Opening a result remembers the order on screen, so the journey page can swipe to the next one. */
export function SearchResults({ ids, className, children }: { ids: string[]; className: string; children: ReactNode }) {
  return <div className={className} onClickCapture={() => rememberResults(ids)}>{children}</div>;
}
