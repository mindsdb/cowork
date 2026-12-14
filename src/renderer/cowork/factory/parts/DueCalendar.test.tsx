import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../lib/i18n';
import { DueCalendar } from './DueCalendar';

/* Friday 4 December 2026, at noon on the tests' UTC clock. */
const NOW = Date.parse('2026-12-04T12:00:00Z');

function calendar(value: string | null = '2026-12-16', focusOnMount = true) {
  const onPick = vi.fn();
  const onCancel = vi.fn();
  render(<DueCalendar value={value} now={NOW} onPick={onPick} onCancel={onCancel} focusOnMount={focusOnMount} />);
  return { onPick, onCancel, grid: screen.getByRole('grid') };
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
    expect(within(grid).getAllByRole('button')).toHaveLength(31);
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

  it('leaves focus alone unless asked to take it', () => {
    calendar('2026-12-16', false);
    expect(document.body).toHaveFocus();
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

  it('picks today, tomorrow, seven days ahead for Next week, and no due date', async () => {
    const user = userEvent.setup();
    const { onPick } = calendar();
    for (const name of ['Today', 'Tomorrow', 'Next week', 'No due date']) await user.click(screen.getByRole('button', { name }));
    expect(onPick.mock.calls).toEqual([['2026-12-04'], ['2026-12-05'], ['2026-12-11'], [null]]);
  });
});
