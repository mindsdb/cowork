import { useId, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import { Check, CircleAlert, LoaderCircle, Ticket } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { TooltipBubble } from '../../components/ui/Tooltip';
import { useHoverTip } from '../../components/ui/useHoverTip';
import { cn } from '../../lib/cn';
import { Chip } from '../parts';
import { ATTENTION } from '../parts/Chip';
import type { LinearSyncStatus, SyncClick, SyncWord } from './linearSyncStatus';
import './linear-sync-chip.css';

/* The same status in three places: the 22px chip on a page's line, the 20px badge on its Library row, and the bare
   word on the work item's Findings card. */
type SyncPlace = 'line' | 'row' | 'card';

interface LinearSyncChipProps {
  status: LinearSyncStatus;
  place: SyncPlace;
  /* The page's title. It names a row's or a card's Retry, since a screen can show several. */
  title?: string;
  /* A click or Enter on a status that a person can act on. */
  onAct: (click: SyncClick) => void;
  /* A click on any other status, where the place around it has a click of its own that this part would cover. */
  onOpen?: () => void;
}

const FAILED = 'border-[color-mix(in_srgb,var(--danger)_35%,transparent)] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] text-danger';
const FAILED_CLICK = 'cursor-pointer hover:border-[color-mix(in_srgb,var(--danger)_55%,transparent)] hover:bg-[color-mix(in_srgb,var(--danger)_14%,transparent)]';
const TINTS: Record<SyncWord, string> = { synced: '', syncing: '', outdated: ATTENTION, failed: FAILED, off: 'text-ink-3' };
const ROW = 'h-[20px] gap-[4px] rounded-[5px] px-[6px] text-[11.5px]';

function Glyph({ word, size }: { word: SyncWord; size: number }): ReactNode {
  if (word === 'outdated') return <span className="factory-sync-dot" aria-hidden="true" />;
  if (word === 'off') return <span className="factory-sync-ring" aria-hidden="true" />;
  const State = word === 'synced' ? Check : word === 'syncing' ? LoaderCircle : CircleAlert;
  return <State size={size} strokeWidth={2} className="factory-sync-glyph" aria-hidden="true" />;
}

/*
 * A Linear sync's state in one word. Its time or its reason is in the tooltip alone, and a click on a failed sync
 * retries it, so no place draws a button or a sentence beside the word.
 *
 * It stays one element in every state and only its role changes. A retry turns "Sync failed" into "Syncing" and then
 * into another word, and an element that came and went would drop the keyboard focus each time.
 *
 * The tooltip names no description, so the status points at the same words in a hidden span. On the page's line, the
 * words of a failure are read out with the status, which the line announces, so there they are only out of sight.
 */
export function LinearSyncChip({ status, place, title, onAct, onOpen }: LinearSyncChipProps) {
  const { t } = useTranslation('factoryLibrary');
  const { word, click } = status;
  const element = useRef<HTMLSpanElement>(null);
  const tipId = useId();
  const tooltip = useHoverTip();
  /* The time a person points at the status or focuses it, so a row nobody touched for an hour shows the right one. */
  const [now, setNow] = useState(() => Date.now());
  const tip = status.tip(t, now);
  const label = t('linearSync.' + word);
  const act = click ? () => { tooltip.hide(); onAct(click); } : null;
  const name = place === 'line' ? undefined : title ? t('linearSync.named', { state: label, title }) : t('linearSync.name', { state: label });
  const glyph = <Glyph word={word} size={place === 'row' ? 11 : 12} />;
  const props = {
    ref: element,
    'data-sync': word,
    role: act ? 'button' : undefined,
    'aria-label': act ? name : undefined,
    'aria-describedby': tip ? tipId : undefined,
    /* A word with nothing to say isn't a tab stop, but it keeps the focus it had as it changed into this word. */
    tabIndex: tip ? 0 : -1,
    onClick: act ?? onOpen,
    ...tooltip.triggerProps,
    onPointerEnter: (event: PointerEvent) => { setNow(Date.now()); tooltip.triggerProps.onPointerEnter(event); },
    onFocus: (event: FocusEvent) => { setNow(Date.now()); tooltip.triggerProps.onFocus(event); },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Escape' && tooltip.open) tooltip.hide();
      if (!act || (event.key !== 'Enter' && event.key !== ' ')) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) act();
    },
  };
  const words = <>{place !== 'line' && !act && <span className="sr-only">{t('linearSync.prefix')} </span>}
    <span className="factory-sync-word">{label}</span></>;
  return <>
    {place === 'card'
      ? <span {...props} className={cn('factory-sync-card', act && 'cursor-pointer')}>{glyph}{words}</span>
      : <Chip {...props} className={cn('factory-sync-chip', place === 'row' && ROW, TINTS[word], act && FAILED_CLICK)}
        lead={place === 'row' ? <><Ticket size={11} strokeWidth={1.8} className="factory-sync-ticket" aria-hidden="true" />{glyph}</> : glyph}>{words}</Chip>}
    {tip && <span id={tipId} {...(place === 'line' && word === 'failed' ? { className: 'sr-only' } : { hidden: true })}>{tip}</span>}
    {tip && tooltip.open && <BaseTooltip.Root open onOpenChange={next => { if (!next) tooltip.hide(); }}>
      <TooltipBubble anchor={element} className="[overflow-wrap:anywhere]" {...tooltip.bubbleProps}>{tip}</TooltipBubble>
    </BaseTooltip.Root>}
  </>;
}
