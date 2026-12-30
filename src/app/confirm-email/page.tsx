import type { Metadata } from 'next';
import { ConfirmEmailButton } from '@/components/auth/confirm-email-button';
import { PhoneBrand } from '@/components/auth/phone-brand';
import phone from '@/components/auth/phone-auth.module.css';
import { supportEmail } from '@/lib/contact';
import { privateRobots } from '@/lib/seo/metadata';

// Sign-up emails link here. Opening the page changes nothing: mail scanners open links, so only the button uses the one-time token.
export const metadata: Metadata = {
  title: { absolute: 'Confirm your email | Journey Buddy' },
  description: 'Confirm your email address to finish signing up.',
  robots: privateRobots,
  referrer: 'no-referrer',
};

export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { token_hash: value } = await searchParams;
  const tokenHash = typeof value === 'string' && /^[\w-]{1,200}$/.test(value) ? value : null;
  return <article data-phone-screen className={`${phone.scene} mx-auto max-w-xl space-y-5 py-8 text-base leading-7 text-muted`}>
    <PhoneBrand />
    <p className={`${phone.eyebrow} text-xs font-semibold tracking-widest uppercase text-accent`}>Journey Buddy</p>
    <h1 className={`${phone.heading} text-3xl font-semibold tracking-tight text-foreground`}>{tokenHash ? 'One last step' : 'This link is incomplete'}</h1>
    {tokenHash
      ? <><p className={phone.body}>Tap the button to confirm your email address and finish signing up.</p><ConfirmEmailButton tokenHash={tokenHash} /></>
      : <p className={phone.body}>Open the newest confirmation email and tap its button again.</p>}
    <p className={`${phone.body} text-sm`}>Need help? Email <a href={`mailto:${supportEmail}`} className="break-all font-medium text-accent underline underline-offset-4">{supportEmail}</a>. Please do not send your password.</p>
  </article>;
}
