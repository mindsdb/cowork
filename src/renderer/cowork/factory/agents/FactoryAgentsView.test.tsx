import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult } from '../../../../shared/factory-launch';
import { authFetch, fetchArtifactsStrict } from '../../api';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { onFactoryAgentPageSelection, onOpenFactoryAgentPage } from '../agent/agentPage';
import { agent, ask, minutesAgo, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { stopKey, type AgentHarness, type InboxAgent, type InboxSnapshot, type SessionCost } from '../inbox/inboxModel';
import { INBOX_FRAME_READ_MS } from '../asks/useFactoryAsks';
import { useFactoryInbox, type PendingMoves } from '../inbox/useFactoryInbox';
import type { AgentsPreferences } from './agentsModel';
import { FactoryAgentsView, todayTotal } from './FactoryAgentsView';

vi.mock('../../api', () => ({ authFetch: vi.fn(), fetchArtifactsStrict: vi.fn(), BASE: 'http://localhost/api/v1' }));
const launch = vi.hoisted(() => ({
  endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(
    async () => ({ ok: true })),
  stop: vi.fn(async () => true),
  stopNow: vi.fn(async () => true),
  stopAll: vi.fn(async () => true),
  stopAllNow: vi.fn(async () => true),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: {
    endAgent: launch.endAgent, stop: launch.stop, stopNow: launch.stopNow, stopAll: launch.stopAll, stopAllNow: launch.stopAllNow,
  },
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  frame(kind: string, seq: number) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data: {} }) }));
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function cost(sessionId: string, fields: Partial<SessionCost> = {}): SessionCost {
  return {
    session_id: sessionId, usd_priced: 3_100_000, unpriced_requests: 0, usd_list: 3_400_000, working_seconds: 2520,
    served_by: [], cost_unavailable: false, ...fields,
  };
}

/* The board's list: a coordinator, two agents waiting on the user, two
   working, one idle, one stopped and one ended. Each agent's name is its
   handle, as the sidecar builds it, and its watch fields are values the
   sidecar sends. */
