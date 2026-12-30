// The heading over a "Yours" or "Shared by others" group, as the Artifacts
// and Projects pages draw it (lib/orgSharing.js groups the items). It goes in
// the title of a <ListGroup> or <GroupHeader>, which sets its size.
//
//   <GroupHeader title={<SharingSectionTitle section={{ id: 'mine', title: 'Yours' }} />} />

import Ico from './Icons';

const SECTION_ICONS: Partial<Record<string, typeof Ico.user>> = {
  mine: Ico.user,
  shared_with_me: Ico.people,
};

type SharingSectionTitleProps = { section: { id: string; title: string } };

export function SharingSectionTitle({ section }: SharingSectionTitleProps) {
  const icon = SECTION_ICONS[section.id];
  return (
    <h2 className="flex items-center gap-2">
      {icon && <span className="inline-flex text-ink-4" aria-hidden="true">{icon(14)}</span>}
      {section.title}
    </h2>
  );
}
