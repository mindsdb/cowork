import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import userEvent from '@testing-library/user-event';
import { EditorView } from '@codemirror/view';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyText } from '../../lib/clipboard';
import { ToastProvider } from '../../components/ui/Toast';
import type { TraySendRow, WorkItemEvent } from '../../../../shared/factory-contract';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import type { FactoryAsk } from '../asks/types';
import type { LibraryWrites } from '../asks/useFactoryAsks';
import { WorkItemDescription } from '../library/LibraryPage';
import { clearPageDraft, flushPageDrafts } from '../library/pageDraft';
import type { PageSave, PageSummary, PageVersion } from '../library/pages';
import type { HandoffStart } from '../start/handoffStart';
/* The Description's edit loads the editor as its own chunk. Loading it here
   first keeps that load out of the edit test's wait for the editor. */
import '../../components/markdown/MarkdownEditor';
import { FactoryWorkItemActions, useWorkItemActions, WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { agent, ask, draftPrAsk, keptAsk, minutesAgo, NOW, snapshot, workItem } from './inboxFixtures';
import { buildEntries, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { useWorkItemHistory } from './useWorkItemHistory';
import { WorkItemPage } from './WorkItemPage';
import { ActivityList } from './WorkItemActivity';
import { useWorkItemControlCalls } from './WorkItemControls';
import { launchSavedStart } from '../start/savedStartLaunch';
import { WorkItemSession } from './WorkItemSession';
import { WorkItemStageRow } from './WorkItemStageRow';
import { AgentMessages } from '../agent/AgentMessages';
import { useSessionEvents } from '../agent/useSessionEvents';
import { WorkItemRemindHost } from './WorkItemRemindHost';
import type { AddedBlock } from './workItemView';

/* The account line's read (useAccountLine) waits: WorkItemControls.test.tsx covers the line. */
vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), fetchFactoryProjectConnections: vi.fn(() => new Promise(() => {})),
  BASE: 'http://localhost/api/v1' }));
import { authFetch } from '../../api';
import { versionListOf } from '../library/versionListFixtures';
vi.mock(import('../../lib/clipboard'), async actual => ({ ...await actual(), copyText: vi.fn() }));
vi.mock('./useWorkItemReads', () => ({ useWorkItemPages: vi.fn(), useDescriptionChanges: vi.fn() }));
vi.mock('./useWorkItemHistory', () => ({ useWorkItemHistory: vi.fn() }));
/* The signed-in account, whose initials mark a comment. */
vi.mock('../../hooks/useAccountUser', () => ({ useAccountUser: () => ({ name: 'Ada Mills', email: 'ada@example.test' }) }));
vi.mock('../library/LibraryPage', async importOriginal => ({
  ...await importOriginal<typeof import('../library/LibraryPage')>(), WorkItemDescription: vi.fn(() => <></>),
}));
/* The stage row draws the open asks it gets as its answers, into the page's
   strip as the real row does (cardsSlot), and the session window and the
   messages stand in as one box each: their own tests cover them. */
vi.mock('./WorkItemStageRow', async () => {
  const { createPortal } = await import('react-dom');
  return {
    WorkItemStageRow: vi.fn(({ answers, cardsSlot }: { answers?: ReactNode; cardsSlot?: HTMLElement | null }) =>
      <div data-testid="stage-row">{cardsSlot === undefined ? answers : cardsSlot && createPortal(answers, cardsSlot)}</div>),
  };
});
/* The strip at the top of the left pane, where the stage row draws the asks. */
const strip = () => document.querySelector<HTMLElement>('.factory-wi__strip')!;
vi.mock('./WorkItemControls', async importOriginal => {
  const actual = await importOriginal<typeof import('./WorkItemControls')>();
  return { ...actual, useWorkItemControlCalls: vi.fn(actual.useWorkItemControlCalls) };
});
vi.mock('./WorkItemSession', () => ({ WorkItemSession: vi.fn(() => <div data-testid="session" />) }));
vi.mock('../agent/useSessionEvents', () => ({ useSessionEvents: vi.fn() }));
vi.mock('../agent/HostedAgentComposer', () => ({ HostedAgentComposer: () => null }));
vi.mock('../queue/SendQueueList', () => ({ SendQueueList: () => null }));
vi.mock('../agent/AgentMessages', () => ({ AgentMessages: vi.fn(({ name }: { name: string }) => <p>{`Messages of ${name}`}</p>) }));
beforeEach(() => {
  vi.mocked(authFetch).mockImplementation(async url => String(url).includes('/factory/answers?')
    ? Response.json({ asks: [], next_before: null }) : new Response(null, { status: 404 }));
  vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
  vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
  vi.mocked(useWorkItemHistory).mockReturnValue({ events: [], loaded: true, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
});
afterEach(() => { vi.resetAllMocks(); });

const ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
const BRANCH = 'alex/wi-3f9a1c2e-add-retry-to-the-sync-job';

function entry(fields: Partial<InboxWorkItem> = {}) {
  return buildEntries(snapshot({ work_items: [workItem(12, {
    id: ID, title: 'Add retry to the sync job', branch: BRANCH, ...fields,
  })] }))[0];
}

/* The Details fold's button, whose summary follows its name; the cards'
   toggle is named Details alone. */
const DETAILS = { name: /^Details.*ID, sources, repositories, parts$/ };

/* Opens Details and answers its panel. */
async function openDetails() {
  const toggle = screen.getByRole('button', DETAILS);
  await userEvent.click(toggle);
  return toggle.closest('[data-open]') as HTMLElement;
}

it('shows the first agent starting before its session reaches the work item', async () => {
  await launchSavedStart(ID, 'start_work', async () => {
    const view = render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} />);
    expect(screen.getByText('Starting Plan…')).toBeVisible();
    view.unmount();
  });
});

it('passes a local Start only to its own stage as soon as the row arrives', async () => {
  await launchSavedStart(ID, 'start_work', async () => {
    for (const flow of ['start_work', 'build'] as const) {
      const data = snapshot({ work_items: [workItem(12, { id: ID, flow_step: flow, session_ids: ['s'] })],
        sessions: [agent('s', ID, { flow_agent: flow })] });
      const view = render(<WorkItemPage entry={buildEntries(data)[0]} titleOf={() => undefined} models={undefined} />);
      expect(vi.mocked(WorkItemSession).mock.lastCall?.[0].launching).toBe(flow === 'start_work');
      view.unmount();
    }
  });
});

/* Render the stage, the session and its saved Chat together. Desktop main's
   list is empty and the send queue holds no other Resume control. */
