import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FactoryAskCards } from './FactoryAskCards';
import { ask } from '../inbox/inboxFixtures';
import { parseLinearWrite } from '../inbox/inboxModel';
import { type LinearWrite, type FactoryAsk } from './types';

const ticket = { kind: 'ticket', team: 'ENG', priority: 1, title: 'Retry the sync', description: 'Keep retries bounded.' } as const;
const parts = { kind: 'sub_issues', team: 'ENG', parent: 'ENG-12', parts: [
  { label: 'a', title: 'Retry the fetch', description: 'At most three times.' },
  { label: 'b', title: 'Keep writes safe', description: 'Store the cursor.' },
] } satisfies LinearWrite;
const update = { kind: 'update', team: 'ENG', issue: 'ENG-12', changes: [
  { label: 'status', before: 'Todo', after: 'In Progress' }, { label: 'description', before: 'Old draft', after: 'New draft' },
  { label: 'relation', before: '', after: 'ENG-12 blocks ENG-14' },
] } satisfies LinearWrite;

function list(write: LinearWrite, answer = vi.fn(), fields: Partial<FactoryAsk> = {}) {
  return <FactoryAskCards asks={[ask('write', { kind: 'reaches_people', source: 'mcp', answerable_in: ['inbox'],
    linear_write: write, ...fields })]} onAnswer={answer} onOpenTerminal={vi.fn()} layout="rows" />;
}

describe('Linear write approval', () => {
  it('shares the full draft between cards and sends the text of the clicked copy', async () => {
    const answer = vi.fn();
    render(<>{list(ticket, answer)}{list(ticket, answer)}</>);
    const [agent, inbox] = screen.getAllByRole('article').map(card => within(card));
    expect(agent.getByText('Team: ENG · Priority: Urgent')).toBeVisible();
    expect(inbox.getByText(ticket.description)).toBeVisible();
    await userEvent.click(agent.getByRole('button', { name: 'Edit the draft' }));
    expect(agent.getByRole('textbox', { name: 'Title' })).toHaveFocus();
    await userEvent.clear(agent.getByRole('textbox', { name: 'Title' }));
    expect(inbox.getByRole('button', { name: 'Create the ticket' })).toBeDisabled();
    await userEvent.type(agent.getByRole('textbox', { name: 'Title' }), 'Edited title');
    await userEvent.type(agent.getByRole('textbox', { name: 'Description' }), '{Enter}Second line.');
    expect(inbox.getByRole('textbox', { name: 'Description' })).toHaveValue('Keep retries bounded.\nSecond line.');
    const create = inbox.getByRole('button', { name: 'Create the ticket' });
    create.focus();
    await userEvent.keyboard('{Enter}');
    expect(answer).not.toHaveBeenCalled();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', {
      decision: 'allow_once', title: 'Edited title', description: 'Keep retries bounded.\nSecond line.',
    });
  });
  it('displays every proposed part on one card, then denies the group', async () => {
    const answer = vi.fn();
    render(list(parts, answer));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Team: ENG · Issue: ENG-12')).toBeVisible();
    for (const part of parts.parts) {
      expect(screen.getByText(part.label + ' · ' + part.title)).toBeVisible();
      expect(screen.getByText(part.description)).toBeVisible();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'deny' });
  });
  it('shows both ends of every update and approves the displayed changes', async () => {
    const answer = vi.fn();
    render(list(update, answer));
    for (const change of update.changes) {
      const row = within(screen.getByText(change.after).closest('li')!);
      expect(row.getByText(change.before || 'None')).toBeVisible();
      expect(row.getByText('Before')).toBeVisible();
      expect(row.getByText('After')).toBeVisible();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Update the issue' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once' });
  });
  it.each([ticket, parts, update])('reads the full $kind projection', write => {
    expect(parseLinearWrite(write)).toEqual(write);
  });
  it('refuses an unreadable preview or an unknown change', () => {
    expect(parseLinearWrite(null)).toBeUndefined();
    expect(() => parseLinearWrite({ ...ticket, priority: null })).toThrow();
    expect(() => parseLinearWrite({ ...parts, parts: [] })).toThrow();
    expect(() => parseLinearWrite({ ...update, changes: [{ label: 'owner', before: 'a', after: 'b' }] })).toThrow();
  });
});
