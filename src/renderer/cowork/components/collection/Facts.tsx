// The one line of facts under a detail page's title: what a schedule, a skill
// or a project is set to, wrapping on narrow widths.
//
//   <Facts label="Details">
//     <Fact>Every day at 7:00 AM</Fact>
//     <Fact label="Project">Website</Fact>
//   </Facts>
//
// Show what differs from the default, not every setting: the rest is in Edit.

import type { ReactNode } from 'react';

export function Facts({ label, children, testId }: { label: string; children: ReactNode; testId?: string }) {
  return (
    <dl aria-label={label} data-testid={testId} className="m-0 mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-6 gap-y-1.5">
      {children}
    </dl>
  );
}

/** One fact: its value, after a small muted label where the value needs one. */
export function Fact({ label, children, testId }: { label?: string; children: ReactNode; testId?: string }) {
  return (
    <div className="flex min-w-0 max-w-full items-baseline gap-2" data-testid={testId}>
      {label && <dt className="shrink-0 font-body text-sm leading-[20px] text-ink-4">{label}</dt>}
      <dd className="m-0 flex min-w-0 items-center font-body text-13 leading-[20px] text-ink-2">{children}</dd>
    </div>
  );
}
