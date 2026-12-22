import { useId } from 'react';
import Ico from '../Icons';
import { Card } from '../ui';
import { useTranslation } from '../../../lib/i18n';
import { nameOfUseCase } from './galleryFilter';

/* What a use case offers, in one line: its ways to start, and its finished
   examples when it has any. Its sample prompts are counted only without ways
   to start: those already say how to begin, and a third part would wrap. */
function offerLine(item, t) {
  return [
    item.starts ? t('gallery.useCaseStarts', { count: item.starts }) : null,
    item.examples ? t('gallery.useCaseExamples', { count: item.examples }) : null,
    !item.starts && item.ideas ? t('gallery.useCaseIdeas', { count: item.ideas }) : null,
  ].filter(Boolean).join(' · ');
}

/**
 * The use cases that have ways to start (galleryFilter.listUseCases), at the
 * top of the gallery's first view. Picking one does what its button under Home's box
 * does: the use case goes in the box and the gallery opens on it.
 */
export default function UseCaseList({ items, onPick }) {
  const { t } = useTranslation('shell');
  // Subscribes to the chat catalog, where the use cases' names are translated.
  useTranslation('chat');
  const titleId = useId();
  if (!items?.length) return null;
  return (
    <section aria-labelledby={titleId} className="px-2 pt-1 pb-2 flex flex-col gap-2" data-testid="use-case-list">
      <h3 id={titleId} className="m-0 text-[11px] font-semibold tracking-[0.06em] uppercase text-ink-3">
        {t('gallery.useCases')}
      </h3>
      {items.map((item) => (
        <Card
          key={item.mode.id}
          as="button"
          interactive
          flat
          padding="snug"
          data-use-case={item.mode.id}
          onClick={() => onPick(item.mode.id)}
          className="flex w-full items-center gap-3 text-left font-[inherit]"
        >
          <span
            aria-hidden="true"
            className="inline-grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-[color-mix(in_srgb,var(--accent)_12%,transparent)] text-accent"
          >
            {(Ico[item.mode.icon] ?? Ico.sparkle)(18)}
          </span>
          <span className="min-w-0 flex-1 flex flex-col">
            <span className="text-[14px] font-semibold text-ink">{nameOfUseCase(item.mode)}</span>
            <span className="text-[12px] text-ink-3 leading-snug">{offerLine(item, t)}</span>
          </span>
          <span aria-hidden="true" className="inline-flex shrink-0 text-ink-4">{Ico.chevRight(16)}</span>
        </Card>
      ))}
    </section>
  );
}
