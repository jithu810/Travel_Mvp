import Link from 'next/link';
import type { ReactNode } from 'react';
import { privacyEmail, supportEmail } from '@/lib/contact';

export function LegalPage({ title, children, updated = { dateTime: '2026-10-31', label: '31 October 2026' } }: { title: string; children: ReactNode; updated?: { dateTime: string; label: string } }) {
  return <article className="mx-auto max-w-3xl space-y-8 pb-6 text-sm leading-7 text-muted sm:text-base">
    <header className="space-y-3 border-b border-line pb-6">
      <p className="text-xs font-semibold tracking-widest uppercase text-accent">Journey Buddy</p>
      <h1 className="text-3xl font-semibold tracking-tight text-foreground sm:text-4xl">{title}</h1>
      <p className="text-sm text-muted">Last updated <time dateTime={updated.dateTime}>{updated.label}</time></p>
      <nav aria-label="Legal information" className="flex flex-wrap gap-x-5 gap-y-1">
        <Link href="/privacy" className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Privacy Policy</Link>
        <Link href="/terms" className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Terms of Service</Link>
        <Link href="/delete-account" className="inline-flex min-h-11 items-center font-medium text-accent underline underline-offset-4">Request account deletion</Link>
      </nav>
    </header>
    {children}
    <section aria-labelledby="legal-contact" className="space-y-2 rounded-2xl border border-line bg-inset p-5">
      <h2 id="legal-contact" className="text-xl font-semibold text-foreground">Contact us</h2>
      <p>For help using Journey Buddy, email <a href={`mailto:${supportEmail}`} className="break-all font-medium text-accent underline underline-offset-4">{supportEmail}</a>. For privacy questions or account deletion, access and correction requests, email <a href={`mailto:${privacyEmail}`} className="break-all font-medium text-accent underline underline-offset-4">{privacyEmail}</a>. Please do not send passwords or sign-in codes.</p>
    </section>
  </article>;
}
