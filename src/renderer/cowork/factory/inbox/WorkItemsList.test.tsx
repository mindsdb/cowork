import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { setOrgMode } from '../../../lib/orgMode';
import { syncInbox } from '../workItems';
import { WorkItemsList } from './WorkItemsList';
import { ask, fourGroups, NOW, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxSnapshot, type WorkItemsTab } from './inboxModel';
import type { FactoryInbox } from './useFactoryInbox';
import type { FilterChip } from './workItemFilters';

vi.mock('../workItems', () => ({ patchWorkItem: vi.fn(), syncInbox: vi.fn() }));

/* Closed on Tuesday, Dec 1, three days before NOW. */
const TUESDAY = '2026-12-01T10:00:00Z';

/* Criterion 1's four work items, three closed ones, and PRs and a rule on the open ones. */
function inboxData(): InboxSnapshot {
  const data = fourGroups();
  data.work_items[0] = { ...data.work_items[0], work_kind: 'feature', due: '2026-12-04',
    prs: [{ repo: 'o/r', number: 812, branch: 'b', session_id: 'a1', linked_by: 'branch', merge_after: [], state: 'open', ci: 'passing' }] };
  data.work_items[1] = { ...data.work_items[1], prs: [806, 811].map(number => (
    { repo: 'o/r', number, branch: 'b', session_id: 'b1', linked_by: 'branch' as const, merge_after: [], state: 'open' as const, ci: 'passing' as const })) };
  data.work_items.push(
    workItem(5, { title: 'E done', state: 'done', closed_reason: 'done', updated_at: TUESDAY }),
    workItem(6, { title: 'F dropped', state: 'dropped', closed_reason: 'dropped', updated_at: TUESDAY }),
    workItem(7, { title: 'G combined', state: 'combined', updated_at: TUESDAY }),
  );
  data.open_asks.push(ask('rule-b', { kind: 'rule_proposal', session_id: 'b1', work_item_id: null,
    rules: [{ slot: 'rules', rule_kind: 'always', text: 'Log retries.', quote: 'q', quote_turn_id: 't1',
      scope: 'project', replaces: null, learned_by_anton: false }] }));
  return data;
}

/* The list with its own chips, as useFactoryInbox keeps them. */
function List({ tab = 'open', showItem = vi.fn(), initial = [], data = inboxData(), actions = {}, edit }: {
  tab?: WorkItemsTab; showItem?: (id: string) => void; initial?: FilterChip[]; data?: InboxSnapshot; actions?: WorkItemActions;
  edit?: (data: InboxSnapshot) => void;
}) {
  edit?.(data);
  const entries = buildEntries(data);
  const [chips, setChips] = useState<FilterChip[]>(initial);
  const inbox: FactoryInbox = {
    chips, setChips, openAskCount: data.open_asks.length, newAskCount: 0, markAsksSeen: vi.fn(), showNotification: vi.fn(), markRead: vi.fn(),
    entries, latest: entries, asks: data.open_asks, answer: vi.fn(), undoRuleSave: vi.fn(), pendingUpdates: 0, applyUpdates: vi.fn(),
    showItem, showAdded: vi.fn(), showList: vi.fn(), showTab: vi.fn(), pendingMoves: { moves: new Map(), stopping: new Set() }, moveItems: vi.fn(), clearMoves: vi.fn(),
    windowAsks: { asks: data.open_asks, answer: vi.fn(), undoRuleSave: vi.fn(), error: false, snapshot: data, subscribeStoreMoved: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}) },
    load: { snapshot: data, stale: false, failed: false, live: true, loading: false, syncedAt: null, retry: vi.fn() }, listSnapshot: data, listRestored: false,
    view: { kind: 'list', tab }, releaseList: vi.fn(),
    holdHandlers: (list: string) => ({ onFocus: vi.fn(), onBlur: vi.fn(), onPointerEnter: vi.fn(), onPointerLeave: vi.fn(), 'data-factory-hold': list }),
  };
  return <WorkItemActionsProvider value={actions}>
    <WorkItemsList inbox={inbox} projectName={id => (id === 'p1' ? 'Compiler' : undefined)} />
  </WorkItemActionsProvider>;
}

