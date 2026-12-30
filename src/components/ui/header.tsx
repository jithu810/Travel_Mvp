"use client";

import { useState } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { AccountMenu } from '@/components/auth/account-menu';

type NavIconName = 'home' | 'explore' | 'create' | 'saved' | 'profile';
function NavIcon({ name }: { name: NavIconName }) {
  const paths = {
    home: 'm3 10 9-7 9 7v10H7V10m3 10v-7h4v7',
    explore: 'm16 8-3 5-5 3 3-5 5-3',
    create: 'M12 5v14M5 12h14',
    saved: 'M6 3h12v18l-6-4-6 4V3Z',
    profile: 'M5 21v-2a7 7 0 0 1 14 0v2M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z',
  };
  return <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className="h-5 w-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{name === 'explore' && <circle cx="12" cy="12" r="9" />}<path d={paths[name]} /></svg>;
}

export function Header() {
  const pathname = usePathname();
  const [authenticated, setAuthenticated] = useState(false);
  const mobileLinks: { href: string; label: string; icon: NavIconName }[] = [
    { href: '/discover', label: 'Home', icon: 'home' },
    { href: '/explore', label: 'Explore', icon: 'explore' },
    { href: '/create', label: 'Create', icon: 'create' },
    { href: '/saved', label: 'Saved', icon: 'saved' },
    { href: authenticated ? '/profile' : '/login', label: authenticated ? 'Profile' : 'Login', icon: 'profile' },
  ];
  const current = (href: string) => pathname === href || pathname.startsWith(`${href}/`) || (href === '/explore' && (pathname.startsWith('/destination/') || pathname.startsWith('/journey/') || pathname.startsWith('/travel/')));
  return <>
    <header data-site-chrome className={`border-b border-line/60 bg-background ${pathname === '/discover' ? 'hidden md:block' : ''}`}>
      <div className="mx-auto flex min-h-18 max-w-6xl items-center justify-between gap-3 px-5 sm:px-8">
        <Link href="/discover" aria-label="Journey home" className="flex min-h-11 items-center gap-2.5 text-sm leading-tight font-bold tracking-tight sm:text-xl">
          <Image src="/images/app/logo.png" alt="" width={40} height={40} />
          <span className="font-display">Journey <span className="block sm:inline">Buddy</span></span>
        </Link>
        <nav aria-label="Main navigation" className="ml-6 hidden flex-1 items-center gap-6 md:flex">
          <Link href="/explore" aria-current={current('/explore') ? 'page' : undefined} className="flex min-h-11 items-center gap-2 text-sm font-semibold text-accent"><NavIcon name="explore" />Explore</Link>
        </nav>
        <div className="flex items-center gap-4">
          <Link href="/saved" aria-current={current('/saved') ? 'page' : undefined} className="hidden min-h-11 items-center gap-2 text-sm text-muted md:flex"><NavIcon name="saved" />Saved</Link>
          <Link href="/create" aria-current={current('/create') ? 'page' : undefined} className="hidden min-h-11 items-center gap-2 text-sm font-medium text-accent md:flex"><NavIcon name="create" />Create Journey</Link>
          <AccountMenu onUserChange={setAuthenticated} />
        </div>
      </div>
    </header>
    <nav aria-label="Mobile navigation" className="fixed inset-x-4 bottom-[calc(0.5rem+env(safe-area-inset-bottom))] z-40 grid grid-cols-5 rounded-[2rem] border border-line bg-surface p-1 shadow-lg shadow-black/40 md:hidden">
      {mobileLinks.map(({ href, label, icon }) => <Link key={icon} href={href} aria-label={icon === "create" ? "Create Journey" : undefined} aria-current={current(href) ? 'page' : undefined} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-[1.75rem] text-[11px] font-medium ${current(href) ? 'text-accent' : 'text-muted hover:text-accent'}`}><span className={`flex h-7 w-10 items-center justify-center rounded-xl ${current(href) ? 'bg-inset' : ''}`}><NavIcon name={icon} /></span>{label}</Link>)}
    </nav>
  </>;
}
