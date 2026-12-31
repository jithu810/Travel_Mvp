/** The bell from the navigation, for the signed-out and empty states. */
export function BellMark() {
  return <span aria-hidden="true" className="flex h-14 w-14 flex-none items-center justify-center rounded-full bg-inset text-accent">
    <svg viewBox="0 0 24 24" fill="none" className="h-7 w-7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 21h4" /></svg>
  </span>;
}
