"use client";

import { useJourneyActions, type JourneyActionProps } from "./use-journey-actions";

export function JourneyActions(props: JourneyActionProps) {
  const { id, isPublic } = props;
  const { liked, saved, likes, busy, disabled, stateError, message, failed, act, share, dialog } = useJourneyActions(props);

  return <div className="space-y-5">
    {isPublic && <section aria-label="Journey controls" className="space-y-3">
      <h2 className="text-xs font-semibold tracking-[0.18em] text-accent uppercase">Ready to travel?</h2>
      <p className="max-w-xl text-sm leading-6 text-muted">Follow the creator’s stops with GPS and navigate between them.</p>
      <div className="flex flex-col items-start gap-1">
        <a href={`/travel/${encodeURIComponent(id)}`} className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-sm font-semibold text-white sm:w-auto">Start Journey →</a>
        <a href={`/travel/${encodeURIComponent(id)}`} className="inline-flex min-h-11 items-center px-1 text-sm font-medium text-accent underline underline-offset-4">Preview Travel Mode</a>
      </div>
      <p className="max-w-xl text-xs leading-5 text-muted">Start in Travel Mode to allow location. Manual completion works without GPS; progress stays in this browser tab.</p>
    </section>}
    <div role="group" aria-label="Social actions" className="flex flex-wrap gap-2 border-t border-line pt-4">
      <button disabled={disabled} onClick={() => act("like")} aria-pressed={liked} aria-label={liked ? "Unlike journey" : "Like journey"} className="min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-medium disabled:opacity-60">{liked ? "♥" : "♡"} {likes} <span className="sr-only">likes</span></button>
      <button disabled={disabled} onClick={() => act("save")} aria-pressed={saved} title="Keep this journey for later" className="min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-medium disabled:opacity-60">{saved ? "Saved ✓" : "Save"}</button>
      <button disabled={!isPublic} onClick={share} title={isPublic ? "Share public journey" : "Private journeys cannot be shared publicly"} className="min-h-11 rounded-full border border-line bg-surface px-4 text-sm font-medium disabled:opacity-40">Share ↗</button>
    </div>
    <section aria-label="Journey options" className="space-y-3 border-t border-line pt-4">
      <h2 className="text-xs font-semibold tracking-[0.18em] text-muted uppercase">Journey options</h2>
      <div className="grid gap-3 sm:grid-cols-2 sm:gap-6">
        {isPublic && <div>
          <a href="#journey-route" title="Explore the creator’s ordered stops as your route" className="inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-4">Use This Journey</a>
          <p className="text-xs leading-5 text-muted">View the creator’s ordered route.</p>
        </div>}
        <div>
          <button disabled={disabled} onClick={() => act("copy")} className="min-h-11 text-left text-sm font-medium text-accent underline underline-offset-4 disabled:opacity-60">{busy ? "Working…" : "Remix This Journey"}</button>
          <p className="text-xs leading-5 text-muted">Make your own editable version.</p>
        </div>
      </div>
    </section>
    {stateError && <p role="alert" className="text-sm text-danger">{stateError}</p>}
    {message && <p role={failed ? "alert" : "status"} className={`break-words text-sm ${failed ? "text-danger" : "text-accent"}`}>{message}</p>}
    {dialog}
  </div>;
}
