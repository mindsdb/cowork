/*
 * One card of Factory health: a region named by its heading. The pane's
 * cards and the usage summary card share it, so they keep one look.
 */
import { useId, type ReactNode } from 'react';

export function Card({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="rounded-card border border-solid border-line bg-surface px-[18px] py-0.5">
      <h3 id={titleId} className="font-body text-base font-semibold text-ink mb-0.5 mt-3.5">{title}</h3>
      {children}
    </section>
  );
}
