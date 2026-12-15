import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../../lib/clipboard';
import type { PageSummary } from '../library/pages';
import { FactoryWorkItemActions, useWorkItemActions, WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { agent, ask, draftPrAsk, minutesAgo, NOW, snapshot, workItem } from './inboxFixtures';
import { buildEntries, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { WorkItemPage } from './WorkItemPage';
import { ActivityList } from './WorkItemActivity';

vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), BASE: 'http://localhost/api/v1' }));
import { authFetch } from '../../api';
vi.mock('../../lib/clipboard', () => ({ copyText: vi.fn() }));
vi.mock('./useWorkItemReads', () => ({ useWorkItemPages: vi.fn(), useDescriptionChanges: vi.fn() }));
beforeEach(() => {
  vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
  vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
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

it('says so when copying the ID fails, and copies it on the next click', async () => {
  vi.mocked(copyText).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const id = within(details).getByRole('button', { name: ID });
  await userEvent.click(id);
  expect(await within(details).findByRole('status')).toHaveTextContent('Could not copy. Try again.');
  await userEvent.click(id);
  expect(copyText).toHaveBeenCalledTimes(2);
  await waitFor(() => expect(within(details).getByRole('status')).toHaveTextContent('Copied'));
});

it('drops "Copied" when the page shows another work item', async () => {
  vi.mocked(copyText).mockResolvedValue(true);
  const view = render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  await userEvent.click(within(details).getByRole('button', { name: ID }));
  expect(await within(details).findByRole('status')).toHaveTextContent('Copied');
  const other = '9c1e5a7b-2d3f-4e6a-8b9c-0d1e2f3a4b5c';
  view.rerender(<WorkItemPage entry={entry({ id: other })} titleOf={() => undefined} models={undefined} />);
  expect(within(details).getByRole('button', { name: other })).toBeVisible();
  expect(within(details).queryByRole('status')).toBeNull();
});

it("lists in Details only the fields Properties doesn't show", async () => {
  render(<WorkItemPage entry={entry({
    sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
    repositories: [{ repo: 'northwind/app', base_branch: 'main' }] as InboxWorkItem['repositories'],
    parts: [{ label: 'A', behavior: 'b', state: 'running', session_id: null, ticket_ref: null, agent_step: null }] as InboxWorkItem['parts'],
    combined_from: ['8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a'],
  })} titleOf={() => 'Fix the flaky login test'} models={undefined} />);
  const details = await openDetails();
  expect(Array.from(details.querySelectorAll('dt'), term => term.textContent))
    .toEqual(['ID', 'Sources', 'Repositories', 'Parts', 'Combined from']);
  expect(within(details).queryByText(BRANCH)).toBeNull();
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
    work_item_title: null, head_version: 1, updated_at: minutesAgo(5), read_at: null, asked: null, trashed_at: null,
    file_missing: false };

  function page(props: Partial<Parameters<typeof WorkItemPage>[0]> = {}, fields: Partial<InboxWorkItem> = {}) {
    const state: InboxSnapshot = snapshot({
      work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job', branch: BRANCH, work_kind: 'feature', flow_step: 'build',
        sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
        session_ids: ['start', 'build', 'anton'], ...fields })],
      sessions: [startWork, build, anton], open_asks: [planAsk],
      session_costs: [
        { session_id: 'build', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: null, working_seconds: 1800, served_by: [], cost_unavailable: false },
        { session_id: 'start', usd_priced: 620_000, unpriced_requests: 0, usd_list: null, working_seconds: 2280, served_by: [], cost_unavailable: false },
      ],
    });
    vi.mocked(useWorkItemPages).mockReturnValue({ value: [finding], failed: false, retry: vi.fn() });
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
    expect(rows).toEqual([
      'Build · Plan · Claude Code · Opus 5.5 · Xhigh · Ultracode · 1 ask · Waiting 2 min', 'Where the sync job retries',
      'Answer · Anton · Opus 5.5 · Idle 3 min', expect.stringMatching(/^Start work · Claude Code · Opus 5.5 · High · Done /),
    ]);
    const details = within(overview).getByRole('button', { name: /^Details/ });
    expect(overview.querySelector('.factory-wi-agents')?.compareDocumentPosition(details)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('holds Properties, Steps, Time and cost, and Activity in the right panel, and hides it from the toggle', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const panel = screen.getByRole('complementary', { name: 'Work item panel' });
    expect(Array.from(panel.querySelectorAll('.factory-panel-card__toggle'), node => node.textContent))
      .toEqual(['Properties', 'Steps', 'Time and cost', 'Activity']);
    expect(within(panel).getByText('$3.72 so far')).toBeVisible();
    expect(within(panel).getByText('83%')).toBeVisible();
    const toggle = screen.getByRole('button', { name: 'Side panel' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await user.click(toggle);
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByRole('button', { name: 'Side panel' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens Priority from P and Due from D with the panel hidden or Properties folded', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let keys: WorkItemActions = {};
    function Keys() {
      keys = useWorkItemActions();
      return null;
    }
    const state = snapshot({ work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job' })] });
    render(<FactoryWorkItemActions><Keys />
      <WorkItemPage entry={buildEntries(state)[0]} titleOf={() => undefined} models={undefined} navigationActive />
    </FactoryWorkItemActions>);
    await user.click(screen.getByRole('button', { name: 'Side panel' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    act(() => keys.priority?.(ID));
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
    await user.keyboard('{Escape}');
    const properties = screen.getByRole('button', { name: 'Properties' });
    await user.click(properties);
    expect(properties).toHaveAttribute('aria-expanded', 'false');
    act(() => keys.due?.(ID));
    expect(properties).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Due')).toBeVisible();
  });

  it('keeps an answer typed in an ask while the user looks at Activity', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ asks: <label>Note<input /></label> });
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'keep the timeout');
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('keep the timeout');
  });

  it('shows a stale load on both views, and a failed read with its Retry', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retryPages = vi.fn();
    const retryDescription = vi.fn();
    page({ notice: <p role="status">Showing the last snapshot</p> });
    vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: true, retry: retryPages });
    vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: true, retry: retryDescription });
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByRole('status')).toHaveTextContent('Showing the last snapshot');
    const view = screen.getByRole('tabpanel');
    expect(within(view).getAllByRole('alert').map(alert => alert.textContent)).toEqual([
      'Couldn’t load this work item’s findings.Retry', 'Couldn’t load the description’s history.Retry',
    ]);
    await user.click(within(view).getAllByRole('button', { name: 'Retry' })[1]);
    expect(retryDescription).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('status')).toHaveTextContent('Showing the last snapshot');
    await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Retry' }));
    expect(retryPages).toHaveBeenCalledOnce();
  });

  it('names the agent that captured the work item, in Properties and in Activity', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({}, { origin: { page_id: null, session_id: 'start', url: null, line: null },
      sources: [{ provider: 'github', ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' }] });
    const panel = screen.getByRole('complementary');
    expect(within(panel).getByText(/, by Start work$/)).toBeVisible();
    expect(within(screen.getByRole('heading', { level: 1 }).parentElement as HTMLElement).getByText('3 agents')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const texts = Array.from(screen.getByRole('tabpanel').querySelectorAll('.factory-wi-event__text'), node => node.textContent);
    expect(texts.at(-1)).toBe('Start work created the work item');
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
    await user.click(screen.getByRole('button', { name: /^Build · Plan/ }));
    expect(onOpenAgent).toHaveBeenLastCalledWith('build', { terminal: true, otherPane: false });
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: /^Answer/ }));
    await user.click(screen.getByRole('button', { name: 'Where the sync job retries' }));
    await user.keyboard('{/Meta}');
    expect(onOpenAgent).toHaveBeenLastCalledWith('anton', { terminal: false, otherPane: true });
    expect(onOpenPage).toHaveBeenLastCalledWith({ id: 'f1', title: 'Where the sync job retries', projectId: 'p1' }, true);
  });
});

