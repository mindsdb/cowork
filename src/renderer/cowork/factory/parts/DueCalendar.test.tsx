import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../lib/i18n';
import { DueCalendar } from './DueCalendar';

/* Friday 4 December 2026, at noon on the tests' UTC clock. */
const NOW = Date.parse('2026-12-04T12:00:00Z');

/* Renders the calendar and, as the Due row's popover does when it opens,
   focuses the day its dayRef holds. */
function calendar(value: string | null = '2026-12-16', focus = true) {
  const onPick = vi.fn();
  const onCancel = vi.fn();
  const dayRef = createRef<HTMLButtonElement>();
  render(<DueCalendar value={value} now={NOW} onPick={onPick} onCancel={onCancel} dayRef={dayRef} />);
  if (focus) act(() => dayRef.current?.focus());
  return { onPick, onCancel, dayRef, grid: screen.getByRole('grid') };
}

const day = (name: string) => screen.getByRole('button', { name });

/* The system locale the calendar reads its region from (systemLocale). */
const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
function onSystem(locale: string) {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(function (this: Intl.DateTimeFormat) {
    return { ...resolvedOptions.call(this), locale };
  });
}

describe('DueCalendar', () => {
  beforeEach(() => onSystem('en-US'));
  afterEach(() => vi.restoreAllMocks());

  it("shows the selected day's whole month from the locale's first day, with the selected day and today marked apart", () => {
    const { grid } = calendar();
    expect(grid).toHaveAccessibleName('December 2026');
    expect(within(grid).getAllByRole('columnheader').map(header => header.getAttribute('aria-label')))
      .toEqual(['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']);
    expect(within(grid).getAllByRole('row')).toHaveLength(6);
    const days = within(grid).getAllByRole('button');
    expect(days).toHaveLength(35);
    expect(days.filter(button => button.classList.contains('factory-calendar__day--outside')).map(button => button.textContent))
      .toEqual(['29', '30', '1', '2']);
    expect(days[0]).toHaveAccessibleName('Sunday, November 29, 2026');
    expect(days[34]).toHaveAccessibleName('Saturday, January 2, 2027');
    expect(within(grid).getAllByRole('gridcell').filter(cell => cell.getAttribute('aria-selected') === 'true'))
      .toEqual([day('Wednesday, December 16, 2026').closest('[role="gridcell"]')]);
    expect(within(grid).getAllByRole('button').filter(button => button.getAttribute('aria-current') === 'date'))
      .toEqual([day('Friday, December 4, 2026')]);
    expect(day('Friday, December 4, 2026').closest('[role="gridcell"]')).toHaveAttribute('aria-selected', 'false');
  });

  it("starts the week on the UI language's first day", async () => {
    const english = i18n.language;
    i18n.language = 'de';
    try {
      const user = userEvent.setup();
      const { grid } = calendar();
      expect(within(grid).getAllByRole('columnheader').map(header => header.getAttribute('aria-label')))
        .toEqual(['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag']);
      await user.keyboard('{Home}');
      expect(within(grid).getByRole('button', { name: 'Montag, 14. Dezember 2026' })).toHaveFocus();
    } finally {
      i18n.language = english;
    }
  });

  it("starts the week on the system region's first day when the UI language names no region, and names the days in the UI language", () => {
    onSystem('en-GB');
    const { grid } = calendar();
    expect(within(grid).getAllByRole('columnheader').map(header => header.getAttribute('aria-label')))
      .toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(day('Wednesday, December 16, 2026')).toHaveFocus();
  });

  it('opens on the selected day, or on today with no due date or one it cannot read', () => {
    calendar();
    expect(day('Wednesday, December 16, 2026')).toHaveFocus();
    expect(day('Wednesday, December 16, 2026')).toHaveAttribute('tabindex', '0');
    expect(day('Thursday, December 17, 2026')).toHaveAttribute('tabindex', '-1');
  });

  it.each([null, '2026-02-30'])('opens on today for %s', value => {
    const { grid } = calendar(value);
    expect(day('Friday, December 4, 2026')).toHaveFocus();
    expect(within(grid).getAllByRole('gridcell').some(cell => cell.getAttribute('aria-selected') === 'true')).toBe(false);
  });

  it('takes no focus of its own, and holds the day the keys move from in dayRef', async () => {
    const user = userEvent.setup();
    const { dayRef } = calendar('2026-12-16', false);
    expect(document.body).toHaveFocus();
    expect(dayRef.current).toBe(day('Wednesday, December 16, 2026'));
    act(() => dayRef.current?.focus());
    await user.keyboard('{ArrowRight}');
    expect(dayRef.current).toBe(day('Thursday, December 17, 2026'));
  });

  it('moves a day, a week, to the week ends and a month with the keys, showing the month it lands in', async () => {
    const user = userEvent.setup();
    const { grid } = calendar();
    await user.keyboard('{ArrowRight}');
    expect(day('Thursday, December 17, 2026')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(day('Thursday, December 24, 2026')).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowLeft}');
    expect(day('Wednesday, December 16, 2026')).toHaveFocus();
    await user.keyboard('{Home}');
    expect(day('Sunday, December 13, 2026')).toHaveFocus();
    await user.keyboard('{End}');
    expect(day('Saturday, December 19, 2026')).toHaveFocus();
    await user.keyboard('{PageDown}');
    expect(grid).toHaveAccessibleName('January 2027');
    expect(day('Tuesday, January 19, 2027')).toHaveFocus();
    await user.keyboard('{PageUp}{PageUp}');
    expect(grid).toHaveAccessibleName('November 2026');
    expect(day('Thursday, November 19, 2026')).toHaveFocus();
    await user.keyboard('{End}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}{ArrowRight}');
    expect(grid).toHaveAccessibleName('December 2026');
    expect(day('Thursday, December 3, 2026')).toHaveFocus();
  });

  it('picks the focused day with Enter, a clicked day, and cancels with Escape', async () => {
    const user = userEvent.setup();
    const { onPick, onCancel } = calendar();
    await user.keyboard('{ArrowRight}{Enter}');
    expect(onPick).toHaveBeenLastCalledWith('2026-12-17');
    await user.click(day('Sunday, December 20, 2026'));
    expect(onPick).toHaveBeenLastCalledWith('2026-12-20');
    expect(onPick).toHaveBeenCalledTimes(2);
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("picks a day of the month beside this one on a press or with Enter, and keeps showing this month as the press lands", async () => {
    const user = userEvent.setup();
    const { grid, onPick } = calendar();
    await user.click(day('Saturday, January 2, 2027'));
    expect(onPick).toHaveBeenLastCalledWith('2027-01-02');
    expect(grid).toHaveAccessibleName('December 2026');
    expect(day('Wednesday, December 16, 2026')).toHaveAttribute('tabindex', '0');
    await user.keyboard('{Enter}');
    expect(onPick).toHaveBeenLastCalledWith('2027-01-02');
    await user.keyboard('{ArrowRight}');
    expect(grid).toHaveAccessibleName('January 2027');
    expect(day('Sunday, January 3, 2027')).toHaveFocus();
    expect(onPick).toHaveBeenCalledTimes(2);
  });

  it('moves the shown month with Previous and Next month, leaving focus on the button', async () => {
    const user = userEvent.setup();
    const { grid, onPick } = calendar();
    await user.click(screen.getByRole('button', { name: 'Previous month' }));
    expect(grid).toHaveAccessibleName('November 2026');
    expect(screen.getByRole('button', { name: 'Previous month' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    await user.click(screen.getByRole('button', { name: 'Next month' }));
    expect(grid).toHaveAccessibleName('January 2027');
    expect(onPick).not.toHaveBeenCalled();
  });

  it('picks today, tomorrow, seven days ahead for In a week, and no due date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    try {
      const user = userEvent.setup();
      const { onPick } = calendar();
      for (const name of ['Today', 'Tomorrow', 'In a week', 'No due date']) await user.click(screen.getByRole('button', { name }));
      expect(onPick.mock.calls).toEqual([['2026-12-04'], ['2026-12-05'], ['2026-12-11'], [null]]);
    } finally {
      vi.useRealTimers();
    }
  });

  /* The page's clock ticks every 30 seconds, so `now` can still name
     yesterday just after midnight or a wake from sleep. */
  it("counts a shortcut from the click's time, not from a `now` that names yesterday", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-05T00:00:30Z'));
    try {
      const user = userEvent.setup();
      const { onPick } = calendar();
      for (const name of ['Today', 'Tomorrow', 'In a week']) await user.click(screen.getByRole('button', { name }));
      expect(onPick.mock.calls).toEqual([['2026-12-05'], ['2026-12-06'], ['2026-12-12']]);
    } finally {
      vi.useRealTimers();
    }
  });
});
