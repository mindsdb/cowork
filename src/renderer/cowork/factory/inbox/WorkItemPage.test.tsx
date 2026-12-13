import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../../lib/clipboard';
import type { PageSummary } from '../library/pages';
import { agent, ask, minutesAgo, NOW, snapshot, workItem } from './inboxFixtures';
import { buildEntries, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { WorkItemPage } from './WorkItemPage';

vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn() }));
vi.mock('./useWorkItemReads', () => ({ useWorkItemPages: vi.fn(), useDescriptionChanges: vi.fn() }));
beforeEach(() => {
  vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: false });
  vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: false });
});
afterEach(() => { vi.resetAllMocks(); });

const ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const BRANCH = 'alex/wi-3f9a1c2e-add-retry-to-the-sync-job';

function entry(fields: Partial<InboxWorkItem> = {}) {
  return buildEntries(snapshot({ work_items: [workItem(12, {
    id: ID, title: 'Add retry to the sync job', branch: BRANCH, ...fields,
  })] }))[0];
}

/* Opens Details and answers its panel. */
async function openDetails() {
  const toggle = screen.getByRole('button', { name: /^Details/ });
  await userEvent.click(toggle);
  return toggle.closest('[data-open]') as HTMLElement;
}

it('shows the full ID as the first row of Details, with no Number row, and copies it on a click', async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const labels = Array.from(details.querySelectorAll('dt'), term => term.textContent);
  expect(labels[0]).toBe('ID');
  expect(labels).not.toContain('Number');
  const id = within(details).getByRole('button', { name: ID });
  expect(id).toHaveClass('select-text');
  expect(within(details).queryByRole('status')).toBeNull();
  await userEvent.click(id);
  expect(copyText).toHaveBeenCalledExactlyOnceWith(ID);
  expect(await within(details).findByRole('status')).toHaveTextContent('Copied');
});

it('copies the branch name from its row, and says so when the copy fails', async () => {
  vi.mocked(copyText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const branch = within(details).getByRole('button', { name: BRANCH });
  await userEvent.click(branch);
  expect(copyText).toHaveBeenLastCalledWith(BRANCH);
  expect(await within(details).findByRole('status')).toHaveTextContent('Could not copy. Try again.');
  await userEvent.click(branch);
  expect(copyText).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(within(details).getByRole('status')).toHaveTextContent('Copied'));
});

it('drops "Copied" when the branch it copied changes', async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  const view = render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  await userEvent.click(within(details).getByRole('button', { name: BRANCH }));
  expect(await within(details).findByRole('status')).toHaveTextContent('Copied');
  const renamed = 'alex/wi-3f9a1c2e-retry-the-sync-job';
  view.rerender(<WorkItemPage entry={entry({ branch: renamed })} titleOf={() => undefined} models={undefined} />);
  expect(within(details).getByRole('button', { name: renamed })).toBeVisible();
  expect(within(details).queryByRole('status')).toBeNull();
});

it('names a combined work item by its title, or by its short ID when the Inbox has no title for it', async () => {
  const known = '8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a';
  const gone = 'c4e8a2f6-3b1d-4f7e-a9c5-2d6b8e0f1a3c';
  render(<WorkItemPage entry={entry({ combined_from: [known, gone] })}
    titleOf={id => (id === known ? 'Fix the flaky login test' : undefined)} models={undefined} />);
  const details = await openDetails();
  expect(within(details).getByText('Fix the flaky login test')).toBeVisible();
  expect(within(details).getByText('c4e8a2f6')).toBeVisible();
  expect(within(details).queryByText(gone)).toBeNull();
});

