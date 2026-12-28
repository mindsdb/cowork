// The heading over a "Yours" or "Shared by others" group, as the Artifacts
// and Projects pages draw it (lib/orgSharing.js groups the items).
//
//   <SharingSectionTitle section={{ id: 'mine', title: 'Yours' }} className="…" />

import Ico from './Icons';
import { cn } from '../lib/cn';

const SECTION_ICONS: Partial<Record<string, typeof Ico.user>> = {
  mine: Ico.user,
  shared_with_me: Ico.people,
};

type SharingSectionTitleProps = { section: { id: string; title: string }; className?: string };

export function SharingSectionTitle({ section, className }: SharingSectionTitleProps) {
  const icon = SECTION_ICONS[section.id];
  return (
    <h2 className={cn('flex items-center gap-2', className)}>
      {icon && <span className="inline-flex text-ink-4" aria-hidden="true">{icon(14)}</span>}
      {section.title}
    </h2>
  );
}
