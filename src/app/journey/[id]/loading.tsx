import { HoldLoadingBar } from '@/components/ui/loading-bar';

export default function JourneyLoading() {
  return <div role="status" aria-label="Loading journey"><HoldLoadingBar />
    <div data-phone-screen className="fixed inset-0 z-30 flex flex-col gap-4 bg-background wide:hidden"><div className="min-h-0 flex-1 rounded-b-[28px] bg-inset motion-safe:animate-pulse"/><p className="px-4 text-sm text-muted">Opening the journey…</p><div className="mx-4 mb-40 h-[264px] rounded-[22px] bg-inset motion-safe:animate-pulse"/></div>
    <div className="hidden space-y-6 wide:block"><div className="h-[500px] motion-safe:animate-pulse rounded-3xl bg-inset"/><p className="text-sm text-muted">Loading the journey and its stops…</p><div className="h-12 w-2/3 motion-safe:animate-pulse rounded-xl bg-inset"/><div className="h-80 motion-safe:animate-pulse rounded-3xl bg-inset"/></div>
  </div>;
}
