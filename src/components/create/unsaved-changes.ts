'use client';

import { useEffect, useRef, useState } from 'react';
import type { JourneyEditorState, UnsavedCopy } from '@/components/journey/use-journey-editor';
import { getSupabaseConfig } from '@/lib/env';
import type { JourneyInput } from '@/lib/journey/editor';
import { createClient } from '@/lib/supabase/client';

const prefix = 'journey-unsaved:';

export function clearUnsavedCopies() {
  try { Object.keys(sessionStorage).filter(name => name.startsWith(prefix)).forEach(name => sessionStorage.removeItem(name)); }
  catch { /* Storage unavailable. */ }
}

/** For a save that finished after its page was left. */
export function removeUnsavedCopy(owner: string, id: string) {
  try { [id, 'new'].forEach(name => sessionStorage.removeItem(`${prefix}${owner}:${name}`)); } catch { /* Storage unavailable. */ }
}

const content = (journey: JourneyInput) => JSON.stringify({ ...journey, updated_at: null, status: null, destination_slug: journey.destination_slug || null, destination_name: journey.destination_name ?? null, destination_latitude: journey.destination_latitude ?? null, destination_longitude: journey.destination_longitude ?? null });

/** The browser's Back button cannot be stopped in the App Router, so unsaved work is also kept in this tab and offered again. */
export function useUnsavedCopy(editor: JourneyEditorState, owner: string, initial: JourneyInput) {
  const name = (journey: JourneyInput) => `${prefix}${owner}:${journey.updated_at ? journey.id : 'new'}`;
  const current = name(editor.form);
  const [offer, setOffer] = useState<UnsavedCopy | null>(() => {
    if (typeof window === 'undefined' || (initial.status === 'published' && !editor.editing)) return null;
    try {
      const copy = JSON.parse(sessionStorage.getItem(name(initial)) || 'null') as UnsavedCopy | null;
      const draft = copy?.stopDraft;
      return copy && (content(copy.form) !== content(initial) || (draft && JSON.stringify(draft.value) !== JSON.stringify(draft.baseline))) ? copy : null;
    } catch { return null; }
  });
  const written = useRef(current), dropped = useRef(false);
  const { form, stopDraft, origin, unsaved } = editor;

  useEffect(() => {
    if (offer || dropped.current) return;
    try {
      if (written.current !== current) { sessionStorage.removeItem(written.current); written.current = current; }
      if (unsaved) sessionStorage.setItem(current, JSON.stringify({ form, stopDraft, origin } satisfies UnsavedCopy));
      else sessionStorage.removeItem(current);
    } catch { /* Storage unavailable. */ }
  }, [offer, current, unsaved, form, stopDraft, origin]);

  useEffect(() => {
    // Another account's copies, left by a sign-out this tab did not see.
    try { Object.keys(sessionStorage).filter(key => key.startsWith(prefix) && !key.startsWith(`${prefix}${owner}:`)).forEach(key => sessionStorage.removeItem(key)); } catch { /* Storage unavailable. */ }
  }, [owner]);

  useEffect(() => {
    if (!getSupabaseConfig()) return;
    const { data: { subscription } } = createClient().auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') { dropped.current = true; clearUnsavedCopies(); } });
    return () => subscription.unsubscribe();
  }, []);

  function discard() {
    dropped.current = true;
    try { sessionStorage.removeItem(written.current); sessionStorage.removeItem(current); } catch { /* Storage unavailable. */ }
  }
  return {
    offer,
    /** The saved journey moved on after the copy was made. */
    outdated: !!offer?.form.updated_at && !!initial.updated_at && Date.parse(initial.updated_at) > Date.parse(offer.form.updated_at),
    restore() { if (offer) editor.restore(offer, initial); setOffer(null); },
    decline() { try { sessionStorage.removeItem(name(initial)); } catch { /* Storage unavailable. */ } setOffer(null); },
    discard,
  };
}

/** Asks before an in-app link (bottom menu, site header, page links) leaves unsaved work. */
export function useLinkGuard(active: boolean) {
  const [target, setTarget] = useState<string | null>(null);
  useEffect(() => {
    if (!active) return;
    // Capture on window runs before Next's Link handler, which then sees the click as prevented.
    function ask(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[href]');
      if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href);
      if (url.origin !== window.location.origin || (url.pathname === window.location.pathname && url.search === window.location.search)) return;
      event.preventDefault();
      setTarget(url.pathname + url.search + url.hash);
    }
    window.addEventListener('click', ask, true);
    return () => window.removeEventListener('click', ask, true);
  }, [active]);
  return { target, clear: () => setTarget(null) };
}

export function leaveMessage({ busy, editing, form, unconfirmed }: JourneyEditorState) {
  if (busy) return 'A save is still running and may finish after you leave. Changes it does not include will be lost.';
  if (unconfirmed) return 'Your last save is not confirmed, so check the journey before relying on it. Unsaved changes will be lost.';
  if (!form.updated_at) return 'This journey has not been saved yet and will be lost.';
  return editing ? 'Your published journey stays unchanged. Edits on this page will be lost.' : 'Your last saved journey stays private. Unsaved changes will be lost.';
}
