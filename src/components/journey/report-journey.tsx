'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { LoginDialog } from '@/components/auth/login-dialog';
import { reportDetailsLimit, reportReasons, type ReportReason } from '@/lib/safety/report';

/** "Report this journey" at the end of About, as in the app. Not shown for your own journey. */
export function ReportJourney({ id, creatorName, signedIn }: { id: string; creatorName: string; signedIn: boolean }) {
  const router = useRouter();
  const [step, setStep] = useState<'closed' | 'form' | 'sent'>('closed');
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [login, setLogin] = useState(false);
  const [loggedIn, setLoggedIn] = useState(signedIn);
  const heading = useRef<HTMLHeadingElement>(null), sent = useRef<HTMLParagraphElement>(null), opener = useRef<HTMLButtonElement>(null), opened = useRef(false);
  useEffect(() => { const target = step === 'form' ? heading.current : step === 'sent' ? sent.current : opened.current ? opener.current : null; opened.current = step !== 'closed'; target?.focus({ preventScroll: true }); target?.scrollIntoView({ block: 'nearest' }); }, [step]);
  // A login here refreshes the page only once this is closed: a refresh replaces the whole screen and would drop the report.
  const refresh = useRef(false);
  useEffect(() => () => { if (refresh.current) router.refresh(); }, [router]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !reason) return;
    setBusy(true); setError('');
    try {
      const response = await fetch(`/api/journeys/${id}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason, details: details.trim() || null }) });
      if (response.status === 401) { setLoggedIn(false); setLogin(true); return; }
      const body = await response.json().catch(() => null);
      if (!response.ok) { setError(body?.error || 'Couldn’t send the report. Please try again.'); return; }
      setStep('sent'); setReason(null); setDetails('');
    } catch { setError('Couldn’t send the report. Check your connection and try again.'); }
    finally { setBusy(false); }
  }

  return <section aria-label="Report" className="border-t border-line pt-4">
    {step === 'closed' && <button ref={opener} type="button" onClick={() => { if (loggedIn) setStep('form'); else setLogin(true); }} className="min-h-12 text-sm font-semibold text-danger">Report this journey</button>}
    {step === 'form' && <form onSubmit={send} className="space-y-4">
      <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">Report this journey</h3>
      <p className="break-words text-sm leading-6 text-muted">What’s wrong with this journey? We review reports; {creatorName} isn’t told who reported.</p>
      <fieldset disabled={busy} className="grid grid-cols-2 gap-2"><legend className="sr-only">Reason</legend>
        {reportReasons.map(item => <label key={item.value} className="flex min-h-12 cursor-pointer items-center justify-center rounded-2xl border border-line bg-inset px-3 text-center text-sm font-medium has-checked:border-accent has-checked:text-accent has-focus-visible:outline-2 has-focus-visible:outline-accent">
          <input type="radio" name="report-reason" value={item.value} checked={reason === item.value} onChange={() => setReason(item.value)} className="sr-only" />{item.label}</label>)}
      </fieldset>
      <textarea value={details} onChange={event => setDetails(event.target.value)} disabled={busy} maxLength={reportDetailsLimit} rows={3} placeholder="Add details (optional)" aria-label="Report details, optional" className="w-full rounded-2xl border border-line bg-inset p-4 text-base leading-6" />
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => { setStep('closed'); setError(''); }} className="min-h-12 flex-1 rounded-full border border-line px-4 text-sm font-semibold disabled:opacity-60">Cancel</button>
        <button type="submit" disabled={busy || !reason} className="min-h-12 flex-1 rounded-full bg-brand px-4 text-sm font-semibold text-white disabled:opacity-60">{busy ? 'Sending…' : 'Send report'}</button>
      </div>
    </form>}
    {step === 'sent' && <p ref={sent} tabIndex={-1} role="status" className="py-3 text-sm leading-6 outline-none">Thanks. Your report was sent.</p>}
    {login && <LoginDialog intent="report" keepPage onClose={() => setLogin(false)} onLogin={() => { setLogin(false); setLoggedIn(true); refresh.current = true; setStep('form'); }} />}
  </section>;
}
