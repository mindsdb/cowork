import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { RemindLaterMenu, libraryRemindTimes } from './RemindLaterMenu';

afterEach(() => vi.useRealTimers());

it('lists the four local times, then custom, and sets the selected time from the keyboard', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 28, 8));
  const onPick = vi.fn();
  render(<RemindLaterMenu anchor={null} choices={libraryRemindTimes} onClose={vi.fn()} onPick={onPick} />);
  const menu = await screen.findByRole('menu', { name: 'Remind me later' });
  const rows = within(menu).getAllByRole('menuitem');
  expect(rows).toHaveLength(5);
  for (const [i, expected] of [
    /Later today.*6\s?PM/i, /Tomorrow.*Sun.*9\s?AM/i, /Monday.*Nov.*30.*9\s?AM/i,
    /In a week.*Sat.*Dec.*5.*9\s?AM/i, /Pick a date and time…/,
  ].entries()) expect(rows[i]).toHaveAccessibleName(expected);
  act(() => rows[0].focus());
  await userEvent.keyboard('{ArrowDown}{Enter}');
  expect(onPick).toHaveBeenCalledExactlyOnceWith(new Date(2026, 10, 29, 9));
});

it('keeps both Tomorrow and Monday on a Sunday, though each names Monday 9 AM', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 20, 10));
  render(<RemindLaterMenu anchor={null} choices={libraryRemindTimes} onClose={vi.fn()} onPick={vi.fn()} />);
  const rows = within(await screen.findByRole('menu', { name: 'Remind me later' })).getAllByRole('menuitem');
  expect(rows).toHaveLength(5);
  expect(rows[1]).toHaveAccessibleName(/Tomorrow.*Mon.*9\s?AM/i);
  expect(rows[2]).toHaveAccessibleName(/Monday.*Dec.*21.*9\s?AM/i);
});

it('keeps the caller’s choice order and omits elapsed Later today', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 28, 18));
  const onClose = vi.fn();
  render(<RemindLaterMenu anchor={null} choices={['inAWeek', 'laterToday', 'monday']} onClose={onClose} onPick={vi.fn()} />);
  const rows = await screen.findAllByRole('menuitem');
  expect(rows.map(row => row.textContent)).toEqual([expect.stringContaining('In a week'), expect.stringContaining('Monday'), 'Pick a date and time…']);
  await userEvent.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledOnce();
});

it('only submits a future custom date and time through the dialog', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 6, 13));
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<RemindLaterMenu anchor={null} choices={libraryRemindTimes} onClose={onClose} onPick={onPick} />);
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Pick a date and time…' }));
  const dialog = await screen.findByRole('dialog', { name: 'Pick a date and time…' });
  fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-06' } });
  const time = within(dialog).getByLabelText('Time');
  const submit = within(dialog).getByRole('button', { name: 'Set reminder' });
  fireEvent.change(time, { target: { value: '13:00' } });
  expect(submit).toBeDisabled();
  expect(within(dialog).getByRole('alert')).toHaveTextContent('in the future');
  fireEvent.change(time, { target: { value: '13:02' } });
  await userEvent.click(submit);
  expect(onPick).toHaveBeenCalledExactlyOnceWith(new Date(2026, 11, 6, 13, 2));
  expect(onClose).not.toHaveBeenCalled();
});

/* The menu as a caller mounts it: a pick or a close unmounts it. */
function OpenMenu({ anchor }: { anchor: HTMLElement }) {
  const [open, setOpen] = useState(true);
  return open ? <RemindLaterMenu anchor={anchor} choices={libraryRemindTimes} onClose={() => setOpen(false)} onPick={() => setOpen(false)} /> : null;
}

it.each([['a pick', '{ArrowDown}{Enter}'], ['Escape', '{Escape}']])('returns focus to the row it opened from after %s, though Tab skips the row', async (_, keys) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 28, 8));
  render(<><button type="button">Earlier</button><div role="listitem" tabIndex={-1}>Row</div></>);
  act(() => screen.getByRole('button', { name: 'Earlier' }).focus());
  const row = screen.getByRole('listitem');
  act(() => row.focus());
  render(<OpenMenu anchor={row} />);
  act(() => screen.getAllByRole('menuitem')[0].focus());
  await userEvent.keyboard(keys);
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(row));
});
