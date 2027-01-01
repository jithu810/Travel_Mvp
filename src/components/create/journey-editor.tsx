'use client';

import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { JourneyBuilder } from '@/components/journey/journey-builder';
import { useJourneyEditor, type JourneyEditorProps } from '@/components/journey/use-journey-editor';
import { useIsPhone } from '@/lib/use-phone';
import { PhoneEditor } from './phone-editor';
import { Confirm } from './sheet';
import { leaveMessage, removeUnsavedCopy, useLinkGuard, useUnsavedCopy } from './unsaved-changes';

type Props = JourneyEditorProps & { phoneEditor: boolean; copied: boolean; start?: ReactNode; children: ReactNode };

const never = () => () => {};

export function JourneyEditor(props: Props) {
  // A new journey keeps its form across server refreshes, and starts over when /create is opened again.
  const search = useSearchParams().toString();
  const [visit, setVisit] = useState({ search, number: 0 });
  if (visit.search !== search) setVisit({ search, number: search ? visit.number : visit.number + 1 });
  return <Views key={visit.number} {...props} />;
}

/** One journey form, two views. Only one is mounted, so there is only ever one journey map. */
function Views({ phoneEditor, copied, start, children, ...journey }: Props) {
  const router = useRouter();
  const editor = useJourneyEditor(journey, id => removeUnsavedCopy(journey.owner, id));
  const phone = useIsPhone();
  const copy = useUnsavedCopy(editor, journey.owner, journey.initial);
  const link = useLinkGuard(editor.unsaved);
  const hydrated = useSyncExternalStore(never, () => true, () => false);
  // Typed text in an open stop sheet keeps the phone editor on screen when a tablet is turned sideways,
  // until the sheet is closed. A sheet with nothing typed is closed by the turn instead.
  const [held, setHeld] = useState(false);
  if (held && (phone || !editor.stopDraft)) setHeld(false);
  else if (!held && !phone && editor.stopDraft) {
    if (editor.draftChanged || editor.busy) setHeld(true);
    else editor.setStopDraft(null);
  }
  // A new journey switches to the phone editor once it has been saved.
  const app = held || (phone && (phoneEditor || !!editor.form.updated_at));
  const visible = app || !phone || phoneEditor;

  return <>
    {app ? <PhoneEditor editor={editor} copied={copied} held={held} onDiscard={copy.discard} /> : <>
      {start}
      {/* Hidden by CSS on phones, so the website form does not flash there before the phone editor takes over. */}
      <div className="hidden wide:block">{children}<JourneyBuilder editor={editor} /></div>
    </>}
    {hydrated && visible && copy.offer && <Confirm title="Restore unsaved changes?" message={`This tab kept changes that were not saved.${copy.outdated ? ' The saved journey has changed since then, and saving the restored copy replaces it.' : ''}`} cancel="Discard them" confirm="Restore" onCancel={copy.decline} onConfirm={copy.restore} />}
    {link.target && <Confirm title="Discard unsaved changes?" message={leaveMessage(editor)} confirm="Discard" onCancel={link.clear} onConfirm={() => { const target = link.target!; link.clear(); copy.discard(); editor.setStopDraft(null); router.push(target); }} />}
  </>;
}
