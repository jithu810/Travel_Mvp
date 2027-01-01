import { HoldLoadingBar } from '@/components/ui/loading-bar';

export default function Loading() {
  return <div role="status" aria-label="Loading journeys" className="space-y-8"><HoldLoadingBar /><p className="text-sm text-muted">Finding your next journey…</p><div className="h-48 motion-safe:animate-pulse rounded-3xl bg-inset"/><div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2].map((item) => <div key={item} className="h-80 motion-safe:animate-pulse rounded-3xl bg-inset"/>)}</div></div>;
}
