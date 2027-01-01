import { AuthForm } from '@/components/auth/auth-form';
import { safeNext } from '@/lib/auth/redirect';
import Link from 'next/link';
import { PhoneBack } from '@/components/auth/phone-back';
import styles from '@/components/auth/auth-signup.module.css';
import phone from '@/components/auth/phone-auth.module.css';
export const metadata = { title: 'Login', robots: { index: false, follow: false, noarchive: true } };
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const params = await searchParams;
  const next = safeNext(params.next);
  const explanation = next.startsWith('/create') ? 'Sign in to create a journey. Your draft stays private until you publish it.' : next === '/saved' ? 'Sign in to find the journeys you’ve saved for later.' : next === '/notifications' ? 'Sign in to see your notifications.' : 'Log in or sign up to save the journeys you love.';
  return <section data-phone-screen className={`${styles.account} ${phone.scene} mx-auto max-w-md rounded-3xl border border-line bg-surface p-6`}><PhoneBack /><h1 className={`${phone.title} text-3xl font-semibold`}>Your Journey account</h1><div aria-hidden="true" className={`${phone.phoneOnly} ${phone.space}`} /><div className={`${phone.phoneOnly} ${phone.welcome}`}><p className={phone.eyebrow}>Your next chapter</p><h2 className={phone.heading}>Welcome back.</h2></div><p className={`${phone.body} mt-3 text-sm leading-6 text-muted`}>{explanation}</p>{params.error && <p role="alert" className={`${phone.alert} mt-4 text-sm text-danger`}>{params.error === 'google' ? 'Google login didn’t finish. Try again, or log in with your email.' : 'The confirmation link could not be verified. Try the newest email link or log in if already confirmed.'}</p>}<AuthForm next={next}/><Link href="/explore" className={`${phone.explore} mt-4 inline-flex min-h-11 items-center text-sm font-medium text-accent underline`}>Continue Exploring</Link></section>;
}
