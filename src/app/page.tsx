import { AppLanding } from '@/components/landing/app-landing';
import { JsonLd } from '@/components/seo/json-ld';
import { publicMetadata } from '@/lib/seo/metadata';
import { siteUrl } from '@/lib/seo/site';

const description = 'Follow real journeys from real travellers, stop by stop on a map. Pick one, remix it into your own trip, and go.';
export const metadata = {
  ...publicMetadata('Journey Buddy, the travel app', description, '/', '/images/app/sunset-road.jpg'),
  title: { absolute: 'Journey Buddy: follow real trips, stop by stop' },
};

export default function LandingPage() {
  return <>
    {siteUrl('/') && <JsonLd data={{ '@context': 'https://schema.org', '@type': 'WebSite', name: 'Journey Buddy', url: siteUrl('/'), description }} />}
    <AppLanding />
  </>;
}
