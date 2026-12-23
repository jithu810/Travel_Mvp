import type { ReactNode } from "react";

export function EmptyState({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-4 rounded-3xl sm:flex-row sm:items-center sm:gap-6 border border-line bg-surface p-6 sm:p-8">
      <div className="buddy-still" aria-hidden="true" />
      <div>
        <h2 className="text-lg font-semibold">{title}</h2>
        <div className="mt-3 max-w-xl text-sm leading-6 text-muted">{children}</div>
      </div>
    </section>
  );
}
