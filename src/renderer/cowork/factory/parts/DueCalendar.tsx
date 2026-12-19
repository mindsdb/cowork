/*
 * The Due calendar: the month's name over Previous and Next month, the whole
 * month of the day it shows with the first and last week filled from the
 * months beside it, its week starting on the first day of the UI language in
 * the system's region (weekStart and regionalLocale), the selected day and
 * today marked apart, and the shortcuts Today, Tomorrow, In a week and No
 * due date. It picks a local day written as a due date is ("2026-12-04"), or
 * null for No due date. A screen places it, as the Due row's popover does
 * (WorkItemProperties), and closes it on onPick or onCancel.
 *
 * Keys on the days: the arrows move a day or a week, Home and End go to the
 * week's first and last day, PageUp and PageDown move a month, Enter picks
 * the day, and Escape cancels.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
import Button from '../../components/ui/Button';
import { Icon } from '../../components/ui/Icon';
import { calendarDate } from '../inbox/inboxLabels';
import {
  addMonths, calendarDayDate, isCalendarDay, keyMove, monthWeeks, regionalLocale, shortcutDay, systemLocale, weekdays, weekStart,
  type CalendarDay, type DueShortcut,
} from './calendarDays';
import './parts.css';

export interface DueCalendarProps {
  /* The due date it marks as selected, or null for none. */
  value: CalendarDay | null;
  /* The time now, which names today on the user's clock in the grid. The
     shortcuts read the clock again when clicked. */
  now: number;
  onPick: (day: CalendarDay | null) => void;
  onCancel?: () => void;
  /* Holds the day the keys move from, for a popover to focus when it opens. */
  dayRef?: RefObject<HTMLButtonElement | null>;
}

/* Each shortcut with the build's word for it: the Due filter's Today, and
   the jumps Remind me later names Tomorrow and In a week. */
const SHORTCUTS: readonly { shortcut: DueShortcut; label: string; ns: 'factoryInbox' | 'factoryLibrary' }[] = [
  { shortcut: 'today', label: 'filters.due.today', ns: 'factoryInbox' },
  { shortcut: 'tomorrow', label: 'reminderMenu.tomorrow', ns: 'factoryLibrary' },
  { shortcut: 'inAWeek', label: 'reminderMenu.inAWeek', ns: 'factoryLibrary' },
];

export function DueCalendar({ value, now, onPick, onCancel, dayRef }: DueCalendarProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const locale = i18n.language;
  const today = calendarDate(now);
  const selected = isCalendarDay(value) ? value : null;
  /* The day the keys move from, whose month the grid shows. */
  const [focused, setFocused] = useState<CalendarDay>(selected ?? today);
  const grid = useRef<HTMLDivElement>(null);
  /* A key moved the day: focus it once it renders. */
  const focusDay = useRef(false);
  const titleId = useId();
  /* The UI language names the days; the system's region, when it speaks
     that language, says which day starts the week. */
  const firstDay = weekStart(regionalLocale(locale, systemLocale()));

  useEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  });

  /* Keys act on the day that holds focus, which is the focused day unless a
     press focused a day of the month beside it. */
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, day: CalendarDay) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onPick(day);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel?.();
      return;
    }
    const next = keyMove(event.key, day, firstDay);
    if (!next) return;
    event.preventDefault();
    focusDay.current = true;
    setFocused(next);
  }

  const fullDay = new Intl.DateTimeFormat(locale, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
  const narrowWeekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow' });
  const longWeekday = new Intl.DateTimeFormat(locale, { weekday: 'long' });
  const title = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(calendarDayDate(focused));

  return (
    <div className="factory-calendar">
      <div className="factory-calendar__head">
        <span id={titleId} className="factory-calendar__title" aria-live="polite">{title}</span>
        <span className="factory-calendar__months">
          <Button variant="subtle" size="sm" icon aria-label={t('calendar.previousMonth')} onClick={() => setFocused(addMonths(focused, -1))}>
            <Icon of={ChevronLeft} size={14} />
          </Button>
          <Button variant="subtle" size="sm" icon aria-label={t('calendar.nextMonth')} onClick={() => setFocused(addMonths(focused, 1))}>
            <Icon of={ChevronRight} size={14} />
          </Button>
        </span>
      </div>
      <div ref={grid} role="grid" aria-labelledby={titleId} className="factory-calendar__grid">
        <div role="row" className="factory-calendar__row">
          {weekdays(firstDay).map(day => (
            <div key={day.getDay()} role="columnheader" aria-label={longWeekday.format(day)} className="factory-calendar__weekday">
              {narrowWeekday.format(day)}
            </div>
          ))}
        </div>
        {monthWeeks(focused, firstDay).map(week => (
          <div key={week[0].day} role="row" className="factory-calendar__row">
            {week.map(({ day, inMonth }) => (
              <div key={day} role="gridcell" aria-selected={day === selected}>
                {/* A press on a day of the month beside this one leaves the
                    shown month alone, so the grid doesn't move under the
                    pointer before the click picks the day. */}
                <button ref={day === focused ? dayRef : undefined} type="button"
                  className={inMonth ? 'factory-calendar__day' : 'factory-calendar__day factory-calendar__day--outside'}
                  tabIndex={day === focused ? 0 : -1} aria-label={fullDay.format(calendarDayDate(day))}
                  aria-current={day === today ? 'date' : undefined}
                  onClick={() => onPick(day)} onKeyDown={event => onKeyDown(event, day)}
                  onFocus={inMonth ? () => setFocused(day) : undefined}>
                  {calendarDayDate(day).getDate()}
                </button>
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="factory-calendar__shortcuts">
        {/* A shortcut counts from the click's own time: `now` can lag a day
            behind just after midnight or a wake from sleep. */}
        {SHORTCUTS.map(({ shortcut, label, ns }) => (
          <Button key={shortcut} size="sm" block onClick={() => onPick(shortcutDay(shortcut, Date.now()))}>{t(label, { ns })}</Button>
        ))}
        <Button size="sm" block onClick={() => onPick(null)}>{t('filters.due.none')}</Button>
      </div>
    </div>
  );
}
