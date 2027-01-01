import { HoldLoadingBar } from '@/components/ui/loading-bar';

export default function ExploreLoading() {
  return <div role="status" aria-label="Loading Explore"><HoldLoadingBar />
    <div data-phone-screen className="-mx-5 -mt-6 sm:-mx-8 sm:-mt-10 wide:hidden">
      <div aria-hidden="true" className="px-3 pt-[calc(env(safe-area-inset-top)+8px)] pb-[54px]"><div className="h-12 rounded-full bg-surface" /></div>
      <div aria-hidden="true" className="grid grid-cols-2 gap-px">{[0, 1, 2, 3, 4, 5].map(tile => <div key={tile} className="aspect-[.92] bg-inset motion-safe:animate-pulse" />)}</div>
    </div>
    <div className="hidden space-y-8 sm:space-y-10 wide:block">
    <div className="max-w-2xl space-y-4">
      <p className="text-sm font-semibold text-accent">Opening a world of journeys…</p>
      <div aria-hidden="true" className="h-9 max-w-md rounded-xl bg-inset motion-safe:animate-pulse sm:h-12" />
      <div aria-hidden="true" className="h-12 max-w-xl rounded-xl bg-inset sm:h-6" />
      <div aria-hidden="true" className="h-16 max-w-xl rounded-2xl bg-surface" />
    </div>
    <div aria-hidden="true" className="max-w-2xl space-y-4">
      <div className="h-11 max-w-sm rounded-full bg-inset" />
      <div className="h-24 max-w-lg rounded-2xl bg-inset sm:h-11" />
      <div className="h-10 max-w-xl rounded-xl bg-inset sm:h-5" />
    </div>
    <div aria-hidden="true" className="space-y-4"><div className="h-16 max-w-md rounded-xl bg-inset" /><div className="h-[340px] rounded-3xl bg-inset sm:h-[440px]" /></div>
    <div aria-hidden="true" className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map(card => <div key={card} className="overflow-hidden rounded-3xl border border-line bg-surface"><div className="aspect-[4/3] bg-inset" /><div className="h-60" /></div>)}</div>
  </div>
  </div>;
}
