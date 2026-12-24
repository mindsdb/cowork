/*
 * A time: a 12px icon and the value, with no word, in the muted ink. The
 * icon says what the time measures: an hourglass for a wait on the user, a
 * still spinner arc for a run, a moon for an idle agent, two bars for a
 * paused one, a stop square for a stopped one, a calendar for a due date (in amber when it is today), a
 * check for a finished one, a circle with an x for a failed one, the stop
 * square for a dropped work item, the merge mark for a combined one and a
 * clock for the time an agent worked in all. The failed icon keeps the muted ink, since the row's red state dot already
 * says Failed. A screen reader hears the word from visually
 * hidden text, "Waiting 34 min", and the icon and value it shows are hidden
 * from it.
 *
 * The caller formats the value: "34 min" from duration(), "today, 9:52 AM",
 * "Sat, Dec 12" or "Dec 5" from dayLabel(), or "Fri" from dueDayLabel(), all
 * in inbox/inboxLabels.ts. A caller that passes a title, such as the full
 * date and time from dateTitle(), shows it on hover. In a dense row, the
 * time sits in the row's time column (factory-row__time), right-aligned in
 * 112px.
 */
import { Check, CircleX, Clock, GitMerge, Hourglass, LoaderCircle, type LucideIcon } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import { Icon } from '../../components/ui/Icon';
import { cn } from '../../lib/cn';
import { CalendarGlyph, MoonGlyph, PauseGlyph, StopGlyph } from './glyphs';
import './parts.css';

export type PartTimeKind = 'waiting' | 'running' | 'idle' | 'paused' | 'stopped' | 'due' | 'dueToday' | 'done' | 'failed' | 'dropped' | 'combined' | 'worked';

const TIME_ICONS: Readonly<Record<PartTimeKind, LucideIcon>> = {
  waiting: Hourglass,
  running: LoaderCircle,
  idle: MoonGlyph,
  paused: PauseGlyph,
  stopped: StopGlyph,
  due: CalendarGlyph,
  dueToday: CalendarGlyph,
  done: Check,
  failed: CircleX,
  dropped: StopGlyph,
  combined: GitMerge,
  worked: Clock,
};

export interface PartTimeProps {
  kind: PartTimeKind;
  value: string;
  /* The hover's words, such as "Saturday, December 12, 2026 at 9:02 PM". */
  title?: string;
}

export function PartTime({ kind, value, title }: PartTimeProps) {
  const { t } = useTranslation('factory');
  return (
    <span className={cn('factory-time', kind === 'dueToday' && 'factory-time--due-today')} title={title}>
      <Icon of={TIME_ICONS[kind]} size={12} className="factory-time__icon" />
      <span aria-hidden="true">{value}</span>
      <span className="sr-only">{t('parts.time.' + kind, { value })}</span>
    </span>
  );
}
