import type { Metadata } from 'next';
import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { PhoneBrand } from '@/components/auth/phone-brand';
import phone from '@/components/auth/phone-auth.module.css';
import { supportEmail } from '@/lib/contact';
import { privateRobots } from '@/lib/seo/metadata';

// Password reset emails link here. Opening the page changes nothing: only saving a new password uses the one-time token, which the form reads from the link's fragment.
export const metadata: Metadata = {
  title: { absolute: 'Choose a new password | Journey Buddy' },
  description: 'Choose a new password for your account.',
  robots: privateRobots,
  referrer: 'no-referrer',
};

export default function ResetPasswordPage() {
  return <article data-phone-screen className={`${phone.scene} mx-auto max-w-xl space-y-5 py-8 text-base leading-7 text-muted`}>
    <PhoneBrand />
    <p className={`${phone.eyebrow} text-xs font-semibold tracking-widest uppercase text-accent`}>Journey Buddy</p>
    <ResetPasswordForm />
    <p className={`${phone.body} text-sm`}>Need help? Email <a href={`mailto:${supportEmail}`} className="break-all font-medium text-accent underline underline-offset-4">{supportEmail}</a>. Please do not send your password.</p>
  </article>;
}
