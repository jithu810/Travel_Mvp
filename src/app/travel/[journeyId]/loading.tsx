import { HoldLoadingBar } from '@/components/ui/loading-bar';

export default function TravelLoading() {
  return <div role="status" aria-label="Loading Travel Mode" className="space-y-6"><HoldLoadingBar /><p className="text-sm font-semibold text-accent">Preparing your journey’s stops…</p><div className="h-[360px] rounded-3xl bg-inset motion-safe:animate-pulse sm:h-[500px]"/><div className="h-40 rounded-3xl bg-inset motion-safe:animate-pulse"/></div>;
}
