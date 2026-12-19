import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { patchWorkItem } from '../workItems';
import { answeredWorkItem, workItem, workItemUuid } from './inboxFixtures';
import { WorkItemTitle, type WorkItemTitleHandle } from './WorkItemTitle';

vi.mock('../workItems', () => ({ patchWorkItem: vi.fn() }));
afterEach(() => vi.resetAllMocks());

it('saves the trimmed title once and keeps the field open with its text for Retry after a failed save', async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  let finish!: () => void;
  vi.mocked(patchWorkItem).mockRejectedValueOnce(new Error('Offline'))
    .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(answeredWorkItem(12, { title: 'Add retry' })); }));
  const { rerender } = render(<WorkItemTitle item={workItem(12, { title: 'Fix import' })} onSaved={saved} />);
  const rename = screen.getByRole('button', { name: 'Fix import' });
  expect(rename).toHaveAttribute('title', 'Rename (F2)');
  await user.click(rename);
  const field = screen.getByRole('textbox', { name: 'Work item title' });
  expect(field).toHaveFocus();
  expect(field).toHaveAccessibleDescription('Enter saves · Esc cancels');
  await user.clear(field);
  await user.type(field, '  Add retry  {Enter}');
  expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(12), { title: 'Add retry' });
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t update Fix import.');
  expect(field).toHaveValue('  Add retry  ');
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  fireEvent.keyDown(field, { key: 'Enter' });
  expect(patchWorkItem).toHaveBeenCalledTimes(2);
  expect(patchWorkItem).toHaveBeenLastCalledWith(workItemUuid(12), { title: 'Add retry' });
  expect(saved).not.toHaveBeenCalled();
  finish();
  await screen.findByRole('button', { name: 'Fix import' });
  expect(saved).toHaveBeenCalledOnce();
  rerender(<WorkItemTitle item={workItem(12, { title: 'Add retry' })} onSaved={saved} />);
  expect(screen.getByRole('heading', { name: 'Add retry' })).toBeVisible();
});

it('cancels on Escape and keeps the saved title on a blank or unchanged submission', async () => {
  const user = userEvent.setup();
  render(<WorkItemTitle item={workItem(12, { title: 'Fix import' })} />);
  for (const input of ['draft{Escape}', '   {Enter}', ' Fix import {Enter}']) {
    await user.click(screen.getByRole('button', { name: 'Fix import' }));
    const field = screen.getByRole('textbox');
    await user.clear(field);
    await user.type(field, input);
    expect(screen.getByRole('button', { name: 'Fix import' })).toHaveFocus();
    expect(screen.queryByRole('textbox')).toBeNull();
  }
  expect(patchWorkItem).not.toHaveBeenCalled();
});

it('keeps the typed draft across a refreshed snapshot and cancels back to the latest title', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<WorkItemTitle item={workItem(12)} />);
  await user.click(screen.getByRole('button'));
  const field = screen.getByRole('textbox');
  await user.clear(field);
  await user.type(field, 'My draft');
  rerender(<WorkItemTitle item={workItem(12, { title: 'Rename from another window' })} />);
  expect(field).toHaveValue('My draft');
  fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
  expect(patchWorkItem).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(screen.getByRole('heading', { name: 'Rename from another window' })).toBeVisible();
});

it("draws its actions at the row's end, leaves them out of the field's row, and opens the field from its handle", async () => {
  const handle = createRef<WorkItemTitleHandle>();
  render(<WorkItemTitle ref={handle} item={workItem(12, { title: 'Fix import' })} meta={<span>NW-1</span>}
    actions={<button type="button">More</button>} />);
  const more = screen.getByRole('button', { name: 'More' });
  expect(more.parentElement).toHaveClass('factory-wi-title__actions');
  expect(more.parentElement?.previousElementSibling).toHaveTextContent('NW-1');
  act(() => handle.current?.rename());
  const field = screen.getByRole('textbox', { name: 'Work item title' });
  expect(field).toHaveFocus();
  expect(field).toHaveValue('Fix import');
  expect(screen.queryByRole('button', { name: 'More' })).toBeNull();
});
