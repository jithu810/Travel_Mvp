import type { Metadata } from 'next';
import Link from 'next/link';
import { ForgotPasswordForm } from '@/components/auth/forgot-password-form';
import { PhoneBrand } from '@/components/auth/phone-brand';
import phone from '@/components/auth/phone-auth.module.css';
import { privateRobots } from '@/lib/seo/metadata';

export const metadata: Metadata = {
  title: { absolute: 'Forgot password | Journey Buddy' },
  description: 'Ask for a link to choose a new password.',
  robots: privateRobots,
};

export default function ForgotPasswordPage() {
  return <article data-phone-screen className={`${phone.scene} mx-auto max-w-xl space-y-5 py-8 text-base leading-7 text-muted`}>
    <PhoneBrand />
    <p className={`${phone.eyebrow} text-xs font-semibold tracking-widest uppercase text-accent`}>Journey Buddy</p>
    <h1 className={`${phone.heading} text-3xl font-semibold tracking-tight text-foreground`}>Forgot your password?</h1>
    <p className={phone.body}>Enter the email you signed up with. We&apos;ll send you a link to choose a new password.</p>
    <ForgotPasswordForm />
    <Link href="/login" className={`${phone.explore} inline-flex min-h-11 items-center text-sm font-medium text-accent underline underline-offset-4`}>Back to login</Link>
  </article>;
}
