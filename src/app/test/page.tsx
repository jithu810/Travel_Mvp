import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Image from 'next/image';
import { playTestOpen, playTestUrls, testerEmailUrl, testerGroupUrl } from '@/lib/app-store';
import { helloEmail } from '@/lib/contact';
import { privateRobots } from '@/lib/seo/metadata';

// Shared by link with invited testers. The page stores nothing: Google handles the group and the opt-in.
export const metadata: Metadata = {
  title: { absolute: 'Test the app | Journey Buddy' },
  description: 'How to join the Journey Buddy test on Android.',
  robots: privateRobots,
};

const button = 'inline-flex min-h-12 items-center justify-center rounded-2xl bg-brand px-6 text-center font-semibold text-white hover:brightness-110';

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return <li className="flex gap-4 rounded-3xl border border-line bg-surface p-5">
    <span aria-hidden="true" className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground font-bold text-background">{number}</span>
    <div className="min-w-0 flex-1 space-y-3"><h2 className="text-xl font-semibold text-foreground">{title}</h2>{children}</div>
  </li>;
}

export default function TesterPage() {
  const group = testerGroupUrl();
  const open = playTestOpen();
  const soon = <p className="font-medium text-route">Opening soon. We&apos;ll email you when it&apos;s ready.</p>;
  return <article className="mx-auto max-w-xl space-y-6 text-base leading-7 text-muted">
    <header className="space-y-3 text-center">
      <Image src="/images/app/buddy-email.png" alt="Buddy, a round turquoise character with a big backpack, waving" width={160} height={144} priority className="mx-auto h-36 w-auto [image-rendering:pixelated]" />
      <h1 className="text-3xl font-semibold tracking-tight text-foreground">Help Buddy get ready for the road</h1>
      <p>Test Journey Buddy on your Android phone or tablet before it launches. It&apos;s free. Use the same Google account you use in the Play Store for every step.</p>
    </header>
    <ol className="space-y-4">
      <Step number={1} title="Join the tester group">
        <p>This lets Google Play know you&apos;re invited.</p>
        {group
          ? <a href={group} className={button}>Join the group</a>
          : <><a href={testerEmailUrl} className={button}>Email us to join</a><p className="text-sm">Send us the Gmail address you use in the Play Store.</p></>}
      </Step>
      <Step number={2} title="Become a tester">
        <p>On Google&apos;s page, tap &ldquo;Become a tester&rdquo;. You&apos;re only in the test after this step.</p>
        {open ? <a href={playTestUrls.optIn} className={button}>Open the tester page</a> : soon}
      </Step>
      <Step number={3} title="Install the app">
        <p>Follow a journey, then create one of your own.</p>
        {open ? <a href={playTestUrls.install} className={button}>Install from Google Play</a> : soon}
      </Step>
    </ol>
    <section className="space-y-2">
      <h2 className="text-xl font-semibold text-foreground">Please stay for 14 days</h2>
      <p>Google needs testers to stay in the test for 14 days in a row before we can launch. Keep the app installed and open it now and then.</p>
      <p>Found something confusing or broken? Email <a href={`mailto:${helloEmail}`} className="whitespace-nowrap font-medium text-accent underline underline-offset-4">{helloEmail}</a>.</p>
    </section>
  </article>;
}