describe("the work item page in Linear's layout", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done',
    launched_at: minutesAgo(80), state_since: minutesAgo(40) });
  const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', launched_at: minutesAgo(40), state_since: minutesAgo(2),
    pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } });
  const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle',
    launched_at: minutesAgo(10), state_since: minutesAgo(3) });
  const planAsk = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_at: minutesAgo(2) });
  const finding: PageSummary = { page_id: 'f1', project_id: 'p1', project_name: 'general', kind: 'findings',
    title: 'Where the sync job retries', path: 'f1.md', writer_session_id: 'build', writer_flow_agent: 'build', work_item_id: ID,
    work_item_title: null, head_version: 1, updated_at: minutesAgo(5), read_at: null, asked: null, trashed_at: null, purge_at: null,
    file_missing: false };

  function page(props: Partial<Parameters<typeof WorkItemPage>[0]> = {}) {
    const state: InboxSnapshot = snapshot({
      work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job', branch: BRANCH, work_kind: 'feature', flow_step: 'build',
        sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
        session_ids: ['start', 'build', 'anton'] })],
      sessions: [startWork, build, anton], open_asks: [planAsk],
      session_costs: [
        { session_id: 'build', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: null, working_seconds: 1800, served_by: [], cost_unavailable: false },
        { session_id: 'start', usd_priced: 620_000, unpriced_requests: 0, usd_list: null, working_seconds: 2280, served_by: [], cost_unavailable: false },
      ],
    });
    vi.mocked(useWorkItemPages).mockReturnValue({ value: [finding], failed: false });
    const load = { snapshot: state, loading: false, failed: false, stale: false, retry: vi.fn(), fileRead: 1 } as unknown as Parameters<typeof WorkItemPage>[0]['load'];
    return render(<WorkItemPage entry={buildEntries(state)[0]} load={load} titleOf={() => undefined} models={undefined}
      asks={<section aria-label="Plan review">Approve the plan</section>} {...props} />);
  }

  it('shows the title, then the ticket and the agent count, then the state once with its dot', () => {
    page();
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Add retry to the sync job');
    const row = heading.parentElement as HTMLElement;
    expect(within(row).getByText('NW-128 · 3 agents')).toBeVisible();
    expect(within(row).getAllByText('Needs you')).toHaveLength(1);
    expect(row.querySelectorAll('.factory-dot')).toHaveLength(1);
    expect(row.querySelector('.factory-meter, .factory-chip--ultracode')).toBeNull();
  });

  it('puts the asks first on Overview, then the agents grouped by state with their findings, then Details', () => {
    page();
    const overview = screen.getByRole('tabpanel');
    const asks = within(overview).getByRole('region', { name: 'Plan review' });
    expect(overview.firstElementChild).toBe(asks);
    expect(Array.from(overview.querySelectorAll('.factory-group-bar__name'), node => node.textContent)).toEqual(['Needs you', 'Idle', 'Done']);
    const rows = Array.from(overview.querySelectorAll('.factory-row'), node => node.getAttribute('aria-label'));
    expect(rows).toEqual(['Build · Plan', 'Where the sync job retries', 'Answer', 'Start work']);
    const details = within(overview).getByRole('button', { name: /^Details/ });
    expect(overview.querySelector('.factory-wi-agents')?.compareDocumentPosition(details)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('holds Properties, Steps, Time and cost, and Activity in the right panel, and hides it from the toggle', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const panel = screen.getByRole('complementary', { name: 'Work item panel' });
    expect(Array.from(panel.querySelectorAll('.factory-wi-card__toggle'), node => node.textContent))
      .toEqual(['Properties', 'Steps', 'Time and cost', 'Activity']);
    expect(within(panel).getByText('$3.72 so far')).toBeVisible();
    expect(within(panel).getByText('83%')).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Hide the side panel' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show the side panel' })).toHaveAttribute('aria-pressed', 'false');
  });

  it("opens the Activity view from See all, newest first, and narrows it with a filter", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    await user.click(screen.getByRole('button', { name: 'See all' }));
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('complementary');
    expect(within(panel).queryByRole('button', { name: 'See all' })).toBeNull();
    const view = screen.getByRole('tabpanel');
    const texts = () => Array.from(view.querySelectorAll('.factory-wi-event__text'), node => node.textContent);
    expect(texts()[0]).toBe('Build asks you to approve its plan');
    expect(texts().at(-1)).toBe('You created the work item');
    expect(within(view).queryByRole('button', { name: 'Comments' })).toBeNull();
    await user.click(within(view).getByRole('button', { name: 'Findings' }));
    expect(within(view).getByRole('button', { name: 'Findings' })).toHaveAttribute('aria-pressed', 'true');
    expect(texts()).toEqual(['Build wrote Where the sync job retries']);
  });

  it("opens a Claude Code agent on its Terminal, and in the other pane with ⌘", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onOpenAgent = vi.fn();
    const onOpenPage = vi.fn();
    page({ onOpenAgent, onOpenPage });
    await user.click(screen.getByRole('button', { name: 'Build · Plan' }));
    expect(onOpenAgent).toHaveBeenLastCalledWith('build', { terminal: true, otherPane: false });
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: 'Answer' }));
    await user.click(screen.getByRole('button', { name: 'Where the sync job retries' }));
    await user.keyboard('{/Meta}');
    expect(onOpenAgent).toHaveBeenLastCalledWith('anton', { terminal: false, otherPane: true });
    expect(onOpenPage).toHaveBeenLastCalledWith({ id: 'f1', title: 'Where the sync job retries', projectId: 'p1' }, true);
  });
});
