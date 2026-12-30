'use client';

import { useEffect, useState } from 'react';
import { initialNavigationScroll, nextNavigationScroll } from '@/lib/navigation-scroll';

const compactEvent = 'phone-navigation-compact';
/** Forms, trips and login keep the full bar, as in the app. */
const keepsFullBar = /^\/(create|travel|journey|login|profile\/edit)(\/|$)/;

/** Home's opened sheet starts with the small bar, before anything is scrolled. */
export function setNavigationCompact(compact: boolean) {
  window.dispatchEvent(new CustomEvent(compactEvent, { detail: compact }));
}

/** True while the phone bar should be small: after scrolling down the page, or a list marked data-navigation-scroll. */
export function useCompactNavigation(pathname: string) {
  const [navigation, setNavigation] = useState({ pathname, compact: false });
  useEffect(() => {
    if (keepsFullBar.test(pathname)) return;
    let state = initialNavigationScroll(), source: EventTarget | null = null;
    const show = (compact: boolean) => setNavigation(previous => previous.pathname === pathname && previous.compact === compact ? previous : { pathname, compact });
    const scroll = (event: Event) => {
      const page = event.target === document;
      const element = page ? document.documentElement : event.target;
      if (!(element instanceof HTMLElement) || (!page && !element.hasAttribute('data-navigation-scroll'))) return;
      if (source !== event.target) { source = event.target; state = { ...initialNavigationScroll(), compact: state.compact }; }
      state = nextNavigationScroll(state, element.scrollTop, Math.max(0, element.scrollHeight - element.clientHeight));
      show(state.compact);
    };
    const set = (event: Event) => { state = { ...initialNavigationScroll(), compact: (event as CustomEvent<boolean>).detail }; show(state.compact); };
    // Scroll events do not bubble, so lists inside the page are caught on the way down.
    document.addEventListener('scroll', scroll, { capture: true, passive: true });
    window.addEventListener(compactEvent, set);
    return () => { document.removeEventListener('scroll', scroll, { capture: true }); window.removeEventListener(compactEvent, set); };
  }, [pathname]);
  return navigation.pathname === pathname && navigation.compact;
}
