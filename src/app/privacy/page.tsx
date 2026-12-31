import type { Metadata } from 'next';
import Link from 'next/link';
import { LegalPage } from '@/components/legal/legal-page';
import { publicMetadata } from '@/lib/seo/metadata';

export const metadata: Metadata = {
  ...publicMetadata('Privacy Policy', 'How Journey Buddy handles account, journey, photo and location information.', '/privacy'),
  title: { absolute: 'Privacy Policy | Journey Buddy' },
};

const heading = 'text-xl font-semibold text-foreground';

export default function PrivacyPage() {
  return <LegalPage title="Privacy Policy" updated={{ dateTime: '2026-12-31', label: '31 December 2026' }}>
    <p>Journey Buddy is a travel service available as a mobile app and at journeycreator.site. This policy explains how information is handled when you discover, create, save or share journeys and use account and travel features.</p>

    <section aria-labelledby="privacy-account" className="space-y-3">
      <h2 id="privacy-account" className={heading}>Accounts and Google sign-in</h2>
      <p>Email and password registration and sign-in are handled through Supabase Auth. Account records include your email address, account identifier and authentication information. Registration may check whether an email already has an account; the checking service also uses keyed email hashes and request counters to limit abuse.</p>
      <p>If you choose Continue with Google, Google shares the identity information needed for sign-in, which can include your Google account identifier, email address, name and profile picture. This information is processed through Supabase Auth to authenticate you and associate the sign-in with your account. Google identity information may remain in the authentication record; choosing Google does not automatically publish your Google name or picture on your Journey profile.</p>
      <p>The Google sign-in flow requests basic identity and profile access. It does not request access to your Gmail inbox or Google contacts. Signing out of Journey ends the app session; your browser can remain signed in to Google.</p>
    </section>

    <section aria-labelledby="privacy-content" className="space-y-3">
      <h2 id="privacy-content" className={heading}>Profiles, journeys and photos</h2>
      <p>We process the profile information you provide, such as a username, display name, bio and avatar, together with journey titles, descriptions, stop locations, notes, photos, saved journeys and likes. This supports your account, private drafts, discovery and the journeys you choose to publish.</p>
      <p>Published journeys and their public creator information can be viewed by other people. Drafts and account-specific collections use account access controls. Other travelers can make their own copies or remixes of published journeys where that feature is offered; those copies can remain after you change or delete the source.</p>
      <p>Camera or photo-library permission is used when you choose photos for an avatar, journey or memory. Selected uploads are stored through Supabase Storage. Photos can contain sensitive details, including embedded metadata, so review what you upload. Publishing content can make the selected photos, notes and location details available to others.</p>
    </section>

    <section aria-labelledby="privacy-connections" className="space-y-3">
      <h2 id="privacy-connections" className={heading}>Friends, follows, reports and blocks</h2>
      <p>If you send or answer a friend request or follow someone, we store that connection, its status and related inbox notices. The other person can see requests you send them. Profiles can show the number of friends and followers.</p>
      <p>If you report a journey or a person, we store who made the report, what was reported, the reason and any details you add, so that we can review it. If you block someone, we store the block and end any friend or follow connection between you. The app also keeps your block list on your device and removes it when you sign out.</p>
      <p>When you accept our Terms of Service in the app, we record the version you accepted and the time.</p>
    </section>

    <section aria-labelledby="privacy-notifications" className="space-y-3">
      <h2 id="privacy-notifications" className={heading}>Notifications</h2>
      <p>The app keeps a list of notifications for your account, such as buddy requests, accepted requests, a welcome message and our announcements, and records which ones you have read. An announcement can include your own name, taken from your profile, including in its phone notification.</p>
      <p>If you allow phone notifications in the mobile app, we store a push token, which is an identifier for the app on your phone, together with your account and the type of phone. We use it to tell you about buddy requests and accepted requests, and to send occasional news and updates about Journey Buddy.</p>
      <p>Phone notifications are delivered through Expo and Google&apos;s Firebase Cloud Messaging. They receive the push token and the text of the notification. When you send or accept a buddy request, that text includes your name as shown on your profile, and it can appear on the other person&apos;s lock screen. Google&apos;s software in the app also uses an installation identifier and basic device and app version details.</p>
      <p>Phone notifications are optional. You can turn them all off, or only the &quot;News and updates&quot; category, in your phone&apos;s notification settings for the app. Notifications still appear in the list inside the app.</p>
    </section>

    <section aria-labelledby="privacy-location" className="space-y-3">
      <h2 id="privacy-location" className={heading}>Maps and location</h2>
      <p>Mapbox provides maps, place search and road-route calculations. These features can send Mapbox map requests, search text and relevant coordinates, including your current position and next stop when you use location-based routing.</p>
      <p>In the mobile app, if you have already allowed location access, place search on the home screen can also send your device&apos;s last known position to Mapbox to show nearby results first.</p>
      <p>The Mapbox software in the mobile app can also send Mapbox location and usage data that Mapbox describes as unidentified. This is on by default. To turn it off, tap the information button on a map and use the telemetry setting.</p>
      <p>If you choose Open in Google Maps, the location of your next stop is passed to Google Maps. We do not include your current position in that link; Google Maps handles your location under its own settings.</p>
      <p>On the website, active Travel Mode can use browser location permission to record a private travelled track, including GPS coordinates, times and accuracy. Signed-in track features can sync that private history to Supabase and keep a browser recovery buffer. Public journey pages and remixes do not include that private GPS history.</p>
      <p>On mobile, Travel Mode uses foreground location while active and does not upload a GPS route history. Unfinished-trip state can be saved locally for recovery. A separate, explicit action to use your current location for a memory or stop can save those coordinates as journey content; its visibility then follows the content you save or publish.</p>
      <p>You can decline or revoke location, camera and photo permissions in your browser or device settings. Features that depend on a permission may then be unavailable. Background tracking is not guaranteed.</p>
    </section>

    <section aria-labelledby="privacy-storage" className="space-y-3">
      <h2 id="privacy-storage" className={heading}>Sessions, local storage and service providers</h2>
      <p>The website uses authentication cookies and browser local or session storage for sign-in and feature recovery. The mobile app uses on-device storage for its session, a short-lived pending Google sign-in record, preferences and recovery data. Clearing browser or app storage can remove local data and sign you out.</p>
      <p>Supabase processes authentication, database and uploaded-media information. Google handles Google account authentication. Mapbox processes map, search and routing requests, Expo and Google deliver phone notifications, and Vercel hosts the website. These providers receive information needed to operate their parts of the service and may process technical records such as IP addresses, device or browser information and request logs under their own service arrangements.</p>
      <p>If you email support, we use your email address and the information in your message to respond and investigate the request. Service and security records may also be needed to diagnose failures, prevent abuse or meet applicable obligations.</p>
    </section>

    <section aria-labelledby="privacy-security" className="space-y-3">
      <h2 id="privacy-security" className={heading}>How we protect information</h2>
      <p>Information sent between the app or website and our service providers is encrypted in transit using HTTPS. Sign-in and passwords are handled by Supabase Auth. Database access rules limit private drafts, saved journeys and private travel records to the account that owns them.</p>
      <p>No online service can guarantee complete security. If you think your account has been accessed without permission, contact us at the support address below.</p>
    </section>

    <section aria-labelledby="privacy-controls" className="space-y-3">
      <h2 id="privacy-controls" className={heading}>Your choices, retention and deletion</h2>
      <p>You can edit available profile fields and use the app&apos;s controls to change or delete your own journeys and drafts. You can also revoke Journey&apos;s Google access through your Google Account settings. Revoking Google access does not itself delete your Journey account or saved content.</p>
      <p>For account deletion, access or correction requests that the app does not provide directly, contact the privacy address below. We may need to verify that you control the account before acting. Removing a journey does not delete its uploaded photos straight away; the periods are listed below. Copies already made by other people may remain.</p>
      <p>You can request deletion without reinstalling the app or signing in to this website. See <Link href="/delete-account" className="font-medium text-accent underline underline-offset-4">Request account deletion</Link> for the address to use, what to include and the data covered. Opening an email draft does not send a request or delete an account.</p>
      <p>How long we keep information:</p>
      <ul className="list-disc space-y-2 pl-6">
        <li><strong>Account and content:</strong> while your account is open, unless you delete the content sooner.</li>
        <li><strong>Photos you delete or replace, including photos in deleted journeys:</strong> removed from our storage within 30 days. If another person&apos;s copy of your published journey still uses a photo, that photo remains while the copy does.</li>
        <li><strong>After an account deletion request:</strong> we delete your account and its associated data within 30 days of your request, once we have verified that you control the account.</li>
        <li><strong>Push tokens:</strong> removed from our service when you sign out while online, when a delivery attempt shows that the token is no longer valid, or when your account is deleted. Turning notifications off in your phone settings stops them from being shown but does not remove the token straight away.</li>
        <li><strong>Phone notification delivery records:</strong> status records without the notification text, normally cleared within about two weeks.</li>
        <li><strong>Reports:</strong> up to 90 days, after which they are cleared when our next report cleanup runs. A report can remain for that time after an account is deleted, without its link to that account.</li>
        <li><strong>Backups and security records:</strong> copies may remain for a limited time after deletion, until they expire or are no longer needed for security or legal reasons.</li>
        <li><strong>Data on your device:</strong> until it expires, or you clear the app or browser storage.</li>
      </ul>
    </section>

    <section aria-labelledby="privacy-changes" className="space-y-3">
      <h2 id="privacy-changes" className={heading}>Changes to this policy</h2>
      <p>We will update this page when our data practices change and revise the date above. Material changes to how Google account information is used will be disclosed before that new use, with further consent requested when required.</p>
    </section>
  </LegalPage>;
}