const [stageModule, sessionModule] = await Promise.all([
  vi.importActual<typeof import('./WorkItemStageRow')>('./WorkItemStageRow'),
  vi.importActual<typeof import('./WorkItemSession')>('./WorkItemSession'),
]);
describe('a work item without Terminal output', () => {
  beforeEach(() => {
    vi.mocked(WorkItemStageRow).mockImplementation(stageModule.WorkItemStageRow);
    vi.mocked(WorkItemSession).mockImplementation(sessionModule.WorkItemSession);
    vi.mocked(useSessionEvents).mockReturnValue({ events: [], loaded: true, error: false, unavailable: false, syncedAt: null, retry: vi.fn() });
  });

  const stopped = agent('build', ID, { group: 'stopped', state: 'stopped', action_code: 'resume', line_code: 'stopped', launch_seq: 8 });
  const subject = { session_id: 'build', work_item_id: ID };
  function page(row = stopped, asks: FactoryAsk[] = []) {
    const data = snapshot({ work_items: [workItem(12, { id: ID, session_ids: ['build'] })], sessions: [row], open_asks: asks });
    const load = { snapshot: data, loading: false, failed: false, live: true, fileRead: 1, retry: vi.fn() };
    return <WorkItemPage entry={buildEntries(data)[0]} load={load} titleOf={() => undefined} models={undefined} routeTab="terminal" />;
  }

  it('mentions Resume only when the stage offers it, including after the ask changes', async () => {
    const redo = ask('redo', { ...subject, kind: 'next_agent',
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' } });
    const view = render(page(stopped, [redo]));
    const stage = screen.getByRole('region', { name: 'Stage' });
    expect(await screen.findByRole('button', { name: 'Open Chat' })).toBeVisible();
    expect(stage).toHaveAttribute('data-mode', 'sent_back');
    expect(within(stage).queryByRole('button', { name: 'Resume Build' })).toBeNull();
    expect(screen.queryByText(/Resume starts/)).toBeNull();
    view.rerender(page(stopped, [keptAsk('cut', {}, subject)]));
    expect(within(stage).getByRole('button', { name: 'Answer' })).toBeVisible();
    expect(within(stage).queryByRole('button', { name: 'Resume Build' })).toBeNull();
    expect(screen.queryByText(/Resume starts/)).toBeNull();
    view.rerender(page());
    expect(within(stage).getByRole('button', { name: 'Resume Build' })).toBeEnabled();
    expect(screen.getByText('Resume starts it again in a new Terminal.')).toBeVisible();
    view.rerender(page({ ...stopped, line_code: 'transcript_missing' }));
    expect(within(stage).getByRole('button', { name: 'Start new agent' })).toBeVisible();
    expect(screen.queryByText(/Resume starts/)).toBeNull();
  });

  it('opens the saved prompt after a Codex restore ended at its trust step and keeps the reader in Chat', async () => {
    const prompt = 'Reproduce the flaky login test';
    vi.mocked(useSessionEvents).mockReturnValue({ loaded: true, error: false, unavailable: false, syncedAt: null, retry: vi.fn(),
      events: [{ seq: 3, at: minutesAgo(12), session_id: 'build', harness: 'codex_tab', source: 'hook', prompt_id: null, partial_fields: ['prompt'],
        kind: 'turn.started', data: { turn_index: 1, opened_by: 'user', prompt, spans: [], command: null } }] });
    render(page({ ...stopped, harness: 'codex_tab', state: 'done', group: 'ended', trust_step: true, owes_start_line: false, action_code: null }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open Chat' }));
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(prompt)).toBeVisible();
    expect(screen.getByText('Showing the first 8,192 characters of this prompt.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    expect(useSessionEvents).toHaveBeenCalledWith('build', expect.objectContaining({ active: true }));
  });
});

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

/* The ask leaves the page before the history says that Build's go came. */
it('offers no second Start of the next agent while one runs', () => {
  const data = snapshot({ work_items: [workItem(12, { id: ID, flow_step: 'start_work', work_kind: 'feature', session_ids: ['plan'] })],
    sessions: [agent('plan', ID, { flow_agent: 'start_work', state: 'done', group: 'ended', action_code: null })] });
  const start: HandoffStart = { id: 's', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['next'], since: '2026-12-04T12:00:00Z', asked: true, end: null };
  const shown = (running?: HandoffStart) => <WorkItemPage entry={{ ...buildEntries(data)[0], start: running }} titleOf={() => undefined} models={undefined} />;
  const view = render(shown());
  expect(screen.getByRole('button', { name: 'Start Build' })).toBeVisible();
  view.rerender(shown(start));
  expect(screen.queryByRole('button', { name: 'Start Build' })).toBeNull();
});

it("reads Working beside the title, as the stage row does, while the next agent starts, and the work item's standing otherwise", () => {
  const shown = (start: HandoffStart) => <WorkItemPage entry={{ ...entry(), start }} titleOf={() => undefined} models={undefined} />;
  const start: HandoffStart = { id: 's', agent: 'build', harness: 'claude_code', ask_id: 'next', answers: ['next'], since: '2026-12-04T12:00:00Z', asked: true, end: null };
  const view = render(shown(start));
  const state = () => document.querySelector('.factory-wi-title__state');
  expect(state()).toHaveTextContent(/^Working$/);
  expect(state()).toHaveAttribute('data-standing', 'working');
  view.rerender(shown({ ...start, end: { kind: 'held', held: { by: 'not_sent' } } }));
  expect(state()).not.toHaveTextContent('Working');
  /* Another agent's question waits meanwhile. */
  view.rerender(<WorkItemPage entry={{ ...entry(), start, standing: 'needs_you' }} titleOf={() => undefined} models={undefined} />);
  expect(state()).toHaveTextContent('Needs you');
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

it('keeps full repository names and base branches in Details after creating the work branch', async () => {
  render(<WorkItemPage entry={entry({
    sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
    repositories: [{ resource_id: 'app', repo: 'northwind/app', base_branch: 'main', branch_created_at: minutesAgo(5), tier_key: null }],
    parts: [{ label: 'A', behavior: 'b', state: 'running', session_id: null, ticket_ref: null, agent_step: null,
      low_hours: 1, high_hours: 2, branch: null, repository_ids: ['app'], failure: null }],
    combined_from: ['8b2d4e6f-1a3c-4e5d-8f7a-9b0c1d2e3f4a'],
  })} titleOf={() => 'Fix the flaky login test'} models={undefined} />);
  const details = await openDetails();
  expect(Array.from(details.querySelectorAll('dt'), term => term.textContent))
    .toEqual(['ID', 'Sources', 'Repositories', 'Parts', 'Combined from']);
  expect(within(details).getByText('northwind/app from main')).toBeVisible();
  expect(within(details).queryByText(BRANCH)).toBeNull();
});

it("reads Details' Parts as the parts done alone, since each part's line and reason show on its row under Build", async () => {
  const part = (label: string, state: InboxWorkItem['parts'][number]['state'], failure: string | null = null) => ({
    label, behavior: 'Behavior ' + label, repository_ids: [], low_hours: 1, high_hours: 2, session_id: null, branch: null,
    ticket_ref: 'NW-14' + label, state, agent_step: null, failure,
  });
  render(<WorkItemPage entry={entry({ parts: [part('a', 'running'), part('b', 'done'), part('c', 'failed', '2 tests fail on a 503')] })}
    titleOf={() => undefined} models={undefined} />);
  const details = await openDetails();
  const parts = Array.from(details.querySelectorAll('dt')).find(term => term.textContent === 'Parts')!.nextElementSibling!;
  expect(parts.textContent).toBe('1 of 3 parts done');
  expect(within(details).queryByText(/Behavior|NW-14|2 tests fail/)).toBeNull();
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
    pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } });
  const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle',
    launched_at: minutesAgo(10), state_since: minutesAgo(3) });
  const planAsk = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_at: minutesAgo(2) });
  const finding: PageSummary = { page_id: 'f1', project_id: 'p1', project_name: 'general', kind: 'findings',
    title: 'Where the sync job retries', path: 'f1.md', writer_session_id: 'build', writer_flow_agent: 'build', work_item_id: ID,
    work_item_title: null, head_version: 1, updated_at: minutesAgo(5), read_at: null, asked: null, trashed_at: null,
    file_missing: false };

  /* The page over the Inbox's load, whose `fileRead` counts the reads after
     which any Library file may differ, and whose `libraryWrites` counts the
     reads after a `report.written` event (LibraryWrites). */
  function shown(props: Partial<Parameters<typeof WorkItemPage>[0]> = {}, fields: Partial<InboxWorkItem> = {}, openAsks: FactoryAsk[] = [planAsk],
    fileRead = 1, libraryWrites?: LibraryWrites) {
    const state: InboxSnapshot = snapshot({
      work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job', branch: BRANCH, work_kind: 'feature', flow_step: 'build',
        sources: [{ provider: 'linear', ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' }],
        session_ids: ['start', 'build', 'anton'], ...fields })],
      sessions: [startWork, build, anton], open_asks: openAsks,
      session_costs: [
        { session_id: 'build', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: null, working_seconds: 1800, served_by: [], cost_unavailable: false },
        { session_id: 'start', usd_priced: 620_000, unpriced_requests: 0, usd_list: null, working_seconds: 2280, served_by: [], cost_unavailable: false },
      ],
    });
    const load = { snapshot: state, loading: false, failed: false, stale: false, retry: vi.fn(), fileRead, libraryWrites } as unknown as Parameters<typeof WorkItemPage>[0]['load'];
    return <WorkItemPage entry={buildEntries(state)[0]} load={load} titleOf={() => undefined} models={undefined}
      asks={<section aria-label="Plan review">Approve the plan</section>} {...props} />;
  }

  function page(...given: Parameters<typeof shown>) {
    vi.mocked(useWorkItemPages).mockReturnValue({ value: [finding], failed: false, retry: vi.fn() });
    return render(shown(...given));
  }

  /* The Inbox's counts of the reads after `report.written` events: by the
     work item a version names for a page other than a note, and by the page
     it names (LibraryWrites). */
  const writes = (items: [string, number][], pages: [string, number][] = []): LibraryWrites => ({ workItems: new Map(items), pages: new Map(pages) });

  /* The blocks a version added, each labeled at the start of its line, the
     first copy of it in that version's body. */
  const added = (...lines: string[]): AddedBlock[] => lines.map(line => ({ quote: line, spot: { line, occurrence: 0, place: 'line' as const } }));
  const lineLabel = (line: string, label: string) => ({ line, occurrence: 0, place: 'line', label });

  /* A version of the work item's note that the session `id` saved `minutes` ago. */
  const version = (n: number, id: string, minutes: number, more: Partial<PageVersion> = {}): PageVersion => ({
    page_id: 'note', version: n, sha256: 'v' + n, base_version: n - 1, actor: { kind: 'session', id }, summary: null, restored_from: null,
    created_at: minutesAgo(minutes), ...more });

  it('shows the title, then the ticket and the state once with its dot, and no agent count', () => {
    page();
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Add retry to the sync job');
    const row = heading.parentElement as HTMLElement;
    expect(within(row).getByText('NW-128')).toBeVisible();
    expect(row).not.toHaveTextContent(/agents?\b/);
    expect(within(row).getAllByText('Needs you')).toHaveLength(1);
    expect(row.querySelectorAll('.factory-dot')).toHaveLength(1);
    expect(row.querySelector('.factory-meter')).toBeNull();
    expect(within(row).queryByText('Ultracode')).toBeNull();
  });

  it('shows the priority, the kind and the branch in one row of chips under the title row', () => {
    page({}, { priority: 2 });
    const chips = screen.getByRole('heading', { level: 1 }).parentElement?.nextElementSibling as HTMLElement;
    expect(chips).toHaveClass('factory-wi-chips');
    expect(Array.from(chips.children, chip => chip.textContent)).toEqual(['Priority: High', 'FeatureKind: Feature', 'Branch: ' + BRANCH]);
    expect(within(chips).getByText('Feature')).toHaveAttribute('aria-hidden', 'true');
    expect(chips.querySelector('.factory-work-priority')).toHaveAttribute('data-priority', '2');
    /* A long branch is cut in its chip, so the chip's tooltip reads the whole name. */
    expect(chips.querySelector('.factory-wi-chips__branch')).toHaveAttribute('title', BRANCH);
  });

  it('leaves out a chip the work item has no value for', () => {
    page({}, { priority: 0, work_kind: null, branch: null });
    expect(document.querySelector('.factory-wi-chips')?.children).toHaveLength(0);
  });

  /* Overview at 1,440: the stage row with the open asks over the page, the
     session window on the left, and the document on the right, with what
     needs you, the agents, the Findings card, Properties and the other
     cards, then Details under its end. The page holds them in the narrow
     page's order, so focus meets them as that page draws them. */
  it('puts the asks in the strip over the session window on the left, and the document, then the agents and the cards, on the right', async () => {
    const onOpenPage = vi.fn();
    const head = { ...version(finding.head_version, 'build', 5, { page_id: finding.page_id }), body_markdown: '' };
    vi.mocked(authFetch).mockImplementation(async url => {
      if (url.endsWith('/pages/f1/versions/1')) return Response.json(head);
      if (url.endsWith('/findings-sync')) return Response.json({ page_id: finding.page_id, state: 'local',
        common_version: null, conflict_version: null, destination: null, error: null, document_url: null, last_synced_at: null });
      return new Response(null, { status: 404 });
    });
    page({ onOpenPage }, { notes_page_id: 'note', findings_page_id: finding.page_id });
    const asks = within(strip()).getByRole('region', { name: 'Plan review' });
    expect(strip().parentElement!.firstElementChild).toBe(strip());
    expect(strip().parentElement).toHaveClass('factory-wi__left');
    const session = screen.getByTestId('session');
    const overview = screen.getByRole('tabpanel');
    const waits = screen.getByRole('region', { name: 'What needs you' });
    const right = screen.getByRole('complementary', { name: 'The agents, the findings and the details' });
    const agents = within(right).getByRole('region', { name: 'Agents' });
    const findings = within(right).getByRole('group', { name: 'Findings' });
    const properties = within(right).getByRole('group', { name: 'Properties' });
    const details = within(right).getByRole('button', DETAILS);
    for (const [before, after] of [[asks, session], [session, overview], [overview, waits], [waits, agents], [agents, findings],
      [findings, properties], [properties, details]]) {
      expect(before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(within(waits).queryByRole('region', { name: 'Plan review' })).toBeNull();
    expect(session.closest('.factory-wi__session')).not.toBeNull();
    expect(overview.closest('.factory-wi__side')).toBe(right.closest('.factory-wi__side'));
    expect(Array.from(right.querySelectorAll('.factory-group-bar__name'), node => node.textContent)).toEqual(['Needs you', 'Done']);
    expect(Array.from(right.querySelectorAll('.factory-row'), node => node.getAttribute('aria-label'))).toEqual([
      'Build · Claude · your sign-in · Opus 5.5 · Xhigh · Ultracode · 1 ask · Needs you · Waiting 2 min',
      expect.stringMatching(/^Answer · Anton · Opus 5.5 · Done · Done today, 11:57\sAM$/), expect.stringMatching(/^Plan · Claude · your sign-in · Opus 5.5 · High · Done · Done today, 11:20\sAM$/),
    ]);
    /* The finding shows once, in the card, never under its writer. */
    expect(within(agents).queryByRole('button', { name: /^Where the sync job retries/ })).toBeNull();
    expect(await within(findings).findByText(/^Last changed by Build, \d+:\d{2}/)).toBeVisible();
    expect(within(findings).getByRole('button', { name: 'Where the sync job retries' })).toBeVisible();
    expect(within(findings).getByText('In the Library · NW-128')).toBeVisible();
    expect(Array.from(right.querySelectorAll('.factory-panel-card__toggle b'), node => node.textContent))
      .toEqual(['Findings', 'Properties', 'Stages', 'Time and cost', 'Activity']);
    expect(within(findings).getByRole('button', { expanded: true })).toHaveAccessibleName('Findings');
    expect(within(overview).queryByRole('complementary')).toBeNull();
    /* Overview's document is the Description bare, in place, with no card. */
    expect(vi.mocked(WorkItemDescription).mock.calls.every(([props]) => props.inPlace === true)).toBe(true);
    expect(vi.mocked(WorkItemDescription).mock.lastCall?.[0]).toMatchObject({ notesPageId: 'note', inPlace: true, onOpenPage });
    expect(vi.mocked(WorkItemDescription).mock.lastCall?.[0]).not.toHaveProperty('frame');
  });

  it("shows a muted line for the document, and the Details tab's card with it and no Edit, when the work item has no Description", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const overview = screen.getByRole('tabpanel');
    expect(within(overview).getByText('No User story yet.')).toHaveClass('factory-wi-empty');
    expect(within(overview).queryByRole('group', { name: 'User story' })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    const card = within(screen.getByRole('tabpanel')).getByRole('group', { name: 'User story' });
    expect(within(card).getByText('No User story yet.')).toHaveClass('factory-wi-empty');
    expect(within(card).getAllByRole('button')).toEqual([within(card).getByRole('button', { name: 'User story' })]);
    expect(WorkItemDescription).not.toHaveBeenCalled();
  });

  /* The Details tab is a tab, and each ask row's Details names its row, so
     no two buttons on the page share a name. */
  it('names no button "Details" alone, with the Details tab, and an ask row\'s Details by its row', () => {
    const permission = ask('perm', { kind: 'permission', session_id: 'build', work_item_id: ID, summary: 'Run npm test?' });
    page({ asks: <FactoryAskCards layout="rows" asks={[permission]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} /> }, {}, [permission]);
    expect(screen.queryAllByRole('button', { name: 'Details' })).toEqual([]);
    expect(screen.getByRole('tab', { name: 'Details' })).toBeVisible();
    const row = within(strip()).getByRole('group', { name: /Run npm test\?$/ });
    expect(within(row).getByRole('button', { name: /^Details / })).toHaveAccessibleName('Details Permission Run npm test?');
  });

  it("passes the stage row a control's request to answer, and the session window the stops the user approved", async () => {
    const { useWorkItemControlCalls: actual } = await vi.importActual<typeof import('./WorkItemControls')>('./WorkItemControls');
    const answerRequest = { askId: 'q1' };
    vi.mocked(useWorkItemControlCalls).mockImplementation(options => ({ ...actual(options), answerRequest }));
    const event = (seq: number, kind: string, data: Record<string, unknown>) => ({ seq, kind, at: minutesAgo(60 - seq), session_id: 'build',
      work_item_id: ID, harness: 'claude_code', source: 'sidecar', data });
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [
      event(1, 'ask.opened', { ask_id: 'q1', kind: 'skill_stop', skill_step_id: 'ux' }),
      event(2, 'ask.answered', { ask_id: 'q1', decision: 'continue_step' }),
    ], loaded: true, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
    page();
    expect(vi.mocked(WorkItemStageRow).mock.lastCall?.[0].answerRequest).toBe(answerRequest);
    expect([...vi.mocked(WorkItemSession).mock.lastCall?.[0].approvedStops?.keys() ?? []]).toEqual(['ux']);
    vi.mocked(useWorkItemControlCalls).mockImplementation(actual);
  });

  it('shows the state of each agent in words in place of its step, and a sign-off with its time', () => {
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [
      { seq: 1, kind: 'ask.opened', at: minutesAgo(60), session_id: 'start', work_item_id: ID, harness: 'claude_code', source: 'sidecar',
        data: { ask_id: 'so-1', kind: 'sign_off' } },
      { seq: 2, kind: 'ask.answered', at: minutesAgo(45), session_id: 'start', work_item_id: ID, harness: 'claude_code', source: 'sidecar',
        data: { ask_id: 'so-1', kind: 'sign_off', decision: 'sign_off' } },
    ], loaded: true, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
    page();
    const states = Array.from(document.querySelectorAll('.factory-wi-agent__state'), node => node.textContent);
    const signedOff = new Date(minutesAgo(45)).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    expect(states).toEqual(['Needs you', 'Done', 'Signed off today, ' + signedOff]);
    expect(screen.getByRole('button', { name: /^Build · .* · Needs you · / })).not.toHaveTextContent('Build plan');
  });

  /* Until the history loads, nothing says whether an agent was signed off,
     so a row that could read Signed off reads nothing; a failed read says
     so over the agents, with its Retry. */
  it("reads no sign-off or Done before the history loads, and says over the agents when it can't load", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retry = vi.fn();
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [], loaded: false, sends: [], comments: [], failed: true, commentsFailure: null, retry });
    page();
    const states = () => Array.from(document.querySelectorAll('.factory-wi-agent__state'), node => node.textContent);
    expect(states()).toEqual(['Needs you', '', '']);
    const right = screen.getByRole('complementary');
    const alert = within(right).getByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load this work item’s activity.');
    expect(alert.compareDocumentPosition(within(right).getByRole('region', { name: 'Agents' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
    /* The Activity view says it over its own timeline, so the line shows once. */
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getAllByText('Couldn’t load this work item’s activity.')).toHaveLength(1);
    expect(within(screen.getByRole('tabpanel')).getByRole('alert')).toHaveTextContent('Couldn’t load this work item’s activity.');
  });

  it('opens Priority from P and Due from D with Properties folded, going to Overview from the Terminal tab', async () => {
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
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    act(() => keys.priority?.(ID));
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
    await user.keyboard('{Escape}');
    const properties = screen.getByRole('button', { name: 'Properties' });
    await user.click(properties);
    expect(properties).toHaveAttribute('aria-expanded', 'false');
    act(() => keys.due?.(ID));
    expect(properties).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Due date' })).toBeVisible());
  });

  it.each(['priority', 'due'] as const)('goes to Overview from the Chat tab for the %s key, and opens its editor', async action => {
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
    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.getByRole('article')).toHaveAttribute('data-tab', 'chat');
    act(() => keys[action]?.(ID));
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('article')).toHaveAttribute('data-tab', 'overview');
    if (action === 'priority') expect(await screen.findAllByRole('menuitemradio')).toHaveLength(5);
    else await waitFor(() => expect(screen.getByRole('dialog', { name: 'Due date' })).toBeVisible());
  });

  /* The session's terminal takes focus only while the page's pane holds it. */
  it.each([[false, false], [true, true], [undefined, true]] as const)(
    "passes navigationActive %s to the session window as focused %s",
    (navigationActive, focused) => {
      page({ navigationActive });
      expect(vi.mocked(WorkItemSession).mock.lastCall?.[0]).toMatchObject({ focused, active: true });
    },
  );

  it('keeps an answer typed in an ask while the user looks at Activity', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ asks: <label>Note<input /></label> });
    await user.type(screen.getByRole('textbox', { name: 'Note' }), 'keep the timeout');
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('keep the timeout');
  });

  it('shows a stale load on both views, and a failed read with its Retry', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retryPages = vi.fn();
    const retryDescription = vi.fn();
    const retryHistory = vi.fn();
    page({ notice: <p role="status">Showing the last snapshot</p> });
    vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: true, retry: retryPages });
    vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: true, retry: retryDescription });
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [], loaded: false, sends: [], comments: [], failed: true, commentsFailure: null, retry: retryHistory });
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(screen.getByRole('status')).toHaveTextContent('Showing the last snapshot');
    const view = screen.getByRole('tabpanel');
    const alerts = (root: HTMLElement) => within(root).getAllByRole('alert').map(alert => alert.textContent);
    expect(alerts(view)).toEqual(['Couldn’t load the User story’s history.Retry', 'Couldn’t load this work item’s activity.Retry']);
    /* The findings' line sits over the Findings card alone, on every view. */
    expect(alerts(screen.getByRole('complementary'))).toEqual(['Couldn’t load this work item’s findings.Retry']);
    await user.click(within(view).getAllByRole('button', { name: 'Retry' })[0]);
    expect(retryDescription).toHaveBeenCalledOnce();
    await user.click(within(view).getAllByRole('button', { name: 'Retry' })[1]);
    expect(retryHistory).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByRole('status')).toHaveTextContent('Showing the last snapshot');
    const right = screen.getByRole('complementary');
    expect(alerts(right)).toEqual(['Couldn’t load this work item’s activity.Retry', 'Couldn’t load this work item’s findings.Retry']);
    await user.click(within(within(right).getAllByRole('alert')[1]).getByRole('button', { name: 'Retry' }));
    expect(retryPages).toHaveBeenCalledOnce();
  });

  /* A failed comments read with none landed says so, so a to-do's comments
     never read as none. */
  it('says the comments could not load, with Retry only for a failure a later try can fix', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const retryHistory = vi.fn();
    const history = { events: [], loaded: true, sends: [], comments: [], failed: false, retry: retryHistory };
    vi.mocked(useWorkItemHistory).mockReturnValue({ ...history, commentsFailure: { retry: false } });
    page();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(within(screen.getByRole('tabpanel')).getByRole('alert')).toHaveTextContent(/^Couldn’t load the comments\.$/);
    expect(within(screen.getByRole('tabpanel')).queryByRole('button', { name: 'Retry' })).toBeNull();
    /* The switch draws the page again, with the history's new failure. */
    vi.mocked(useWorkItemHistory).mockReturnValue({ ...history, commentsFailure: { retry: true } });
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await user.click(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'Retry' }));
    expect(retryHistory).toHaveBeenCalledOnce();
  });

  it('names the agent that captured the work item, in Properties and in Activity', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({}, { origin: { page_id: null, session_id: 'start', url: null, line: null },
      sources: [{ provider: 'github', ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' }] });
    const panel = screen.getByRole('complementary');
    expect(within(panel).getByText(/, by Plan$/)).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const texts = Array.from(screen.getByRole('tabpanel').querySelectorAll('.factory-wi-event__text'), node => node.textContent);
    expect(texts.at(-1)).toBe('Plan created the work item');
  });

  it("opens Activity with the item's answers from every agent, newest first, and adds a question that closes in this window", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const plan = ask('signed-plan', { kind: 'sign_off', session_id: 'start', work_item_id: ID, state: 'answered',
      summary: 'Sign off on Plan?', closed_at: minutesAgo(24 * 60) });
    const onPage = ask('on-page', { kind: 'question', session_id: 'build', work_item_id: ID, state: 'withdrawn',
      summary: 'Should a 404 retry?', closed_at: minutesAgo(3), withdrawal_reason: 'answered on the page' });
    const request = 'http://localhost/api/v1/factory/answers?work_item_id=' + ID;
    vi.mocked(authFetch).mockImplementation(async url => String(url) === request
      ? Response.json({ asks: [plan, onPage], next_before: null }) : new Response(null, { status: 404 }));
    const inWindow = ask('in-window', { session_id: 'build', kind: 'question', summary: 'Log each try?', storeEpoch: 1 });
    const inbox = { asks: [inWindow], answer: vi.fn(), latest: [] };
    const view = page({ inbox });
    expect(vi.mocked(authFetch).mock.calls.some(([url]) => url === request)).toBe(false);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const panel = screen.getByRole('tabpanel', { name: 'Activity' });
    const card = within(panel).getByRole('region', { name: 'Your answers on this work item' });
    expect(panel.firstElementChild).toBe(card);
    expect(within(card).getByRole('heading')).toHaveTextContent('Your answers on this work item· newest first');
    await within(card).findByText('Withdrawn · answered on the page');
    const rows = () => within(card).getAllByRole('listitem');
    expect(rows()).toHaveLength(2);
    expect(rows()[0]).toHaveTextContent('Build · Question');
    expect(rows()[0]).toHaveTextContent('Should a 404 retry?');
    expect(rows()[1]).toHaveTextContent('Plan · Sign-off');
    const today = rows()[0].querySelector('time');
    expect(today).toHaveTextContent(/^11:57\sAM$/);
    const fullDate = /^Friday, December 4, 2026(?:,| at) 11:57\sAM$/;
    expect(today).toHaveAttribute('title', expect.stringMatching(fullDate));
    expect(today).toHaveAccessibleName(fullDate);
    const yesterday = rows()[1].querySelector('time');
    /* The 64px time column reads the weekday alone within the week. */
    expect(yesterday).toHaveTextContent(/^Thu$/);
    expect(yesterday).toHaveAttribute('datetime', plan.closed_at);
    expect(yesterday).toHaveAccessibleName(/^Thursday, December 3, 2026(?:,| at) 12:00\sPM$/);
    expect(card.compareDocumentPosition(within(panel).getByRole('group', { name: 'Show' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // A stream opening can name only its session. Its item comes from that session.
    const closed = { ...inWindow, state: 'answered' as const, answer_text: 'Yes', closed_at: minutesAgo(1) };
    view.rerender(shown({ inbox: { ...inbox, asks: [closed,
      { ...closed, ask_id: 'another-item', work_item_id: 'another-item' },
      { ...closed, ask_id: 'another-project', project_id: 'another-project' },
      { ...closed, ask_id: 'old-epoch', storeEpoch: 0 },
    ] } }));
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveTextContent('Build · Question');
    expect(rows()[0]).toHaveTextContent('Log each try?');
    expect(rows()[0]).toHaveTextContent('Your own answer');
  });

  it('shows the empty line on Activity when the work item has only open asks', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const card = screen.getByRole('region', { name: 'Your answers on this work item' });
    expect(await within(card).findByText('No answers yet. Each ask you answer moves here.')).toBeVisible();
    expect(within(card).queryByRole('listitem')).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.queryByRole('region', { name: 'Your answers on this work item' })).toBeNull();
  });

  it("opens the Activity view from See all, newest first, and narrows it with a filter", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    expect(screen.getByRole('button', { name: 'See all' })).toHaveClass('btn-link');
    await user.click(screen.getByRole('button', { name: 'See all' }));
    expect(screen.getByRole('tab', { name: 'Activity' })).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByRole('complementary');
    expect(within(panel).queryByRole('button', { name: 'See all' })).toBeNull();
    const view = screen.getByRole('tabpanel');
    const texts = () => Array.from(view.querySelectorAll('.factory-wi-event__text'), node => node.textContent);
    expect(texts()[0]).toBe('Build asks you to approve its plan');
    expect(texts().at(-1)).toBe('You created the work item');
    expect(Array.from(within(view).getByRole('group', { name: 'Show' }).querySelectorAll('button'), chip => chip.textContent))
      .toEqual(['All', 'Asks', 'Agents', 'Findings', 'User story', 'Comments']);
    await user.click(within(view).getByRole('button', { name: 'Findings' }));
    expect(within(view).getByRole('button', { name: 'Findings' })).toHaveAttribute('aria-pressed', 'true');
    expect(texts()).toEqual(['Build wrote Where the sync job retries']);
  });

  it('drops the Activity card on the Activity tab alone, and keeps it on Details', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const panel = screen.getByRole('complementary');
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    expect(within(panel).getByRole('group', { name: 'Activity' })).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(within(panel).queryByRole('group', { name: 'Activity' })).toBeNull();
  });

  it("lists the history's launches, Stops, ends and comments, each with its own mark, and the comments alone under Comments", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const at = (seq: number, minutes: number, kind: string, sessionId: string, data: Record<string, unknown>): WorkItemEvent =>
      ({ seq, kind, at: minutesAgo(minutes), session_id: sessionId, work_item_id: ID, harness: 'codex_engine', source: 'launcher', data });
    const anchor = { page_id: 'f1', version: 1, block_line: 3, quote: 'retries twice', end_quote: null, prefix: '', suffix: '' };
    const sent: TraySendRow = {
      send_id: 'snd-1', page_id: 'f1', project_id: 'p1', session_id: 'build', agent_name: 'build-3f9a', state: 'answered', reason: null,
      note_count: 2, created_at: minutesAgo(4), updated_at: minutesAgo(3), read_at: null, answered_at: minutesAgo(3), resolved_at: null,
      reply: 'It retries **three** times now.', answered_version: 2, closed: false, notes: [], work_item_id: ID, sent_message: null,
      sent_notes: [{ note_id: 'n1', anchor, note: 'Should this be three?', line: 3 },
        { note_id: 'n2', anchor: { ...anchor, quote: 'the wait', end_quote: 'doubles' }, note: null, line: 4 }],
    };
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [
      at(1, 30, 'session.launching', 'review', { name: 'Review', flow_agent: 'review', model: 'gpt-5.5', effort: 'high', mode: 'manual' }),
      /* The window's Stop, which the sidecar held until the turn ended. */
      { ...at(2, 26, 'stop.requested', 'review', { attempt_id: 'stop-1', how: 'now', interrupt_pending: false }), source: 'window' },
      { ...at(3, 25, 'stopped', 'review', { attempt_id: 'stop-1', how: 'now' }), source: 'sidecar' },
      at(4, 24, 'session.ended', 'review', { reason: 'other' }),
      at(5, 24, 'ask.opened', 'review', { handoff: { kind: 'ended', session_id: 'review' } }),
    ], loaded: true, sends: [sent], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
    page();
    /* The panel's Activity card marks the comment with the same initials. */
    expect(screen.getByRole('complementary').querySelector('[data-type="comment"] .factory-wi-event__avatar')?.textContent).toBe('AM');
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const view = screen.getByRole('tabpanel');
    /* Each row's mark: its glyph's class, or a comment's avatar's initials. */
    const rows = () => Array.from(view.querySelectorAll('.factory-wi-event'), row => [row.getAttribute('data-type'),
      row.querySelector('.factory-wi-event__text')?.textContent, row.querySelector('.factory-wi-event__icon svg')?.getAttribute('class')
        ?? row.querySelector('.factory-wi-event__icon .factory-wi-event__avatar')?.textContent]);
    expect(rows().filter(([type]) => ['stop', 'end', 'comment'].includes(type!) || type === 'launch')).toEqual([
      ['comment', 'You commented on Where the sync job retries', 'AM'],
      ['launch', 'Answer startedAnton · Opus 5.5', expect.stringContaining('square-terminal')],
      ['end', 'Review ended without a hand-off', expect.stringContaining('power')],
      ['stop', 'You stopped Review', expect.stringContaining('factory-stop')],
      ['launch', 'Review startedCodex · MindsHub · GPT-5.5 · High', expect.stringContaining('square-terminal')],
      ['launch', 'Build startedClaude · your sign-in · Opus 5.5 · Xhigh', expect.stringContaining('square-terminal')],
      ['launch', 'Plan startedClaude · your sign-in · Opus 5.5 · High', expect.stringContaining('square-terminal')],
    ]);
    await user.click(within(view).getByRole('button', { name: 'Comments' }));
    expect(rows().map(([type, text]) => [type, text])).toEqual([['comment', 'You commented on Where the sync job retries']]);
    const comment = view.querySelector('.factory-wi-event') as HTMLElement;
    expect(comment.querySelector('.factory-wi-event__more > .library-send-thread')).not.toBeNull();
    expect(Array.from(comment.querySelectorAll('blockquote'), quote => quote.textContent)).toEqual(['retries twice', 'the wait…doubles']);
    expect(within(comment).getByText('Should this be three?')).toBeVisible();
    expect(within(comment).getByText('three').tagName).toBe('STRONG');
    expect(within(comment).getByText('Build', { selector: 'strong' })).toBeVisible();
  });

  /* Review's open ended card would say again what its end entry says, so
     the Activity view and the panel's Activity card leave the card out and
     keep Build's plan review. */
  it("leaves an open ended card out of the Activity view and the panel's card, and keeps the agent's end and the other asks", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const at = (seq: number, minutes: number, kind: string, data: Record<string, unknown>): WorkItemEvent =>
      ({ seq, kind, at: minutesAgo(minutes), session_id: 'review', work_item_id: ID, harness: 'claude_code', source: 'launcher', data });
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [
      at(1, 20, 'session.launching', { name: 'Review', flow_agent: 'review', mode: 'manual' }),
      at(2, 1, 'session.ended', { reason: 'prompt_input_exit' }),
      at(3, 1, 'ask.opened', { ask_id: 'ended-review', kind: 'next_agent', handoff: { kind: 'ended', flow_agent: 'review' } }),
    ], loaded: true, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
    const endedCard = ask('ended-review', { kind: 'next_agent', session_id: 'review', agent_name: 'Review', work_item_id: ID,
      opened_at: minutesAgo(1), summary: 'Review ended without a hand-off.',
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false } });
    page({}, {}, [endedCard, planAsk]);
    const texts = (root: Element) => Array.from(root.querySelectorAll('.factory-wi-event__text'), node => node.textContent ?? '');
    const card = texts(screen.getByRole('complementary'));
    expect(card).toEqual([expect.stringMatching(/^Review ended without a hand-off · /), expect.stringMatching(/^Build asks you to approve its plan · /),
      expect.stringMatching(/^Build wrote Where the sync job retries · /)]);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const view = screen.getByRole('tabpanel');
    expect(texts(view).slice(0, 3)).toEqual(['Review ended without a hand-off', 'Build asks you to approve its plan',
      'Build wrote Where the sync job retries']);
    expect(texts(view).filter(text => text.startsWith('Review asks'))).toEqual([]);
    await user.click(within(view).getByRole('button', { name: 'Asks' }));
    expect(texts(view)).toEqual(['Build asks you to approve its plan']);
  });

  /* The sidecar's TraySendRow: a note the user removed from the tray after
     the send came back leaves sent_notes, and sent_message holds the text. */
  it('shows the message a comment typed, and counts every note it sent, once a note it carried left the tray', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const anchor = { page_id: 'f1', version: 1, block_line: 3, quote: 'retries twice', end_quote: null, prefix: '', suffix: '' };
    const sent: TraySendRow = {
      send_id: 'snd-2', page_id: 'f1', project_id: 'p1', session_id: 'build', agent_name: 'build-3f9a', state: 'resolved', reason: null,
      note_count: 2, created_at: minutesAgo(4), updated_at: minutesAgo(3), read_at: null, answered_at: minutesAgo(3), resolved_at: minutesAgo(3),
      reply: 'Both are fixed.', answered_version: 2, closed: true, notes: [], work_item_id: ID,
      sent_notes: [{ note_id: 'n1', anchor, note: 'Should this be three?', line: 3 }],
      sent_message: 'snd-2: notes from the Library tray on f1.md.\n\nPassage 1 at f1.md:3.\nMy note: Should this be three?\n\n'
        + 'Passage 2 at f1.md:9.\nMy note: Log **each** wait.',
    };
    const empty: TraySendRow = { ...sent, send_id: 'snd-3', created_at: minutesAgo(6), note_count: 1, sent_notes: [], sent_message: null, reply: null };
    vi.mocked(useWorkItemHistory).mockReturnValue({ events: [], loaded: true, sends: [sent, empty], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
    page();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const view = screen.getByRole('tabpanel');
    await user.click(within(view).getByRole('button', { name: 'Comments' }));
    const rows = Array.from(view.querySelectorAll('.factory-wi-event'), row => row as HTMLElement);
    expect(rows.map(row => row.querySelector('.factory-wi-event__text')?.textContent))
      .toEqual(['You commented on Where the sync job retries', 'You commented on Where the sync job retries']);
    expect(rows[0].querySelector('blockquote')).toBeNull();
    expect(within(rows[0]).getByText(/Passage 2 at f1\.md:9/)).toBeVisible();
    expect(within(rows[0]).getByText('each').tagName).toBe('STRONG');
    expect(within(rows[0]).getByText('Both are fixed.')).toBeVisible();
    expect(rows[1].querySelector('.factory-wi-event__more')).toBeNull();
  });

  it('labels each block an agent added to the description with its agent and age, from its version, at its spot', () => {
    /* A code block under the user's paragraph has no place for a label in the Markdown, so the reader draws it before the block. */
    const outside = { quote: 'retry()', spot: { line: '```', occurrence: 0, place: 'block' as const } };
    const above = { quote: '## Checks', spot: { line: '| Check | Result |', occurrence: 0, place: 'above' as const } };
    vi.mocked(useDescriptionChanges).mockReturnValue({ value: [
      { version: version(5, 'build', 12, { actor_name: 'build-3f9a' }), blocks: added('- Keep the timeout.', 'Log each wait.') },
      { version: version(4, 'gone', 30, { actor_name: 'Review' }), blocks: [above, outside] },
      { version: version(3, 'build', 3 * 60 + 5), blocks: added('From this morning.') },
      /* Yesterday, by an agent the snapshot no longer lists: its label is
         its flow agent's, not its launch name. */
      { version: version(2, 'gone-review', 26 * 60, { actor_name: 'review-3f9a', actor_flow_agent: 'review' }), blocks: added('From yesterday.') },
    ], failed: false, retry: vi.fn() });
    const labels = vi.fn();
    vi.mocked(WorkItemDescription).mockImplementation(props => { labels(props.blockLabels); return <></>; });
    page({}, { notes_page_id: 'note' });
    expect(labels).toHaveBeenLastCalledWith([
      lineLabel('- Keep the timeout.', 'Build, 12 min ago:'), lineLabel('Log each wait.', 'Build, 12 min ago:'),
      { ...above.spot, label: 'Review, 30 min ago:' }, { ...outside.spot, label: 'Review, 30 min ago:' },
      lineLabel('From this morning.', 'Build, 3 h ago:'),
      lineLabel('From yesterday.', 'Review, 1 d ago:'),
    ]);
  });

  /* Each version an agent saves to the note carries its session, and the
     sidecar adds the name and the flow agent of the launch that held that
     session, also for a launch on no work item, as the coordinator's is. */
  it("labels an agent's append, Plan's signed-off draft and the coordinator's append each with its agent's name", () => {
    vi.mocked(useDescriptionChanges).mockReturnValue({ value: [
      /* The project's coordinator is no agent of the work item, so no row of
         the work item's agents names it: the version's own launch does. */
      { version: version(5, 'coordinator-1', 2, { actor_name: 'coordinator-general', actor_flow_agent: 'coordinator' }),
        blocks: added('Blocked on the schema change.') },
      /* One of the work item's agents, by its row among them. */
      { version: version(4, 'build', 12, { actor_name: 'build-3f9a', actor_flow_agent: 'build' }), blocks: added('- Keep the timeout.') },
      /* The draft the user signed off, whose version's actor is Plan's session. */
      { version: version(3, 'start', 40, { actor_name: 'start-work-3f9a', actor_flow_agent: 'start_work' }),
        blocks: added('Add a retry with a backoff to the sync job.', '- Retry three times.') },
      /* A coordinator the sidecar names only by its launch, with no flow
         agent, as a sidecar older than the field does: the launch's name. */
      { version: version(2, 'coordinator-0', 50, { actor_name: 'coordinator-general' }), blocks: added('Split from the import work.') },
      /* A session the sidecar has no name for. */
      { version: version(1, 'unknown', 55), blocks: added('First words.') },
    ], failed: false, retry: vi.fn() });
    const labels = vi.fn();
    vi.mocked(WorkItemDescription).mockImplementation(props => { labels(props.blockLabels); return <></>; });
    page({}, { notes_page_id: 'note' });
    expect(labels).toHaveBeenLastCalledWith([
      lineLabel('Blocked on the schema change.', 'Coordinator, 2 min ago:'),
      lineLabel('- Keep the timeout.', 'Build, 12 min ago:'),
      lineLabel('Add a retry with a backoff to the sync job.', 'Plan, 40 min ago:'),
      lineLabel('- Retry three times.', 'Plan, 40 min ago:'),
      lineLabel('Split from the import work.', 'coordinator-general, 50 min ago:'),
      lineLabel('First words.', 'An agent, 55 min ago:'),
    ]);
  });

  /* The page's own description reads and the Library's reader, in place of
     this file's mocks, over a sidecar that holds the note and its versions.
     An append to the note comes as a `report.written` event that names the
     note, which the Inbox counts by its page (libraryWrites). */
  it("reads the description again for a version saved to its note, and shows each agent's append under its name", async () => {
    const reads = await vi.importActual<typeof import('./useWorkItemReads')>('./useWorkItemReads');
    const library = await vi.importActual<typeof import('../library/LibraryPage')>('../library/LibraryPage');
    vi.mocked(useDescriptionChanges).mockImplementation(reads.useDescriptionChanges);
    vi.mocked(WorkItemDescription).mockImplementation(library.WorkItemDescription);
    /* The user's own words, which take no label. */
    const stored = [{ ...version(1, 'owner', 40, { actor: { kind: 'user', id: 'owner' } }), body_markdown: 'Retry the sync job.' }];
    const noteReads: string[] = [];
    vi.mocked(authFetch).mockImplementation(async url => {
      const [path, list, number] = new URL(url).pathname.match(/\/factory\/library\/pages\/note(\/versions(?:\/(\d+))?)?$/) ?? [];
      /* Every other read of the page waits, as the account line's does. */
      if (!path) return new Promise<Response>(() => {});
      noteReads.push(number ? 'version ' + number : list ? 'versions' : 'page');
      const head = stored[stored.length - 1];
      const answer = number ? stored[Number(number) - 1]
        : list ? versionListOf(stored.map(({ body_markdown: _body, ...listed }) => listed).reverse())
        : { ...finding, page_id: 'note', kind: 'user_story', title: 'Add retry to the sync job', head_version: head.version, version: head.version,
          body_markdown: head.body_markdown, file_state: 'ok' };
      return new Response(JSON.stringify(answer));
    });
    const onOpenPage = vi.fn();
    const view = page({ onOpenPage }, { notes_page_id: 'note' }, [planAsk], 1, writes([]));
    let card = (await screen.findByText('Retry the sync job.')).closest('section') as HTMLElement;
    /* The Description reads the page and its versions, and the Overview's
       open editor lists the versions too, each on its own clock. */
    await waitFor(() => expect([...noteReads].sort()).toEqual(['page', 'versions', 'versions']));
    expect(card.querySelector('strong')).toBeNull();

    /* Build appends. Until the Inbox reports the change, nothing reads again. */
    stored.push({ ...version(2, 'build', 2, { actor_name: 'build-3f9a', actor_flow_agent: 'build' }),
      body_markdown: 'Retry the sync job.\n\nKeep the timeout at 30 seconds.' });
    const before = noteReads.length;
    view.rerender(shown({ onOpenPage }, { notes_page_id: 'note' }, [planAsk], 1, writes([])));
    expect(noteReads).toHaveLength(before);
    expect(within(card).queryByText('Keep the timeout at 30 seconds.')).toBeNull();

    view.rerender(shown({ onOpenPage }, { notes_page_id: 'note' }, [planAsk], 1, writes([], [['note', 1]])));
    /* The Overview's document is its open editor, which takes the append and
       labels no block, as the boards draw it. The Details tab's Description
       labels each agent's block. */
    const documentBox = () => document.querySelector('section.library-in-place') as HTMLElement;
    await waitFor(() => expect(documentBox()).toHaveTextContent('Keep the timeout at 30 seconds.'));
    expect(within(documentBox()).queryByText('Build, 2 min ago:')).toBeNull();
    /* The read after the change gets the page, the version list and the
       bodies of the append and of the version it added to. The open editor
       lists the versions for the head that moved and reads the append it
       takes in. */
    await waitFor(() => expect(noteReads.slice(before).sort()).toEqual(['page', 'version 1', 'version 2', 'version 2', 'versions', 'versions']));
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    card = (await screen.findAllByText('Retry the sync job.')).map(text => text.closest('section'))
      .find(section => section && !section.classList.contains('library-in-place')) as HTMLElement;
    const label = await within(card).findByText('Build, 2 min ago:');
    expect(label.tagName).toBe('STRONG');
    expect(label.closest('p')).toHaveTextContent('Build, 2 min ago: Keep the timeout at 30 seconds.');
    expect(within(card).getByText('Retry the sync job.')).toBeVisible();
    expect(card.querySelectorAll('strong')).toHaveLength(1);

    /* Review appends the line Build appended. The append is Review's own
       block, labeled on its own copy, and Build's label stays on Build's. */
    stored.push({ ...version(3, 'review-1', 1, { actor_name: 'review-3f9a', actor_flow_agent: 'review' }),
      body_markdown: 'Retry the sync job.\n\nKeep the timeout at 30 seconds.\n\nKeep the timeout at 30 seconds.' });
    view.rerender(shown({ onOpenPage }, { notes_page_id: 'note' }, [planAsk], 1, writes([], [['note', 2]])));
    const review = await within(card).findByText('Review, 1 min ago:');
    expect(review.closest('p')).toHaveTextContent('Review, 1 min ago: Keep the timeout at 30 seconds.');
    expect(review.closest('p')?.getAttribute('data-line')).toBe('5');
    expect(within(card).getByText('Build, 2 min ago:').closest('p')?.getAttribute('data-line')).toBe('3');
    expect(card.querySelectorAll('strong')).toHaveLength(2);
  });

  /* The page's own reads and the Library's reader, in place of this file's
     mocks, over a sidecar whose list holds the finding `f1` and whose note
     holds one version. Answers the reads the page makes, in order. */
  async function libraryReadsOnPage(): Promise<string[]> {
    const reads = await vi.importActual<typeof import('./useWorkItemReads')>('./useWorkItemReads');
    const library = await vi.importActual<typeof import('../library/LibraryPage')>('../library/LibraryPage');
    vi.mocked(useWorkItemPages).mockImplementation(reads.useWorkItemPages);
    vi.mocked(useDescriptionChanges).mockImplementation(reads.useDescriptionChanges);
    vi.mocked(WorkItemDescription).mockImplementation(library.WorkItemDescription);
    const stored = { ...version(1, 'build', 5), body_markdown: 'Retry the sync job.' };
    const libraryReads: string[] = [];
    vi.mocked(authFetch).mockImplementation(async url => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith('/factory/library/pages')) {
        libraryReads.push('pages of ' + searchParams.get('work_item_id'));
        return new Response(JSON.stringify({ pages: [finding], watcher_stopped: false }));
      }
      const [path, list, number] = pathname.match(/\/factory\/library\/pages\/note(\/versions(?:\/(\d+))?)?$/) ?? [];
      /* Every other read of the page waits, as the account line's does. */
      if (!path) return new Promise<Response>(() => {});
      libraryReads.push(number ? 'version ' + number : list ? 'versions' : 'page');
      const { body_markdown: body, ...listed } = stored;
      const answer = number ? stored : list ? versionListOf([listed])
        : { ...finding, page_id: 'note', kind: 'user_story', title: 'Add retry to the sync job', head_version: 1, version: 1, body_markdown: body, file_state: 'ok' };
      return new Response(JSON.stringify(answer));
    });
    return libraryReads;
  }
  const other = '9c1e5a7b-2d3f-4e6a-8b9c-0d1e2f3a4b5c';

  /* A kept page that another view hides holds its read counts, so it reads
     nothing for the changes it missed and reads once when it shows again. */
  it('reads nothing while a kept view hides it, and reads once when it shows again', async () => {
    const libraryReads = await libraryReadsOnPage();
    const kept = (fileRead: number, visible: boolean) => <WorkspaceViewShownContext.Provider value={visible}>
      {shown({}, { notes_page_id: 'note' }, [planAsk], fileRead, writes([]))}
    </WorkspaceViewShownContext.Provider>;
    const view = render(kept(1, true));
    await waitFor(() => expect(libraryReads).toContain('pages of ' + ID));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    const first = libraryReads.filter(read => read !== 'version 1').length;
    view.rerender(kept(1, false));
    view.rerender(kept(2, false));
    view.rerender(kept(3, false));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(libraryReads.filter(read => read !== 'version 1')).toHaveLength(first);
    view.rerender(kept(3, true));
    await waitFor(() => expect(libraryReads.filter(read => read === 'pages of ' + ID)).toHaveLength(2));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(libraryReads.filter(read => read === 'pages of ' + ID)).toHaveLength(2);
    expect(libraryReads.filter(read => read === 'page')).toHaveLength(2);
  });

  /* A version saved for another work item, such as an agent's append to
     that work item's description, reads nothing here. The Inbox counts a
     note's version by its page only, and the page list leaves notes out, so
     an append to this work item's note lists no pages again. */
  it("reads its pages, versions and description again for a version saved for its work item, its versions and description for one saved to its note, and none for another work item's", async () => {
    const libraryReads = await libraryReadsOnPage();
    const view = render(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([])));
    /* The description's reads, and the list of the document's open editor, which looks for a newer version. */
    await waitFor(() => expect([...libraryReads].sort()).toEqual(['page', 'pages of ' + ID, 'version 1', 'versions', 'versions']));

    /* A version saved for another work item, or to its note, reads nothing. */
    libraryReads.length = 0;
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 1]], [['other-note', 1]])));
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 2]], [['other-note', 2]])));
    await act(async () => {});
    expect(libraryReads).toEqual([]);

    /* One for this work item reads its pages, its versions and its description again. */
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 2], [ID, 1]], [['other-note', 2]])));
    await waitFor(() => expect([...libraryReads].sort()).toEqual(['page', 'pages of ' + ID, 'versions']));

    /* One that names its note reads its versions and its description again, and lists no pages. */
    libraryReads.length = 0;
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 3], [ID, 1]], [['other-note', 2], ['note', 1]])));
    await waitFor(() => expect([...libraryReads].sort()).toEqual(['page', 'versions']));
    await act(async () => {});
    expect([...libraryReads].sort()).toEqual(['page', 'versions']);
  });

  /* An agent started to update one of this work item's findings saves under
     its own work item, so the save names this page's finding and another
     work item. */
  it("lists its pages again for a version another work item's agent saved to a page it lists, and reads nothing for a page it doesn't list", async () => {
    const libraryReads = await libraryReadsOnPage();
    const view = render(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([])));
    /* The description's reads, and the list of the document's open editor, which looks for a newer version. */
    await waitFor(() => expect([...libraryReads].sort()).toEqual(['page', 'pages of ' + ID, 'version 1', 'versions', 'versions']));

    /* The agent on the other work item saves to that work item's own finding, which this page doesn't list. */
    libraryReads.length = 0;
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 1]], [['f9', 1]])));
    await act(async () => {});
    expect(libraryReads).toEqual([]);

    /* Then it updates this work item's finding f1: the list reads again, and the description doesn't. */
    view.rerender(shown({}, { notes_page_id: 'note' }, [planAsk], 1, writes([[other, 2]], [['f9', 1], [finding.page_id, 1]])));
    await waitFor(() => expect(libraryReads).toEqual(['pages of ' + ID]));
    await act(async () => {});
    expect(libraryReads).toEqual(['pages of ' + ID]);
  });

  it("opens a Claude Code agent on its Terminal and a finding in its work item with a plain click or ⌘-click", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onOpenAgent = vi.fn();
    const onOpenPage = vi.fn();
    page({ onOpenAgent, onOpenPage }, { findings_page_id: finding.page_id });
    await user.click(screen.getByRole('button', { name: /^Build · / }));
    expect(onOpenAgent).toHaveBeenLastCalledWith('build', { terminal: true });
    const findingButton = screen.getByRole('button', { name: 'Where the sync job retries' });
    await user.click(findingButton);
    expect(onOpenPage).toHaveBeenLastCalledWith({ id: 'f1', title: 'Where the sync job retries', projectId: 'p1', workItemId: ID });
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: /^Answer/ }));
    await user.click(findingButton);
    await user.keyboard('{/Meta}');
    expect(onOpenAgent).toHaveBeenLastCalledWith('anton', { terminal: false });
    expect(onOpenPage).toHaveBeenCalledTimes(2);
    expect(onOpenPage).toHaveBeenLastCalledWith({ id: 'f1', title: 'Where the sync job retries', projectId: 'p1', workItemId: ID });
  });

  it('opens on Overview, with the tabs Overview, Terminal, Chat, Details, Activity and Messages in that order', () => {
    page();
    const tabs = screen.getAllByRole('tab');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Overview', 'Terminal', 'Chat', 'Details', 'Activity', 'Messages']);
    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tablist', { name: 'Work item views' })).toContainElement(tabs[0]);
    expect(screen.getByRole('article')).toHaveAttribute('data-tab', 'overview');
  });

  /* The stage row is one node outside every panel, so a switch never draws it
     again, and it gets the current agent, the history's events and the asks.
     Its asks draw in the strip at the top of the left pane, outside every
     panel too, so they stay the same nodes, with their typed text, on every
     tab (WI-SentBack-Strip). */
  it('draws the stage row once, outside the tabs\' panels, and its asks in the left pane\'s strip, as the same nodes on every tab', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const stage = screen.getByTestId('stage-row');
    expect(screen.getAllByTestId('stage-row')).toHaveLength(1);
    expect(stage.closest('[role="tabpanel"]')).toBeNull();
    const asks = within(strip()).getByRole('region', { name: 'Plan review' });
    expect(asks).toBeVisible();
    expect(strip().closest('[role="tabpanel"]')).toBeNull();
    expect(vi.mocked(WorkItemStageRow).mock.lastCall?.[0]).toMatchObject({ agent: expect.objectContaining({ session_id: 'build' }),
      events: [], live: false });
    /* By identity: a deep match walks the whole DOM tree under the node. */
    expect(vi.mocked(WorkItemStageRow).mock.lastCall?.[0].cardsSlot).toBe(strip());
    for (const name of ['Terminal', 'Chat', 'Details', 'Activity', 'Messages', 'Overview']) {
      await user.click(screen.getByRole('tab', { name }));
      expect(screen.getByTestId('stage-row')).toBe(stage);
      expect(screen.getByRole('tablist').compareDocumentPosition(stage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(strip()).getByRole('region', { name: 'Plan review' })).toBe(asks);
    }
  });

  /* On Activity the strip opens the left pane, over Your answers on this work
     item and the timeline, on the same edges; the right pane opens with its
     own parts (WI-SentBack-Strip). */
  it('puts the strip over the Activity panel, its answers card and its timeline, in the left pane', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    const panel = screen.getByRole('tabpanel', { name: 'Activity' });
    const card = within(panel).getByRole('region', { name: 'Your answers on this work item' });
    expect(panel.firstElementChild).toBe(card);
    const left = strip().parentElement!;
    expect(left.contains(panel)).toBe(true);
    expect(strip().compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(strip()).getByRole('region', { name: 'Plan review' })).toBeVisible();
    expect(left.contains(screen.getByRole('complementary', { name: 'The agents, the findings and the details' }))).toBe(false);
  });

  /* One session window, moved by the layout, so the terminal never starts
     over: Overview and Terminal show the terminal, Chat the chat, and the
     other tabs keep it mounted with nothing to draw. */
  it('keeps the session window as the same node on Overview, Terminal and Chat, and mounted on the other tabs', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const session = screen.getByTestId('session');
    const props = () => vi.mocked(WorkItemSession).mock.lastCall?.[0];
    expect(props()).toMatchObject({ view: 'terminal', active: true, agent: expect.objectContaining({ session_id: 'build' }) });
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByTestId('session')).toBe(session);
    expect(screen.getByRole('article')).toHaveAttribute('data-tab', 'terminal');
    expect(props()).toMatchObject({ view: 'terminal', active: true });
    await user.click(screen.getByRole('tab', { name: 'Chat' }));
    expect(screen.getByTestId('session')).toBe(session);
    expect(props()).toMatchObject({ view: 'chat', active: true });
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    expect(screen.getByTestId('session')).toBe(session);
    expect(props()).toMatchObject({ active: false });
    await user.click(screen.getByRole('tab', { name: 'Overview' }));
    expect(screen.getByTestId('session')).toBe(session);
    expect(props()).toMatchObject({ view: 'terminal', active: true });
  });

  it("shows today's two halves on Details: the Description card on the left, with Edit, and the cards on the right", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({}, { notes_page_id: 'note' });
    const overview = screen.getByRole('tabpanel');
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    const details = screen.getByRole('tabpanel');
    expect(details.closest('.factory-wi__main')).not.toBeNull();
    expect(screen.getByRole('complementary', { name: 'The agents, the findings and the details' })).toBeVisible();
    /* The card is the second Description of the same note, drawn on Details
       alone; Overview's document stays mounted, hidden. */
    const card = vi.mocked(WorkItemDescription).mock.calls.map(([props]) => props).find(props => props.frame);
    expect(card).toMatchObject({ notesPageId: 'note', fill: true });
    expect(card?.inPlace).toBeUndefined();
    expect(overview).not.toBeVisible();
    expect(overview.isConnected).toBe(true);
  });

  it("shows the current agent's messages on Messages, and a muted line before any agent", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { unmount } = page();
    await user.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(within(screen.getByRole('tabpanel')).getByText('Messages of Build')).toBeVisible();
    expect(vi.mocked(AgentMessages).mock.lastCall?.[0]).toMatchObject({ sessionId: 'build', active: true });
    act(() => vi.mocked(AgentMessages).mock.lastCall?.[0].openConversation());
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    unmount();
    /* No agent of Review, the work item's step, has joined yet. */
    page({}, { flow_step: 'review' });
    await user.click(screen.getByRole('tab', { name: 'Messages' }));
    expect(within(screen.getByRole('tabpanel')).getByText('No session yet, so no messages.')).toHaveClass('factory-wi-empty');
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
        models={undefined} onOpenFinding={vi.fn()} userInitials="" />);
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
      models={undefined} onOpenFinding={vi.fn()} userInitials="" />);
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

  /* ENG-4763's host gives the page actions.remind: the bell and More's
     Remind me later open its menu of times, and a pick reminds this work
     item alone. */
  it("opens WorkItemRemindHost's menu of times from the bell and from More, and a pick reminds this work item", async () => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json(workItem(12, { id: ID })));
    const latest = [entry()];
    render(<ToastProvider><FactoryWorkItemActions>
      <WorkItemPage entry={latest[0]} titleOf={() => undefined} models={undefined} />
      <WorkItemRemindHost inbox={{ latest, applyUpdates: vi.fn(), markAsksSeen: vi.fn(), load: { retry: vi.fn(), snapshot: null } }} />
    </FactoryWorkItemActions></ToastProvider>);
    const snoozes = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).endsWith('/snooze'));
    await userEvent.click(screen.getByRole('button', { name: 'Remind me later (Z)' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Tomorrow/ }));
    await waitFor(() => expect(snoozes()).toHaveLength(1));
    expect(snoozes()[0][0]).toBe(`http://localhost/api/v1/factory/work-items/${ID}/snooze`);
    expect(snoozes()[0][1]).toMatchObject({ method: 'PUT' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    /* More's item leaves the page as More closes, so the menu of times opens
       beside More's button, and a pick puts focus back on it. */
    const more = screen.getByRole('button', { name: 'More for this work item' });
    await userEvent.click(more);
    await userEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Remind me later/ }));
    const tomorrow = await screen.findByRole('menuitem', { name: /Tomorrow/ });
    expect(tomorrow).toBeVisible();
    await userEvent.click(tomorrow);
    await waitFor(() => expect(snoozes()).toHaveLength(2));
    expect(snoozes()[1][0]).toBe(`http://localhost/api/v1/factory/work-items/${ID}/snooze`);
    expect(snoozes()[1][1]).toMatchObject({ method: 'PUT' });
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(more).toHaveFocus());
  });

  it('shows no chip once the reminder has come due, and keeps the spot the menu opens beside', () => {
    const { container } = render(<WorkItemPage entry={entry({ snoozed_until: new Date(Date.now() - 60_000).toISOString() })}
      titleOf={() => undefined} models={undefined} />);
    expect(container.querySelector('.factory-reminder')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear reminder' })).toBeNull();
    expect(container.querySelector('[data-remind-anchor]')).not.toBeNull();
  });
});

