/*
 * The Due calendar: the whole month of the day it shows, its week starting
 * on the first day of the UI language in the system's region (weekStart and
 * regionalLocale), Previous and Next month, the selected day and today
 * marked apart, and the shortcuts Today, Tomorrow, Next week and No due
 * date. It picks a local day written as a due date is
 * ("2026-12-04"), or null for No due date. A screen places it, such as in
 * the Due pill's popover, and closes it on onPick or onCancel.
 *
 * Keys on the days: the arrows move a day or a week, Home and End go to the
 * week's first and last day, PageUp and PageDown move a month, Enter picks
 * the day, and Escape cancels.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useTranslation } from '../../../lib/i18n';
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
  /* The time now, which names today on the user's clock. */
  now: number;
  onPick: (day: CalendarDay | null) => void;
  onCancel?: () => void;
  /* Focus the shown day when the calendar mounts, as a calendar opened from
     the keyboard wants. */
  focusOnMount?: boolean;
}

const SHORTCUTS: readonly DueShortcut[] = ['today', 'tomorrow', 'nextWeek'];

export function DueCalendar({ value, now, onPick, onCancel, focusOnMount = false }: DueCalendarProps) {
  const { t, i18n } = useTranslation('factoryInbox');
  const locale = i18n.language;
  const today = calendarDate(now);
  const selected = isCalendarDay(value) ? value : null;
  /* The day the keys move from, whose month the grid shows. */
  const [focused, setFocused] = useState<CalendarDay>(selected ?? today);
  const grid = useRef<HTMLDivElement>(null);
  /* A key moved the day, or the calendar mounted with focusOnMount: focus
     the day once it renders. */
  const focusDay = useRef(focusOnMount);
  const titleId = useId();
  /* The UI language names the days; the system's region, when it speaks
     that language, says which day starts the week. */
  const firstDay = weekStart(regionalLocale(locale, systemLocale()));

  useEffect(() => {
    if (!focusDay.current) return;
    focusDay.current = false;
    grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus();
  });

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      onPick(focused);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel?.();
      return;
    }
    const next = keyMove(event.key, focused, firstDay);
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
        <button type="button" className="factory-calendar__month" aria-label={t('calendar.previousMonth')}
          onClick={() => setFocused(addMonths(focused, -1))}>
          <Icon of={ChevronLeft} size={14} />
        </button>
        <span id={titleId} className="factory-calendar__title" aria-live="polite">{title}</span>
        <button type="button" className="factory-calendar__month" aria-label={t('calendar.nextMonth')}
          onClick={() => setFocused(addMonths(focused, 1))}>
          <Icon of={ChevronRight} size={14} />
        </button>
      </div>
      <div ref={grid} role="grid" aria-labelledby={titleId} className="factory-calendar__grid">
        <div role="row" className="factory-calendar__week">
          {weekdays(firstDay).map(day => (
            <div key={day.getDay()} role="columnheader" aria-label={longWeekday.format(day)} className="factory-calendar__weekday">
              {narrowWeekday.format(day)}
            </div>
          ))}
        </div>
        {monthWeeks(focused, firstDay).map(week => (
          <div key={week.find(Boolean)} role="row" className="factory-calendar__week">
            {week.map((day, index) => day === null
              ? <div key={'blank' + index} role="gridcell" />
              : <div key={day} role="gridcell" aria-selected={day === selected}>
                <button type="button" className="factory-calendar__day" tabIndex={day === focused ? 0 : -1}
                  aria-label={fullDay.format(calendarDayDate(day))} aria-current={day === today ? 'date' : undefined}
                  onClick={() => onPick(day)} onFocus={() => setFocused(day)} onKeyDown={onKeyDown}>
                  {calendarDayDate(day).getDate()}
                </button>
              </div>)}
          </div>
        ))}
      </div>
      <div className="factory-calendar__shortcuts">
        {SHORTCUTS.map(shortcut => (
          <button key={shortcut} type="button" className="factory-calendar__shortcut" onClick={() => onPick(shortcutDay(shortcut, now))}>
            {t('calendar.' + shortcut)}
          </button>
        ))}
        <button type="button" className="factory-calendar__shortcut" onClick={() => onPick(null)}>{t('calendar.noDueDate')}</button>
      </div>
    </div>
  );
}
