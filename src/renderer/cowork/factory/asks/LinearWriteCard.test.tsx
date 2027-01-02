import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { changeLocale } from '../../../lib/i18n';
import { host } from '../../../platform/host';
import { FactoryAskCard } from './FactoryAskCard';
import { FactoryAskCards } from './FactoryAskCards';
import { ask, snapshot, workItem } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { parseLinearWrite } from '../inbox/inboxModel';
import type { AnswerAsk } from '../start/ProposalStart';
import { ticketEditOn } from './askDrafts';
import { type LinearWrite, type FactoryAsk } from './types';
import { AskAnswerRefused } from './useFactoryAsks';
import { openMore, pickMore } from './askRowsTesting';

const ticket = { kind: 'ticket', team: 'ENG', priority: 1, title: 'Retry the sync', description: 'Keep retries bounded.' } as const;
const parts = { kind: 'sub_issues', team: 'ENG', priority: 2, parent: 'ENG-12', parts: [
  { label: 'a', title: 'Retry the fetch', description: 'At most three times.' },
  { label: 'b', title: 'Keep writes safe', description: 'Store the cursor.' },
] } satisfies LinearWrite;
const update = { kind: 'update', team: 'ENG', issue: 'ENG-12', changes: [
  { label: 'status', before: 'Todo', after: 'In Progress' },
  { label: 'description', before: 'Intro.\nOld draft', after: 'Intro.\nNew draft' },
  { label: 'relation', action: 'add', type: 'blocks', left: 'ENG-12', right: 'ENG-14' },
] } satisfies LinearWrite;

const CREATE = { name: 'Create the ticket' };
const EDIT = { name: 'Edit the draft' };

/* An edited ticket outlives its card and every answer to it, so each test
   that edits one names a work item of its own. */
function linearAsk(write: LinearWrite, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('write', { kind: 'reaches_people', source: 'mcp', answerable_in: ['inbox'], linear_write: write, ...fields });
}

function list(write: LinearWrite, answer: AnswerAsk = vi.fn(), fields: Partial<FactoryAsk> = {}) {
  return <FactoryAskCards asks={[linearAsk(write, fields)]} onAnswer={answer} onOpenTerminal={vi.fn()} layout="rows" />;
}

function setField(name: 'Title' | 'Description', value: string) {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
}

afterEach(() => { vi.restoreAllMocks(); });