describe("a draft PR ask's Activity line", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  it.each([['build', 'Build'], ['review', 'Review'], ['debug', 'Debug']] as const)(
    'names the branch %s pushes and the repository it opens the PR on', (flowAgent, name) => {
      const writer = agent('w1', ID, { name, flow_agent: flowAgent });
      const draft = draftPrAsk('draft', { session_id: 'w1', work_item_id: ID, opened_at: minutesAgo(2) }, { agent: flowAgent });
      render(<ActivityList entries={[{ type: 'ask', key: 'ask:draft', at: draft.opened_at, ask: draft, agent: writer }]}
        models={undefined} onOpenFinding={vi.fn()} />);
      const line = document.querySelector('.factory-wi-event__text');
      expect(line?.firstChild?.textContent).toBe(name);
      expect(line?.firstChild?.nodeName).toBe('B');
      expect(line?.textContent?.split(' · ')[0]).toBe(`${name} asks to push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork`);
      /* The branch reads as code, as the card's question draws it. */
      const head = line?.querySelector('code');
      expect(head?.textContent).toBe('jdoe/ENG-123-login-flake');
      expect(line?.querySelectorAll('code')).toHaveLength(1);
    });

  it('keeps the kind\'s own line for a reaches_people ask with no draft PR', () => {
    const people = ask('people', { kind: 'reaches_people', session_id: 'w1', work_item_id: ID, opened_at: minutesAgo(2) });
    render(<ActivityList entries={[{ type: 'ask', key: 'ask:people', at: people.opened_at, ask: people, agent: agent('w1', ID) }]}
      models={undefined} onOpenFinding={vi.fn()} />);
    expect(document.querySelector('.factory-wi-event__text')?.textContent?.split(' · ')[0]).toBe('Build asks before it reaches people');
  });
});