function board(): InboxSnapshot {
  return snapshot({
    work_items: [workItem(1, { title: 'Fix the flaky login test' }), workItem(2, { title: 'Add retry to the uploader' }),
      workItem(3, { title: 'Ship the release notes' })],
    sessions: [
      agent('coord', null, { name: 'coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you',
        line_code: 'needs_you', pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' }, launched_at: minutesAgo(160) }),
      agent('n1', workItemUuid(1), { name: 'build-1', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: minutesAgo(17), pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' } }),
      agent('n2', workItemUuid(2), { name: 'build-2', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: minutesAgo(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' }, conversation_count: 2 }),
      agent('w1', workItemUuid(3), { name: 'review-3', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
        state_since: minutesAgo(49), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      agent('w2', workItemUuid(1), { name: 'debug-1', flow_agent: 'debug', state_since: minutesAgo(3), watch_level: 'agent_list',
        watch_cause: 'all_hooks_off', watch_codes: ['asks_in_terminal', 'chat_unavailable'],
        watch_action_code: 'open_terminal' }),
      agent('i1', workItemUuid(2), { name: 'answer-2', flow_agent: 'answer', group: 'idle', state: 'waiting_outside',
        state_since: minutesAgo(180), line_code: 'waiting_outside',
        line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI on PR #815', until: minutesAgo(-10), cause: null, trust_folder: null, more_folders: 0, answerable_any: false } }),
      agent('i2', workItemUuid(3), { name: 'build-3', group: 'idle', state: 'idle', state_since: minutesAgo(5), line_code: 'wait_ended',
        line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI on PR #809', until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false } }),
      agent('s1', workItemUuid(3), { name: 'pr-review-3', flow_agent: 'pr_review', group: 'stopped', state: 'stopped', line_code: 'stopped',
        state_since: minutesAgo(60), watch_level: 'agent_list', watch_cause: 'sidecar_restarted',
        watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal' }),
      agent('e1', workItemUuid(3), { name: 'start-work-3', flow_agent: 'start_work', group: 'ended', state: 'done', line_code: 'done',
        state_since: minutesAgo(90), watch_level: 'agent_list', watch_cause: 'sidecar_restarted',
        watch_codes: ['asks_in_terminal', 'chat_unavailable'] }),
    ],
    session_costs: [cost('n1'), cost('n2', { usd_priced: 840_000, working_seconds: 2940, served_by: ['claude-sonnet-5-5'] }),
      cost('w1', { usd_priced: 60_000, working_seconds: 180, unpriced_requests: 2, usd_list: null }),
      cost('w2', { usd_priced: 210_000, working_seconds: 180 }), cost('s1', { cost_unavailable: true })],
    today: { since: minutesAgo(720), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500, agents_without_cost: 0 },
  });
}

let state: InboxSnapshot;
let stateStatus = 200;
let saved: AgentsPreferences;
let savedStatus = 200;
let patches: Partial<AgentsPreferences>[];
/* Whether the close check names a running turn. */
let runningTurn = false;
/* The session ids the records route was asked to delete. */
let deletedRecords: string[];
/* While set, the records route answers only once it settles. */
let deleteAnswers: Promise<void> | null;
/* While set, the records route answers this `detail` with a 500, or with a
   404 for `unknown_agent`. The cleanup's own detail comes after the commit,
   which flags the row. */
let deleteFails: string | null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  state = board();
  stateStatus = 200;
  saved = { work_item_id: null, harness: null, show_cost: false };
  savedStatus = 200;
  patches = [];
  runningTurn = false;
  deletedRecords = [];
  deleteAnswers = null;
  deleteFails = null;
  launch.endAgent.mockClear().mockImplementation(async () => ({ ok: true }));
  launch.stop.mockClear().mockImplementation(async () => true);
  launch.stopNow.mockClear().mockImplementation(async () => true);
  launch.stopAll.mockClear().mockImplementation(async () => true);
  launch.stopAllNow.mockClear().mockImplementation(async () => true);
  vi.mocked(fetchArtifactsStrict).mockResolvedValue([]);
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.split('?')[0].endsWith('/factory/state')) return json(state, stateStatus);
    if (path.endsWith('/factory/agents/preferences')) {
      if (init?.method === 'PATCH') {
        const patch = JSON.parse(String(init.body)) as Partial<AgentsPreferences>;
        patches.push(patch);
        saved = { ...saved, ...patch };
      } else if (savedStatus !== 200) return json({ detail: 'failed' }, savedStatus);
      return json(saved);
    }
    const records = /\/factory\/sessions\/([^/]+)\/records$/.exec(path);
    if (records && init?.method === 'DELETE') {
      const sessionId = decodeURIComponent(records[1]);
      deletedRecords.push(sessionId);
      await deleteAnswers;
      const failure = deleteFails;
      if (failure === 'unknown_agent') return json({ detail: failure }, 404);
      if (failure !== null && failure !== 'records_delete_cleanup_failed') return json({ detail: failure }, 500);
      state = { ...state, sessions: state.sessions.map(session => (session.session_id === sessionId
        ? { ...session, records_deleted: true } : session)) };
      return failure === null ? new Response(null, { status: 204 }) : json({ detail: failure }, 500);
    }
    const check = /\/factory\/sessions\/([^/]+)\/close-check$/.exec(path);
    if (check) {
      const session = state.sessions.find(row => row.session_id === decodeURIComponent(check[1]));
      return json({ session_id: session?.session_id, name: session?.name, open_asks: [], running_turn: runningTurn,
        background_tasks: 0, recurring_crons: 0, pending_wakeups: 0 });
    }
    return json({ detail: 'not_found' }, 404);
  });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const onOpenCoordinator = vi.fn();
const onOpenWorkItem = vi.fn();
const onOpenPage = vi.fn();
const onOpenArtifact = vi.fn();

function Window({ storeKey = 'account-1', canOpenCoordinator, revealAgent, models, serverOnline = true, harnessFilter, linked = false, moved }: {
  storeKey?: string; canOpenCoordinator?: (projectId: string) => boolean; revealAgent?: { id: string };
  models?: ModelPickerSource[]; serverOnline?: boolean; harnessFilter?: { harness: AgentHarness };
  /* Whether the host can show a work item's page, which makes each work item's title a link. */
  linked?: boolean;
  /* Moves and Stops the window shows once the snapshot loads, as a Close's click lays them. */
  moved?: { moves: PendingMoves; stops: readonly string[] };
}) {
  const { load, pendingMoves, moveItems } = useFactoryInbox({ enabled: true, storeKey, onOpen: () => {} });
  useEffect(() => { if (moved) moveItems(moved.moves, moved.stops); }, [moveItems, moved]);
  return <FactoryAgentsView load={load} pendingMoves={pendingMoves} storeKey={storeKey} serverOnline={serverOnline} onOpenCoordinator={onOpenCoordinator}
    onOpenPage={onOpenPage} onOpenArtifact={onOpenArtifact} onOpenWorkItem={linked ? onOpenWorkItem : undefined} canOpenCoordinator={canOpenCoordinator} revealAgent={revealAgent} projectName={id => (id === 'p1' ? 'general' : undefined)}
    models={models} harnessFilter={harnessFilter} />;
}

/* The fixture's work items, as their groups' lists are named: the title, then
   where the work item stands. */
const LOGIN = 'Fix the flaky login test, Needs you';
const UPLOADER = 'Add retry to the uploader, Needs you';
const NOTES = 'Ship the release notes, In progress';
/* The first work item's list, wherever it stands. */
const LOGIN_ANY = /^Fix the flaky login test, /;
/* A group's rows sit in a list named after the group, under its group bar. */
const group = (name: string) => screen.getByRole('list', { name });
const names = (name: string) => [...group(name).querySelectorAll('[data-session-id]')]
  .map(item => item.getAttribute('data-session-id'));
/* The group lists on screen, top to bottom. */
const groupNames = () => screen.queryAllByRole('list').map(list => list.getAttribute('aria-label')).filter(Boolean);
/* A group bar names its group and counts its rows shown out of all of them. */
/* A group bar names its total alone when no filter hides a row, and "N of M shown" when one does. */
const groupBar = (name: string, shown: number, total: number) =>
  screen.getByRole('button', { name: shown === total ? `${name} ${total}` : `${name} ${shown} of ${total} shown` });
const row = (sessionId: string) => document.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`)!;
/* A work item's bar says where it stands in its count's place, and a bar that is one button goes on with its step. */
const itemBar = (title: string, standing: string) => screen.getByRole('button', { name: new RegExp(`^${title} ${standing}( |$)`) });
/* A row's state column: its state's chip, then its one time, and both as "Needs you · 17 min". */
const stateOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-agents__state')!;
const stateWords = (sessionId: string) => [...stateOf(sessionId).children].map(part => part.textContent).join(' · ');
/* What a row holds only when it has something to say: its step, its line and its second line. */
const stepOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-agents__step');
const lineOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-agents__line');
const detailOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-row__detail');
/* The words of the row's one button, or none. */
const buttonOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-agents__act button')?.textContent ?? null;
const costOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('.factory-agents__cost');
const total = () => document.querySelector<HTMLElement>('.factory-agents__total');
const pill = (name: RegExp) => screen.getByRole('tab', { name });
const displayOptions = () => screen.getByRole('button', { name: /^Display options/ });
const filterBar = () => screen.getByRole('group', { name: 'Filters' });
const clock = (at: string) => new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(Date.parse(at));

/* The state as the sidecar sends it on `include`: without `dropped` no
   dropped work item is listed. */
function serveLeanState() {
  const prior = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    const read = new URL(String(url), 'http://localhost');
    if (!read.pathname.endsWith('/factory/state')) return prior(url, init);
    const included = read.searchParams.getAll('include');
    return json({ ...state, included, work_items: state.work_items.filter(item => included.includes('dropped') || item.state !== 'dropped') });
  });
}

/* Whether a state read asked for the dropped items. */
const askedDropped = () => vi.mocked(authFetch).mock.calls.some(([url]) => new URL(String(url), 'http://localhost').searchParams.getAll('include').includes('dropped'));

/* Opens a row's "⋯" menu and returns it. */
async function rowMenu(sessionId: string) {
  await userEvent.click(within(row(sessionId)).getByRole('button', { name: /^More for / }));
  return within(await screen.findByRole('menu'));
}

/* The words of a row's menu, top to bottom, which it opens and closes. */
async function menuWords(sessionId: string) {
  const words = (await rowMenu(sessionId)).getAllByRole('menuitem').map(item => item.textContent);
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  return words;
}

/* Renders the list and waits until its first group shows and the saved view can take a change. */
async function loaded(firstGroup = 'Coordinator') {
  render(<Window />);
  await screen.findByRole('list', { name: firstGroup });
  await waitFor(() => expect(displayOptions()).not.toHaveAttribute('data-disabled'));
}

async function openStream(index = 0) {
  await waitFor(() => expect(Stream.instances[index]).toBeDefined());
  await act(async () => { Stream.instances[index].onopen?.(); });
}

async function frame(next: InboxSnapshot) {
  state = next;
  await act(async () => { Stream.instances[0].frame('session.state_changed', next.as_of_seq); });
}

/* Opens the funnel's menu at a property's values and returns their group. */
async function filterValues(property: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Filter' }));
  const menu = await screen.findByRole('dialog', { name: 'Filter' });
  await userEvent.click(within(menu).getByRole('button', { name: property }));
  return within(menu).getByRole('group', { name: property });
}

/* Each value the open filter menu lists: its label, its count and whether it is checked. */
const valueRows = (values: HTMLElement) => within(values).getAllByRole('checkbox').map(box => [
  box.querySelector('.factory-filter-menu__label')?.textContent, box.querySelector('.factory-filter-menu__count')?.textContent,
  box.getAttribute('aria-checked'),
]);

async function closeMenu() {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filter' })).toBeNull());
}

/* Opens the display options and returns Show cost's item. */
async function showCostItem() {
  await userEvent.click(displayOptions());
  return screen.findByRole('menuitemcheckbox', { name: 'Show cost' });
}

describe('the Agents list', () => {
  it("shows the skeleton on the first load, then the Open view's pills, the coordinator's group and a group per work item", async () => {
    let answer!: () => void;
    const held = new Promise<void>(done => { answer = done; });
    const answerState = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).split('?')[0].endsWith('/factory/state')) await held;
      return answerState(url, init);
    });
    render(<Window />);
    expect(await screen.findByRole('region', { name: 'Loading' })).toHaveAttribute('aria-busy', 'true');
    answer();

    await screen.findByRole('list', { name: LOGIN });
    /* The pills count the agents each view holds; the coordinator counts in none. */
    expect(screen.getByRole('tablist', { name: 'Agent views' })).toBeVisible();
    expect(pill(/^Open\s*7$/)).toHaveAttribute('aria-selected', 'true');
    expect(pill(/^Ended\s*1$/)).toHaveAttribute('aria-selected', 'false');
    expect(pill(/^All\s*8$/)).toHaveAttribute('aria-selected', 'false');
    /* No title and no line about this Mac: its load is on the coordinator's page. */
    expect(screen.queryByRole('heading', { name: 'Agents' })).toBeNull();
    expect(document.body).not.toHaveTextContent('on this Mac');
    expect(document.body).not.toHaveTextContent(/memory pressure/);

    const coordinator = row('coord');
    expect(group('Coordinator')).toContainElement(coordinator);
    expect(groupBar('Coordinator', 1, 1)).toHaveAttribute('aria-expanded', 'true');
    expect(stepOf('coord')).toHaveTextContent(/^The general project$/);
    expect(within(coordinator).getByText('Claude · your sign-in · Opus 5.5')).toBeVisible();
    expect(stateWords('coord')).toMatch(/^Needs you · /);
    expect(coordinator).not.toHaveTextContent(/open 2 h/);
    await userEvent.click(within(coordinator).getByRole('button', { name: 'Open the coordinator: Needs you · 31 min · The general project · Waits for your answer · Claude · your sign-in · Opus 5.5' }));
    expect(onOpenCoordinator).toHaveBeenCalledExactlyOnceWith('coord');

    /* The work items come in the side bar's order: the ones that need the
       user by the longest wait, then the ones in progress. */
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES]);
    expect(itemBar('Fix the flaky login test', 'Needs you')).toHaveAttribute('aria-expanded', 'true');
    expect(itemBar('Add retry to the uploader', 'Needs you')).toHaveAttribute('aria-expanded', 'true');
    expect(itemBar('Ship the release notes', 'In progress')).toHaveAttribute('aria-expanded', 'true');
    /* Each work item's agents in its kind's step order, then the agents that are no step. */
    expect(names(LOGIN)).toEqual(['n1', 'w2']);
    expect(names(UPLOADER)).toEqual(['n2', 'i1']);
    expect(names(NOTES)).toEqual(['i2', 'w1', 's1']);
    /* The default view lists no ended agent. */
    expect(row('e1')).toBeNull();
    await userEvent.click(pill(/^Ended\s*1$/));
    expect(within(group(NOTES)).getByText('Scope')).toBeVisible();
    /* An ended agent asks nothing: its row says only what Cowork can't see. */
    expect(row('e1')).toHaveTextContent('chat view unavailable');
    expect(row('e1')).not.toHaveTextContent('Asks show in its terminal');
  });

  it('shows only the ended agents on Ended, and every group with the coordinator on All', async () => {
    await loaded();
    await userEvent.click(pill(/^Ended\s*1$/));
    expect(pill(/^Ended\s*1$/)).toHaveAttribute('aria-selected', 'true');
    expect(groupNames()).toEqual([NOTES]);
    expect(itemBar('Ship the release notes', 'In progress')).toBeVisible();
    expect(names(NOTES)).toEqual(['e1']);
    expect(row('coord')).toBeNull();
    expect(row('n1')).toBeNull();

    await userEvent.click(pill(/^All\s*8$/));
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES]);
    expect(names(NOTES)).toEqual(['e1', 'i2', 'w1', 's1']);
    for (const id of ['coord', 'n1', 'n2', 'w1', 'w2', 'i1', 'i2', 's1', 'e1']) {
      expect(document.querySelectorAll(`[data-session-id="${id}"]`)).toHaveLength(1);
    }

    await userEvent.click(pill(/^Open\s*7$/));
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES]);
    expect(row('e1')).toBeNull();
  });

  it('says so on a view with no agents, and shows no bar for a group with no rows', async () => {
    state.sessions = state.sessions.filter(session => session.group !== 'ended' && session.work_item_id !== workItemUuid(3));
    await loaded();
    expect(screen.queryByRole('button', { name: /^Ship the release notes / })).toBeNull();
    expect(screen.queryByRole('list', { name: NOTES })).toBeNull();
    await userEvent.click(pill(/^Ended\s*0$/));
    expect(screen.getByText('No ended agents.')).toBeVisible();
    expect(groupNames()).toEqual([]);
  });

  it('folds a group under its bar and unfolds it again', async () => {
    await loaded();
    await userEvent.click(itemBar('Fix the flaky login test', 'Needs you'));
    expect(itemBar('Fix the flaky login test', 'Needs you')).toHaveAttribute('aria-expanded', 'false');
    expect(row('n1')).toBeNull();
    expect(row('w2')).toBeNull();
    expect(row('n2')).not.toBeNull();
    /* A folded group still counts toward its view. */
    expect(pill(/^Open\s*7$/)).toBeVisible();
    await userEvent.click(itemBar('Fix the flaky login test', 'Needs you'));
    expect(names(LOGIN)).toEqual(['n1', 'w2']);
  });

  it('keeps the last state and drops live Codex watch while the sidecar is disconnected', async () => {
    state.sessions = [
      agent('codex', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab' }),
      agent('stopped', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab', flow_agent: 'review', state: 'stopped', line_code: 'stopped', group: 'stopped' }),
      agent('ended', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab', flow_agent: 'start_work', state: 'done', line_code: 'done', group: 'ended' }),
      agent('claude', '00000001-0000-4000-8000-000000000001'),
    ];
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN_ANY });
    await openStream();
    await userEvent.click(pill(/^All\s*4$/));
    const unavailable = 'Asks show in its terminal · chat view and cost unavailable';
    expect(row('codex')).not.toHaveTextContent(unavailable);
    stateStatus = 503;
    await act(async () => { Stream.instances[0].onerror?.(); });
    view.rerender(<Window serverOnline={false} />);
    expect(row('codex')).toHaveTextContent(unavailable);
    expect(await menuWords('codex')).toContain('Open Terminal');
    expect(stateWords('codex')).toMatch(/^Working · /);
    for (const id of ['claude', 'stopped', 'ended']) expect(row(id)).not.toHaveTextContent('cost unavailable');

    stateStatus = 200;
    view.rerender(<Window />);
    expect(row('codex')).toHaveTextContent(unavailable);
    state = { ...state, as_of_seq: state.as_of_seq + 1, sessions: state.sessions.map((agent): InboxAgent => agent.session_id === 'codex'
      ? { ...agent, state: 'idle', group: 'idle', line_code: 'idle' } : agent) };
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    await openStream(1);
    expect(stateWords('codex')).toMatch(/^Stopped · /);
    expect(row('codex')).not.toHaveTextContent(unavailable);
  });

  it("shows a Codex tab's trust prompt, its telemetry-only coverage and its failed exit, each with Open Terminal in its menu", async () => {
    /* As cowork-server's SessionRow gives a Codex tab below full watch. */
    const codex: Partial<InboxAgent> = {
      harness: 'codex_tab', watch_level: 'none', watch_codes: ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'],
      watch_action_code: 'open_terminal',
    };
    state.sessions = [
      agent('trust', '00000001-0000-4000-8000-000000000001', {
        ...codex, group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust', action_code: 'open_terminal',
      }),
      agent('telemetry', '00000001-0000-4000-8000-000000000001', { ...codex, watch_level: 'telemetry', watch_cause: 'no_hooks' }),
      agent('exited', '00000001-0000-4000-8000-000000000001', {
        ...codex, group: 'stopped', state: 'failed', line_code: 'failed_exit',
        line_args: { exit_code: 1, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false },
      }),
    ];
    render(<Window />);
    await screen.findByRole('list', { name: LOGIN_ANY });

    expect(stateWords('trust')).toMatch(/^Needs you · /);
    expect(lineOf('trust')).toHaveTextContent(/^Answer the trust prompt in its terminal$/);
    expect(row('trust')).not.toHaveTextContent('Asks show in its terminal');
    expect(stateWords('telemetry')).toMatch(/^Working · /);
    expect(within(detailOf('telemetry')!).getByText('Asks show in its terminal: Codex doesn’t trust Cowork’s hooks yet; '
      + 'trust them in /hooks · chat view and cost unavailable')).toHaveClass('text-warning-text');
    expect(stateWords('exited')).toMatch(/^Stopped · /);
    expect(lineOf('exited')).toHaveTextContent(/^Failed: it exited with code 1$/);
    expect(row('exited')).not.toHaveTextContent('/hooks');
    for (const id of ['trust', 'telemetry', 'exited']) {
      expect(within(row(id)).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
      expect((await menuWords(id)).slice(0, 2)).toEqual(['Open', 'Open Terminal']);
    }
    /* The trust prompt is the user's to answer there, so Answer opens the same terminal. */
    const opened = vi.fn();
    const stop = onFactoryAgentPageSelection(opened);
    await userEvent.click(within(row('trust')).getByRole('button', { name: 'Answer Build' }));
    stop();
    expect(opened.mock.calls).toEqual([['trust', true]]);
  });

  it('shows and clears missing Codex telemetry on the affected rows while Show cost is off', async () => {
    const message = 'Codex telemetry not arriving';
    state.sessions = [
      agent('coord', null, { flow_agent: 'coordinator', harness: 'codex_tab' }),
      agent('build', workItemUuid(1), { harness: 'codex_tab', group: 'idle', state: 'idle', line_code: null }),
      agent('other', workItemUuid(2), { harness: 'codex_tab' }),
    ];
    await loaded();
    await openStream();
    expect(saved.show_cost).toBe(false);
    expect(screen.queryByText(message)).toBeNull();

    // The sidecar notifies the window when the deadline expires, even if the quiet tab sends no further hook.
    state.sessions = state.sessions.map(agent => ({ ...agent, codex_telemetry_missing: agent.session_id !== 'other' }));
    await act(async () => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
    expect(await within(row('coord')).findByText(message)).toBeVisible();
    expect(within(row('build')).getByText(message)).toBeVisible();
    expect(within(row('other')).queryByText(message)).toBeNull();

    state.sessions = state.sessions.map(agent => ({ ...agent, codex_telemetry_missing: false }));
    await act(async () => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  });

  it("shows each row's kind, its state and one time, its step, its line, its harness label and one button, and never its work item", async () => {
    state.open_asks = [ask('a1', { session_id: 'n1' }), ask('a2', { session_id: 'n1', kind: 'question', opened_at: minutesAgo(1) }),
      ask('a3', { session_id: 'n2', state: 'answered' })];
    await loaded();
    expect(row('n1')).toHaveTextContent('Build');
    expect(row('n1')).not.toHaveTextContent('build-1');
    /* The group's bar names the work item, so the row doesn't. */
    expect(row('n1')).not.toHaveTextContent('Fix the flaky login test');
    expect(stepOf('n1')).toHaveTextContent(/^Build plan$/);
    /* An agent that is no step of its work item's kind has no step to show. */
    expect(stepOf('w2')).toBeNull();
    /* The harness label's hover holds the effort, Ultracode and a Codex agent's access, which no chip shows. */
    expect(within(row('n1')).getByText('Claude · your sign-in · Opus 5.5')).toHaveAttribute('title', 'Effort: High');
    expect(within(row('n2')).getByText('Claude · your sign-in · Opus 5.5')).toHaveAttribute('title', 'Effort: Xhigh · Ultracode');
    expect(within(row('w1')).getByText('Codex · MindsHub · GPT-6.1 Sol')).toHaveAttribute('title', 'Effort: High · Full access');
    expect(document.querySelector('.factory-agents')).not.toHaveTextContent(/High|Ultracode|Full access|\d asks?\b/);
    /* The line names the ask the agent has waited on longest; an answered ask is named by none. */
    expect(lineOf('n1')).toHaveTextContent(/^Asks for your permission$/);
    expect(lineOf('n2')).toHaveTextContent(/^Waits for your answer$/);
    expect(stateWords('n1')).toBe('Needs you · 17 min');
    expect(stateWords('n2')).toBe('Needs you · 2 min');
    expect(row('w1')).toHaveTextContent('Review');
    expect(stateWords('w1')).toBe('Working · 49 min');
    expect(lineOf('w1')).toBeNull();
    expect(lineOf('i1')).toHaveTextContent(/^Waits for CI on PR #815 · up to 10 min$/);
    expect(stateWords('i1')).toBe('Working · 3 h');
    /* A row at rest says how long ago it came to rest, as every row does, and no clock time. A Stop that ended an agent
       with no step left to finish leaves its work done. */
    expect(stateWords('s1')).toBe('Done · 1 h');
    expect(row('s1')).not.toHaveTextContent(clock(minutesAgo(60)));
    /* What Cowork can't see of an agent is the second line, in amber. */
    expect(detailOf('w2')).toHaveTextContent(
      /^Asks show in its terminal: managed settings block Cowork’s hooks · chat view unavailable$/);
    expect(detailOf('n1')).toBeNull();
    expect(detailOf('s1')).toHaveTextContent(/^Asks show in its terminal: Cowork restarted while it ran · chat view unavailable$/);
    /* A wait that ended says so on the row's line, and its time is its time idle. */
    expect(lineOf('i2')).toHaveTextContent(/^Its wait ended: CI on PR #809$/);
    expect(stateWords('i2')).toBe('Stopped · 5 min');
    expect(row('i2')).not.toHaveTextContent(clock(minutesAgo(5)));
    /* The chip holds the state's dot, and no row starts with one. */
    for (const id of ['coord', 'n1', 'n2', 'w1', 'w2', 'i1', 'i2', 's1']) {
      expect([...row(id).querySelectorAll('.factory-dot')].map(dot => dot.closest('.factory-state-chip'))).toEqual([stateOf(id).querySelector('.factory-state-chip')]);
    }
    /* One button, for the one thing the state calls for. */
    expect(['coord', 'n1', 'n2', 'w1', 'w2', 'i1', 'i2', 's1'].map(buttonOf))
      .toEqual(['Answer', 'Answer', 'Answer', 'Pause', 'Pause', 'Pause', null, null]);

    expect(await menuWords('n1')).toContain('Open Terminal');
    const opened = vi.fn();
    const stop = onFactoryAgentPageSelection(opened);
    await userEvent.click((await rowMenu('w2')).getByRole('menuitem', { name: 'Open Terminal' }));
    await userEvent.click(within(row('n1')).getByRole('button', {
      name: 'Build · Needs you · 17 min · Build plan · Asks for your permission · Claude · your sign-in · Opus 5.5 · Effort: High' }));
    stop();
    expect(opened.mock.calls).toEqual([['w2', true], ['n1']]);
  });

  it("opens an agent's ask on its work item's page from Answer, and the agent's own page where the host shows none", async () => {
    state.open_asks = [ask('newer', { session_id: 'n1', work_item_id: workItemUuid(1), opened_at: minutesAgo(3) }),
      ask('older', { session_id: 'n1', work_item_id: workItemUuid(1), kind: 'plan_review', opened_at: minutesAgo(17) })];
    const opened = vi.fn();
    const stop = onFactoryAgentPageSelection(opened);
    const view = render(<Window linked />);
    await screen.findByRole('list', { name: LOGIN });
    expect(lineOf('n1')).toHaveTextContent(/^Its plan is ready$/);
    await userEvent.click(within(row('n1')).getByRole('button', { name: 'Answer Build' }));
    expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1), 'older');
    expect(opened).not.toHaveBeenCalled();

    view.rerender(<Window />);
    await userEvent.click(within(row('n1')).getByRole('button', { name: 'Answer Build' }));
    stop();
    expect(onOpenWorkItem).toHaveBeenCalledOnce();
    expect(opened.mock.calls).toEqual([['n1']]);
  });

  it('pauses a working agent, then reads Pausing with Stop in its place and Paused with Resume, as the snapshots say', async () => {
    await loaded();
    await openStream();
    const next = (seq: number, fields: Partial<InboxAgent>) => frame({ ...state, as_of_seq: seq,
      sessions: state.sessions.map(session => (session.session_id === 'i2' ? { ...session, ...fields } : session)) });
    await next(41, { group: 'working', state: 'working', line_code: 'working' });
    await waitFor(() => expect(buttonOf('i2')).toBe('Pause'));
    await userEvent.click(within(row('i2')).getByRole('button', { name: 'Pause Build' }));
    expect(launch.stop).toHaveBeenCalledExactlyOnceWith('i2');
    /* A request that went through is said to a screen reader alone. */
    expect(within(row('i2')).getByRole('status')).toHaveTextContent(/^Pause requested$/);
    expect(within(row('i2')).getByRole('status')).toHaveClass('sr-only');
    expect(detailOf('i2')).toBeNull();

    await next(42, { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' });
    await waitFor(() => expect(stateWords('i2')).toMatch(/^Pausing · /));
    expect(lineOf('i2')).toHaveTextContent(/^Writing its note$/);
    expect(buttonOf('i2')).toBe('Stop');
    await userEvent.click((await rowMenu('i2')).getByRole('menuitem', { name: 'Stop' }));
    expect(launch.stopNow).toHaveBeenCalledExactlyOnceWith('i2', false, true);

    await next(43, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    await waitFor(() => expect(stateWords('i2')).toMatch(/^Paused · /));
    expect(lineOf('i2')).toHaveTextContent(/^Wrote its note$/);
    expect(buttonOf('i2')).toBe('Resume');
    expect(launch.stop).toHaveBeenCalledOnce();
  });

  it('shows the day an agent entered its state once a day has passed, with the full date and time on hover', async () => {
    const ended = minutesAgo(3 * 24 * 60);
    state = snapshot({ sessions: [agent('i2', null, { name: 'build-3', group: 'idle', state: 'idle', state_since: ended,
      line_code: 'wait_ended', line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI', until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false } })] });
    render(<Window />);
    await screen.findByRole('list', { name: 'No work item' });
    expect(stateWords('i2')).toMatch(new RegExp(`^Stopped · ${new Date(ended).toLocaleDateString('en', { weekday: 'short' })}`));
    expect(stateOf('i2').querySelector('.factory-agents__time')).toHaveAttribute('title', new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' }).format(Date.parse(ended)));
    expect(row('i2')).not.toHaveTextContent(clock(ended));
  });

  it("says a coordinator's state and time as any row's, whether or not it ever launched, and never its time open", async () => {
    const coordinator = (fields: Partial<InboxAgent>) => agent('coord', null, {
      name: 'coordinator', flow_agent: 'coordinator', pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' }, state_since: minutesAgo(6), ...fields,
    });
    state = snapshot({ sessions: [coordinator({ launched_at: null })] });
    const view = render(<Window />);
    await screen.findByRole('list', { name: 'Coordinator' });
    expect(stepOf('coord')).toHaveTextContent(/^The general project$/);
    expect(within(row('coord')).getByText('Claude · your sign-in · Opus 5.5')).toBeVisible();
    expect(stateWords('coord')).toMatch(/^Working · 6 min$/);
    expect(row('coord')).not.toHaveTextContent(/open \d/);
    view.unmount();

    state = snapshot({ sessions: [coordinator({ launched_at: minutesAgo(160), group: 'ended', state: 'done', line_code: 'done' })] });
    render(<Window />);
    await screen.findByRole('list', { name: 'Coordinator' });
    expect(stepOf('coord')).toHaveTextContent(/^The general project$/);
    expect(stateWords('coord')).toMatch(/^Done · 6 min$/);
    expect(row('coord')).not.toHaveTextContent(/open \d/);
  });

  it("offers no Open on a coordinator whose project can't open its panel, and the rest of the menu on every coordinator", async () => {
    const coordinator = (sessionId: string, projectId: string) => agent(sessionId, null, {
      name: sessionId, flow_agent: 'coordinator', project_id: projectId, pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' },
    });
    state = snapshot({ sessions: [coordinator('coord', 'p1'), coordinator('coord-gone', 'p-gone')] });
    render(<Window canOpenCoordinator={projectId => projectId === 'p1'} />);
    await screen.findByRole('list', { name: 'Coordinator' });
    await waitFor(() => expect(row('coord-gone')).toBeTruthy());
    expect(within(row('coord-gone')).queryByRole('button', { name: /^Open the coordinator/ })).toBeNull();
    expect(await menuWords('coord-gone')).toEqual(['Open Terminal', 'Pause', 'Stop', 'End agent', 'Delete records… (once it pauses or stops)']);
    expect(await menuWords('coord')).toEqual(['Open', 'Open Terminal', 'Pause', 'Stop', 'End agent', 'Delete records… (once it pauses or stops)']);
    expect([buttonOf('coord'), buttonOf('coord-gone')]).toEqual([null, null]);
    await userEvent.click(within(row('coord')).getByRole('button', { name: /^Open the coordinator/ }));
    expect(onOpenCoordinator).toHaveBeenCalledExactlyOnceWith('coord');
  });

  it('says so when there are no agents yet', async () => {
    state = snapshot();
    render(<Window />);
    expect(await screen.findByText('No agents yet.')).toBeVisible();
    expect(screen.getByText('An agent shows here when a work item starts one.')).toBeVisible();
  });

  it('says no agents match the saved filters, and Clear filters saves both filters cleared', async () => {
    saved = { work_item_id: workItemUuid(1), harness: 'codex_engine', show_cost: false };
    render(<Window />);
    const clear = await screen.findByRole('button', { name: 'Clear filters' });
    expect(screen.getByText('No agents match these filters.')).toBeVisible();
    expect(group('Coordinator')).toBeVisible();
    await userEvent.click(clear);
    expect(await screen.findByRole('list', { name: LOGIN })).toBeVisible();
    expect(patches).toEqual([{ work_item_id: null, harness: null }]);
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
  });

  it("sets and saves the Harness filter once for a visit from the Load card, and the user's later change stands", async () => {
    const visit = { harness: 'codex_engine' as const };
    const view = render(<Window harnessFilter={visit} />);
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }]));
    expect(within(filterBar()).getByText('Codex · MindsHub')).toBeVisible();
    await userEvent.click(within(filterBar()).getByRole('button', { name: 'Clear' }));
    view.rerender(<Window harnessFilter={visit} />);
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }, { work_item_id: null, harness: null }]));
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    /* A new visit from the card sets the filter again. */
    view.rerender(<Window harnessFilter={{ harness: 'codex_engine' }} />);
    await waitFor(() => expect(patches).toHaveLength(3));
  });

  it('sets the Harness filter to Anton for a visit from the Load card\'s Anton line', async () => {
    render(<Window harnessFilter={{ harness: 'anton' }} />);
    await waitFor(() => expect(patches).toEqual([{ harness: 'anton' }]));
    expect(within(filterBar()).getByRole('button', { name: 'Harness is Anton' })).toBeVisible();
  });

  it("names a saved work item as saved until the snapshot loads, then as another account's if the snapshot doesn't list it, each with its short ID", async () => {
    saved = { work_item_id: workItemUuid(6), harness: null, show_cost: false };
    let answer!: () => void;
    const held = new Promise<void>(done => { answer = done; });
    const answerState = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).split('?')[0].endsWith('/factory/state')) await held;
      return answerState(url, init);
    });
    render(<Window />);
    await waitFor(() => expect(within(filterBar()).getByRole('button', { name: 'Work item is Saved work item · 00000006' })).toBeVisible());
    answer();
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Another account’s work item · 00000006' })).toBeVisible();
    expect(within(filterBar()).queryByRole('button', { name: /^Work item is Saved work item/ })).toBeNull();
  });

  it('adds the short ID to each work item whose title another shares, and keeps a title no other has alone', async () => {
    state = snapshot({
      work_items: [workItem(1, { title: 'Fix login' }), workItem(2, { title: 'Fix login' }), workItem(3, { title: 'Other' })],
      sessions: [agent('b1', workItemUuid(1), { name: 'build-00000001' }), agent('b2', workItemUuid(2), { name: 'build-00000002' }),
        agent('b3', workItemUuid(3), { name: 'build-00000003' })],
    });
    await loaded('Other, In progress');
    /* The bars tell the two apart as the filter does. */
    expect(groupNames().sort()).toEqual(['Fix login · 00000001, In progress', 'Fix login · 00000002, In progress', 'Other, In progress']);
    const values = await filterValues('Work item');
    expect(valueRows(values)).toEqual([
      ['Fix login · 00000001', '1', 'false'], ['Fix login · 00000002', '1', 'false'], ['Other', '1', 'false']]);
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Fix login · 00000002' }));
    await closeMenu();
    await waitFor(() => expect(row('b1')).toBeNull());
    expect(row('b2')).not.toBeNull();
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix login · 00000002' })).toBeVisible();
  });

  it('shows the load error with Retry, and Retry loads the list', async () => {
    stateStatus = 500;
    render(<Window />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Couldn’t load your agents.')).toBeVisible();
    expect(document.querySelector('.factory-agents__alerts')).toContainElement(screen.getByRole('alert'));
    stateStatus = 200;
    await userEvent.click(retry);
    expect(await screen.findByRole('list', { name: LOGIN })).toBeVisible();
    expect(screen.queryByText('Couldn’t load your agents.')).toBeNull();
  });

  it('keeps every row while the stream reconnects, and says what time the states are from', async () => {
    await loaded();
    await openStream();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await screen.findByText(/^Reconnecting… states as of /)).toBeVisible();
    expect(screen.getByText('Each row keeps its last state.')).toBeVisible();
    /* ST-Lists: the first line sits in a filled bar behind a dot in the
       Idle dot's muted ink, and the rows line sits under the bar as plain text. */
    const bar = screen.getByRole('status');
    expect(bar).toHaveTextContent(/^Reconnecting… states as of /);
    expect(bar).toHaveClass('rounded-[7px]', 'px-2', 'py-[5px]', 'text-[11.5px]', 'text-ink-3');
    expect(bar.querySelector('span[aria-hidden="true"]')).toHaveClass('h-[7px]', 'w-[7px]', 'rounded-full', 'bg-[color:var(--factory-ink-idle)]');
    expect(bar).not.toHaveTextContent('Each row keeps its last state.');
    expect(screen.getByText('Each row keeps its last state.')).toHaveClass('text-[12px]', 'text-ink-3');
    expect(document.querySelector('.factory-agents__alerts')).toContainElement(bar);
    expect(row('n1')).toBeVisible();
    expect(row('coord')).toBeVisible();
  });

  it('replaces the rows on a reload: no duplicates, a removed row goes, and a new state moves its work item', async () => {
    await loaded();
    await openStream();
    const next = board();
    next.as_of_seq = 41;
    next.sessions = next.sessions.filter(session => session.session_id !== 'w1');
    next.sessions[1] = { ...next.sessions[1], group: 'working', state: 'working', line_code: 'working', state_since: minutesAgo(0) };
    await frame(next);
    await waitFor(() => expect(row('w1')).toBeNull());
    /* The first work item no longer needs the user, so the one that does leads. */
    expect(groupNames().slice(0, 2)).toEqual(['Coordinator', UPLOADER]);
    expect(names(UPLOADER)).toEqual(['n2', 'i1']);
    expect(names('Fix the flaky login test, In progress')).toEqual(['n1', 'w2']);
    expect(stateWords('n1')).toMatch(/^Working · just now$/);
    expect(document.querySelectorAll('[data-session-id="n1"]')).toHaveLength(1);
    expect(pill(/^Open\s*6$/)).toBeVisible();
    expect(itemBar('Add retry to the uploader', 'Needs you')).toBeVisible();
    expect(itemBar('Fix the flaky login test', 'In progress')).toBeVisible();
  });

  it('after the sidecar restarts, shows every row once, with the states the restarted sidecar holds', async () => {
    await loaded();
    await openStream();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await screen.findByText(/^Reconnecting… states as of /)).toBeVisible();
    expect(row('w1')).toBeVisible();

    /* The sidecar comes back on a new epoch, its seq starting over: Review
       ended while it was down, and the first Build went back to work. */
    const restarted = board();
    restarted.epoch = 2;
    restarted.as_of_seq = 3;
    restarted.sessions = restarted.sessions.map(session => {
      if (session.session_id === 'w1') return { ...session, group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(1) };
      if (session.session_id === 'n1') return { ...session, group: 'working', state: 'working', line_code: 'working', state_since: minutesAgo(1) };
      return session;
    });
    state = restarted;
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    expect(Stream.instances[1].url).toContain('after=2%3A3');
    await openStream(1);

    await waitFor(() => expect(screen.queryByText(/^Reconnecting…/)).toBeNull());
    expect(names(UPLOADER)).toEqual(['n2', 'i1']);
    expect(names('Fix the flaky login test, In progress')).toEqual(['n1', 'w2']);
    expect(pill(/^Ended\s*2$/)).toBeVisible();
    expect(pill(/^Open\s*6$/)).toBeVisible();
    expect(row('w1')).toBeNull();
    for (const id of ['coord', 'n1', 'n2', 'w2', 'i1', 'i2', 's1']) {
      expect(document.querySelectorAll(`[data-session-id="${id}"]`)).toHaveLength(1);
    }
    expect(stateWords('n1')).toMatch(/^Working · 1 min$/);
  });
});

describe("the Agents list's work item bars", () => {
  it('shows each work item\'s state dot, its title as the link to its page, and where it stands in words', async () => {
    render(<Window linked />);
    await screen.findByRole('list', { name: LOGIN });
    const open = screen.getByRole('button', { name: 'Open the work item Fix the flaky login test' });
    const bar = open.closest<HTMLElement>('.factory-group-bar')!;
    expect(bar.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
    expect(within(bar).getByText('Needs you')).toHaveClass('factory-group-bar__status', 'factory-group-bar__status--attention');
    expect(bar.querySelector('.factory-group-bar__count')).toBeNull();
    await userEvent.click(open);
    expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1));
    expect(row('n1')).not.toBeNull();

    /* A work item in progress reads so in the plain ink, with the working dot. */
    const notes = screen.getByRole('button', { name: 'Open the work item Ship the release notes' }).closest<HTMLElement>('.factory-group-bar')!;
    expect(notes.querySelector('.factory-dot')).toHaveAttribute('data-state', 'working');
    expect(within(notes).getByText('In progress')).not.toHaveClass('factory-group-bar__status--attention');

    /* The bar ends with a mark per step of the work item's kind and its current step in words, as its side bar row has
       them, then the "+" in the rows' menu column. */
    const end = bar.querySelector<HTMLElement>('.factory-group-bar__end')!;
    expect(end.nextElementSibling).toBe(bar.lastElementChild);
    expect(within(bar.lastElementChild as HTMLElement).getByRole('button', { name: 'Start an agent on Fix the flaky login test' })).toBeVisible();
    expect(within(end).getByRole('img', { name: 'Scope done, Build needs you, Review next' })).toBeVisible();
    expect([...end.querySelectorAll('.factory-progress-bar > i')].map(mark => mark.getAttribute('data-state'))).toEqual(['done', 'needs_you', 'not_started']);
    expect(end).toHaveTextContent(/^Build · Build plan$/);
    expect(within(notes).getByRole('img', { name: 'Scope done, Build stopped, Review next' })).toBeVisible();

    /* The caret alone folds a linked bar. */
    await userEvent.click(screen.getByRole('button', { name: 'Fix the flaky login test Needs you' }));
    expect(row('n1')).toBeNull();
    expect(onOpenWorkItem).toHaveBeenCalledOnce();
  });

  it.each([
    ['with the Stop of each of its agents', ['n1', 'w2'], 'Done'],
    ['while its agents keep running', [], 'In progress'],
  ])('shows where a Close the snapshot doesn’t carry yet moved a work item, %s', async (_, stopped, words) => {
    /* The work item names both its agents, so a running one keeps a closed work item under In progress. */
    state.work_items[0] = { ...state.work_items[0], session_ids: ['n1', 'w2'] };
    const launches = state.sessions.filter(row => stopped.includes(row.session_id));
    const moved = { moves: new Map([[workItemUuid(1), { state: 'done', closed_reason: 'done', dropped_from: null, updated_at: minutesAgo(0) }]]) as PendingMoves,
      stops: launches.map(row => stopKey(row.session_id, row.launch_seq)) };
    render(<Window moved={moved} />);
    expect(await screen.findByRole('list', { name: 'Fix the flaky login test, ' + words })).toBeVisible();
    expect(names('Fix the flaky login test, ' + words)).toEqual(['n1', 'w2']);
  });

  it('draws no step marks for a work item that names no step', async () => {
    state.work_items[0] = { ...state.work_items[0], flow_step: null, agent_step: null };
    render(<Window linked />);
    await screen.findByRole('list', { name: LOGIN_ANY });
    const bar = screen.getByRole('button', { name: 'Open the work item Fix the flaky login test' }).closest<HTMLElement>('.factory-group-bar')!;
    expect(bar.querySelector('.factory-group-bar__end')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open the work item Ship the release notes' }).closest('.factory-group-bar')!
      .querySelector('.factory-group-bar__end')).not.toBeNull();
  });

  it('names a work item the snapshot does not list as another account\'s, with a count and no link', async () => {
    state.sessions.push(agent('o1', workItemUuid(9), { name: 'build-9' }));
    render(<Window linked />);
    await screen.findByRole('list', { name: 'Another account’s work item · 00000009' });
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES, 'Another account’s work item · 00000009']);
    expect(groupBar('Another account’s work item · 00000009', 1, 1)).toHaveClass('factory-group-bar');
    expect(screen.queryByRole('button', { name: /^Open the work item Another account/ })).toBeNull();
    expect(stepOf('o1')).toBeNull();
  });
});

describe("the Agents list's steps and their earlier attempts", () => {
  /* Build ran three times on the first work item: twice to an end, and the
     third waits on the user. Review sent the second one back with a note. */
  function reruns() {
    state.sessions.splice(1, 0,
      agent('b1', workItemUuid(1), { name: 'build-1a', group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(200) }),
      agent('b2', workItemUuid(1), { name: 'build-1b', group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(90) }));
    state.session_costs.push(cost('b2', { usd_priced: 410_000 }));
  }
  const closed = (id: string, sessionId: string, seq: number, kind: 'sign_off' | 'next' | 'ended', decision: string, extra: object = {}) => ask(id, {
    kind: kind === 'sign_off' ? 'sign_off' : 'next_agent', session_id: sessionId, work_item_id: workItemUuid(1), state: 'answered',
    decision, opened_seq: seq, opened_at: minutesAgo(300 - seq), answered_at: minutesAgo(299 - seq), closed_at: minutesAgo(299 - seq),
    handoff: { kind, flow_agent: 'build', report_written: true, ...extra },
  });
  const history = [
    closed('h1', 'b1', 1, 'ended', 'rerun'),
    closed('h2', 'b2', 2, 'sign_off', 'sign_off'),
    closed('h3', 'r0', 3, 'sign_off', 'send_back', { flow_agent: 'review', note: 'Keep the slow tests in their own job.' }),
    closed('h4', 'r0', 4, 'next', 'start', { flow_agent: 'review', redo_of: 'b2' }),
  ];
  /* `firstPage` is how many of the newest answers the first page holds. */
  let answers: { status: number; pages: number };
  function serveHistory(status = 200, firstPage = 2) {
    answers = { status, pages: 0 };
    const rest = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      const path = String(url);
      if (!path.includes('/factory/answers?')) return rest(url, init);
      answers.pages += 1;
      if (answers.status !== 200) return json({ detail: 'failed' }, answers.status);
      expect(path).toContain(`work_item_id=${workItemUuid(1)}`);
      /* Two pages: the newer answers first, then the older ones. */
      return path.includes('before=') ? json({ asks: history.slice(0, history.length - firstPage), next_before: null })
        : json({ asks: history.slice(history.length - firstPage), next_before: 'cursor-1' });
    });
  }
  const attemptsButton = (name: string) => within(row('n1')).getByRole('button', { name });

  it('keeps an earlier Codex attempt’s telemetry warning on its own row when Show cost is off', async () => {
    reruns();
    serveHistory();
    const message = 'Codex telemetry not arriving';
    state.sessions = state.sessions.map(agent => agent.session_id === 'b2'
      ? { ...agent, harness: 'codex_tab', codex_telemetry_missing: true } : agent);
    await loaded();
    await openStream();
    expect(saved.show_cost).toBe(false);
    expect(screen.queryByText(message)).toBeNull();
    await userEvent.click(attemptsButton('2 earlier attempts'));
    expect(within(row('b2')).getByText(message)).toBeVisible();
    expect(within(row('n1')).queryByText(message)).toBeNull();
    expect(within(row('b1')).queryByText(message)).toBeNull();

    state.sessions = state.sessions.map(agent => ({ ...agent, codex_telemetry_missing: false }));
    await act(async () => { Stream.instances[0].dispatchEvent(new Event('factory-state-changed')); });
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
  });

  it('shows one row for a step that ran three times, with its earlier attempts behind a button that starts closed', async () => {
    reruns();
    serveHistory();
    await loaded();
    /* One Build row, for the newest Build; the ended ones count under Ended. */
    expect(names(LOGIN)).toEqual(['n1', 'w2']);
    expect(pill(/^Open\s*7$/)).toBeVisible();
    expect(pill(/^Ended\s*3$/)).toBeVisible();
    expect(attemptsButton('2 earlier attempts')).toHaveAttribute('aria-expanded', 'false');
    expect(row('b1')).toBeNull();
    expect(row('b2')).toBeNull();
    /* Nothing reads the history before the user asks for the attempts. */
    expect(answers.pages).toBe(0);
    /* A step that ran once offers no button. */
    expect(within(row('n2')).queryByRole('button', { name: /earlier attempt/ })).toBeNull();
  });

  it('lists the attempts under the row, newest first, each with why it was replaced, and closes them again', async () => {
    reruns();
    saved = { ...saved, show_cost: true };
    serveHistory();
    await loaded();
    await userEvent.click(attemptsButton('2 earlier attempts'));
    expect(attemptsButton('2 earlier attempts')).toHaveAttribute('aria-expanded', 'true');
    expect(names(LOGIN)).toEqual(['n1', 'b2', 'b1', 'w2']);
    expect(row('b2')).toHaveClass('factory-agents__attempt');
    expect(within(row('b2')).getByRole('button', { name: /^Build · Attempt 2 · / })).toHaveTextContent(/^Attempt 2$/);
    expect(within(row('b1')).getByRole('button', { name: /^Build · Attempt 1 · / })).toHaveTextContent(/^Attempt 1$/);
    expect(stateWords('b2')).toMatch(/^Stopped · 1 h$/);
    /* The reason of the older attempt is on the history's second page, which the list reads for it. */
    await waitFor(() => expect(lineOf('b1')).toHaveTextContent(/^No hand-off$/));
    expect(lineOf('b2')).toHaveTextContent(/^Sent back with a note “Keep the slow tests in their own job.”$/);
    expect(answers.pages).toBe(2);
    expect(costOf('b2')).toHaveTextContent(/^\$0\.41$/);
    expect(costOf('b1')).toBeEmptyDOMElement();

    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    await userEvent.click(within(row('b2')).getByRole('button', { name: 'Open attempt 2 of Build, read-only' }));
    stop();
    expect(opened.mock.calls).toEqual([['b2']]);

    await userEvent.click(attemptsButton('2 earlier attempts'));
    expect(row('b2')).toBeNull();
    expect(row('b1')).toBeNull();
  });

  it('reads no older page of the history once the first one names every attempt\'s reason', async () => {
    reruns();
    serveHistory(200, history.length);
    await loaded();
    await userEvent.click(attemptsButton('2 earlier attempts'));
    await waitFor(() => expect(lineOf('b1')).toHaveTextContent(/^No hand-off$/));
    expect(lineOf('b2')).toHaveTextContent(/^Sent back with a note/);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(answers.pages).toBe(1);
  });

  it('shows the newest ended attempt as the row on Ended, with the older one under it, and no ended agent on Open', async () => {
    reruns();
    serveHistory();
    await loaded();
    for (const id of ['b1', 'b2', 'e1']) expect(row(id)).toBeNull();
    await userEvent.click(pill(/^Ended\s*3$/));
    expect(groupNames()).toEqual([LOGIN, NOTES]);
    expect(names(LOGIN)).toEqual(['b2']);
    expect(row('b2')).not.toHaveClass('factory-agents__attempt');
    await userEvent.click(within(row('b2')).getByRole('button', { name: '1 earlier attempt' }));
    expect(names(LOGIN)).toEqual(['b2', 'b1']);
    expect(row('b1')).toHaveClass('factory-agents__attempt');
  });

  it('keeps an earlier agent of a step that still waits on the user as a row of its own, never under the button', async () => {
    state.sessions.splice(1, 0, agent('b0', workItemUuid(1), { name: 'build-1a', group: 'needs_you', state: 'needs_you',
      line_code: 'needs_you', state_since: minutesAgo(40) }));
    await loaded();
    expect(names(LOGIN)).toEqual(['b0', 'n1', 'w2']);
    expect(row('b0')).not.toHaveClass('factory-agents__attempt');
    expect(within(row('n1')).queryByRole('button', { name: /earlier attempt/ })).toBeNull();
    expect(pill(/^Open\s*8$/)).toBeVisible();
  });

  it('says so under the attempts when their history does not load, and Try again reads it', async () => {
    reruns();
    serveHistory(500);
    await loaded();
    await userEvent.click(attemptsButton('2 earlier attempts'));
    const failed = await screen.findByText('Couldn’t load why these attempts ended.');
    expect(failed).toHaveAttribute('role', 'alert');
    expect(group(LOGIN)).toContainElement(failed);
    expect(lineOf('b2')).toBeNull();
    answers.status = 200;
    await userEvent.click(within(failed.parentElement!).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(lineOf('b2')).toHaveTextContent(/^Sent back with a note/));
    expect(screen.queryByText('Couldn’t load why these attempts ended.')).toBeNull();
  });

  it('opens a step\'s attempts for a search visit to one of them, and focuses it', async () => {
    reruns();
    serveHistory();
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    view.rerender(<Window revealAgent={{ id: 'b1' }} />);
    await waitFor(() => expect(row('b1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(pill(/^Ended/)).toHaveAttribute('aria-selected', 'true');
    expect(names(LOGIN)).toEqual(['b2', 'b1']);
    expect(within(row('b2')).getByRole('button', { name: '1 earlier attempt' })).toHaveAttribute('aria-expanded', 'true');
  });
});

describe("the Agents list's keys", () => {
  const nameOf = (sessionId: string) => row(sessionId).querySelector<HTMLElement>('[data-item-activator]')!;

  it('moves the focus row by row with Down and Up, across the groups, and opens the focused agent with Enter', async () => {
    await loaded();
    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    nameOf('n1').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(nameOf('w2')).toHaveFocus();
    /* The next row is the next work item's first. */
    await userEvent.keyboard('{ArrowDown}');
    expect(nameOf('n2')).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(nameOf('coord')).toHaveFocus();
    /* The first row keeps the focus on Up, and the last on Down. */
    await userEvent.keyboard('{ArrowUp}');
    expect(nameOf('coord')).toHaveFocus();
    nameOf('s1').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(nameOf('s1')).toHaveFocus();
    await userEvent.keyboard('{ArrowUp}{Enter}');
    stop();
    expect(opened.mock.calls).toEqual([['w1']]);
  });

  it('moves on from a button in a row, and skips the rows of a folded group', async () => {
    state.sessions = state.sessions.map(session => (session.session_id === 's1' ? { ...session, action_code: 'resume' } : session));
    await loaded();
    await userEvent.click(itemBar('Add retry to the uploader', 'Needs you'));
    nameOf('w2').focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(nameOf('i2')).toHaveFocus();
    within(row('s1')).getByRole('button', { name: 'Resume PR review' }).focus();
    await userEvent.keyboard('{ArrowUp}');
    expect(nameOf('w1')).toHaveFocus();
  });

  it('leaves Down to a row\'s menu button and to a queued message that scrolls, and a key pressed with a modifier to its own meaning', async () => {
    await loaded();
    /* The list moves no focus for a key from the menu's button, from a text field in a row, or from a queued
       message's words, which are a tab stop while they scroll. */
    const moved = vi.spyOn(nameOf('w2'), 'focus');
    const field = row('n1').appendChild(document.createElement('input'));
    const words = row('n1').appendChild(document.createElement('p'));
    Object.assign(words, { className: 'factory-send-queue__text', tabIndex: 0 });
    for (const control of [within(row('n1')).getByRole('button', { name: 'More for Build' }), field, words]) {
      control.focus();
      act(() => { control.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    }
    expect(moved).not.toHaveBeenCalled();
    field.remove();
    words.remove();
    await userEvent.keyboard('{Escape}');

    nameOf('n1').focus();
    for (const modifier of ['Alt', 'Control', 'Meta', 'Shift']) {
      await userEvent.keyboard(`{${modifier}>}{ArrowDown}{/${modifier}}`);
      expect(nameOf('n1')).toHaveFocus();
    }
    await userEvent.keyboard('{ArrowDown}');
    expect(nameOf('w2')).toHaveFocus();
  });
});

describe("today's total", () => {
  it('keeps a locale that puts the cost last in its own word order', () => {
    const t = (_key: string, vars?: Record<string, unknown>) => `${String(vars?.time)} heute, ${String(vars?.cost)}`;
    render(<p data-testid="line">{todayTotal(t, '$4.21', '2 h 5 min')}</p>);
    expect(screen.getByTestId('line')).toHaveTextContent('2 h 5 min heute, $4.21');
    /* The cost alone is bold; agents-list.css draws it in the ink at weight 500. */
    expect(screen.getByText('$4.21').tagName).toBe('B');
  });

  it('shows the plain line when a translation leaves the cost out', () => {
    const t = (_key: string, vars?: Record<string, unknown>) => `heute ${String(vars?.time)}`;
    render(<p data-testid="line">{todayTotal(t, '$4.21', '2 h 5 min')}</p>);
    expect(screen.getByTestId('line')).toHaveTextContent('heute 2 h 5 min');
    expect(screen.getByTestId('line').querySelector('b')).toBeNull();
  });
});

describe("the Agents list's cost", () => {
  it('shows no cost anywhere with Show cost off', async () => {
    await loaded();
    expect(displayOptions()).toHaveAccessibleName('Display options');
    expect(document.body.textContent).not.toContain('$');
    expect(total()).toBeNull();
    expect(document.querySelector('.factory-agents__cost')).toBeNull();
    /* The watch line still says what Cowork can't see; only the cost column goes. */
    expect(screen.queryByText('unavailable')).toBeNull();
    expect(detailOf('s1')).toHaveTextContent('chat view unavailable');
    expect(await showCostItem()).toHaveAttribute('aria-checked', 'false');
  });

  it("puts each row's cost alone in its column after its state, with its notes on the second line, and today's total under the pills", async () => {
    saved = { ...saved, show_cost: true };
    await loaded();
    await waitFor(() => expect(total()).toHaveTextContent(/^Today \$4\.21 and 2 h 5 min$/));
    /* D-Cost: the day's cost alone is white at weight 500; the line stays gray. */
    expect(within(total()!).getByText('$4.21').tagName).toBe('B');
    expect(total()!.querySelectorAll('b')).toHaveLength(1);
    expect(screen.getByRole('tablist').compareDocumentPosition(total()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    /* Each row keeps the one time it shows with Show cost off, its time in
       its state, and its cost stands alone in the column after it. */
    expect(stateWords('n1')).toMatch(/^Needs you · 17 min$/);
    expect(costOf('n1')).toHaveTextContent(/^\$3\.10$/);
    expect(stateOf('n1').compareDocumentPosition(costOf('n1')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row('n1')).not.toHaveTextContent(/conversations|served by|no price|42 min/);
    expect(stateWords('n2')).toMatch(/^Needs you · 2 min$/);
    expect(costOf('n2')).toHaveTextContent(/^\$0\.84$/);
    expect(within(row('n2')).getByText('2 conversations')).toBeVisible();
    expect(within(row('n2')).getByText('served by Sonnet 5.5')).toBeVisible();
    expect(stateWords('w1')).toMatch(/^Working · 49 min$/);
    expect(costOf('w1')).toHaveTextContent(/^\$0\.06$/);
    expect(within(row('w1')).getByText('2 requests have no price')).toBeVisible();
    /* The cost's notes sit on the second line. */
    expect(detailOf('n1')).toBeNull();
    expect(detailOf('n2')).toHaveTextContent(/^2 conversationsserved by Sonnet 5\.5$/);
    expect(detailOf('w1')).toHaveTextContent(/^2 requests have no price$/);
    /* No cost entry leaves the cost column empty, and a cost Cowork can't count reads "unavailable" there alone. */
    expect(costOf('i1')).toBeEmptyDOMElement();
    expect(stateWords('i1')).toMatch(/^Working · 3 h$/);
    expect(row('i1')).not.toHaveTextContent('$');
    expect(costOf('s1')).toHaveTextContent(/^unavailable$/);
    expect(detailOf('s1')).not.toHaveTextContent('cost');
    expect(stateWords('s1')).toBe('Done · 1 h');
    expect(detailOf('w2')).not.toHaveTextContent('cost');
    expect(costOf('w2')).toHaveTextContent(/^\$0\.21$/);
    expect(stateWords('w2')).toMatch(/^Working · 3 min$/);
  });

  it("names today's unpriced requests beside today's total", async () => {
    saved = { ...saved, show_cost: true };
    state.today = { since: minutesAgo(720), usd_priced: 4_210_000, unpriced_requests: 2, working_seconds: 7500, agents_without_cost: 0 };
    await loaded();
    await waitFor(() => expect(total()).toHaveTextContent(/^Today \$4\.21 and 2 h 5 min · 2 requests have no price$/));
    /* Only the cost is white: the unpriced count keeps the line's gray. */
    expect(total()!.querySelectorAll('b')).toHaveLength(1);
    expect(within(total()!).getByText('$4.21').tagName).toBe('B');
  });

  it.each([
    [1, '1 agent has no cost'], [2, '2 agents have no cost'],
  ])("names today's %i agents with no cost beside today's total", async (count, words) => {
    saved = { ...saved, show_cost: true };
    state.today = { since: minutesAgo(720), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500, agents_without_cost: count };
    await loaded();
    await waitFor(() => expect(total()).toHaveTextContent(new RegExp(`^Today \\$4\\.21 and 2 h 5 min · ${words}$`)));
  });

  it("leaves out totals that count from an earlier midnight, since they aren't today's", async () => {
    saved = { ...saved, show_cost: true };
    state.today = { since: minutesAgo(720 + 24 * 60), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500, agents_without_cost: 0 };
    await loaded();
    await waitFor(() => expect(costOf('n1')).toHaveTextContent(/^\$3\.10$/));
    expect(total()).toBeNull();
    expect(screen.queryByText(/today/i)).toBeNull();
  });

  it('with Show cost on, reads the costs again when a request settles', async () => {
    saved = { ...saved, show_cost: true };
    await loaded();
    await openStream();
    /* Let the read that turning Show cost on makes finish first, so only the
       frame below can read the new cost. */
    await act(async () => { await new Promise(resolve => setTimeout(resolve, INBOX_FRAME_READ_MS * 2)); });
    expect(within(row('n1')).getByText('$3.10')).toBeVisible();
    const next = board();
    next.as_of_seq = 41;
    next.session_costs = next.session_costs.map(entry => (entry.session_id === 'n1'
      ? { ...entry, usd_priced: 4_000_000, working_seconds: 2700 } : entry));
    state = next;
    await act(async () => { Stream.instances[0].frame('usage.request', 41); });
    await waitFor(() => expect(within(row('n1')).getByText('$4.00')).toBeVisible(), { timeout: 2_000 });
    expect(stateWords('n1')).toMatch(/^Needs you · 17 min$/);
  });

  it('turns Show cost on and off from the display options, and saves each change', async () => {
    await loaded();
    await userEvent.click(await showCostItem());
    await waitFor(() => expect(patches).toEqual([{ show_cost: true }]));
    /* The item keeps the menu open, and the button says Show cost is on. */
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show cost' })).toHaveAttribute('aria-checked', 'true');
    expect(displayOptions()).toHaveAccessibleName('Display options: Show cost is on');
    await waitFor(() => expect(costOf('n1')).toHaveTextContent(/^\$3\.10$/));
    expect(total()).toHaveTextContent('Today $4.21 and 2 h 5 min');

    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Show cost' }));
    await waitFor(() => expect(patches).toEqual([{ show_cost: true }, { show_cost: false }]));
    expect(screen.getByRole('menuitemcheckbox', { name: 'Show cost' })).toHaveAttribute('aria-checked', 'false');
    expect(displayOptions()).toHaveAccessibleName('Display options');
    expect(total()).toBeNull();
    expect(document.querySelector('.factory-agents__cost')).toBeNull();
  });
});

describe("the Agents list's saved view", () => {
  it('reveals and focuses an ended search result hidden by both filters, keeping the saved view', async () => {
    saved = { work_item_id: workItemUuid(1), harness: 'codex_engine', show_cost: false };
    const view = render(<Window />);
    await screen.findByText('No agents match these filters.');
    expect(row('e1')).toBeNull();
    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(pill(/^Ended/)).toHaveAttribute('aria-selected', 'true');
    expect(within(group(NOTES)).getByText('Scope')).toBeVisible();
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix the flaky login test' })).toBeVisible();
    expect(within(filterBar()).getByRole('button', { name: 'Harness is Codex · MindsHub' })).toBeVisible();
    expect(row('w1')).toBeNull();

    /* Folding the group the search opened ends the visit, and the view goes back to the one picked. */
    await userEvent.click(itemBar('Ship the release notes', 'In progress'));
    expect(row('e1')).toBeNull();
    expect(pill(/^Open/)).toHaveAttribute('aria-selected', 'true');
    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    view.rerender(<Window />);
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    expect(row('e1')).toBeNull();
    expect(patches).toEqual([]);
  });

  it('shows Ended for a search visit to an ended agent, and Open for a visit to an open one while Ended is picked', async () => {
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(pill(/^Ended\s*1$/)).toHaveAttribute('aria-selected', 'true');
    expect(groupNames()).toEqual([NOTES]);

    /* Picking a view ends the visit. */
    await userEvent.click(pill(/^Open\s*7$/));
    expect(pill(/^Open\s*7$/)).toHaveAttribute('aria-selected', 'true');
    expect(row('e1')).toBeNull();

    await userEvent.click(pill(/^Ended\s*1$/));
    view.rerender(<Window revealAgent={{ id: 'w1' }} />);
    await waitFor(() => expect(row('w1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(pill(/^Open\s*7$/)).toHaveAttribute('aria-selected', 'true');
    expect(group(NOTES)).toContainElement(row('w1'));
  });

  it('loads the saved filters and Show cost, saves only the field that changed, and reads them back on a remount', async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: true };
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix the flaky login test' })).toBeVisible();
    expect(within(filterBar()).queryByRole('button', { name: 'Remove filter: Harness' })).toBeNull();
    expect(displayOptions()).toHaveAccessibleName('Display options: Show cost is on');
    expect(row('n2')).toBeNull();
    expect(costOf('n1')).toHaveTextContent(/^\$3\.10$/);

    const values = await filterValues('Harness');
    /* The engine and the user's own Codex each have their own name, and Anton
       has its own. Each counts the agents the work item filter leaves. */
    expect(valueRows(values)).toEqual([
      ['Claude', '2', 'false'], ['Codex · MindsHub', '0', 'false'], ['Codex · your sign-in', '0', 'false'], ['Anton', '0', 'false']]);
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Codex · MindsHub' }));
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }]));
    await closeMenu();
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    await userEvent.click(await showCostItem());
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }, { show_cost: false }]));

    view.unmount();
    render(<Window />);
    await waitFor(() => expect(within(filterBar()).getByRole('button', { name: 'Harness is Codex · MindsHub' })).toBeVisible());
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix the flaky login test' })).toBeVisible();
    expect(displayOptions()).toHaveAccessibleName('Display options');
  });

  it('sets a filter from the funnel and saves it, picks a second value in place of the first, and clears it on a second check', async () => {
    await loaded();
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    const values = await filterValues('Work item');
    /* A work item's count is the agents it holds; the coordinator counts in none. */
    expect(valueRows(values)).toEqual([
      ['Add retry to the uploader', '2', 'false'], ['Fix the flaky login test', '2', 'false'], ['Ship the release notes', '4', 'false']]);

    await userEvent.click(within(values).getByRole('checkbox', { name: 'Fix the flaky login test' }));
    await waitFor(() => expect(patches).toEqual([{ work_item_id: workItemUuid(1) }]));
    expect(within(values).getByRole('checkbox', { name: 'Fix the flaky login test' })).toHaveAttribute('aria-checked', 'true');
    await waitFor(() => expect(row('n2')).toBeNull());
    expect(groupNames()).toEqual(['Coordinator', LOGIN]);
    expect(names(LOGIN)).toEqual(['n1', 'w2']);
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix the flaky login test' })).toBeVisible();

    /* The saved view holds one work item, so checking another picks it in place of the first. */
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Add retry to the uploader' }));
    await waitFor(() => expect(patches).toEqual([{ work_item_id: workItemUuid(1) }, { work_item_id: workItemUuid(2) }]));
    expect(valueRows(values).map(([label, , checked]) => [label, checked])).toEqual([
      ['Add retry to the uploader', 'true'], ['Fix the flaky login test', 'false'], ['Ship the release notes', 'false']]);
    await waitFor(() => expect(row('n1')).toBeNull());
    expect(groupNames()).toEqual(['Coordinator', UPLOADER]);
    expect(names(UPLOADER)).toEqual(['n2', 'i1']);

    await userEvent.click(within(values).getByRole('checkbox', { name: 'Add retry to the uploader' }));
    await waitFor(() => expect(patches).toEqual([
      { work_item_id: workItemUuid(1) }, { work_item_id: workItemUuid(2) }, { work_item_id: null }]));
    await closeMenu();
    expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull();
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES]);
  });

  it("counts each view's agents under the filters, and a group that shows a count says how many of its rows show", async () => {
    saved = { work_item_id: workItemUuid(3), harness: null, show_cost: false };
    await loaded(NOTES);
    expect(pill(/^Open\s*3$/)).toBeVisible();
    expect(pill(/^Ended\s*1$/)).toBeVisible();
    expect(pill(/^All\s*4$/)).toBeVisible();
    expect(groupNames()).toEqual(['Coordinator', NOTES]);
    expect(names(NOTES)).toEqual(['i2', 'w1', 's1']);
    expect(groupBar('Coordinator', 1, 1)).toBeVisible();

    const values = await filterValues('Harness');
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Codex · MindsHub' }));
    await closeMenu();
    await waitFor(() => expect(pill(/^Open\s*1$/)).toBeVisible());
    expect(pill(/^Ended\s*0$/)).toBeVisible();
    expect(pill(/^All\s*1$/)).toBeVisible();
    expect(groupNames()).toEqual(['Coordinator', NOTES]);
    expect(names(NOTES)).toEqual(['w1']);
  });

  it('counts the agents with no work item on their bar, out of all of them once a filter hides some', async () => {
    state.sessions.push(agent('x1', null, { name: 'answer-x1', flow_agent: 'answer', launched_at: minutesAgo(30) }),
      agent('x2', null, { name: 'answer-x2', flow_agent: 'answer', harness: 'codex_engine', launched_at: minutesAgo(20) }));
    await loaded('No work item');
    /* The group comes last, its agents oldest first, and its bar draws no state dot. */
    expect(groupNames()).toEqual(['Coordinator', LOGIN, UPLOADER, NOTES, 'No work item']);
    expect(names('No work item')).toEqual(['x1', 'x2']);
    expect(groupBar('No work item', 2, 2).querySelector('.factory-dot')).toBeNull();
    expect(group('No work item')).toHaveClass('factory-agents__list--no-dot');
    expect(group(LOGIN)).not.toHaveClass('factory-agents__list--no-dot');
    expect(stepOf('x1')).toBeNull();

    const values = await filterValues('Harness');
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Codex · MindsHub' }));
    await closeMenu();
    await waitFor(() => expect(row('x1')).toBeNull());
    expect(groupBar('No work item', 1, 2)).toBeVisible();
    expect(names('No work item')).toEqual(['x2']);
  });

  it("removes one filter from its chip's ×, and Clear in the filter bar clears both", async () => {
    saved = { work_item_id: workItemUuid(3), harness: 'codex_engine', show_cost: false };
    await loaded(NOTES);
    expect(filterBar()).toHaveTextContent('Work item');
    expect(within(filterBar()).getByRole('button', { name: 'Work item is Ship the release notes' })).toBeVisible();
    expect(within(filterBar()).getByRole('button', { name: 'Harness is Codex · MindsHub' })).toBeVisible();
    expect(names(NOTES)).toEqual(['w1']);

    await userEvent.click(within(filterBar()).getByRole('button', { name: 'Remove filter: Harness' }));
    await waitFor(() => expect(patches).toEqual([{ harness: null }]));
    expect(within(filterBar()).queryByRole('button', { name: 'Remove filter: Harness' })).toBeNull();
    expect(within(filterBar()).getByRole('button', { name: 'Remove filter: Work item' })).toBeVisible();
    await waitFor(() => expect(row('i2')).not.toBeNull());
    expect(row('n1')).toBeNull();

    await userEvent.click(within(filterBar()).getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(patches).toEqual([{ harness: null }, { work_item_id: null, harness: null }]));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Filters' })).toBeNull());
    expect(row('n1')).not.toBeNull();
  });

  it('lists an Anton agent as Anton and its model, offers Anton in the harness filter, and saves that filter', async () => {
    state = board();
    state.sessions.push(agent('a1', workItemUuid(2), { name: 'answer-2b', flow_agent: 'answer', harness: 'anton', group: 'idle',
      state: 'idle', line_code: 'idle', state_since: minutesAgo(180), pick: { model: 'claude-sonnet-5-5', effort: null } }));
    await loaded();
    /* Neither Answer is a step of its work item's kind, so both follow its steps, in the order they joined. */
    expect(names(UPLOADER)).toEqual(['n2', 'i1', 'a1']);
    expect(row('a1')).toHaveTextContent('Answer');
    expect(within(row('a1')).getByText('Anton · Sonnet 5.5')).toBeVisible();
    expect(stateWords('a1')).toMatch(/^Done · 3 h$/);

    const values = await filterValues('Harness');
    expect(valueRows(values).map(([label]) => label)).toEqual(expect.arrayContaining(['Claude', 'Codex · MindsHub', 'Anton']));
    await userEvent.click(within(values).getByRole('checkbox', { name: 'Anton' }));
    await waitFor(() => expect(patches).toEqual([{ harness: 'anton' }]));
    await closeMenu();
    await waitFor(() => expect(row('n1')).toBeNull());
    expect(names(UPLOADER)).toEqual(['a1']);
    expect(screen.queryByRole('list', { name: LOGIN })).toBeNull();
    expect(within(filterBar()).getByRole('button', { name: 'Harness is Anton' })).toBeVisible();
  });

  it("names an Anton agent's MindsHub model as Cowork's composer does, with no effort", async () => {
    state = board();
    state.sessions.push(agent('a1', workItemUuid(2), { name: 'answer-2b', flow_agent: 'answer', harness: 'anton', group: 'idle',
      state: 'idle', line_code: 'idle', state_since: minutesAgo(180), pick: { model: 'gpt-sol-6-1', effort: 'high' } }));
    render(<Window models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]} />);
    await waitFor(() => expect(row('a1')).not.toBeNull());
    expect(row('a1')).toHaveTextContent('Anton · GPT-6.1 Sol');
    expect(row('a1')).not.toHaveTextContent(/GPT Sol 6 1|High/);
  });

  it("names an Anton coordinator's MindsHub model in the coordinator's row as the composer does", async () => {
    state = snapshot({ sessions: [agent('coord', null, {
      name: 'coordinator', flow_agent: 'coordinator', harness: 'anton', launched_at: null, pick: { model: 'gpt-sol-6-1' },
    })] });
    render(<Window models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]} />);
    await screen.findByRole('list', { name: 'Coordinator' });
    expect(stepOf('coord')).toHaveTextContent(/^The general project$/);
    expect(within(row('coord')).getByText('Anton · GPT-6.1 Sol')).toBeVisible();
  });

  it('keeps the skeleton until the saved view answers, so no row its filters hide ever shows', async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: true };
    let answer!: () => void;
    const held = new Promise<void>(done => { answer = done; });
    const respond = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/factory/agents/preferences') && init?.method !== 'PATCH') await held;
      return respond(url, init);
    });
    render(<Window />);
    /* The coordinator's group shows from the snapshot, since no filter hides it. */
    expect(await screen.findByRole('list', { name: 'Coordinator' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Loading' })).toHaveAttribute('aria-busy', 'true');
    expect(row('n1')).toBeNull();
    expect(row('n2')).toBeNull();
    /* The pills wait for the saved filters too, so they never count what the filters hide. */
    expect(screen.getByRole('tab', { name: /^Open/ })).toHaveTextContent(/^Open$/);
    /* The funnel takes no pick it couldn't save. */
    expect(screen.getByRole('button', { name: 'Filter' })).toBeDisabled();

    answer();
    await screen.findByRole('list', { name: LOGIN });
    expect(row('n2')).toBeNull();
    expect(costOf('n1')).toHaveTextContent(/^\$3\.10$/);
    expect(screen.getByRole('tab', { name: /^Open/ })).toHaveTextContent(/^Open\s*\d+$/);
    expect(screen.getByRole('button', { name: 'Filter' })).toBeEnabled();
  });

  it("keeps the saved filters' chips while Cowork's service is offline, and takes no change to them", async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: false };
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    const chips = () => document.querySelector<HTMLElement>('.factory-filter-bar')!;
    expect(chips()).toBeVisible();
    view.rerender(<Window serverOnline={false} />);
    expect(screen.getByRole('button', { name: 'Filter' })).toBeDisabled();
    expect(chips().parentElement).toHaveAttribute('inert');
  });

  it("shows the list with the default view when the saved view can't load", async () => {
    savedStatus = 500;
    render(<Window />);
    expect(await screen.findByText('Couldn’t load or save your filters.')).toBeVisible();
    expect(document.querySelector('.factory-agents__alerts')).toHaveTextContent('Couldn’t load or save your filters.');
    expect(await screen.findByRole('list', { name: LOGIN })).toBeVisible();
    expect(row('n2')).toBeVisible();
  });

  it("reads the saved view again when the window's store changes", async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: false };
    const view = render(<Window storeKey="account-1" />);
    await waitFor(() => expect(within(filterBar()).getByRole('button', { name: 'Work item is Fix the flaky login test' })).toBeVisible());
    saved = { work_item_id: null, harness: 'codex_engine', show_cost: false };
    view.rerender(<Window storeKey="account-2" />);
    await waitFor(() => expect(within(filterBar()).getByRole('button', { name: 'Harness is Codex · MindsHub' })).toBeVisible());
    expect(within(filterBar()).queryByRole('button', { name: 'Remove filter: Work item' })).toBeNull();
  });
});

describe("the Agents list's Pause all", () => {
  it('sits first in the pills row, before the filter and the display options, and opens its dialog, which Cancel closes without pausing or stopping anything', async () => {
    await loaded();
    const pauseAll = screen.getByRole('button', { name: 'Pause all' });
    const actions = document.querySelector<HTMLElement>('.factory-pills-row__actions')!;
    expect(within(actions).getAllByRole('button')).toEqual([
      pauseAll, screen.getByRole('button', { name: 'Filter' }), displayOptions()]);
    expect(pauseAll.querySelector('svg')).not.toBeNull();
    await userEvent.click(pauseAll);
    const dialog = await screen.findByRole('dialog', { name: 'Pause all agents?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pause all agents?' })).toBeNull());
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it.each<['claude_code' | 'codex_tab', 'stopped' | 'stopped_wrote_note', string]>([
    ['claude_code', 'stopped', 'Stopped'],
    ['codex_tab', 'stopped_wrote_note', 'Paused'],
  ])('shows Stop then Resume on a %s row while its sign-off stays open', async (harness, line, chip) => {
    const id = workItemUuid(1);
    const signer = agent('n1', id, { harness, group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
      pick: { model: harness === 'codex_tab' ? 'gpt-6.1-sol' : 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' } });
    state = snapshot({
      work_items: [workItem(1, { title: 'Fix the flaky login test', session_ids: ['n1'], agent_step: 'sign_off' })],
      sessions: [signer],
      open_asks: [ask('sign', { session_id: 'n1', work_item_id: id, harness, source: 'mcp', kind: 'sign_off',
        summary: 'Ready for Review', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } })],
    });
    await loaded(LOGIN);
    await openStream();
    expect(buttonOf('n1')).toBe('Answer');
    await userEvent.click(screen.getByRole('button', { name: 'Pause all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pause all agents?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause all' }));
    expect(launch.stopAll).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pause all agents?' })).toBeNull());

    await frame({ ...state, as_of_seq: 41, sessions: [{ ...signer, group: 'working', state: 'stopping',
      line_code: 'stopping_wrap_up', action_code: 'stop_now' }] });
    await waitFor(() => expect(stateWords('n1')).toMatch(/^Pausing · /));
    expect(lineOf('n1')).toHaveTextContent(/^Writing its note$/);
    const stop = within(row('n1')).getByRole('button', { name: 'Stop Build' });
    if (line === 'stopped') {
      await userEvent.click(stop);
      expect(launch.stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
    }
    await frame({ ...state, as_of_seq: 42, sessions: [{ ...signer, group: 'stopped', state: 'stopped',
      line_code: line, action_code: 'resume' }] });
    await waitFor(() => expect(stateWords('n1')).toMatch(new RegExp('^' + chip + ' · ')));
    expect(within(row('n1')).getByRole('button', { name: 'Resume Build' })).toBeVisible();
    expect(names(LOGIN)).toContain('n1');
  });

  it('pauses every agent from its dialog with Pause all, once, and closes it', async () => {
    await loaded();
    await userEvent.click(screen.getByRole('button', { name: 'Pause all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Pause all agents?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Pause all' }));
    expect(launch.stopAll).toHaveBeenCalledOnce();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Pause all agents?' })).toBeNull());
  });
});

describe("the Agents list's row menu", () => {
  it('opens the agent and opens End agent behind its confirm', async () => {
    await loaded();
    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    await userEvent.click(within(row('n1')).getByRole('button', { name: 'More for Build' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Open' }));
    expect(opened).toHaveBeenCalledExactlyOnceWith('n1');
    stop();

    await userEvent.click(within(row('n1')).getByRole('button', { name: 'More for Build' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'End Build?' });
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'End agent' })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole('button', { name: 'End agent' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('n1', []);
  });

  it("ends an Anton agent behind the same confirm body every harness shows", async () => {
    state = snapshot({
      work_items: [workItem(2, { title: 'Add retry to the sync job' })],
      sessions: [agent('a1', workItemUuid(2), { name: 'answer-2', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle',
        line_code: 'idle', state_since: minutesAgo(180), pick: { model: 'claude-sonnet-5-5', effort: null } })],
    });
    render(<Window />);
    await screen.findByRole('list', { name: /^Add retry to the sync job, / });
    await userEvent.click(within(row('a1')).getByRole('button', { name: 'More for Answer' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Answer?' }));
    expect(dialog.getByText('It stops now, without writing a note. Its findings stay on this work item.')).toBeVisible();
    expect(dialog.getByText(
      'The work item keeps going. You can start a new Answer from its page. To pause it and resume it later, use Pause instead.',
    )).toBeVisible();
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End agent' })).toBeEnabled());
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('a1', []);
  });

  it("words a coordinator's End and Delete records confirms for an agent with no work item", async () => {
    state = snapshot({ sessions: [agent('coord', null, {
      name: 'coordinator', flow_agent: 'coordinator', group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume',
    })] });
    render(<Window />);
    await screen.findByRole('list', { name: 'Coordinator' });
    await userEvent.click((await rowMenu('coord')).getByRole('menuitem', { name: 'End agent' }));
    const end = within(await screen.findByRole('dialog', { name: 'End Coordinator?' }));
    expect(end.getByText('Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.')).toBeVisible();
    await userEvent.click(end.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click((await rowMenu('coord')).getByRole('menuitem', { name: 'Delete records…' }));
    const remove = within(await screen.findByRole('dialog', { name: 'Delete Coordinator’s records?' }));
    expect(remove.getByText('This deletes Coordinator’s chat view, its time and cost, and Cowork’s copy of its transcript. '
      + 'Its notes and its project’s work items stay.')).toBeVisible();
    await userEvent.click(remove.getByRole('button', { name: 'Delete records' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deletedRecords).toEqual(['coord']);
  });

  it("deletes a stopped agent's records behind their confirm, and its row then says so without waiting for a frame", async () => {
    await loaded();
    expect(stateWords('s1')).toBe('Done · 1 h');
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete records' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deletedRecords).toEqual(['s1']);
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    /* Its chip and its time stay as they were. */
    expect(lineOf('s1')).toHaveTextContent(/^Records deleted · its findings and PRs stay$/);
    expect(stateWords('s1')).toBe('Done · 1 h');
    expect(row('s1')).not.toHaveTextContent(clock(minutesAgo(60)));
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it("updates the row when a delete answers after its confirm closed, and leaves another agent's confirm open", async () => {
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    await loaded();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const first = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(first).getByRole('button', { name: 'Delete records' }));
    expect(await within(first).findByRole('button', { name: 'Deleting…' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    /* All shows the stopped agent beside the ended one. */
    await userEvent.click(pill(/^All\s*8$/));
    await userEvent.click(within(row('e1')).getByRole('button', { name: 'More for Scope' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    await screen.findByRole('dialog', { name: 'Delete Scope’s records?' });

    await act(async () => { answer(); });
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Delete Scope’s records?' })).toBeVisible();
    expect(deletedRecords).toEqual(['s1']);
    expect(row('e1')).not.toHaveTextContent('Records deleted');
  });

  it('names a delete that fails after its confirm closed above the list, and Try again opens that confirm again', async () => {
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = 'Internal Server Error';
    await loaded();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const first = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(first).getByRole('button', { name: 'Delete records' }));
    expect(await within(first).findByRole('button', { name: 'Deleting…' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => { answer(); });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    expect(row('s1')).not.toHaveTextContent('Records deleted');

    deleteAnswers = null;
    deleteFails = null;
    await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    const again = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    expect(within(again).getByRole('alert')).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await userEvent.click(within(again).getByRole('button', { name: 'Delete records' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(deletedRecords).toEqual(['s1', 's1']);
  });

  /* The sidecar holds no agent it couldn't find, so that agent's confirm
     would offer no delete. */
  it('offers Dismiss, not Try again, for an agent the sidecar couldn’t find once its confirm closed', async () => {
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = 'unknown_agent';
    await loaded();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const first = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(first).getByRole('button', { name: 'Delete records' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => { answer(); });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Cowork couldn’t find PR review.');
    expect(within(alert).queryByRole('button', { name: 'Try again' })).toBeNull();
    await userEvent.click(within(alert).getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(deletedRecords).toEqual(['s1']);
  });

  it('says a cleanup that failed after the commit, once the confirm closed, while the row already reads records deleted', async () => {
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = 'records_delete_cleanup_failed';
    await loaded();
    await openStream();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const first = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(first).getByRole('button', { name: 'Delete records' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    await act(async () => { answer(); });
    expect(await screen.findByRole('alert'))
      .toHaveTextContent('Cowork deleted PR review’s records but couldn’t finish removing their copies. Try again.');
    await frame({ ...state, as_of_seq: state.as_of_seq + 1 });
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('couldn’t finish removing their copies');
  });

  it('shows only the confirm\'s own line when a delete fails while its confirm is open, and Cancel leaves nothing above the list', async () => {
    deleteFails = 'Internal Server Error';
    await loaded();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete records' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the running delete in a confirm opened again for the same agent, sends no second one, and closes when it answers', async () => {
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = 'Internal Server Error';
    await loaded();
    const reopen = async () => {
      await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
      return screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    };
    const first = await reopen();
    await userEvent.click(within(first).getByRole('button', { name: 'Delete records' }));
    expect(await within(first).findByRole('button', { name: 'Deleting…' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    /* The reopened confirm shows the delete that runs, takes no click, and
       shows that delete's failure in place when it answers. */
    const second = await reopen();
    const busy = within(second).getByRole('button', { name: 'Deleting…' });
    expect(busy).toBeDisabled();
    await userEvent.click(busy);
    expect(deletedRecords).toEqual(['s1']);
    await act(async () => { answer(); });
    expect(await within(second).findByRole('alert')).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);

    /* Its own delete then runs until it answers, and the confirm closes on it. */
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = null;
    await userEvent.click(within(second).getByRole('button', { name: 'Delete records' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const third = await reopen();
    expect(within(third).getByRole('button', { name: 'Deleting…' })).toBeDisabled();
    await act(async () => { answer(); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(deletedRecords).toEqual(['s1', 's1']);
  });

  it('keeps Delete records… off on a running row, and Cancel deletes nothing', async () => {
    await loaded();
    await userEvent.click(within(row('i1')).getByRole('button', { name: 'More for Answer' }));
    expect(await screen.findByRole('menuitem', { name: 'Delete records… (once it pauses or stops)' }))
      .toHaveAttribute('aria-disabled', 'true');
    await userEvent.keyboard('{Escape}');

    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deletedRecords).toEqual([]);
    expect(row('s1')).not.toHaveTextContent('Records deleted');
  });

  it('reveals and focuses a deleted agent with its records line, while a failed delete and the stale bar sit above the list', async () => {
    state = { ...state, sessions: state.sessions.map(session => (session.session_id === 'e1'
      ? { ...session, records_deleted: true } : session.session_id === 'i2'
        ? { ...session, group: 'stopped', state: 'failed', line_code: 'failed', records_deleted: true } : session)) };
    let answer!: () => void;
    deleteAnswers = new Promise(done => { answer = done; });
    deleteFails = 'Internal Server Error';
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    await waitFor(() => expect(displayOptions()).not.toHaveAttribute('data-disabled'));
    await openStream();
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete records' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await act(async () => { answer(); });
    const failure = await screen.findByRole('alert');
    await act(async () => { Stream.instances[0].onerror?.(); });
    const stale = await screen.findByText(/^Reconnecting… states as of /);
    expect(failure).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    const alerts = document.querySelector<HTMLElement>('.factory-agents__alerts')!;
    expect(alerts).toContainElement(failure);
    expect(alerts).toContainElement(stale);
    expect(failure.compareDocumentPosition(stale) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stale.compareDocumentPosition(row('coord')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row('s1')).not.toHaveTextContent('Records deleted');
    /* A failed agent reads Stopped with its time, and its records line takes the failure's place. */
    expect(lineOf('i2')).toHaveTextContent(/^Records deleted · its findings and PRs stay$/);
    expect(row('i2')).not.toHaveTextContent('Failed');
    expect(stateWords('i2')).toBe('Stopped · 5 min');

    /* The search visit shows Ended, under the same failure and stale bar. */
    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(pill(/^Ended/)).toHaveAttribute('aria-selected', 'true');
    expect(lineOf('e1')).toHaveTextContent(/^Records deleted · its findings and PRs stay$/);
    expect(stateWords('e1')).toBe('Done · 1 h');
    expect(screen.getByRole('alert')).toBe(failure);
    expect(stale.compareDocumentPosition(row('e1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("names the agent by its kind in End agent's confirm, and by its handle where the design keeps it", async () => {
    runningTurn = true;
    state = snapshot({
      work_items: [workItem(12, { title: 'Document the Library tray' })],
      sessions: [agent('sw', workItemUuid(12), { name: 'start-work-12b', flow_agent: 'start_work' })],
    });
    render(<Window />);
    await screen.findByRole('list', { name: /^Document the Library tray, / });
    expect(row('sw')).toHaveTextContent('Scope');
    expect(row('sw')).not.toHaveTextContent('start-work-12b');
    await userEvent.click(within(row('sw')).getByRole('button', { name: 'More for Scope' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'End Scope?' });
    expect(within(dialog).getByText(/start a new Scope from its page/)).toBeVisible();
    expect(await within(dialog).findByText('start-work-12b is mid-turn.')).toBeVisible();
  });
});

describe("the Agents list's links to an Anton agent's Live Artifacts", () => {
  const card = (n: number, title: string, chat: string): ArtifactViewerArtifact => ({
    id: n.toString(16).padStart(32, '0'), path: `/general/.anton/artifacts/${n}/index.html`, title, type: 'html-app',
    originConversationId: chat,
  });
  const dashboard = card(1, 'Sync dashboard', 'a1');
  const report = card(2, 'Retry report', 'a2');
  /* The user's own artifacts from other chats, one older than provenance, and
     one a Claude Code agent's session names. */
  const others = [card(3, 'Q3 plan', 'chat-from-last-week'), card(4, 'Old notes', ''), card(5, 'Login notes', 'n1')];
  const anton = (sessionId: string, workItem: number, fields: Partial<InboxAgent> = {}) => agent(sessionId, workItemUuid(workItem), {
    name: 'answer-' + sessionId, flow_agent: 'answer', harness: 'anton', pick: { model: 'claude-sonnet-5-5' }, ...fields,
  });
  /* A row's artifacts, on its second line: the note that holds their links. */
  const links = (sessionId: string) => detailOf(sessionId)?.querySelector('.btn-link')?.closest('.factory-agents__note') ?? null;

  it("links only each Anton agent's own artifacts, reads its project's list once, and opens a link in Cowork's Artifacts view", async () => {
    state = board();
    state.sessions.push(anton('a1', 2), anton('a2', 3, { group: 'idle', state: 'idle', line_code: 'idle' }));
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([others[0], dashboard, others[1], report, others[2]]);
    await loaded();
    await waitFor(() => expect(within(row('a1')).getByRole('button', { name: 'Sync dashboard' })).toBeVisible());
    expect(links('a1')).toHaveTextContent(/^Artifacts: Sync dashboard$/);
    expect(links('a2')).toHaveTextContent(/^Artifacts: Retry report$/);
    expect(links('n1')).toBeNull();
    expect(document.querySelector('.factory-agents')).not.toHaveTextContent(/Q3 plan|Old notes|Login notes/);
    expect(fetchArtifactsStrict).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1' });

    await userEvent.click(within(row('a1')).getByRole('button', { name: 'Sync dashboard' }));
    expect(onOpenArtifact).toHaveBeenCalledExactlyOnceWith(dashboard);
  });

  it('reads no list without an Anton agent, and none for an Anton coordinator', async () => {
    state = board();
    state.sessions[0] = { ...state.sessions[0], harness: 'anton' };
    await loaded();
    expect(fetchArtifactsStrict).not.toHaveBeenCalled();
  });

  it("reads the list again when an Anton agent changes state, never on another agent's change, and keeps it when a read fails", async () => {
    state = board();
    state.sessions.push(anton('a1', 2));
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([dashboard]);
    await loaded();
    await openStream();
    await waitFor(() => expect(links('a1')).toHaveTextContent('Artifacts: Sync dashboard'));

    await frame({ ...state, as_of_seq: 41, sessions: state.sessions.map(session => (session.session_id === 'n1'
      ? { ...session, group: 'working', state: 'working', line_code: 'working' } : session)) });
    await waitFor(() => expect(stateWords('n1')).toMatch(/^Working · /));
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1);

    vi.mocked(fetchArtifactsStrict).mockRejectedValueOnce(new Error('offline'));
    await frame({ ...state, as_of_seq: 42, sessions: state.sessions.map(session => (session.session_id === 'a1'
      ? { ...session, group: 'idle', state: 'idle', line_code: 'idle' } : session)) });
    await waitFor(() => expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(stateWords('a1')).toMatch(/^Done · /));
    expect(links('a1')).toHaveTextContent('Artifacts: Sync dashboard');

    vi.mocked(fetchArtifactsStrict).mockResolvedValueOnce([dashboard, report, card(6, 'Retry chart', 'a1')]);
    await frame({ ...state, as_of_seq: 43, sessions: state.sessions.map(session => (session.session_id === 'a1'
      ? { ...session, group: 'working', state: 'working', line_code: 'working' } : session)) });
    await waitFor(() => expect(links('a1')).toHaveTextContent(/^Artifacts: Sync dashboard · Retry chart$/));
  });

  it('reads the list again once the service answers again after a read failed, though no Anton agent changed state', async () => {
    state = board();
    state.sessions.push(anton('a1', 2));
    vi.mocked(fetchArtifactsStrict).mockRejectedValueOnce(new Error('offline')).mockResolvedValue([dashboard]);
    const view = render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    await waitFor(() => expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(links('a1')).toBeNull();

    view.rerender(<Window serverOnline={false} />);
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(1);
    view.rerender(<Window />);
    await waitFor(() => expect(links('a1')).toHaveTextContent(/^Artifacts: Sync dashboard$/));
    expect(fetchArtifactsStrict).toHaveBeenCalledTimes(2);
  });

  it("lists an Anton row's artifact links as one list a screen reader names", async () => {
    state = board();
    state.sessions.push(anton('a1', 2));
    vi.mocked(fetchArtifactsStrict).mockResolvedValue([dashboard, card(6, 'Retry chart', 'a1')]);
    await loaded();
    const list = await waitFor(() => within(row('a1')).getByRole('list', { name: 'Artifacts:' }));
    expect(within(list).getAllByRole('listitem').map(item => within(item).getByRole('button').textContent))
      .toEqual(['Sync dashboard', 'Retry chart']);
    expect(links('a1')).toHaveTextContent(/^Artifacts: Sync dashboard · Retry chart$/);
  });

  it("opens the page an Anton agent wrote from its row's line", async () => {
    state = board();
    state.sessions.push(anton('a1', 2, { latest_page: { page_id: 'page-7', title: 'Retry limits in our other jobs' } }));
    await loaded();
    expect(lineOf('a1')).toHaveTextContent(/^Wrote a page: Retry limits in our other jobs$/);
    expect(detailOf('a1')).toBeNull();
    await userEvent.click(within(row('a1')).getByRole('button', { name: 'Open Retry limits in our other jobs' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'page-7', title: 'Retry limits in our other jobs', projectId: 'p1' });
  });
});

describe('the "+" on a work item\'s bar', () => {
  /* The calls the "+" made, in order: the history reads and the next-agent
     posts, with the agent each post named. */
  let calls: string[];
  /* The work item's history the events route answers with. */
  let events: unknown[];
  /* The next-agent route's answer: its status and body. */
  let next: { status: number; body: unknown };

  beforeEach(() => {
    calls = [];
    events = [];
    next = { status: 201, body: { ask_id: 'start-ask' } };
    launch.endAgent.mockImplementation(async (sessionId) => { calls.push('end ' + sessionId); return { ok: true }; });
    const rest = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      const path = new URL(String(url), 'http://localhost').pathname;
      if (/\/factory\/work-items\/[^/]+\/events$/.test(path)) {
        calls.push('history');
        return json({ items: events, as_of_seq: 40, epoch: 1, more: false });
      }
      if (/\/factory\/work-items\/[^/]+\/next-agent$/.test(path) && init?.method === 'POST') {
        calls.push('post ' + (JSON.parse(String(init.body)) as { flow_agent: string }).flow_agent);
        return json(next.body, next.status);
      }
      return rest(url, init);
    });
  });

  const plus = (title: string) => screen.getByRole('button', { name: `Start an agent on ${title}` });
  async function openMenu(title: string) {
    await userEvent.click(plus(title));
    return within(await screen.findByRole('menu'));
  }
  async function linked() {
    render(<Window linked />);
    await screen.findByRole('list', { name: LOGIN });
    await openStream();
  }
  /* Build's Sign off, as the events route lists it. */
  const signedOff = (sessionId: string) => [
    { seq: 1, kind: 'ask.opened', at: minutesAgo(9), session_id: sessionId, work_item_id: workItemUuid(3), harness: 'claude_code', source: 'window',
      data: { ask_id: 'so-1', kind: 'sign_off' } },
    { seq: 2, kind: 'ask.answered', at: minutesAgo(8), session_id: sessionId, work_item_id: workItemUuid(3), harness: 'claude_code', source: 'window',
      data: { ask_id: 'so-1', decision: 'sign_off' } },
  ];

  it("offers the next step, off until Build's sign-off, and Build again, and starts nothing else", async () => {
    await linked();
    const menu = await openMenu('Fix the flaky login test');
    await waitFor(() => expect(calls).toEqual(['history']));
    const items = menu.getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Start ReviewAfter Build’s sign-off', 'Run Build againReplaces Build’s row']);
    expect(items[0]).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(items[0]);
    expect(calls).toEqual(['history']);
    expect(onOpenWorkItem).not.toHaveBeenCalled();
  });

  it("says the next step waits for Build's hand-off once Build is signed off but still runs", async () => {
    events = signedOff('n1');
    await linked();
    const menu = await openMenu('Fix the flaky login test');
    const start = await menu.findByRole('menuitem', { name: /^Start Review/ });
    await waitFor(() => expect(start).toHaveTextContent('Start ReviewAfter Build’s hand-off'));
    expect(start).toHaveAttribute('aria-disabled', 'true');
  });

  it("says the next step waits for the Linear ticket while Scope's Sign off left it due", async () => {
    state.work_items[0] = { ...state.work_items[0], flow_step: 'start_work', takes_linear_ticket: true,
      start_sign_off: { session_id: 'n1', linear_ticket_due: true } };
    state.sessions = state.sessions.map(session => (session.session_id === 'n1'
      ? { ...session, name: 'start-work-1', flow_agent: 'start_work' } : session));
    const [opened, answered] = signedOff('n1');
    events = [opened, { ...answered, data: { ...answered.data, continue_line: true, linear_ticket_due: true } }];
    await linked();
    const menu = await openMenu('Fix the flaky login test');
    const start = await menu.findByRole('menuitem', { name: /^Start Build/ });
    await waitFor(() => expect(start).toHaveTextContent('Start BuildAfter the Linear ticket'));
    expect(start).toHaveAttribute('aria-disabled', 'true');
  });

  it("posts the next step once Build is signed off and opens the work item's page at its Start ask, ending nothing", async () => {
    events = signedOff('i2');
    await linked();
    const menu = await openMenu('Ship the release notes');
    const start = await menu.findByRole('menuitem', { name: 'Start Review' });
    await waitFor(() => expect(start).not.toHaveAttribute('aria-disabled'));
    await userEvent.click(start);
    await waitFor(() => expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(3), 'start-ask'));
    expect(calls).toEqual(['history', 'post review']);
    expect(launch.endAgent).not.toHaveBeenCalled();
  });

  it('runs one call at a time: every "+" turns off until the route answers', async () => {
    events = signedOff('i2');
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    const rest = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/next-agent')) await answered;
      return rest(url, init);
    });
    await linked();
    const menu = await openMenu('Ship the release notes');
    const start = await menu.findByRole('menuitem', { name: 'Start Review' });
    await waitFor(() => expect(start).not.toHaveAttribute('aria-disabled'));
    await userEvent.click(start);
    await waitFor(() => expect(plus('Ship the release notes')).toHaveAttribute('aria-disabled', 'true'));
    expect(plus('Fix the flaky login test')).toHaveAttribute('aria-disabled', 'true');
    await act(async () => { answer(); });
    await waitFor(() => expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(3), 'start-ask'));
    await waitFor(() => expect(plus('Ship the release notes')).not.toHaveAttribute('aria-disabled', 'true'));
    expect(calls).toEqual(['history', 'post review']);
  });

  it('opens the Start ask already open for that agent', async () => {
    events = signedOff('i2');
    next = { status: 409, body: { error: 'ask_open', ask_id: 'open-ask' } };
    await linked();
    const menu = await openMenu('Ship the release notes');
    const start = await menu.findByRole('menuitem', { name: 'Start Review' });
    await waitFor(() => expect(start).not.toHaveAttribute('aria-disabled'));
    await userEvent.click(start);
    await waitFor(() => expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(3), 'open-ask'));
  });

  it("runs Build again behind End agent's confirm: Cancel ends and posts nothing, and the confirm ends Build and then posts", async () => {
    await linked();
    let menu = await openMenu('Fix the flaky login test');
    await userEvent.click(menu.getByRole('menuitem', { name: /^Run Build again/ }));
    let dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls).toEqual(['history']);

    menu = await openMenu('Fix the flaky login test');
    await userEvent.click(menu.getByRole('menuitem', { name: /^Run Build again/ }));
    dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    /* The body says what comes after the end, not End agent's "start a new
       Build from its page". */
    expect(dialog.getByText(/the work item's page opens at the new Build's Start.* To pause it and resume it later, use Pause instead\.$/)).toBeInTheDocument();
    expect(dialog.queryByText(/You can start a new Build from its page/)).toBeNull();
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End and run again' })).toBeEnabled());
    await userEvent.click(dialog.getByRole('button', { name: 'End and run again' }));
    await waitFor(() => expect(onOpenWorkItem).toHaveBeenCalledExactlyOnceWith(workItemUuid(1), 'start-ask'));
    expect(calls).toEqual(['history', 'history', 'end n1', 'post build']);
  });

  it('posts nothing when the end fails', async () => {
    launch.endAgent.mockImplementation(async (sessionId) => { calls.push('end ' + sessionId); return { ok: false, reason: 'failed' }; });
    await linked();
    const menu = await openMenu('Fix the flaky login test');
    await userEvent.click(menu.getByRole('menuitem', { name: /^Run Build again/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Build?' }));
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End and run again' })).toBeEnabled());
    await userEvent.click(dialog.getByRole('button', { name: 'End and run again' }));
    await waitFor(() => expect(calls).toEqual(['history', 'end n1']));
    expect(onOpenWorkItem).not.toHaveBeenCalled();
  });

  it("runs an ended Build again with no confirm, and says why when the route refuses, in the work item page's words", async () => {
    state = { ...state, sessions: state.sessions.map(row => (row.session_id === 'i2' ? { ...row, group: 'ended', state: 'done' } : row)) };
    next = { status: 409, body: { error: 'redo_session_unavailable' } };
    await linked();
    const menu = await openMenu('Ship the release notes');
    await userEvent.click(menu.getByRole('menuitem', { name: /^Run Build again/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Build can’t run again: its last session’s records were deleted.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls).toEqual(['history', 'post build']);
    expect(launch.endAgent).not.toHaveBeenCalled();
    expect(onOpenWorkItem).not.toHaveBeenCalled();
  });

  it('offers no "+" on a finished work item, nor where the host shows no work item page', async () => {
    state = { ...state, work_items: state.work_items.map(item => (item.id === workItemUuid(3) ? { ...item, state: 'done' as const } : item)) };
    await linked();
    expect(screen.queryByRole('button', { name: 'Start an agent on Ship the release notes' })).toBeNull();
    expect(plus('Fix the flaky login test')).toBeVisible();
    cleanup();
    render(<Window />);
    await screen.findByRole('list', { name: LOGIN });
    expect(screen.queryByRole('button', { name: /^Start an agent on / })).toBeNull();
  });
});

describe("All's ended rows", () => {
  it('shows an ended agent in All with no harness label, no button and no Open Terminal, its chip and name as any row, and in full on Ended', async () => {
    /* Its Terminal still opens, and it can come back, which its Ended row offers. */
    state = { ...state, sessions: state.sessions.map(row => (row.session_id === 'e1'
      ? { ...row, watch_action_code: 'open_terminal' as const, action_code: 'resume' as const } : row)) };
    await loaded();
    expect(row('e1')).toBeNull();
    await userEvent.click(pill(/^All\s*8$/));
    const name = () => within(row('e1')).getByRole('button', { name: /^Scope · Done · 1 h/ });
    const looks = () => [stateOf('e1').outerHTML, name().className, row('e1').className];
    const inAll = looks();
    expect(row('e1').querySelector('.factory-row__chips')).toBeNull();
    expect(name()).not.toHaveAccessibleName(/Claude/);
    expect(buttonOf('e1')).toBeNull();
    expect(await menuWords('e1')).toEqual(['Open', 'Delete records…']);
    expect(row('i2').querySelector('.factory-row__chips')).not.toBeNull();

    await userEvent.click(pill(/^Ended\s*1$/));
    expect(looks()).toEqual(inAll);
    expect(row('e1').querySelector('.factory-row__chips')).toHaveTextContent(/^Claude · your sign-in · Opus 5\.5$/);
    expect(buttonOf('e1')).toBe('Resume');
    expect(await menuWords('e1')).toEqual(['Open', 'Open Terminal', 'Delete records…']);
  });
});

/* A lean read leaves a dropped work item out, so the list asks for the
   dropped items while one of its agents names a work item the state lacks,
   and asks for nothing while none does. */
it('asks the state for the dropped items only while an agent names a work item the lean read left out', async () => {
  serveLeanState();
  const view = render(<Window />);
  await screen.findByRole('list', { name: 'Coordinator' });
  expect(askedDropped()).toBe(false);
  view.unmount();
  Stream.instances = [];
  const named = board().sessions.find(agent => agent.work_item_id !== null)!;
  state = { ...board(), work_items: board().work_items.map(item => (item.id === named.work_item_id
    ? { ...item, state: 'dropped' as const, closed_reason: 'dropped' as const } : item)) };
  render(<Window />);
  await waitFor(() => expect(askedDropped()).toBe(true));
});
