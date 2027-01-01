import Link from 'next/link';
import { BellMark } from '@/components/notifications/bell-mark';
import { NotificationsInbox } from '@/components/notifications/notifications-inbox';
import phone from '@/components/notifications/phone-notifications.module.css';
import { optionalUserId } from '@/lib/auth/session';
export const metadata = { title: 'Notifications', robots: { index: false, follow: false, noarchive: true } };
export default async function NotificationsPage() {
  const userId = await optionalUserId();
  return <div data-phone-screen className={`mx-auto max-w-2xl ${phone.screen}`}>
    <div className={phone.top}>
      <span aria-hidden="true" className="wide:hidden"><span className={phone.logo}>JC</span></span>
      <h1 className={`text-3xl font-semibold tracking-tight ${phone.title}`}>Notifications</h1>
    </div>
    {userId ? <NotificationsInbox key={userId} userId={userId} /> : <section className={`mt-6 space-y-3 rounded-3xl border border-line bg-surface p-6 ${phone.inset}`}>
      <BellMark />
      <h2 className="text-lg font-semibold">Sign in to see your notifications</h2>
      <p className="text-sm leading-6 text-muted">Buddy requests from other travelers and news appear here.</p>
      <Link href="/login?next=/notifications" className="inline-flex min-h-11 items-center rounded-full bg-brand px-5 font-semibold text-white">Sign in or register</Link>
    </section>}
  </div>;
}