describe('Linear write approval', () => {
  it('says the Terminal lets the call through and offers no Create while only its tab can answer', () => {
    /* A Codex hook's card turns tab-only while Codex's own Terminal prompt
       asks; the tool call then takes the card over and waits here. */
    render(list(ticket, vi.fn(), { work_item_id: 'terminal', answerable_in: ['tab'] }));
    expect(screen.getByText(/Let the call through in its Terminal; nothing reaches Linear until you approve it here\./)).toBeVisible();
    expect(screen.queryByRole('button', CREATE)).toBeNull();
  });

  it('shares the full draft between cards and sends the text of the clicked copy', async () => {
    const answer = vi.fn();
    render(<>{list(ticket, answer, { work_item_id: 'shared' })}{list(ticket, answer, { work_item_id: 'shared' })}</>);
    const [agentCard, inboxCard] = screen.getAllByRole('article');
    const [agent, inbox] = [within(agentCard), within(inboxCard)];
    expect(agent.getByText('Team: ENG · Priority: Urgent')).toBeVisible();
    expect(inbox.getByRole('textbox', { name: 'Description' })).toHaveValue(ticket.description);
    await pickMore('Edit the draft', agentCard);
    expect(agent.getByRole('textbox', { name: 'Title' })).toHaveFocus();
    await userEvent.clear(agent.getByRole('textbox', { name: 'Title' }));
    expect(inbox.getByRole('button', CREATE)).toBeDisabled();
    await userEvent.type(agent.getByRole('textbox', { name: 'Title' }), 'Edited title');
    await userEvent.type(agent.getByRole('textbox', { name: 'Description' }), '{Enter}Second line.');
    expect(inbox.getByRole('textbox', { name: 'Description' })).toHaveValue('Keep retries bounded.\nSecond line.');
    const create = inbox.getByRole('button', CREATE);
    create.focus();
    await userEvent.keyboard('{Enter}');
    expect(answer).not.toHaveBeenCalled();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', {
      decision: 'allow_once', title: 'Edited title', description: 'Keep retries bounded.\nSecond line.',
    });
  });

  it.each([false, true])('sends exactly the visible single-line title (edited description: %s)', async edited => {
    const answer = vi.fn();
    const write = { ...ticket, title: 'Retry\r\nthe\nsync', description: 'One\nTwo' };
    render(list(write, answer, { work_item_id: 'multiline-' + edited }));
    const title = screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
    expect(title).toHaveValue('Retry the sync');
    if (edited) setField('Description', 'Three\nFour');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', {
      decision: 'allow_once', title: title.value, description: edited ? 'Three\nFour' : write.description,
    });
  });

  it('ties edits to the reviewed story revision and requires a description before replacing the story', async () => {
    const answer = vi.fn();
    const opening = (story_version: number) => list({ ...ticket, story_version, replaces_story: true }, answer, { work_item_id: 'story' });
    const { rerender } = render(opening(1));
    setField('Description', '   ');
    expect(screen.getByText('An edit of the description replaces the whole User story.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeRequired();
    expect(screen.getByRole('textbox', { name: 'Description' })).toBeInvalid();
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'No ticket' })).toBeEnabled();
    setField('Description', 'Edit based on the old story.');
    rerender(opening(2));
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Edit based on the old story.');
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Use the User story’s text' }));
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue(ticket.description);
    setField('Description', 'Edit based on the latest story.');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', {
      decision: 'allow_once', title: ticket.title, description: 'Edit based on the latest story.', story_version: 2,
    });
  });

  it('displays every proposed part on one card, then denies the group', async () => {
    const answer = vi.fn();
    render(list(parts, answer));
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.getByText('Team: ENG · Priority: High')).toBeVisible();
    expect(screen.getByText('Sub-issues of ENG-12')).toBeVisible();
    expect(screen.queryByText(/^Parent:/)).toBeNull();
    for (const part of parts.parts) {
      const title = part.label + ' · ' + part.title + '.';
      const bullet = screen.getByText(title).closest('li');
      expect(bullet).toHaveTextContent(title + ' ' + part.description);
      expect(bullet?.querySelector('p')).toBeNull();
    }
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'deny' });
  });
  it('shows both ends of every update and approves the displayed changes', async () => {
    const answer = vi.fn();
    render(list(update, answer));
    for (const [before, after] of [['Todo', 'In Progress'], ['Old draft', 'New draft']]) {
      const row = within(screen.getByText(after).closest('li')!);
      expect(row.getByText(before)).toBeVisible();
      expect(row.getByText('Before')).toBeVisible();
      expect(row.getByText('After')).toBeVisible();
    }
    expect(screen.getByText('ENG-12 blocks ENG-14')).toBeVisible();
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

describe('what a Linear card shows', () => {
  it('marks the lines a description loses and gains in words, and leaves the lines around them unmarked', () => {
    render(list(update));
    const lost = screen.getByText('Old draft').closest('del');
    const gained = screen.getByText('New draft').closest('ins');
    expect(lost).toHaveTextContent(/^Removed\s*Old draft$/);
    expect(gained).toHaveTextContent(/^Added\s*New draft$/);
    const shared = screen.getAllByText('Intro.');
    expect(shared).toHaveLength(2);
    for (const line of shared) expect(line.closest('del, ins')).toBeNull();
  });

  it('reads None for the side of a change with no words', () => {
    render(list({ ...update, changes: [{ label: 'description', before: 'Drop this line.', after: '' }] }));
    expect(screen.getByText('Drop this line.').closest('del')).not.toBeNull();
    expect(screen.getByText('After').nextElementSibling).toHaveTextContent(/^None$/);
  });

  it.each([
    ['add', 'blocks', 'Added', 'ENG-12 blocks ENG-13'],
    ['add', 'related', 'Added', 'ENG-12 relates to ENG-13'],
    ['remove', 'blocks', 'Removed', 'ENG-12 blocks ENG-13'],
    ['remove', 'related', 'Removed', 'ENG-12 relates to ENG-13'],
  ] as const)('says in words that it would %s a %s link', (action, type, mark, sentence) => {
    render(list({ ...update, changes: [{ label: 'relation', action, type, left: 'ENG-12', right: 'ENG-13' }] }));
    expect(screen.getByText(mark).nextElementSibling).toHaveTextContent(sentence);
  });

  it.each([
    [{ ...ticket, team_name: 'Engineering' }, 'Team: Engineering · ENG · Priority: Urgent'],
    [{ ...parts, team_name: 'Engineering' }, 'Team: Engineering · ENG · Priority: High'],
    [{ ...update, team_name: 'Engineering' }, 'Team: Engineering · ENG · Issue: ENG-12'],
  ] satisfies [LinearWrite, string][])("names the team beside its key on the $kind card", (write, words) => {
    render(list(write));
    expect(screen.getByText(words)).toBeVisible();
  });

  it('names the agent that asks while the card is open', () => {
    render(list(update));
    expect(screen.getByRole('article').querySelector('.factory-ask__line')).toHaveTextContent(/^Build$/);
  });

  /* happy-dom does no layout, so the test gives the box its heights. */
  it('names the box of the text, and makes it a tab stop that fades where it is cut', () => {
    render(list({ ...update, changes: [
      { label: 'description', before: 'Old line.\n'.repeat(80), after: 'New line.\n'.repeat(80) }, update.changes[2],
    ] }));
    const box = within(screen.getByRole('article')).getByRole('region', { name: 'Apply these changes in Linear?' });
    expect(box).toHaveTextContent('ENG-12 blocks ENG-14');
    expect(box).not.toHaveAttribute('tabindex');
    Object.defineProperty(box, 'clientHeight', { configurable: true, value: 372 });
    Object.defineProperty(box, 'scrollHeight', { configurable: true, value: 2400 });
    fireEvent.scroll(box);
    expect(box).toHaveClass('is-cut-end');
    expect(box).toHaveAttribute('tabindex', '0');
  });
});

describe("a Linear card's keys and buttons", () => {
  it('sends the main ticket choice alone even with unsent edits', async () => {
    const answer = vi.fn();
    render(list(ticket, answer, { work_item_id: 'without-ticket' }));
    expect(screen.getByText(/Choose “No ticket” to continue to Build.*later in Properties/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    setField('Title', '');
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'No ticket' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'no_ticket' });
  });

  it('leaves the ticket choice to the person in Auto and names the actual successor', () => {
    const answer = vi.fn();
    const item = workItem(8, { mode: 'auto', work_kind: 'debug', flow_step: 'start_work' });
    render(<InboxSnapshotProvider value={snapshot({ work_items: [item] })}>
      <FactoryAskCard ask={linearAsk(ticket, { work_item_id: item.id })} workItemMode="auto"
        onAnswer={answer} onOpenTerminal={vi.fn()} announce={false} />
    </InboxSnapshotProvider>);
    expect(screen.getByText(/No ticket” to continue to Debug.*needs you in Auto/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'No ticket' })).toBeEnabled();
    expect(screen.getByRole('button', CREATE)).toBeEnabled();
    expect(answer).not.toHaveBeenCalled();
  });

  it.each([['No ticket', 'no_ticket'], ['Cancel', 'deny']])('allows %s without publishing when Linear needs setup', async (name, decision) => {
    const answer = vi.fn();
    const write = { ...ticket, create_unavailable: true };
    expect(parseLinearWrite(write)).toEqual(write);
    render(list(write, answer, { work_item_id: 'unavailable' }));
    expect(screen.getByText(/Check the Linear account and team/)).toBeVisible();
    expect(screen.queryByRole('button', CREATE)).toBeNull();
    screen.getByRole('article').focus();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(answer).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision });
  });

  it('keeps Not now on updates', async () => {
    const answer = vi.fn();
    render(list(update, answer));
    expect(screen.queryByRole('button', { name: 'No ticket' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'deny' });
  });

  it('writes nothing on Enter alone while the card has the focus, and creates the ticket on its chord', async () => {
    const answer = vi.fn();
    render(list(ticket, answer));
    screen.getByRole('article').focus();
    await userEvent.keyboard('{Enter}');
    expect(answer).not.toHaveBeenCalled();
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: ticket.description });
  });

  it.each([[false, 'Ctrl↵', 'Control+Enter', '{Control>}{Enter}{/Control}', '{Meta>}{Enter}{/Meta}'],
    [true, '⌘↵', 'Meta+Enter', '{Meta>}{Enter}{/Meta}', '{Control>}{Enter}{/Control}']] as const)(
    'shows and takes the chord of its platform alone, with a Mac: %s', async (mac, glyphs, shortcut, chord, otherChord) => {
      vi.spyOn(host, 'isMac').mockReturnValue(mac);
      const answer = vi.fn();
      render(list(update, answer));
      const button = screen.getByRole('button', { name: 'Update the issue' });
      expect(button).toHaveTextContent(glyphs);
      expect(button).toHaveAttribute('aria-keyshortcuts', shortcut);
      button.focus();
      await userEvent.keyboard(otherChord);
      expect(answer).not.toHaveBeenCalled();
      await userEvent.keyboard(chord);
      expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once' });
    });

  it("points every button at the line that names the agent's earlier ask while that ask holds the card", async () => {
    render(list(ticket, vi.fn(), { session_id: 'b1', queue_blocked: true }));
    for (const name of ['Create the ticket', 'No ticket']) {
      const button = screen.getByRole('button', { name });
      expect(button).toBeDisabled();
      expect(button).toHaveAccessibleDescription('Answer Build’s earlier ask first.');
    }
    const edit = (await openMore()).getByRole('menuitem', { name: /^Edit the draft/ });
    expect(edit).toHaveAttribute('aria-disabled', 'true');
    /* The menu says why in the item's own words. */
    expect(edit).toHaveTextContent('Edit the draftAnswer Build’s earlier ask first.');
  });

  it("goes back to the card's title and the User story's text, and sends them as the card shows them", async () => {
    const answer = vi.fn();
    render(list(ticket, answer));
    await pickMore('Edit the draft');
    setField('Title', 'My title');
    await pickMore('Use the User story’s text');
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(ticket.title);
    expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus();
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: ticket.description });
  });

  it('keeps the focus and the text of the field that sent the ticket, which takes no edits meanwhile', async () => {
    let fail: (cause: Error) => void = () => {};
    render(list(ticket, () => new Promise<void>((_, reject) => { fail = reject; }), { work_item_id: 'field' }));
    await pickMore('Edit the draft');
    setField('Title', 'My title');
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    const title = screen.getByRole('textbox', { name: 'Title' });
    expect(title).toHaveAttribute('readonly');
    expect(title).toBeEnabled();
    expect(title).toHaveFocus();
    await act(async () => fail(new Error('offline')));
    expect(screen.getByRole('alert')).toBeVisible();
    expect(title).toHaveFocus();
    expect(title).toHaveValue('My title');
    expect(title).not.toHaveAttribute('readonly');
  });

  /* A browser drops the focus of a button it disables. happy-dom keeps it, so the answer drops it here. */
  it('takes the focus after a failed Create whose button lost it', async () => {
    render(list(ticket, async () => {
      (document.activeElement as HTMLElement).blur();
      throw new Error('offline');
    }));
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('article')).toHaveFocus();
  });
});

