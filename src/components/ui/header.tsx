"use client";

import { useEffect, useState, useSyncExternalStore } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AccountMenu } from '@/components/auth/account-menu';
import { AccountPicture } from '@/components/ui/account-picture';
import { useCompactNavigation } from '@/components/ui/use-compact-navigation';
import { clearUnread, getServerUnreadSnapshot, getUnreadSnapshot, refreshUnread, subscribeUnread } from '@/lib/connections/unread';

type NavIconName = 'globe' | 'search' | 'explore' | 'create' | 'notifications' | 'saved' | 'profile';
function NavIcon({ name }: { name: NavIconName }) {
  const paths = {
    globe: 'M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
    search: 'm21 21-5-5M17.5 10.5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
    explore: 'm16 8-3 5-5 3 3-5 5-3',
    create: 'M12 5v14M5 12h14',
    notifications: 'M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 21h4',
    saved: 'M6 3h12v18l-6-4-6 4V3Z',
    profile: 'M5 21v-2a7 7 0 0 1 14 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  };
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-5 w-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{(name === 'explore' || name === 'globe') && <circle cx="12" cy="12" r="9" />}<path d={paths[name]} /></svg>;
}

/** Unread count on the bell. The link's name carries the number for screen readers. */
function UnreadBadge({ count }: { count: number }) {
  if (!count) return null;
  return <span aria-hidden="true" className="pointer-events-none absolute -top-1 left-3 h-[18px] min-w-[18px] rounded-full bg-[#c62828] px-1 text-center text-[11px] leading-[18px] font-bold text-white">{count > 99 ? '99+' : count}</span>;
}

export function Header() {
  const pathname = usePathname();
  const compact = useCompactNavigation(pathname);
  // Undefined until the browser session has been read.
  const [userId, setUserId] = useState<string | null>();
  const authenticated = !!userId;
  const unread = useSyncExternalStore(subscribeUnread, getUnreadSnapshot, getServerUnreadSnapshot);
  const count = userId && unread?.userId === userId ? unread.count : 0;
  const notificationsName = count ? `Notifications, ${count} unread` : 'Notifications';
  useEffect(() => {
    if (userId === null) clearUnread();
    // The notifications page reads and publishes the count itself.
    if (!userId || pathname === '/notifications') return;
    refreshUnread(userId);
    const visible = () => { if (document.visibilityState === 'visible') refreshUnread(userId); };
    document.addEventListener('visibilitychange', visible);
    return () => document.removeEventListener('visibilitychange', visible);
  }, [userId, pathname]);
  // Tab names and icons follow the mobile app.
  const mobileLinks: { href: string; label: string; icon: NavIconName }[] = [
    { href: '/discover', label: 'Explore', icon: 'globe' },
    { href: '/explore', label: 'Search', icon: 'search' },
    { href: '/create', label: 'Create', icon: 'create' },
    { href: '/notifications', label: 'Notifications', icon: 'notifications' },
    { href: authenticated ? '/profile' : '/login', label: authenticated ? 'Account' : 'Login', icon: 'profile' },
  ];
  const current = (href: string) => pathname === href || pathname.startsWith(`${href}/`) || (href === '/explore' && (pathname.startsWith('/destination/') || pathname.startsWith('/journey/') || pathname.startsWith('/travel/')));
  return <>
    <header data-site-chrome className={`border-b border-line/60 bg-background ${pathname === '/discover' ? 'hidden wide:block' : ''}`}>
      <div className="mx-auto flex min-h-18 max-w-6xl items-center justify-between gap-3 px-5 sm:px-8">
        <Link href="/discover" aria-label="Journey home" className="flex min-h-11 items-center gap-2.5 text-sm leading-tight font-bold tracking-tight sm:text-xl">
          <Image src="/images/app/logo.png" alt="" width={40} height={40} />
          <span className="font-display">Journey <span className="block sm:inline">Buddy</span></span>
        </Link>
        <nav aria-label="Main navigation" className="ml-6 hidden flex-1 items-center gap-6 wide:flex">
          <Link href="/explore" aria-current={current('/explore') ? 'page' : undefined} className="flex min-h-11 items-center gap-2 text-sm font-semibold text-accent"><NavIcon name="explore" />Explore</Link>
        </nav>
        <div className="flex items-center gap-2 lg:gap-4">
          <Link href="/notifications" aria-label={notificationsName} aria-current={current('/notifications') ? 'page' : undefined} className={`hidden h-11 w-11 flex-none items-center justify-center wide:flex ${current('/notifications') ? 'text-accent' : 'text-muted'}`}><span className="relative block"><NavIcon name="notifications" /><UnreadBadge count={count} /></span></Link>
          <Link href="/saved" aria-current={current('/saved') ? 'page' : undefined} className="hidden min-h-11 items-center gap-2 text-sm text-muted wide:flex"><NavIcon name="saved" />Saved</Link>
          <Link href="/create" aria-current={current('/create') ? 'page' : undefined} className="hidden min-h-11 items-center gap-2 text-sm font-medium text-accent wide:flex"><NavIcon name="create" />Create Journey</Link>
          <AccountMenu onUserChange={setUserId} />
        </div>
      </div>
    </header>
    {/* The nav keeps its full height while the bar inside it shrinks, so pages that measure it do not jump. */}
    <nav aria-label="Mobile navigation" data-compact={compact} className="group pointer-events-none fixed inset-x-4 mx-auto max-w-[560px] bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-40 flex h-[66px] items-end justify-center wide:hidden">
      <div className="pointer-events-auto grid w-full grid-cols-[repeat(3,minmax(0,1fr))_minmax(0,1.4fr)_minmax(0,1fr)] rounded-[2rem] border border-line bg-surface p-1 shadow-lg shadow-black/40 transition-[width] duration-[180ms] group-data-[compact=true]:w-[262px] motion-reduce:transition-none">
        {mobileLinks.map(({ href, label, icon }) => {
          // Trip pages highlight no tab, as in the app.
          const active = !/^\/(journey|travel)\//.test(pathname) && (current(href) || (icon === 'profile' && current('/saved')));
          return <Link key={icon} href={href} aria-label={icon === 'create' ? 'Create Journey' : icon === 'notifications' ? notificationsName : undefined} aria-current={active ? 'page' : undefined} className={`flex min-h-14 flex-col items-center justify-center rounded-[1.75rem] text-[11px] font-medium transition-[min-height] duration-[180ms] group-data-[compact=true]:min-h-11 motion-reduce:transition-none ${active ? 'text-accent' : 'text-muted hover:text-accent'}`}>
            <span className={`flex h-7 w-10 items-center justify-center rounded-xl ${active ? 'bg-inset' : ''}`}><span className="relative block">{icon === 'profile' && userId ? <AccountPicture key={userId} userId={userId} icon={<NavIcon name={icon} />} /> : <NavIcon name={icon} />}{icon === 'notifications' && <UnreadBadge count={count} />}</span></span>
            <span className="h-[18px] overflow-hidden whitespace-nowrap leading-[18px] transition-[height,opacity] duration-[180ms] group-data-[compact=true]:h-0 group-data-[compact=true]:opacity-0 motion-reduce:transition-none">{label}</span>
          </Link>;
        })}
      </div>
    </nav>
  </>;
}
