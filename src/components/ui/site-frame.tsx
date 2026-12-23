'use client';

import type { ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Header } from '@/components/ui/header';

/** The app landing page brings its own header, footer and full-width layout. */
export function SiteFrame({ children, footer }: { children: ReactNode; footer: ReactNode }) {
  if (usePathname() === '/') return children;
  return <>
    <Header />
    <main id="main" className="mx-auto w-full max-w-6xl px-5 pt-6 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-8 sm:pt-10 md:pb-10">{children}</main>
    {footer}
  </>;
}
