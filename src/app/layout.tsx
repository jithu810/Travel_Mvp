import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import Link from 'next/link';
import { SiteFrame } from "@/components/ui/site-frame";
import { LoadingBar } from "@/components/ui/loading-bar";
import "./globals.css";
import { body, display } from "@/fonts";
import { getSiteUrl } from '@/lib/seo/site';
import { siteDescription } from '@/lib/seo/metadata';
import { supportEmail } from '@/lib/contact';

export const metadata: Metadata = {
  title: { default: "Discover & Share Travel Journeys | Journey", template: "%s | Journey" },
  description: siteDescription,
  ...(getSiteUrl() ? { metadataBase: new URL(getSiteUrl()!) } : {}),
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable}`}>
      <body className="min-h-screen antialiased">
        <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:bg-surface focus:p-4">
          Skip to content
        </a>
        <Suspense><LoadingBar /></Suspense>
        <SiteFrame footer={<footer className="mx-auto max-w-6xl px-5 pt-8 pb-28 text-sm text-muted sm:px-8 wide:pb-8">
          <p>Journey Buddy · Places are only part of the story.</p>
          <nav aria-label="Support and legal" className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
            <Link href="/" className="inline-flex min-h-11 items-center underline underline-offset-4">Get the app</Link>
            <Link href="/privacy" className="inline-flex min-h-11 items-center underline underline-offset-4">Privacy Policy</Link>
            <Link href="/terms" className="inline-flex min-h-11 items-center underline underline-offset-4">Terms of Service</Link>
            <Link href="/delete-account" className="inline-flex min-h-11 items-center underline underline-offset-4">Request account deletion</Link>
            <a href={`mailto:${supportEmail}`} className="inline-flex min-h-11 items-center underline underline-offset-4">Contact support</a>
          </nav>
          <details className="mt-3 text-xs leading-6"><summary className="cursor-pointer">Photo credits</summary><p>Representative cover photography from Unsplash. Munnar photo: <a href="https://unsplash.com/photos/zoxqwWXy-EE" className="underline">Unsplash</a>. Kochi: <a href="https://commons.wikimedia.org/wiki/File:Chinese_Fishing_Nets_Cochin.jpg" className="underline">Chinese Fishing Nets Cochin — Brian Snelson</a>, <a href="https://creativecommons.org/licenses/by/2.0/" className="underline">CC BY 2.0</a>; cropped for display. Demo imagery is not user-uploaded photography.</p></details>
        </footer>}>{children}</SiteFrame>
      </body>
    </html>
  );
}
