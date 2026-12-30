import type { Metadata } from 'next';
import Link from 'next/link';
import { PhoneBrand } from '@/components/auth/phone-brand';
import phone from '@/components/auth/phone-auth.module.css';
import { supportEmail } from '@/lib/contact';
import { privateRobots } from '@/lib/seo/metadata';

// Email confirmations from the app and the website end here. The page only informs: it never reads or uses the one-time code.
export const metadata: Metadata = {
  title: { absolute: 'Email confirmation | Journey Buddy' },
  description: 'What to do after confirming your email address.',
  robots: privateRobots,
  referrer: 'no-referrer',
};

export default async function EmailConfirmedPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  // Mail scanners often open the link first, so a used link usually still means the address is confirmed.
  const used = Boolean(params.error || params.error_code);
  return <article data-phone-screen className={`${phone.scene} mx-auto max-w-xl space-y-5 py-8 text-base leading-7 text-muted`}>
    <PhoneBrand />
    <p className={`${phone.eyebrow} text-xs font-semibold tracking-widest uppercase text-accent`}>Journey Buddy</p>
    <h1 className={`${phone.heading} text-3xl font-semibold tracking-tight text-foreground`}>{used ? 'This link has already been used or has expired' : 'Your email is confirmed'}</h1>
    {used
      ? <p className={phone.body}>Your email may already be confirmed, because some mail apps open links to check them. Open the Journey Buddy app and sign in with the email and password you chose.</p>
      : <p className={phone.body}>Open the Journey Buddy app and sign in with the email and password you chose. You can close this page.</p>}
    <p className={phone.body}>Using the website? <Link href="/login" className="font-medium text-accent underline underline-offset-4">Log in here</Link>.</p>
    <p className={`${phone.body} text-sm`}>Can&apos;t sign in? Email <a href={`mailto:${supportEmail}`} className="break-all font-medium text-accent underline underline-offset-4">{supportEmail}</a>. Please do not send your password.</p>
  </article>;
}
