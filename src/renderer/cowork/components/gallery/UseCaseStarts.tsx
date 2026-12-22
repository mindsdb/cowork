import type { TaskMode } from '../taskmodes/taskModes';
import { useId } from 'react';
import Ico from '../Icons';
import { RadioGroup, Radio } from '../ui';
import { useTranslation } from '../../../lib/i18n';

type UseCaseStartsProps = {
  mode?: Pick<TaskMode, 'starts'> | null;
  picked?: string | null;
  onPick?: (id: string) => void;
  className?: string;
};

/**
 * "How do you want to start?": the ways to begin with a use case (its mode's
 * `starts`), one of them picked. Picking one sets up Home's box for it and
 * sends nothing. Shown in the gallery, and on Home on a phone.
 */
export default function UseCaseStarts({ mode, picked = null, onPick, className = 'px-2 pt-1 pb-2' }: UseCaseStartsProps) {
  const { t } = useTranslation('shell');
  const titleId = useId();
  if (!mode?.starts?.length) return null;
  return (
    <section className={`flex flex-col gap-2 ${className}`} data-testid="use-case-starts">
      <h3 id={titleId} className="m-0 text-xs font-semibold tracking-[0.06em] uppercase text-ink-3">
        {t('gallery.howToStart')}
      </h3>
      <RadioGroup
        value={picked ?? ''}
        onValueChange={(next) => onPick?.(next)}
        aria-labelledby={titleId}
        className="grid gap-2"
      >
        {mode.starts.map((start) => (
          <Radio key={start.id} value={start.id} variant="card" size="sm" indicator="end" className="items-center">
            <span aria-hidden="true" className="inline-grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-ink-2 group-data-[checked]:bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] group-data-[checked]:text-accent">
              {(Ico[start.icon] ?? Ico.sparkle)(16)}
            </span>
            <span className="min-w-0 flex-1 flex flex-col">
              <span className="text-base font-semibold text-ink">{start.label}</span>
              <span className="text-sm text-ink-3 leading-snug">{start.description}</span>
            </span>
          </Radio>
        ))}
      </RadioGroup>
    </section>
  );
}
