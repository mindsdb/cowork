import { readFileSync } from 'node:fs';
import { CHORD_PLATFORMS, runOn } from '../../../../../tests/helpers/chordPlatforms';
import { join } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import { agent, ask, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries } from '../inbox/inboxModel';
import { changeTitles, priorityMove } from './changeCard';
import { resetChangeUndosForTests } from './changeUndo';
import { CoordinatorChangeCard, WorkItemChangeReceipts } from './CoordinatorChangeCard';
import type { FactoryAsk, WorkItemChange } from './types';
import { AskAnswerRefused } from './useFactoryAsks';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
afterEach(() => {
  vi.resetAllMocks();
  resetChangeUndosForTests();
});

const LOGIN = workItemUuid(12);
const CI = workItemUuid(13);
/* Three work items in progress, each with a working agent: 13 and 14 at high
   priority, then 12 at medium. */
const items = [
  workItem(12, { title: 'Fix the flaky login test', priority: 3, session_ids: ['build-12'] }),
  workItem(13, { title: 'Retry flaky CI jobs', priority: 2, session_ids: ['build-13'] }),
  workItem(14, { title: 'Add retry to the sync job', priority: 2, session_ids: ['build-14'] }),
];
const working = items.map(item => agent(item.session_ids[0], item.id));
const entries = buildEntries(snapshot({ work_items: items, sessions: working }));
const titleOf = changeTitles(items);

/* One row of the card, by its action. */
type ChangeRow<A extends WorkItemChange['action']> = Extract<WorkItemChange, { action: A }>;
const answerFields = { outcome: null, refusal: null, undo: false, title: null } as const;
const raise: ChangeRow<'set_priority'> = {
  ...answerFields, action: 'set_priority', work_item_id: LOGIN, value: 2, reason: 'It blocks the release.', selected: true,
  target_id: null, target_title: null, before: null,
};
const combine: ChangeRow<'combine'> = {
  ...answerFields, action: 'combine', work_item_id: CI, target_id: LOGIN, value: null, reason: 'Same failure.', selected: false,
  target_title: null, before: null,
};
const kind: ChangeRow<'set_kind'> = {
  ...answerFields, action: 'set_kind', work_item_id: workItemUuid(14), value: 'debug', reason: 'It is a bug hunt.', selected: true,
  target_id: null, target_title: null, before: null,
};

function card(changes: WorkItemChange[], fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('change/1', {
    kind: 'work_item_change', session_id: 'coord-1', agent_name: 'alpha coordinator', summary: 'Plan', answerable_in: ['inbox'],
    changes, ...fields,
  });
}

function renderCard(shown: FactoryAsk, onAnswer = vi.fn(async () => {}), coordinatorEnded = false) {
  const view = render(<CoordinatorChangeCard ask={shown} onAnswer={onAnswer} titleOf={titleOf} entries={entries}
    coordinatorEnded={coordinatorEnded} />);
  return {
    ...view, onAnswer,
    show: (next: FactoryAsk) => view.rerender(<CoordinatorChangeCard ask={next} onAnswer={onAnswer} titleOf={titleOf} entries={entries}
      coordinatorEnded={coordinatorEnded} />),
  };
}

const apply = () => screen.getByRole('button', { name: 'Apply selected' });
const raiseBox = () => screen.getByRole('checkbox', { name: 'Make Fix the flaky login test high priority' });
const combineBox = () => screen.getByRole('checkbox', { name: 'Combine Retry flaky CI jobs into Fix the flaky login test' });

/* An answered card: the priority row applied with Undo, the combine row
   refused, and the kind row left unticked. */
function answered(fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return card([
    { ...raise, outcome: 'applied', undo: true, before: 3 },
    { ...combine, selected: true, outcome: 'refused', refusal: 'combine_unavailable' },
    { ...kind, selected: false, outcome: 'skipped' },
  ], { state: 'answered', answered_at: new Date().toISOString(), undo_available: [0], ...fields });
}

