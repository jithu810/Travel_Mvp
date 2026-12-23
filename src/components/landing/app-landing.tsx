import Image from 'next/image';
import Link from 'next/link';
import localFont from 'next/font/local';
import { playStoreUrl, testerEmailUrl } from '@/lib/app-store';
import { PhonePreview } from './phone-preview';
import { TripWalk } from './trip-walk';
import styles from './landing.module.css';

const display = localFont({ src: './fonts/bricolage-grotesque-latin-wght-normal.woff2', weight: '200 800', variable: '--landing-display', display: 'swap' });
const body = localFont({ src: './fonts/figtree-latin-wght-normal.woff2', weight: '300 900', variable: '--landing-body', display: 'swap' });

export function AppLanding() {
  const play = playStoreUrl();
  return <div className={`${styles.page} ${display.variable} ${body.variable}`}>
    <div className={styles.hero}>
      <Image src="/images/app/sunset-road.jpg" alt="" fill priority sizes="100vw" className={styles.heroPhoto} />
      <div className={styles.heroShade} />
      <header className={styles.header}>
        <Link href="/" className={styles.brand}><Image src="/images/app/logo.png" alt="" width={44} height={44} />Journey Buddy</Link>
        <nav aria-label="Main"><a href="#trip">See a trip</a><a href="#buddy">Meet Buddy</a><Link href="/discover">Explore journeys</Link></nav>
      </header>
      <div className={styles.heroBody}>
        <div className={styles.heroText}>
          <h1>Take a trip someone already loved.</h1>
          <p className={styles.lead}>Real journeys from real travellers, stop by stop on a map. Pick one, make it yours, and go.</p>
          <div className={styles.actions}>
            <a href={play ?? testerEmailUrl} className={styles.primary}>{play ? 'Get it on Google Play' : 'Become an early tester'}</a>
            <a href="#trip" className={styles.secondary}>Walk through a trip</a>
          </div>
          <p className={styles.note}>{play ? 'For Android phones.' : 'Coming soon to Google Play for Android.'}</p>
        </div>
        <PhonePreview />
      </div>
    </div>

    <main id="main">
      <section id="trip" className={styles.trip}>
        <div className={styles.tripIntro}><h2>Three days in Munnar, already worked out.</h2><p>This is how a journey reads in the app. Tap a stop and Buddy walks you there.</p></div>
        <TripWalk />
      </section>

      <section aria-label="What you can do" className={styles.features}>
        <div>
          <article>
            <svg width="64" height="52" viewBox="0 0 64 52" aria-hidden="true"><path d="M8 42C20 42 18 14 32 14S44 34 56 10" fill="none" stroke="#FFB23E" strokeWidth="5" strokeLinecap="round" /><circle cx="8" cy="42" r="7" fill="#F1F5FC" /><circle cx="32" cy="14" r="7" fill="#F1F5FC" opacity=".35" /><circle cx="56" cy="10" r="7" fill="#C1ADFF" /></svg>
            <h2>Make it yours</h2><p>Keep the stops you like and drop the rest. The original traveller still gets the credit.</p>
          </article>
          <article>
            <svg width="64" height="52" viewBox="0 0 64 52" aria-hidden="true"><circle cx="32" cy="26" r="22" fill="none" stroke="#C1ADFF" strokeWidth="4" /><path d="M32 12 42 38 32 32 22 38Z" fill="#FFB23E" /></svg>
            <h2>Know what comes next</h2><p>Travel Mode shows your next stop as you go, and opens it in Google Maps when you want directions.</p>
          </article>
          <article>
            <svg width="64" height="52" viewBox="0 0 64 52" aria-hidden="true"><rect x="5" y="10" width="40" height="32" rx="7" fill="none" stroke="#F1F5FC" strokeWidth="4" /><path d="M10 37 21 25 28 32 33 27 41 36" fill="none" stroke="#F1F5FC" strokeWidth="4" strokeLinejoin="round" /><path d="M50 4c7 0 11 5 11 11 0 8-11 18-11 18S39 23 39 15c0-6 4-11 11-11Z" fill="#FFB23E" /><circle cx="50" cy="15" r="4" fill="#152238" /></svg>
            <h2>Keep the memory</h2><p>Add a photo and a few words at each place. Publish the trip, or keep it as a private draft.</p>
          </article>
        </div>
      </section>

      <section id="buddy" className={styles.buddy}>
        <div role="img" aria-label="Buddy, a round turquoise character with a big backpack, waving" className={`${styles.buddyRest} ${styles.buddyWave}`} />
        <div><h2>This is Buddy.</h2><p className={styles.lead}>Buddy walks the route with you, waves hello, and jumps when you save a memory. Leave him alone for a minute and he falls asleep.</p><p>Travelling without company? Turn Buddy off in settings.</p></div>
      </section>

      <section className={styles.closing}>
        <Image src="/images/kochi.jpg" alt="Chinese fishing nets at sunset in Kochi" fill sizes="100vw" />
        <div>
          <h2>{play ? 'Your next trip is waiting.' : 'Be one of the first to try it.'}</h2>
          <p className={styles.lead}>{play ? 'Install the app, pick a journey and set off with Buddy.' : 'We need a small group of Android users to test the app for two weeks before launch. Tell us what works and what doesn’t.'}</p>
          <a href={play ?? testerEmailUrl} className={styles.primary}>{play ? 'Get it on Google Play' : 'Email us to join'}</a>
        </div>
      </section>
    </main>

    <footer className={styles.footer}>
      <nav aria-label="Support and legal"><Link href="/discover">Explore journeys</Link><Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link><Link href="/delete-account">Delete account</Link><a href="mailto:sreejith1043@gmail.com">Contact</a></nav>
      <p>Photos: Munnar from <a href="https://unsplash.com/photos/zoxqwWXy-EE">Unsplash</a>. Kochi: <a href="https://commons.wikimedia.org/wiki/File:Chinese_Fishing_Nets_Cochin.jpg">Brian Snelson</a>, <a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>, cropped.</p>
    </footer>
  </div>;
}