describe("the work item's Manual / Auto switch", () => {
  const modeGroup = () => screen.getByRole('group', { name: 'Mode' });
  const option = (name: 'Manual' | 'Auto') => within(modeGroup()).getByRole('button', { name });
  const note = 'Auto answers only what opens from now on, and only on MindsHub. On your own sign-in or key, what reaches the Inbox still needs you. On any sign-in, each Claude Code agent that starts from now on runs in Claude Code’s auto mode, which decides the asks it can. Writes to Linear and GitHub, and pushes, still need you. Auto starts the next agent only if the proposal and the kind’s row (or the default when that row is unavailable) both select a MindsHub harness. It can still approve plans, sign off, and answer questions with a suggested option for agents running on MindsHub.';
  const patches = () => vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'PATCH');

  it('sits in the title row, before Remind me later, and PATCHes the mode the user picks', async () => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json(workItem(12, { id: ID, mode: 'auto' })));
    render(<WorkItemActionsProvider value={{ remind: vi.fn() }}>
      <WorkItemPage entry={entry({ mode: 'manual' })} titleOf={() => undefined} models={undefined} />
    </WorkItemActionsProvider>);
    const row = screen.getByRole('heading', { level: 1 }).parentElement as HTMLElement;
    expect(row).toContainElement(modeGroup());
    const remind = within(row).getByRole('button', { name: /Remind me later/ });
    expect(modeGroup().compareDocumentPosition(remind) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(option('Manual')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(note)).toBeNull();
    await userEvent.click(option('Auto'));
    await waitFor(() => expect(patches()).toHaveLength(1));
    const [url, init] = patches()[0];
    expect(String(url)).toBe(`http://localhost/api/v1/factory/work-items/${ID}`);
    expect(init?.body).toBe('{"mode":"auto"}');
    expect(option('Auto')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(note)).toBeVisible();
  });

  it('goes back and shows the page’s patch error when the sidecar refuses the switch', async () => {
    vi.mocked(authFetch).mockImplementation(async () => Response.json({ detail: 'window_proof_required' },
      { status: 403, headers: { 'X-Cowork-Reason': 'window_proof_required' } }));
    render(<WorkItemPage entry={entry({ mode: 'manual' })} titleOf={() => undefined} models={undefined} />);
    await userEvent.click(option('Auto'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Mode · Couldn’t update Add retry to the sync job.');
    expect(option('Manual')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText(note)).toBeNull();
  });

  it('shows the note under an Auto work item, and turns the switch off on a closed one', () => {
    const { rerender } = render(<WorkItemPage entry={entry({ mode: 'auto' })} titleOf={() => undefined} models={undefined} />);
    expect(option('Auto')).toHaveAttribute('aria-pressed', 'true');
    expect(option('Auto')).toBeEnabled();
    expect(screen.getByText(note)).toBeVisible();
    for (const state of ['done', 'dropped', 'combined'] as const) {
      rerender(<WorkItemPage entry={entry({ mode: 'auto', state })} titleOf={() => undefined} models={undefined} />);
      expect(option('Manual')).toBeDisabled();
      expect(option('Auto')).toBeDisabled();
    }
  });
});