function patchAnswer(status: number, body: unknown) {
  vi.mocked(authFetch).mockResolvedValue(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}

describe('before Apply', () => {
  it("ticks each row as the coordinator chose, says what it does, and applies the ticked rows", async () => {
    const { onAnswer } = renderCard(card([raise, combine]));
    const group = screen.getByRole('group', { name: 'Changes the coordinator proposes' });
    expect(within(group).getByRole('heading', { name: 'Changes · Needs you' })).toBeVisible();
    expect(raiseBox()).toBeChecked();
    expect(combineBox()).not.toBeChecked();
    /* Work item 12 sits under work item 13 and 14 at medium priority, and high priority puts it first. */
    expect(raiseBox()).toHaveAccessibleDescription('It moves to the top of In progress.');
    expect(combineBox()).toHaveAccessibleDescription('Its notes, agents and PRs move over.');
    expect(screen.queryByText('The coordinator ended. You can still apply these changes.')).toBeNull();
    expect(apply()).toHaveAttribute('aria-keyshortcuts', 'Control+Enter');
    expect(apply()).toHaveTextContent('Apply selectedCtrl+↵');
    await userEvent.click(apply());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('change/1', { items: [{ index: 0, apply: true }, { index: 1, apply: false }] });
  });

  it('keeps an all-unticked card unticked, with Apply selected off until a tick', async () => {
    const { onAnswer } = renderCard(card([{ ...raise, selected: false }, combine]));
    expect(raiseBox()).not.toBeChecked();
    expect(combineBox()).not.toBeChecked();
    expect(apply()).toBeDisabled();
    fireEvent.keyDown(raiseBox(), { key: 'Enter', ctrlKey: true });
    expect(onAnswer).not.toHaveBeenCalled();
    await userEvent.click(combineBox());
    expect(apply()).toBeEnabled();
    await userEvent.click(apply());
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('change/1', { items: [{ index: 0, apply: false }, { index: 1, apply: true }] });
  });

  it.each(CHORD_PLATFORMS)('applies the ticked rows on $hint on $name, and not on the other key’s Enter or a held key', async platform => {
    runOn(platform);
    const { onAnswer } = renderCard(card([raise, combine]));
    expect(apply()).toHaveTextContent('Apply selected' + platform.hint);
    expect(apply()).toHaveAttribute('aria-keyshortcuts', platform.aria);
    fireEvent.keyDown(combineBox(), { key: 'Enter', ...platform.otherChord });
    fireEvent.keyDown(combineBox(), { key: 'Enter', ...platform.chord, repeat: true });
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.keyDown(combineBox(), { key: 'Enter', ...platform.chord });
    await waitFor(() => expect(onAnswer).toHaveBeenCalledExactlyOnceWith('change/1',
      { items: [{ index: 0, apply: true }, { index: 1, apply: false }] }));
  });

  it('sends every row unapplied on Dismiss, and shows nothing once the card closes', async () => {
    const { onAnswer, show, container } = renderCard(card([raise, combine]));
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('change/1', { items: [{ index: 0, apply: false }, { index: 1, apply: false }] });
    show(card([raise, combine], { state: 'answered' }));
    expect(container).toBeEmptyDOMElement();
  });

  it("draws the card again when it gained a row, keeps the user's ticks, and waits for another click", async () => {
    const onAnswer = vi.fn(async () => {});
    onAnswer.mockRejectedValueOnce(new AskAnswerRefused(409, null, null, 'card_changed'));
    const { show } = renderCard(card([raise, combine]), onAnswer);
    await userEvent.click(combineBox());
    await userEvent.click(raiseBox());
    await userEvent.click(apply());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The coordinator added a change since you looked. Check the list, then apply again.');
    show(card([raise, combine, kind]));
    expect(raiseBox()).not.toBeChecked();
    expect(combineBox()).toBeChecked();
    /* The new row takes the coordinator's own tick. */
    const kindBox = screen.getByRole('checkbox', { name: 'Change Add retry to the sync job to Debug' });
    expect(kindBox).toBeChecked();
    expect(kindBox).toHaveAccessibleDescription('Its next agents follow the Debug flow.');
    expect(onAnswer).toHaveBeenCalledOnce();
    await userEvent.click(apply());
    expect(onAnswer).toHaveBeenLastCalledWith('change/1',
      { items: [{ index: 0, apply: false }, { index: 1, apply: true }, { index: 2, apply: true }] });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says a send that failed in the plain words, and offers Apply selected again', async () => {
    const onAnswer = vi.fn(async () => {});
    onAnswer.mockRejectedValueOnce(new Error('offline'));
    renderCard(card([raise]), onAnswer);
    await userEvent.click(apply());
    expect(await screen.findByRole('alert')).toHaveTextContent('Cowork could not send your answer.');
    expect(apply()).toBeEnabled();
  });

  it('says the coordinator ended, and still applies', async () => {
    const { onAnswer } = renderCard(card([raise]), undefined, true);
    expect(screen.getByText('The coordinator ended. You can still apply these changes.')).toBeVisible();
    await userEvent.click(apply());
    expect(onAnswer).toHaveBeenCalledOnce();
  });

  it('keeps the rows while the results come, then moves focus to them', async () => {
    const { show } = renderCard(card([raise, combine]));
    await userEvent.click(apply());
    show(card([raise, combine], { state: 'answered' }));
    expect(raiseBox()).toHaveAttribute('aria-disabled', 'true');
    expect(apply()).toHaveAttribute('aria-busy', 'true');
    show(answered());
    const results = screen.getByRole('group', { name: 'Changes applied' });
    expect(results).toHaveFocus();
  });
});

describe('after Apply', () => {
  it('counts the applied rows of the ticked ones, and words each row by its result', () => {
    renderCard(answered());
    const results = screen.getByRole('group', { name: 'Changes applied' });
    expect(within(results).getByRole('heading', { name: 'Applied, 1 of 2' })).toBeVisible();
    const [applied, refused, skipped] = within(results).getAllByRole('listitem');
    expect(applied).toHaveTextContent('Made Fix the flaky login test high priorityApplied just now · Undo');
    expect(within(applied).getByRole('button', { name: 'Undo: Made Fix the flaky login test high priority' })).toBeVisible();
    expect(refused).toHaveTextContent('Couldn’t combine Retry flaky CI jobs into Fix the flaky login testCombine isn’t available yet.');
    expect(skipped).toHaveTextContent('Change Add retry to the sync job to DebugSkipped');
    expect(skipped).toHaveAttribute('data-outcome', 'skipped');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it("offers Undo only while the snapshot says the field still holds the applied value", () => {
    renderCard(answered({ undo_available: [], answered_at: new Date(Date.now() - 5 * 60_000).toISOString() }));
    const [applied] = screen.getAllByRole('listitem');
    expect(applied).toHaveTextContent('Made Fix the flaky login test high priorityApplied 5 min ago');
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('sends the earlier priority back on Undo, and both copies of the row say it is undone', async () => {
    patchAnswer(200, items[0]);
    render(<>
      <CoordinatorChangeCard ask={answered()} onAnswer={vi.fn()} titleOf={titleOf} entries={entries} coordinatorEnded={false} />
      <WorkItemChangeReceipts cards={[answered()]} workItemId={LOGIN} />
    </>);
    const receipt = screen.getByRole('group', { name: 'The coordinator’s change' });
    expect(receipt).toHaveTextContent('The coordinator made this high priorityApplied just now · Undo');
    const cardUndo = screen.getByRole('button', { name: 'Undo: Made Fix the flaky login test high priority' });
    expect(within(receipt).getByRole('button', { name: 'Undo: The coordinator made this high priority' })).toBeVisible();
    await userEvent.click(cardUndo);
    await waitFor(() => expect(screen.getAllByText('Undone just now. It’s medium priority again.')).toHaveLength(2));
    expect(authFetch).toHaveBeenCalledExactlyOnceWith(`http://localhost/api/v1/factory/work-items/${LOGIN}`, expect.objectContaining({
      method: 'PATCH', body: JSON.stringify({ priority: 3 }),
    }));
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
    /* The row keeps its words and the heading its count; its check turns to the grey undo arrow. */
    const [row] = within(screen.getByRole('group', { name: 'Changes applied' })).getAllByRole('listitem');
    expect(row).toHaveTextContent(/^Made Fix the flaky login test high priority/);
    expect(row).toHaveAttribute('data-undone', 'true');
    expect(receipt).toHaveAttribute('data-undone', 'true');
    expect(screen.getByRole('heading', { name: 'Applied, 1 of 2' })).toBeVisible();
    /* The focus the Undo button had lands on its row's line. */
    expect(cardUndo).not.toBeInTheDocument();
    expect(document.activeElement).toHaveTextContent('Undone just now. It’s medium priority again.');
  });

  it('words a refused kind row as the board does, with the PATCH’s own reason', () => {
    renderCard(card([
      { ...raise, outcome: 'applied', undo: true, before: 3 },
      { ...kind, outcome: 'refused', refusal: 'work_kind_fixed' },
    ], { state: 'answered', answered_at: new Date().toISOString(), undo_available: [0] }));
    const [, refused] = screen.getAllByRole('listitem');
    expect(refused).toHaveTextContent('Couldn’t change Add retry to the sync job to DebugThe kind of work can no longer change.');
  });

  it("restores no kind on a kind's Undo, and says why when the kind became fixed", async () => {
    patchAnswer(409, { error: 'work_kind_fixed' });
    render(<WorkItemChangeReceipts cards={[appliedKind()]} workItemId={workItemUuid(14)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Undo: The coordinator changed this to Debug' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The kind of work can no longer change.');
    expect(authFetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ body: JSON.stringify({ work_kind: null }) }));
    expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  });

  it('keeps Undo after an Undo that got no answer', async () => {
    vi.mocked(authFetch).mockRejectedValue(new TypeError('Failed to fetch'));
    renderCard(answered());
    await userEvent.click(screen.getByRole('button', { name: 'Undo: Made Fix the flaky login test high priority' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t undo it. Try again.');
    expect(screen.getByRole('button', { name: 'Undo: Made Fix the flaky login test high priority' })).toBeVisible();
  });
});

/* An answered card whose one row changed work item 14's kind to Debug from no kind. */
function appliedKind(): FactoryAsk {
  return card([{ ...kind, outcome: 'applied', undo: true, before: null }],
    { state: 'answered', answered_at: new Date().toISOString(), undo_available: [0] });
}

describe("the work item page's Undo", () => {
  it("lists only this work item's applied rows whose Undo still shows", () => {
    const { container } = render(<WorkItemChangeReceipts cards={[answered()]} workItemId={CI} />);
    expect(container.textContent).toBe('');
    render(<WorkItemChangeReceipts cards={[answered({ undo_available: [] })]} workItemId={LOGIN} />);
    expect(screen.queryByRole('group', { name: 'The coordinator’s change' })).toBeNull();
  });

  it('says the kind is gone again after an Undo that cleared it', async () => {
    patchAnswer(200, items[2]);
    render(<WorkItemChangeReceipts cards={[appliedKind()]} workItemId={workItemUuid(14)} />);
    await userEvent.click(screen.getByRole('button', { name: 'Undo: The coordinator changed this to Debug' }));
    expect(await screen.findByText('Undone just now. It has no kind again.')).toBeVisible();
  });

  /* C-Change-WorkItem: the receipt fits its words, about 304px, where the
     column's stretch made it span the stage row's 1049px. happy-dom does no
     layout, so lock the rules, and the box's own values beside them. */
  it('fits each receipt to its words, up to the column, with the box unchanged', () => {
    const css = readFileSync(join(__dirname, 'change-card.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => {
      const found = [...css.matchAll(new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'g'))];
      expect(found, selector).toHaveLength(1);
      return new Map(found[0][1].split(';').map(part => part.split(':').map(piece => piece.trim())).filter(pair => pair.length === 2 && pair[0])
        .map(([property, value]) => [property, value] as [string, string]));
    };
    const column = rule('.factory-change-receipts');
    expect([column.get('display'), column.get('flex-direction'), column.get('align-items')]).toEqual(['flex', 'column', 'flex-start']);
    const receipt = rule('.factory-change-receipt');
    expect([receipt.has('width'), receipt.has('align-self'), receipt.get('max-width')]).toEqual([false, false, '100%']);
    expect([receipt.get('padding'), receipt.get('border'), receipt.get('border-radius'), receipt.get('background')])
      .toEqual(['10px 14px', '1px solid var(--line)', '12px', 'var(--surface)']);
    /* No other rule sizes a receipt. */
    expect(css.match(/[^{}\n]*\.factory-change-receipt\b[^{}\n]*\{[^}]*[;{\s](?:width|align-self|flex):/g)?.map(rule => rule.trim()) ?? [])
      .toEqual([]);
  });
});

describe('priorityMove', () => {
  it("places a work item by the Work items order in its group: first, up, down or where it is", () => {
    expect(priorityMove(entries, LOGIN, 1)).toEqual({ move: 'top', standing: 'in_progress' });
    expect(priorityMove(entries, LOGIN, 3)).toEqual({ move: 'same', standing: 'in_progress' });
    expect(priorityMove(entries, workItemUuid(14), 4)).toEqual({ move: 'down', standing: 'in_progress' });
    const more = [workItem(15, { priority: 1, session_ids: ['build-15'] }), workItem(16, { priority: 4, session_ids: ['build-16'] })];
    const lower = buildEntries(snapshot({ work_items: [...items, ...more],
      sessions: [...working, ...more.map(item => agent(item.session_ids[0], item.id))] }));
    expect(priorityMove(lower, workItemUuid(16), 2)).toEqual({ move: 'up', standing: 'in_progress' });
    expect(priorityMove(entries, workItemUuid(40), 1)).toBeNull();
  });
});

it('moves Applied just now to minutes as the clock runs', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'Date'] });
  try {
    vi.setSystemTime(Date.now());
    const at = new Date().toISOString();
    render(<WorkItemChangeReceipts cards={[answered({ answered_at: at })]} workItemId={LOGIN} />);
    expect(screen.getByText(/Applied just now/)).toBeVisible();
    act(() => { vi.advanceTimersByTime(2 * 60_000); });
    expect(screen.getByText(/Applied 2 min ago/)).toBeVisible();
  } finally {
    vi.useRealTimers();
  }
});
