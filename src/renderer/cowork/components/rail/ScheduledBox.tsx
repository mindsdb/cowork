// Scheduled card — list of scheduled tasks for the current scope.
// Caller filters items (e.g. by project name) before passing in.

import clsx from 'clsx';
import Ico from '../Icons';
import { RailCard } from './RailCard';
import { useTranslation } from '../../../lib/i18n';

function ScheduledList({ items, onSelect }: { items: Schedule[]; onSelect?: (item: Schedule) => void }) {
  const { t } = useTranslation('shell');
  if (!items.length) {
    return <p className="text-sm text-ink-4 px-1 m-0">{t('rail.scheduled.empty')}</p>;
  }
  const clickable = typeof onSelect === 'function';
  return (
    <div className="flex flex-col gap-0.5">
      {items.map((s) => {
        const label = s.title || s.prompt || s.id;
        // With `onSelect`, each row opens the schedule's page; without it
        // the list is informational.
        const Tag = clickable ? 'button' : 'div';
        return (
          <Tag
            key={s.id}
            type={clickable ? 'button' : undefined}
            title={s.prompt || s.title || s.id}
            onClick={clickable ? () => onSelect(s) : undefined}
            // The rail's row: the same size, inset and hover as a file or
            // artifact row above it.
            className={clsx(
              'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-2 rounded-card-row px-1 py-1 text-left',
              'border-0 bg-transparent [font:inherit]',
              clickable && 'cursor-pointer transition-colors hover:bg-surface-2',
            )}
          >
            <span className="text-ink-4 inline-flex">{Ico.clock(14)}</span>
            <span className="block truncate text-sm text-ink min-w-0">{label}</span>
            {s.cadence ? <span className="text-sm text-ink-4">{s.cadence}</span> : <span />}
          </Tag>
        );
      })}
    </div>
  );
}

type Schedule = { id: string; title?: string; prompt?: string; cadence?: string };

type ScheduledBoxProps = {
  items?: Schedule[];
  defaultOpen?: boolean;
  onSelect?: (item: Schedule) => void;
};

export function ScheduledBox({
  items = [],
  defaultOpen = true,
  onSelect,
}: ScheduledBoxProps) {
  const { t } = useTranslation('shell');
  return (
    <RailCard title={t('rail.scheduled.title')} defaultOpen={defaultOpen}>
      <ScheduledList items={items} onSelect={onSelect} />
    </RailCard>
  );
}