describe('a reminded work item page', () => {
  it('shows when the reminder comes back, and clears it from Clear reminder', async () => {
    const clearReminder = vi.fn();
    const until = new Date(Date.now() + 3 * 86_400_000);
    until.setHours(9, 0, 0, 0);
    render(<WorkItemActionsProvider value={{ clearReminder }}>
      <WorkItemPage entry={entry({ snoozed_until: until.toISOString() })} titleOf={() => undefined} models={undefined} />
    </WorkItemActionsProvider>);
    const chip = screen.getByRole('status');
    expect(chip).toHaveClass('factory-reminder');
    expect(chip).toHaveTextContent(/^Reminded later · .*9\s?AM$/);
    expect(chip.closest('[data-remind-anchor]')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Clear reminder' }));
    expect(clearReminder).toHaveBeenCalledExactlyOnceWith(ID);
  });

  it('shows no chip once the reminder has come due, and keeps the spot the menu opens beside', () => {
    const { container } = render(<WorkItemPage entry={entry({ snoozed_until: new Date(Date.now() - 60_000).toISOString() })}
      titleOf={() => undefined} models={undefined} />);
    expect(container.querySelector('.factory-reminder')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear reminder' })).toBeNull();
    expect(container.querySelector('[data-remind-anchor]')).not.toBeNull();
  });
});

describe('the History pill', () => {
  const signOff = ask('signed-off', { kind: 'sign_off', state: 'answered', decision: 'send_back', opened_seq: 9, session_id: 'a1', work_item_id: ID,
    answered_at: minutesAgo(5), closed_at: minutesAgo(5), summary: 'Sign off the plan?',
    handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true, note: 'Cover the retry limit.' } });
  const denied = ask('denied', { state: 'answered', decision: 'deny', opened_seq: 4, session_id: 'a2', work_item_id: ID,
    answered_at: minutesAgo(20), closed_at: minutesAgo(20), summary: 'Run rm -rf build?' });

  function withAgents() {
    return buildEntries(snapshot({
      work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job', branch: BRANCH })],
      sessions: [agent('a1', ID), agent('a2', ID, { name: 'start-work-3f9a1c2e', flow_agent: 'start_work' })],
    }))[0];
  }

  function serve(body: unknown) {
    vi.mocked(authFetch).mockImplementation(async (url: string) => (String(url).includes('/factory/answers?')
      ? new Response(JSON.stringify(body), { status: 200 }) : new Response('{}', { status: 404 })));
  }

  it('sits beside Overview and Activity with its count, and lists every agent’s answers newest first', async () => {
    serve({ asks: [signOff, denied], next_before: null });
    const user = userEvent.setup();
    render(<WorkItemPage entry={withAgents()} titleOf={() => undefined} models={undefined} />);
    const pill = await screen.findByRole('tab', { name: 'History 2' });
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Overview', 'Activity', 'History 2']);
    expect(vi.mocked(authFetch).mock.calls.map(([url]) => String(url)).filter(url => url.includes('/factory/answers?')))
      .toEqual([`http://localhost/api/v1/factory/answers?work_item_id=${ID}`]);
    await user.click(pill);
    const history = screen.getByRole('region', { name: 'Your answers on this work item' });
    const rows = within(history).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('Build · Sign-off');
    expect(rows[0]).toHaveTextContent('Sent back');
    expect(rows[0]).toHaveTextContent('Your note: “Cover the retry limit.”');
    expect(rows[1]).toHaveTextContent('Start work · Permission');
    expect(rows[1]).toHaveTextContent('Denied');
  });

  it('lists an ask this window saw close before the sidecar’s page has it, and none it shows open', async () => {
    serve({ asks: [denied], next_before: null });
    const user = userEvent.setup();
    const waiting = ask('waiting', { opened_seq: 12, session_id: 'a1', work_item_id: ID, summary: 'Run npm test?' });
    render(<WorkItemPage entry={withAgents()} titleOf={() => undefined} models={undefined} windowAsks={[signOff, waiting]} />);
    await user.click(await screen.findByRole('tab', { name: 'History 2' }));
    const rows = within(screen.getByRole('region', { name: 'Your answers on this work item' })).getAllByRole('listitem');
    expect(rows.map(row => row.getAttribute('data-factory-ask'))).toEqual(['signed-off', 'denied']);
  });

  it('names the agent of an answer by the ask’s own agent name once the agent left the work item’s list', async () => {
    serve({ asks: [{ ...denied, session_id: 'gone', agent_name: 'Review' }], next_before: null });
    const user = userEvent.setup();
    render(<WorkItemPage entry={withAgents()} titleOf={() => undefined} models={undefined} />);
    await user.click(await screen.findByRole('tab', { name: 'History 1' }));
    const row = within(screen.getByRole('region', { name: 'Your answers on this work item' })).getByRole('listitem');
    expect(row).toHaveTextContent('Review · Permission');
  });
});
