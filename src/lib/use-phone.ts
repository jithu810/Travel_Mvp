'use client';

import { useSyncExternalStore } from 'react';

const phone = '(max-width: 767px), (max-width: 1023px) and (orientation: portrait)';
function watch(change: () => void) { const query = window.matchMedia(phone); query.addEventListener('change', change); return () => query.removeEventListener('change', change); }

/** True on phones and upright tablets, where the app-like screens replace the website layout. False while rendering on the server. */
export const useIsPhone = () => useSyncExternalStore(watch, () => window.matchMedia(phone).matches, () => false);