/* The Library's own Description, in the Details tab's card, with the page's
   read and save routes of the sidecar. */
describe("the work item page's Description", () => {
  const NOTE = 'wi-page-note';
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  afterEach(async () => {
    /* Closing an editor can save, so it meets this test's sidecar. */
    cleanup();
    await new Promise(resolve => { setTimeout(resolve, 0); });
    clearPageDraft(NOTE);
    flushPageDrafts();
    localStorage.clear();
  });

  /* The note's page and save routes; a save becomes the head version. */
  function sidecar(body: string) {
    const page: PageSummary = { page_id: NOTE, project_id: 'p1', project_name: 'general', kind: 'user_story', title: 'Add retry to the sync job',
      path: 'note/add-retry.md', writer_session_id: null, writer_flow_agent: null, work_item_id: ID, work_item_title: null,
      head_version: 1, updated_at: '2026-12-04T11:00:00Z', read_at: null, asked: null, trashed_at: null, file_missing: false };
    const bodies = [body];
    const saves: Omit<PageSave, 'save_id'>[] = [];
    const version = (number: number): PageVersion => ({ page_id: NOTE, version: number, sha256: 'sha-' + number,
      base_version: number > 1 ? number - 1 : null, actor: { kind: 'user', id: 'owner' }, summary: null, restored_from: null,
      created_at: '2026-12-04T11:00:00Z' });
    vi.mocked(authFetch).mockImplementation(async (url: string, options: RequestInit = {}) => {
      const [, id, list, number] = new URL(url).pathname.match(/\/pages\/([^/]+)(\/versions(?:\/(\d+))?)?$/) ?? [];
      if (id !== NOTE) return json({ detail: 'not_found' }, 404);
      if (list && options.method === 'POST') {
        const { save_id: saveId, ...save }: PageSave = JSON.parse(String(options.body));
        expect(saveId).toEqual(expect.any(String));
        saves.push(save);
        bodies.push(save.body_markdown);
        return json({ page_id: NOTE, version: bodies.length, concurrent_with: null }, 201);
      }
      if (number) return json({ ...version(Number(number)), body_markdown: bodies[Number(number) - 1] });
      if (list) return json(versionListOf(bodies.map((_, index) => version(index + 1)).reverse()));
      return json({ ...page, head_version: bodies.length, version: bodies.length, body_markdown: bodies.at(-1), file_state: 'ok' });
    });
    return { saves };
  }

  it("opens the editor from the Details tab's card head link, and shows the saved text after Done", async () => {
    const actual = await vi.importActual<typeof import('../library/LibraryPage')>('../library/LibraryPage');
    vi.mocked(WorkItemDescription).mockImplementation(actual.WorkItemDescription);
    const { saves } = sidecar('Retry a slow call.');
    const user = userEvent.setup();
    const load = { loading: false, failed: false, retry: vi.fn(), fileRead: 1 } as unknown as Parameters<typeof WorkItemPage>[0]['load'];
    /* The Inbox passes the page opener, which draws the Description in the
       Library's reader. */
    render(<WorkItemPage entry={entry({ notes_page_id: NOTE })} load={load} titleOf={() => undefined} models={undefined}
      onOpenPage={vi.fn()} />);
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    const details = screen.getByRole('tabpanel');
    expect(await within(details).findByText('Retry a slow call.')).toBeVisible();
    const card = within(details).getByRole('group', { name: 'User story' });
    const frame = card.closest('.factory-wi-description') as HTMLElement;
    expect(frame).toHaveAttribute('data-editing', 'false');
    const head = card.querySelector('.factory-panel-card__head') as HTMLElement;
    await user.click(within(head).getByRole('button', { name: 'Edit' }));
    await within(details).findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
    expect(frame).toHaveAttribute('data-editing', 'true');
    const view = EditorView.findFromDOM(details.querySelector('.cm-editor') as HTMLElement);
    if (!view) throw new Error('No editor view is mounted.');
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: ' Cap the wait.' }, userEvent: 'input.type' }));
    await user.click(within(head).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(within(details).queryByRole('textbox', { name: 'Markdown' })).toBeNull());
    expect(await within(details).findByText('Retry a slow call. Cap the wait.')).toBeVisible();
    expect(saves).toEqual([{ base_version: 1, body_markdown: 'Retry a slow call. Cap the wait.' }]);
    expect(frame).toHaveAttribute('data-editing', 'false');
  });

  it("unfolds a folded card when the head's Edit opens the editor, so the editor shows", async () => {
    const actual = await vi.importActual<typeof import('../library/LibraryPage')>('../library/LibraryPage');
    vi.mocked(WorkItemDescription).mockImplementation(actual.WorkItemDescription);
    sidecar('Retry a slow call.');
    const user = userEvent.setup();
    const load = { loading: false, failed: false, retry: vi.fn(), fileRead: 1 } as unknown as Parameters<typeof WorkItemPage>[0]['load'];
    render(<WorkItemPage entry={entry({ notes_page_id: NOTE })} load={load} titleOf={() => undefined} models={undefined}
      onOpenPage={vi.fn()} />);
    await user.click(screen.getByRole('tab', { name: 'Details' }));
    const details = screen.getByRole('tabpanel');
    expect(await within(details).findByText('Retry a slow call.')).toBeVisible();
    const card = within(details).getByRole('group', { name: 'User story' });
    const fold = within(card).getByRole('button', { name: 'User story' });
    await user.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    await user.click(within(card).getByRole('button', { name: 'Edit' }));
    const editor = await within(details).findByRole('textbox', { name: 'Markdown' }, { timeout: 3000 });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    expect(editor).toBeVisible();
    /* A fold during Edit keeps the editor and its draft. */
    await user.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(within(details).getByRole('textbox', { name: 'Markdown', hidden: true })).not.toBeVisible();
    await user.click(within(card).getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(within(details).queryByRole('textbox', { name: 'Markdown', hidden: true })).toBeNull());
  });
});

describe("the page's tab on its workspace step", () => {
  it('opens on the tab its step keeps, and keeps each tab it shows on the step', async () => {
    const onTabChange = vi.fn();
    render(<WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} routeTab="terminal" onTabChange={onTabChange} />);
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('article')).toHaveAttribute('data-tab', 'terminal');
    expect(onTabChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('tab', { name: 'Activity' }));
    expect(onTabChange).toHaveBeenCalledExactlyOnceWith('activity');
  });

  it('opens on Overview when its step keeps no tab, and reports a tab only while it shows', async () => {
    const onTabChange = vi.fn();
    const page = (visible: boolean) =>
      <WorkItemPage entry={entry()} titleOf={() => undefined} models={undefined} visible={visible} onTabChange={onTabChange} />;
    const { rerender } = render(page(false));
    expect(screen.getByRole('tab', { name: 'Overview', hidden: true })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('tab', { name: 'Details', hidden: true }));
    expect(onTabChange).not.toHaveBeenCalled();
    rerender(page(true));
    expect(onTabChange).toHaveBeenCalledExactlyOnceWith('details');
  });
});
