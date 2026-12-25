import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  expect(rename).toHaveAttribute('title', 'Fix import\nRename (F2)');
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

/* A source's title can arrive while the field is open. */
it('sends nothing for an untouched field after the title changed underneath', async () => {
  const user = userEvent.setup();
  const { rerender } = render(<WorkItemTitle item={workItem(12, { title: 'Fix ENG-1234' })} />);
  await user.click(screen.getByRole('button', { name: 'Fix ENG-1234' }));
  rerender(<WorkItemTitle item={workItem(12, { title: 'Login fails on Safari' })} />);
  expect(screen.getByRole('textbox')).toHaveValue('Fix ENG-1234');
  await user.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: 'Login fails on Safari' })).toHaveFocus();
  expect(patchWorkItem).not.toHaveBeenCalled();
});

it.each(['Fix the login', 'Login fails on Safari'])('saves an edited draft after the title changed underneath, even one that equals the new title (%s)', async (typed) => {
  const user = userEvent.setup();
  vi.mocked(patchWorkItem).mockResolvedValue(answeredWorkItem(12, { title: typed }));
  const { rerender } = render(<WorkItemTitle item={workItem(12, { title: 'Fix ENG-1234' })} />);
  await user.click(screen.getByRole('button', { name: 'Fix ENG-1234' }));
  await user.clear(screen.getByRole('textbox'));
  await user.type(screen.getByRole('textbox'), typed);
  rerender(<WorkItemTitle item={workItem(12, { title: 'Login fails on Safari' })} />);
  await user.keyboard('{Enter}');
  expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(12), { title: typed });
});

it("draws its actions at the row's end, keeps them and the meta beside the field, and opens the field from its handle", async () => {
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
  /* R10-Edit-Line: the field and its hint in their column, then the ticket
     and the state, then the same buttons, in the title's row. */
  const column = field.parentElement!;
  expect(column).toHaveClass('factory-wi-title__field');
  expect([...column.children].map(part => part.className)).toEqual([expect.stringContaining('field-input'), 'factory-wi-title__hint']);
  const titleRow = column.parentElement!;
  expect(titleRow).toHaveClass('factory-wi-title', 'factory-wi-title--editing');
  expect([...titleRow.children]).toEqual([column, screen.getByText('NW-1'), more.parentElement]);
  expect(screen.getByRole('button', { name: 'More' })).toBe(more);
});

/* happy-dom does no layout, so lock the rules: the column is about 560px
   and gives way in a narrow page, and the row stays a row, its parts in line
   with the field's words. */
it("lays the field's column out about 560px wide in the title's row while editing", () => {
  const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) => {
    const found = [...css.matchAll(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
    expect(found, selector).toHaveLength(1);
    return found[0][1];
  };
  const field = rule('.factory-wi-title__field');
  expect(field).toMatch(/\bflex: 0 1 560px;/);
  expect(field).toMatch(/\bmin-width: 0;/);
  expect(field).toMatch(/\bflex-direction: column;/);
  const editing = rule('.factory-wi-title--editing');
  expect(editing).toMatch(/\balign-items: baseline;/);
  /* The row keeps its direction and its padding, so the buttons end where they do while the title shows. */
  expect(editing).not.toMatch(/flex-direction|padding/);
  expect(rule('.factory-wi-title')).toMatch(/\bdisplay: flex;/);
  expect(css.match(/[^\n{}]*\.factory-wi-title--editing[^\n{}]*\{/g)).toEqual(['.factory-wi-title--editing {']);
});

/* The title row shows two lines of a long title, so its tooltip reads the
   whole title, and Rename (F2) opens the whole title in the field. */
it('reads a long title whole in its tooltip and opens it whole in the field', async () => {
  const user = userEvent.setup();
  const long = 'Verify two independent behaviors of the disposable factory-sample: '.repeat(4).trim();
  render(<WorkItemTitle item={workItem(12, { title: long })} />);
  const rename = screen.getByRole('button', { name: long });
  expect(rename).toHaveAttribute('title', `${long}\nRename (F2)`);
  await user.click(rename);
  expect(screen.getByRole('textbox', { name: 'Work item title' })).toHaveValue(long);
});
