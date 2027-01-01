import type { BuddyItem } from '@/lib/connections/types';
/** Initials keep one colour per person, so the same traveler is easy to spot. Same colours as the mobile app. */
const tints = ['bg-[#4a35a0] text-white', 'bg-[#1f4f94] text-white', 'bg-[#6b4a12] text-white', 'bg-[#24614c] text-white', 'bg-[#7a2f5c] text-white'];

export const buddyMessage = ({ kind, status }: BuddyItem) => kind === 'friend_accepted' ? 'Accepted your buddy request.' : status === 'pending' ? 'Sent you a buddy request.' : 'This buddy request is no longer pending.';

/** First letter on a colour that stays the same per person; a tick when they accepted. */
export function PersonMark({ person, accepted, className }: { person: BuddyItem['person']; accepted: boolean; className: string }) {
  return <span aria-hidden="true" className={`relative flex flex-none items-center justify-center rounded-full font-semibold ${className} ${tints[parseInt(person.id.slice(-2), 16) % tints.length]}`}>
    {Array.from(person.displayName)[0]?.toUpperCase()}
    {accepted && <span className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-background bg-[#2f7d5e] text-white"><svg viewBox="0 0 12 12" fill="none" className="h-2.5 w-2.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="m2.5 6.5 2.3 2.3 4.7-5.3" /></svg></span>}
  </span>;
}

/** Messages from the app itself: a compass for the welcome, a bell for news. */
export function AppMark({ welcome, className }: { welcome: boolean; className: string }) {
  return <span aria-hidden="true" className={`flex flex-none items-center justify-center rounded-full border border-line bg-brand text-white shadow-md shadow-[#514cb5]/25 ${className}`}>
    <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{welcome ? <><circle cx="12" cy="12" r="9" /><path d="m16 8-2.5 5.5L8 16l2.5-5.5L16 8Z" /></> : <path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 21h4" />}</svg>
  </span>;
}