const row = (title: string) => screen.getByRole('button', { name: title }).closest<HTMLElement>('[data-work-item-id]')!;
const titles = (group: string) => within(screen.getByRole('region', { name: group }))
  .getAllByRole('listitem').map(item => item.querySelector('.factory-work-title')?.textContent);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('the Work items list', () => {
  it('opens the work item once from its row, title, chips, due date, or time', async () => {
    const showItem = vi.fn();
    render(<List showItem={showItem} />);
    const item = row('A asks');
    const parts = within(item);
    for (const target of [
      item,
      parts.getByRole('button', { name: 'A asks' }),
      parts.getByText('Feature'),
      parts.getByText('Manual'),
      parts.getByRole('img', { name: /^Plan done, Build/ }),
      parts.getByText('1 ask'),
      parts.getByText('PR #812', { selector: '[aria-hidden="true"]' }),
      parts.getByText('Today'),
      parts.getByText('2 min'),
    ]) {
      await userEvent.click(target);
      expect(showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1));
      showItem.mockClear();
    }
  });

  it('uses modified row clicks and the checkbox to select without opening', async () => {
    const showItem = vi.fn();
    render(<List showItem={showItem} />);
    fireEvent.click(within(row('A asks')).getByText('1 ask'), { metaKey: true });
    expect(within(row('A asks')).getByRole('checkbox')).toBeChecked();
    fireEvent.click(row('C stopped'), { shiftKey: true });
    expect(screen.getByRole('group', { name: '3 selected' })).toBeVisible();
    const box = within(row('B runs')).getByRole('checkbox');
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(box).not.toBeChecked();
    expect(showItem).not.toHaveBeenCalled();
  });

  it('opens only on a plain primary click', () => {
    const showItem = vi.fn();
    render(<List showItem={showItem} />);
    const item = row('A asks');
    for (const other of [{ ctrlKey: true }, { altKey: true }, { button: 1 }, { button: 2 }]) {
      fireEvent.click(item, { detail: 1, ...other });
    }
    item.addEventListener('click', event => event.preventDefault(), { once: true });
    fireEvent.click(item);
    expect(showItem).not.toHaveBeenCalled();
  });

  it('keeps selected title text on the click that ends a drag', () => {
    const showItem = vi.fn();
    render(<List showItem={showItem} />);
    const title = screen.getByRole('button', { name: 'A asks' });
    title.focus();
    const selection = window.getSelection()!;
    selection.selectAllChildren(title);
    try {
      fireEvent.click(title, { detail: 1 });
      expect(selection.toString()).toBe('A asks');
      expect(showItem).not.toHaveBeenCalled();
      fireEvent.click(title, { detail: 0 });
      expect(showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1));
      showItem.mockClear();
      fireEvent.click(row('B runs'), { detail: 1 });
      expect(showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(2));
    } finally {
      selection.removeAllRanges();
    }
  });

  it('counts each pill and shows every group on All, each under its bar with its dot', () => {
    render(<List tab="all" />);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Open 4', 'Done 1', 'Dropped or combined 2', 'All 7']);
    const bars = screen.getAllByRole('button', { expanded: true }).filter(bar => bar.classList.contains('factory-group-bar'));
    expect(bars.map(bar => bar.querySelector('.factory-group-bar__name')?.textContent))
      .toEqual(['Needs you', 'In progress', 'Idle', 'To-dos', 'Done', 'Dropped', 'Combined']);
    expect(bars.map(bar => bar.querySelector('.factory-dot')?.getAttribute('data-state')))
      .toEqual(['needs_you', 'working', 'idle', 'idle', 'done', 'stopped', 'stopped']);
    expect(titles('Combined')).toEqual(['G combined']);
  });

  it('shows Took and the first upper bound, Took alone, or the existing date for an older item', () => {
    const data = inboxData();
    data.work_items.push(
      workItem(8, { title: 'With estimate', state: 'done', took_hours: 4 + 1 / 6, first_estimate_high_hours: 3 }),
      workItem(9, { title: 'Without estimate', state: 'done', took_hours: 0, first_estimate_high_hours: null }),
    );
    render(<List data={data} tab="done" />);
    expect(within(row('With estimate')).getByText('Done · took 4.167 h, estimate 3 h')).toBeVisible();
    expect(within(row('Without estimate')).getByText('Done · took 0 h')).toBeVisible();
    expect(row('Without estimate')).not.toHaveTextContent('estimate 0 h');
    expect(row('E done')).not.toHaveTextContent('took');
    expect(within(row('E done')).getByText('Done Tue, Dec 1')).toBeInTheDocument();
  });

  it("times a closed work item from its record's last change, with its own mark and the full date on hover", () => {
    render(<List tab="all" />);
    expect(within(row('E done')).getByText('Done Tue, Dec 1')).toHaveClass('sr-only');
    expect(row('E done').querySelector('.factory-row__time svg')).toHaveClass('lucide-check');
    expect(row('E done').querySelector('.factory-time')?.getAttribute('title')).toMatch(/^Tuesday, December 1, 2026(?:,| at) 10:00\sAM$/);
    expect(within(row('F dropped')).getByText('Dropped Tue, Dec 1')).toHaveClass('sr-only');
    expect(within(row('G combined')).getByText('Combined Tue, Dec 1')).toHaveClass('sr-only');
    expect(row('G combined').querySelector('.factory-row__time svg')).toHaveClass('lucide-git-merge');
    expect(row('F dropped').querySelector('.factory-work-step')).toBeNull();
    expect(row('G combined').querySelector('.factory-work-step')).toBeNull();
  });

  it('distinguishes brief work from zero with and without an estimate', () => {
    const data = inboxData();
    const brief = 0.056315 / 3600;
    data.work_items.push(
      workItem(8, { title: 'Brief', state: 'done', took_hours: brief }),
      workItem(9, { title: 'Brief, estimated', state: 'done', took_hours: brief, first_estimate_high_hours: 4 }),
      workItem(10, { title: 'Zero', state: 'done', took_hours: 0 }),
      workItem(11, { title: 'Zero, estimated', state: 'done', took_hours: 0, first_estimate_high_hours: brief }),
    );
    render(<List data={data} tab="done" />);
    expect(within(row('Brief')).getByText('Done · took less than 0.001 h')).toBeVisible();
    expect(within(row('Brief, estimated')).getByText('Done · took less than 0.001 h, estimate 4 h')).toBeVisible();
    expect(within(row('Zero')).getByText('Done · took 0 h')).toBeVisible();
    expect(within(row('Zero, estimated')).getByText('Done · took 0 h, estimate less than 0.001 h')).toBeVisible();
  });

  it.each(['done', 'all'] as const)('shows measured hours on %s after an item closes before its reminder', tab => {
    const data = inboxData();
    const snoozed_until = new Date(NOW + 86_400_000).toISOString();
    data.work_items.push(workItem(8, { title: 'Closed early', state: 'done', snoozed_until, took_hours: 2, first_estimate_high_hours: 3 }));
    render(<List data={data} tab={tab} />);
    expect(within(row('Closed early')).getByText('Done · took 2 h, estimate 3 h')).toBeVisible();
  });

  it('gives a row its kind, step, asks and PR chips, its due day and its rule count', async () => {
    const showItem = vi.fn();
    render(<List showItem={showItem} />);
    const a = within(row('A asks'));
    expect(a.getByText('Kind: Feature')).toHaveClass('sr-only');
    expect(a.getByRole('img', { name: /^Plan done, Build/ })).toBeInTheDocument();
    expect(a.getByText('1 ask')).toBeVisible();
    expect(a.getByText('PR #812', { selector: '[aria-hidden="true"]' })).toBeVisible();
    expect(a.getByText('Due today')).toHaveClass('sr-only');
    const b = within(row('B runs'));
    expect(b.getByText('2 PRs')).toBeVisible();
    expect(b.getByText('PRs #806, #811')).toHaveClass('sr-only');
    await userEvent.click(b.getByRole('button', { name: '1 rule to review' }));
    expect(showItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(2));
    expect(within(row('D to-do')).getByText('To-do')).toHaveClass('factory-chip');
  });

  it('says each row\'s mode after its kind, on every view, and first on a row with no kind', () => {
    const data = inboxData();
    data.work_items = data.work_items.map(item => ({ ...item, mode: item.title === 'A asks' || item.title === 'F dropped' ? 'auto' : 'manual',
      work_kind: item.title === 'B runs' ? null : 'feature' }));
    render(<List tab="all" data={data} />);
    const chips = (title: string) => [...row(title).querySelectorAll('.factory-row__chips > .factory-chip')]
      .map(chip => chip.querySelector('.sr-only')?.textContent ?? null);
    expect(chips('A asks').slice(0, 2)).toEqual(['Kind: Feature', 'Mode: Auto']);
    expect(chips('B runs')[0]).toBe('Mode: Manual');
    for (const title of ['C stopped', 'D to-do', 'E done', 'G combined']) expect(chips(title).slice(0, 2)).toEqual(['Kind: Feature', 'Mode: Manual']);
    expect(chips('F dropped').slice(0, 2)).toEqual(['Kind: Feature', 'Mode: Auto']);
  });

  it("changes a row's mode when the list's next read carries the new one", () => {
    const withMode = (mode: 'manual' | 'auto') => {
      const data = inboxData();
      data.work_items[0] = { ...data.work_items[0], mode };
      return data;
    };
    const { rerender } = render(<List data={withMode('manual')} />);
    expect(within(row('A asks')).getByText('Mode: Manual')).toBeInTheDocument();
    rerender(<List data={withMode('auto')} />);
    expect(within(row('A asks')).getByText('Mode: Auto')).toBeInTheDocument();
    expect(within(row('A asks')).queryByText('Mode: Manual')).toBeNull();
  });

  it("gives the coordinator's work item a Coordinator chip after its step chip, and every other row none", () => {
    render(<List edit={data => {
      const asks = data.work_items.findIndex(item => item.title === 'A asks');
      data.work_items[asks] = { ...data.work_items[asks], origin: { page_id: null, session_id: 'coord-1', url: null, line: null, added_by: 'coordinator' as const } };
    }} />);
    const chip = within(row('A asks')).getByText('Coordinator').closest<HTMLElement>('.factory-chip')!;
    expect(chip).not.toBeNull();
    expect(chip).toHaveAttribute('title', 'Added by Coordinator');
    const step = row('A asks').querySelector('.factory-work-step');
    expect(step).not.toBeNull();
    expect(step!.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const title of ['B runs', 'D to-do']) expect(within(row(title)).queryByText('Coordinator')).toBeNull();
  });

  it('marks a New row after its title with the dot, its line and the accent edge, and leaves the others plain', () => {
    render(<List edit={data => {
      data.unread.push({ entry_key: workItemUuid(2), last_read_seq: 3, marked_seq: 9, unread_reason: 'ci.failing',
        unread_params: { checks: ['unit', 'lint'] } });
    }} />);
    const b = row('B runs');
    expect(b).toHaveAttribute('data-new');
    const mark = b.querySelector('.factory-row__context .factory-work-new')!;
    expect(within(mark as HTMLElement).getByRole('img', { name: 'New' })).toHaveClass('factory-new-dot');
    expect(mark).toHaveTextContent('CI failing: unit, lint');
    expect(row('A asks')).not.toHaveAttribute('data-new');
    expect(row('A asks').querySelector('.factory-new-dot')).toBeNull();
  });

  it('keeps a reminded work item off Open and shows it on All as Reminded later', () => {
    const remind = (data: InboxSnapshot) => {
      data.work_items[2] = { ...data.work_items[2], snoozed_until: new Date(NOW + 86_400_000).toISOString() };
    };
    const { unmount } = render(<List edit={remind} />);
    expect(screen.queryByRole('button', { name: 'C stopped' })).toBeNull();
    expect(screen.getAllByRole('tab')[0]).toHaveTextContent('Open 3');
    unmount();
    render(<List tab="all" edit={remind} />);
    expect(within(row('C stopped')).getByText('Reminded later')).toBeVisible();
  });

  /* R10-Select: the bar's top sits 20px under the last row. The list keeps
     its own height while rows are selected, so the bar follows the rows, and
     its sticky foot pins it to the pane only while the list runs past it. */
  it('puts the selection bar 20px under the last row, pinned to the pane only past its foot', () => {
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: 'B runs' }), { metaKey: true });
    const bar = screen.getByRole('group', { name: '1 selected' }).closest('[data-work-item-selection]')!;
    expect(bar).toHaveClass('sticky', 'bottom-1', 'mt-5');
    expect(bar).not.toHaveClass('mt-auto');
    const list = bar.closest('[data-work-item-list]')!;
    expect(list.lastElementChild).toBe(bar);
    expect(list).not.toHaveClass('flex-1');
  });

  it('folds a group under its bar', async () => {
    render(<List />);
    const bar = screen.getByRole('button', { name: /^In progress/ });
    await userEvent.click(bar);
    expect(bar).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'B runs' })).toBeNull();
    expect(screen.getByRole('button', { name: 'A asks' })).toBeVisible();
  });

  it('adds a chip from the funnel, counts each value, and counts the rows it hides until Clear filters', async () => {
    render(<List />);
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Has PR' }));
    expect(within(screen.getByRole('group', { name: 'Filters' })).getByText('Has PR')).toBeVisible();
    expect(titles('Needs you')).toEqual(['A asks']);
    expect(titles('In progress')).toEqual(['B runs']);
    expect(screen.queryByRole('region', { name: 'Idle' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Needs you 1' })).toBeVisible();
    expect(screen.getByText('2 work items hidden by filters')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Project' }));
    expect(within(screen.getByRole('dialog', { name: 'Filter' })).getByRole('checkbox', { name: /Compiler/ })).toHaveTextContent(/2$/);
    await userEvent.keyboard('{Escape}');

    await userEvent.click(screen.getByRole('button', { name: /^Clear filters/ }));
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    // The footer goes with the chips, so focus waits on the funnel.
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
    expect(screen.queryByText(/hidden by filters/)).toBeNull();
    expect(titles('Idle')).toEqual(['C stopped']);
  });

  it('says no work item matches when the chips hide them all, and clears them from there', async () => {
    render(<List initial={[{ property: 'due', values: ['overdue'] }]} />);
    expect(screen.getByText('No work items match these filters.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(titles('Needs you')).toEqual(['A asks']);
    expect(screen.getByRole('button', { name: 'Filter' })).toHaveFocus();
  });

  it('says a to-do Mark done ended was marked done, and offers Reopen on it as on a done work item', async () => {
    const reopen = vi.fn();
    const showItem = vi.fn();
    const data = inboxData();
    data.work_items.push(workItem(8, { item_type: 'todo', title: 'H marked done', state: 'done', closed_reason: 'done', updated_at: TUESDAY }));
    render(<List tab="done" data={data} actions={{ reopen }} showItem={showItem} />);
    expect(row('H marked done')).toHaveTextContent('Done · marked done');
    expect(row('E done')).not.toHaveTextContent('marked done');
    await userEvent.click(within(row('H marked done')).getByRole('button', { name: 'Reopen' }));
    expect(reopen).toHaveBeenCalledExactlyOnceWith(workItemUuid(8));
    expect(showItem).not.toHaveBeenCalled();
    expect(within(row('E done')).getByRole('button', { name: 'Reopen' })).toBeVisible();
  });
});

describe('manual Inbox sync', () => {
  const result = { project_id: 'p1', project: 'Studio', added: 0, updated: 0, status_changed: 0, notices: [] };
  beforeEach(() => { vi.mocked(syncInbox).mockReset(); });
  afterEach(() => setOrgMode(false));

  it('ignores another click until the result arrives and counts both sources across projects', async () => {
    type Answer = Awaited<ReturnType<typeof syncInbox>>;
    let finish!: (answer: Answer) => void;
    const pending = new Promise<Answer>(resolve => { finish = resolve; });
    vi.mocked(syncInbox).mockReturnValueOnce(pending).mockResolvedValueOnce({ results: [] });
    render(<List />);
    expect(syncInbox).not.toHaveBeenCalled();
    const button = screen.getByRole('button', { name: 'Sync' });
    await userEvent.hover(button);
    expect(await screen.findByText('Bring in your Linear tickets and the PRs that ask for your review')).toBeVisible();
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Syncing…' })).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(syncInbox).toHaveBeenCalledTimes(1);
    finish({ results: [
      { ...result, provider: 'linear', added: 3 }, { ...result, provider: 'github', added: 2 },
    ] });
    expect(await screen.findByText('Added 3 tickets and 2 PRs to review.')).toBeVisible();
    fireEvent.click(button);
    expect(await screen.findByText('Nothing changed.')).toBeVisible();
  });

  it('keeps partial results and names the conflicting projects and team', async () => {
    vi.mocked(syncInbox).mockResolvedValueOnce({ results: [
      { ...result, provider: 'linear', notices: [{ code: 'shared_team', projects: ['Studio', 'Web'], subject: 'ENG' }] },
      { ...result, provider: 'github', updated: 1, status_changed: 2 },
    ] });
    render(<List />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync' }));
    const line = await screen.findByText(/Studio and Web share ENG/);
    expect(line).toHaveTextContent('PRs added 0, updated 1, status changed 2.');
    expect(line).not.toHaveTextContent('Nothing changed');
  });

  it('hides Sync in org mode', () => {
    setOrgMode(true);
    render(<List />);
    expect(screen.queryByRole('button', { name: 'Sync' })).toBeNull();
    expect(syncInbox).not.toHaveBeenCalled();
  });

  it.each([
    ['linear_closed', 'Closed in Linear'], ['moved', 'Moved to another team'], ['unassigned', 'No longer assigned to you'],
    ['merged', 'Merged'], ['closed', 'Closed'], ['withdrawn', 'No longer asks for your review'],
  ] as const)('drops a %s row without opening it', async (reason, label) => {
    const drop = vi.fn();
    const showItem = vi.fn();
    const data = inboxData();
    const github = ['merged', 'closed', 'withdrawn'].includes(reason);
    const item = workItem(41, { item_type: 'todo', state: 'draft', flow_step: null, title: 'Retained task',
      origin: { page_id: null, url: null, line: null, session_id: null, added_by: github ? 'github_sync' : 'linear_sync' },
      sources: github ? [{ provider: 'github', kind: 'pull_request', ref: 'studio/web#4', url: 'https://github.com/studio/web/pull/4' }]
        : [{ provider: 'linear', ref: 'ENG-41', url: 'https://linear.app/studio/issue/ENG-41' }], sync_status: reason });
    data.work_items.push(item);
    render(<List data={data} actions={{ drop }} showItem={showItem} />);
    const retained = within(row('Retained task'));
    expect(retained.getByText(label)).toBeVisible();
    expect(retained.getByRole('link', { name: item.sources[0].ref })).toHaveAttribute('href', item.sources[0].url);
    await userEvent.click(retained.getByRole('button', { name: 'Drop' }));
    expect(drop).toHaveBeenCalledExactlyOnceWith([item.id]);
    expect(showItem).not.toHaveBeenCalled();
  });
});