describe("a ticket's edited text", () => {
  it("survives a new priority on the card, and the card's close and the same proposal's next opening", async () => {
    const opening = (askId: string, openedSeq: number, write: LinearWrite) => linearAsk(write,
      { ask_id: askId, opened_seq: openedSeq, session_id: 'kept', work_item_id: 'item-12', harness: 'codex_tab' });
    const cards = (asks: FactoryAsk[]) => <FactoryAskCards asks={asks} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} layout="rows" />;
    const { rerender } = render(cards([opening('hook-1', 41, ticket)]));
    await pickMore('Edit the draft');
    setField('Title', 'My title');
    setField('Description', 'Ten minutes of rewriting.');

    rerender(cards([opening('hook-1', 41, { ...ticket, priority: 3 })]));
    expect(screen.getByText('Team: ENG · Priority: Medium')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('My title');

    rerender(cards([]));
    expect(screen.queryByRole('article')).toBeNull();
    rerender(cards([opening('call-2', 44, ticket)]));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('My title');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Ten minutes of rewriting.');

    /* Other words are another proposal, so the card shows them. */
    rerender(cards([opening('call-3', 47, { ...ticket, title: 'Retry the import' })]));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Retry the import');
  });

  /* A later card with the same proposal can still show the user's edits. */
  it.each(['Create the ticket', 'No ticket'])("stays after %s is accepted, for the same proposal's next card from any session", async name => {
    const answer = vi.fn(async () => {});
    const opening = (sessionId: string, openedSeq: number) =>
      list(ticket, answer, { session_id: sessionId, work_item_id: 'sent-' + name, opened_seq: openedSeq });
    const { rerender } = render(opening('plan-1', 41));
    await pickMore('Edit the draft');
    setField('Title', 'My title');
    await userEvent.click(screen.getByRole('button', { name }));
    expect(answer).toHaveBeenCalledOnce();
    rerender(opening('plan-1', 44));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('My title');
    rerender(opening('plan-2', 47));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('My title');
  });

  it('opens the next card with the title the user turned back to, not with their older edit', async () => {
    const answer = vi.fn(async () => {});
    /* After each Create that Linear failed, the sidecar's next card has the title that Create sent. */
    const opening = (title: string, openedSeq: number) =>
      list({ ...ticket, title }, answer, { work_item_id: 'turned-back', opened_seq: openedSeq });
    const { rerender } = render(opening(ticket.title, 41));
    for (const [title, shownNext, openedSeq] of [['My title', 'My title', 44], [ticket.title, ticket.title, 47]] as const) {
      if (!screen.queryByRole('textbox', { name: 'Title' })) await pickMore('Edit the draft');
      setField('Title', title);
      await userEvent.click(screen.getByRole('button', CREATE));
      rerender(opening(shownNext, openedSeq));
    }
    expect(answer).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ title: ticket.title }));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue(ticket.title);
    expect(screen.queryByDisplayValue('My title')).toBeNull();
  });

  it.each([
    ['Title', 255, 'Use 255 characters or fewer in the title.'],
    ['Description', 65_536, 'Use 65,536 characters or fewer in the description.'],
  ] as const)('holds Create the ticket while the %s is over %i characters, and says so at the field', async (name, limit, words) => {
    render(list(ticket, vi.fn(), { work_item_id: 'limit-' + name }));
    await pickMore('Edit the draft');
    const field = screen.getByRole('textbox', { name });
    /* Python counts this character once, and a UTF-16 length counts it twice. */
    setField(name, '\u{1D4B3}'.repeat(limit));
    expect(screen.getByRole('button', CREATE)).toBeEnabled();
    expect(screen.queryByRole('alert')).toBeNull();
    setField(name, 'x'.repeat(limit + 1));
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(field).toHaveAccessibleDescription(words);
    expect(field).toBeInvalid();
  });

  it.each([['Cancel', 'deny'], ['No ticket', 'no_ticket']])('lets the owner answer a stale card with %s', async (name, decision) => {
    const answer = vi.fn().mockRejectedValueOnce(new AskAnswerRefused(409, null, null, 'linear_changed'));
    render(list(ticket, answer, { work_item_id: 'stale-' + decision }));
    setField('Description', 'An edit');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(await screen.findByRole('alert')).toHaveTextContent(/This card was out of date, so no ticket was created/);
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('An edit');
    expect(screen.queryByRole('button', CREATE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'No ticket' })).toBeEnabled();
    await userEvent.click(screen.getByRole('button', { name }));
    expect(answer).toHaveBeenCalledTimes(2);
    expect(answer).toHaveBeenLastCalledWith('write', { decision });
  });

  it('keeps Not now on a stale update', async () => {
    const answer = vi.fn().mockRejectedValueOnce(new AskAnswerRefused(409, null, null, 'linear_changed'));
    render(list(update, answer));
    await userEvent.click(screen.getByRole('button', { name: 'Update the issue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/ask the agent to show the latest draft/i);
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(answer).toHaveBeenLastCalledWith('write', { decision: 'deny' });
  });

  it.each([
    [422, 'linear_text_refused', /Shorten it, or take out anything that looks like a password or a key/],
    [409, 'page_file_link', /The User story’s file is a link, so Cowork can’t save this text to it\./],
  ] as const)('stays in the form after a %i %s, whose message says what to do', async (status, reason, words) => {
    render(list(ticket, async () => { throw new AskAnswerRefused(status, null, null, reason); }, { work_item_id: reason }));
    await pickMore('Edit the draft');
    setField('Description', 'Rotate the old token first.');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Rotate the old token first.');
    expect(screen.getByRole('button', CREATE)).toBeEnabled();
  });
});

/* The card's description is the User story's text, which moves while the
   card is open: a save on the page changes the card's text and version. */
describe("a ticket's card whose User story changes", () => {
  const story = (description: string, version: number): LinearWrite => ({ ...ticket, description, story_version: version });
  const BEHIND = 'The User story changed while you edited, and your text doesn’t have that change. Choose the text for the ticket.';
  const SAVES = 'An edit of the description saves to the User story.';
  const REPLACES = 'An edit of the description replaces the whole User story.';
  const EMPTY = 'The User story is empty. Add its text here or on the work item’s page.';

  it('shows the new text and names its version in the answer while the user has edited nothing', async () => {
    const answer = vi.fn();
    const { rerender } = render(list(story('First text.', 3), answer, { work_item_id: 'follows' }));
    rerender(list(story('Second text.', 4), answer, { work_item_id: 'follows' }));
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Second text.');
    expect(screen.queryByRole('alert')).toBeNull();
    /* Nothing is edited, so no line speaks of an edit. */
    expect(screen.queryByText(SAVES)).toBeNull();
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: 'Second text.', story_version: 4 });
  });

  it('says that an edit saves to the User story, and takes its new text into an open form whose description is untouched', async () => {
    const answer = vi.fn();
    const { rerender } = render(list(story('First text.', 3), answer, { work_item_id: 'untouched' }));
    await pickMore('Edit the draft');
    expect(screen.getByText(SAVES)).toBeVisible();
    expect(screen.queryByText(REPLACES)).toBeNull();
    setField('Title', 'My title');
    rerender(list(story('Second text.', 4), answer, { work_item_id: 'untouched' }));
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('My title');
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Second text.');
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: 'My title', description: 'Second text.', story_version: 4 });
  });

  it('says that an edit replaces the whole User story as soon as the edit opens, where the card shows the signed plan alone', async () => {
    render(list({ ...ticket, description: 'The signed plan.', story_version: 3, replaces_story: true }, vi.fn(), { work_item_id: 'replaces' }));
    expect(screen.queryByText(REPLACES)).toBeNull();
    await pickMore('Edit the draft');
    expect(screen.getByText(REPLACES)).toBeVisible();
    expect(screen.queryByText(SAVES)).toBeNull();
  });

  it("keeps the user's own text, says the User story changed, and holds Create until they keep that text", async () => {
    const answer = vi.fn();
    const { rerender } = render(list(story('First text.', 3), answer, { work_item_id: 'keeps' }));
    await pickMore('Edit the draft');
    setField('Description', 'My text.');
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(list(story('Second text.', 4), answer, { work_item_id: 'keeps' }));
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('My text.');
    expect(screen.getByRole('alert')).toHaveTextContent(BEHIND);
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    /* More typing is no choice between the two texts. */
    setField('Description', 'My longer text.');
    expect(screen.getByRole('alert')).toHaveTextContent(BEHIND);
    await userEvent.click(screen.getByRole('button', { name: 'Keep my text' }));
    expect(screen.queryByRole('alert')).toBeNull();
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: 'My longer text.', story_version: 4 });
  });

  it("takes the User story's text over the user's on their click, and says so again for the next change", async () => {
    const answer = vi.fn();
    const { rerender } = render(list(story('First text.', 3), answer, { work_item_id: 'takes' }));
    await pickMore('Edit the draft');
    setField('Description', 'My text.');
    rerender(list(story('Second text.', 4), answer, { work_item_id: 'takes' }));
    await userEvent.click(screen.getByRole('button', { name: 'Keep my text' }));
    rerender(list(story('Third text.', 5), answer, { work_item_id: 'takes' }));
    expect(screen.getByRole('alert')).toHaveTextContent(BEHIND);
    await userEvent.click(screen.getByRole('button', { name: 'Use the User story’s text' }));
    expect(screen.getByRole('textbox', { name: 'Description' })).toHaveValue('Third text.');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: 'Third text.', story_version: 5 });
  });

  it('holds Create while the description is blank, which the sidecar takes for no ticket', async () => {
    render(list(story('First text.', 3), vi.fn(), { work_item_id: 'blank' }));
    await pickMore('Edit the draft');
    setField('Description', '  ');
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    /* The User story holds text, so the card doesn't call it empty. */
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it('says that the User story is empty while that holds Create, and creates the ticket from the text typed on the card', async () => {
    const answer = vi.fn();
    const { rerender } = render(list(story('First text.', 3), answer, { work_item_id: 'emptied' }));
    expect(screen.queryByText(EMPTY)).toBeNull();
    rerender(list(story('', 4), answer, { work_item_id: 'emptied' }));
    expect(screen.getByText(EMPTY)).toBeVisible();
    expect(screen.getByRole('button', CREATE)).toBeDisabled();
    expect(screen.getByRole('button', CREATE)).toHaveAccessibleDescription(EMPTY);
    await pickMore('Edit the draft');
    expect(screen.getByText(EMPTY)).toBeVisible();
    setField('Description', 'My text.');
    expect(screen.queryByText(EMPTY)).toBeNull();
    /* The User story is still empty once the user clears their own text. */
    setField('Description', '');
    expect(screen.getByText(EMPTY)).toBeVisible();
    setField('Description', 'My text.');
    await userEvent.click(screen.getByRole('button', CREATE));
    expect(answer).toHaveBeenCalledExactlyOnceWith('write', { decision: 'allow_once', title: ticket.title, description: 'My text.', story_version: 4 });
  });

  it('asks for no text on a card with an empty User story that takes no answer', () => {
    render(list(story('', 3), vi.fn(), { work_item_id: 'empty-tab', answerable_in: ['tab'] }));
    expect(screen.queryByRole('button', CREATE)).toBeNull();
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it.each([
    ['an untouched description', { description: 'First text.' }, { description: 'Second text.', behind: false }],
    ['the text the page now holds', { description: 'Second text.' }, { description: 'Second text.', behind: false }],
    ["the user's own text", { description: 'My text.' }, { description: 'My text.', behind: true }],
  ])('draws %s over a changed User story', (_label, edit, shown) => {
    expect(ticketEditOn({ title: 'My title', from: 'First text.', ...edit }, 'Second text.')).toEqual({ title: 'My title', ...shown });
  });
});

describe('a closed Linear ask', () => {
  const closed = (write: LinearWrite, fields: Partial<FactoryAsk>) => linearAsk(write, { summary: 'Update the Linear issue', state: 'answered',
    answered_in: 'inbox', answered_at: '2026-12-16T11:05:00Z', closed_at: '2026-12-16T11:05:00Z', ...fields });
  const row = (closedAsk: FactoryAsk) => render(<div role="list"><FactoryAskCard layout="history" ask={closedAsk}
    onAnswer={vi.fn()} onOpenTerminal={vi.fn()} announce={false} /></div>);
  const chip = () => screen.getByRole('listitem').querySelector('.factory-answer__chip');

  /* This window closes its own answer as allow_once or deny, before it reads the sidecar's decision. */
  it.each([
    ['create_ticket', ticket, 'Ticket approved', 'go'], ['create_sub_issues', parts, 'Sub-issues approved', 'go'],
    ['update_issue', update, 'Update approved', 'go'], ['allow_once', update, 'Update approved', 'go'],
    ['no_ticket', ticket, 'No ticket', 'go'], ['not_now', ticket, 'Not now', 'held'], ['deny', ticket, 'Not now', 'held'],
  ] as const)('reads its decision %s in the History in its own words and color', (decision, write, words, tone) => {
    row(closed(write, { decision }));
    expect(chip()).toHaveTextContent(new RegExp(`^${words}$`));
    expect(chip()).toHaveClass('factory-answer__chip--' + tone);
  });

  it.each([
    ['create_ticket', ticket, 'Ticket approved by you'], ['create_sub_issues', parts, 'Sub-issues approved by you'],
    ['update_issue', update, 'Update approved by you'], ['no_ticket', ticket, 'You chose No ticket'], ['not_now', ticket, 'You chose Not now'],
  ] as const)('reads its decision %s on its card as who decided what', (decision, write, words) => {
    render(<FactoryAskCard ask={closed(write, { decision })} agent="Build" onAnswer={vi.fn()} onOpenTerminal={vi.fn()} announce={false} />);
    expect(screen.getByRole('article').querySelector('.factory-ask__line')).toHaveTextContent('Build · ' + words);
  });

  it('says that its agent withdrew it, where an engine ask names the engine', () => {
    row(closed(update, { state: 'withdrawn', decision: null, withdrawal_reason: 'Agent withdrew the request' }));
    expect(chip()).toHaveTextContent('The agent withdrew the request');
  });

  it("asks the card's question in the window's language, not in the sidecar's English summary", async () => {
    await act(() => changeLocale('de'));
    try {
      row(closed(update, { decision: 'update_issue' }));
      const question = screen.getByRole('listitem').querySelector('.factory-answer__question');
      expect(question).toHaveTextContent('Diese Änderungen in Linear übernehmen?');
      expect(question).toHaveAttribute('title', 'Diese Änderungen in Linear übernehmen?');
    } finally {
      await act(() => changeLocale('en'));
    }
  });

  it('shows the published text in Details, to read and not to edit', async () => {
    row(closed({ ...ticket, published: { title: 'My title', description: 'My own words.' } }, { decision: 'create_ticket' }));
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
    const details = within(await screen.findByRole('dialog'));
    expect(details.getByText('My title')).toBeVisible();
    expect(details.getByText('My own words.')).toBeVisible();
    expect(details.queryByText(ticket.title)).toBeNull();
    expect(details.queryByRole('textbox')).toBeNull();
    expect(details.queryByRole('button', EDIT)).toBeNull();
    expect(details.queryByText(/needs you/)).toBeNull();
  });

  it('shows every part or change in Details', async () => {
    row(closed(parts, { decision: 'create_sub_issues' }));
    await userEvent.click(screen.getByRole('button', { name: /^Details/ }));
    const details = within(await screen.findByRole('dialog'));
    expect(details.getByText('Sub-issues of ENG-12')).toBeVisible();
    expect(details.getAllByRole('listitem').map(row => row.textContent)).toEqual(
      parts.parts.map(part => part.label + ' · ' + part.title + '. ' + part.description),
    );
  });
});
