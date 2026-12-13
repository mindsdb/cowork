import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndAgentResult, FactoryMemoryReading } from '../../../../shared/factory-launch';
import { authFetch } from '../../api';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { onOpenFactoryAgentPage } from '../agent/agentPage';
import { agent, minutesAgo, NOW, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot, SessionCost } from '../inbox/inboxModel';
import { INBOX_FRAME_READ_MS } from '../asks/useFactoryAsks';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import type { AgentsPreferences } from './agentsModel';
import { FactoryAgentsView, todayTotal } from './FactoryAgentsView';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));
const launch = vi.hoisted(() => {
  const host = {
    /* What desktop main's memory reading answers. */
    memory: null as FactoryMemoryReading | null,
    endAgent: vi.fn<(sessionId: string, askIds: readonly string[] | null) => Promise<EndAgentResult>>(
      async () => ({ ok: true })),
    readMemory: vi.fn(async (): Promise<FactoryMemoryReading | null> => host.memory),
    stopAll: vi.fn(async () => true),
    stopAllNow: vi.fn(async () => true),
  };
  return host;
});
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { endAgent: launch.endAgent, readMemory: launch.readMemory, stopAll: launch.stopAll, stopAllNow: launch.stopAllNow },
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
        line_code: 'needs_you', pick: { model: 'claude-opus-5-5' }, launched_at: minutesAgo(160) }),
      agent('n1', workItemUuid(1), { name: 'build-1', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: minutesAgo(17), pick: { model: 'claude-opus-5-5', effort: 'high' } }),
      agent('n2', workItemUuid(2), { name: 'build-2', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
        state_since: minutesAgo(2), pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true }, conversation_count: 2 }),
      agent('w1', workItemUuid(3), { name: 'review-3', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
        state_since: minutesAgo(49), pick: { model: 'gpt-6.1-sol', effort: 'high' } }),
      agent('w2', workItemUuid(1), { name: 'debug-1', flow_agent: 'debug', state_since: minutesAgo(3), watch_level: 'agent_list',
        watch_cause: 'all_hooks_off', watch_codes: ['asks_in_terminal', 'chat_unavailable'],
        watch_action_code: 'open_terminal' }),
      agent('i1', workItemUuid(2), { name: 'answer-2', flow_agent: 'answer', group: 'idle', state: 'waiting_outside',
        state_since: minutesAgo(180), line_code: 'waiting_outside',
        line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI on PR #815', until: minutesAgo(-10), cause: null } }),
      agent('i2', workItemUuid(3), { name: 'build-3', group: 'idle', state: 'idle', state_since: minutesAgo(5), line_code: 'wait_ended',
        line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI on PR #809', until: null, cause: null } }),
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
    today: { since: minutesAgo(720), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500 },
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
  launch.memory = { level: 'normal', swap: '0.00M' };
  launch.endAgent.mockClear().mockImplementation(async () => ({ ok: true }));
  launch.readMemory.mockClear().mockImplementation(async () => launch.memory);
  launch.stopAll.mockClear().mockImplementation(async () => true);
  launch.stopAllNow.mockClear().mockImplementation(async () => true);
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL, init?: RequestInit) => {
    const path = String(url);
    if (path.endsWith('/factory/state')) return json(state, stateStatus);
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

function Window({ storeKey = 'account-1', canOpenCoordinator, revealAgent, models, serverOnline = true }: {
  storeKey?: string; canOpenCoordinator?: (projectId: string) => boolean; revealAgent?: { id: string };
  models?: ModelPickerSource[]; serverOnline?: boolean;
}) {
  const { load } = useFactoryInbox({ enabled: true, storeKey, onOpen: () => {} });
  return <FactoryAgentsView load={load} storeKey={storeKey} serverOnline={serverOnline} onOpenCoordinator={onOpenCoordinator}
    canOpenCoordinator={canOpenCoordinator} revealAgent={revealAgent} projectName={id => (id === 'p1' ? 'general' : undefined)}
    models={models} />;
}

const group = (name: string) => screen.getByRole('region', { name });
const names = (name: string) => [...group(name).querySelectorAll('[data-session-id]')]
  .map(item => item.getAttribute('data-session-id'));
const row = (sessionId: string) => document.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`)!;
const clock = (at: string) => new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(Date.parse(at));

async function loaded() {
  render(<Window />);
  await screen.findByRole('region', { name: 'Needs you' });
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Harness' })).not.toHaveAttribute('data-disabled'));
}

async function openStream(index = 0) {
  await waitFor(() => expect(Stream.instances[index]).toBeDefined());
  await act(async () => { Stream.instances[index].onopen?.(); });
}

async function frame(next: InboxSnapshot) {
  state = next;
  await act(async () => { Stream.instances[0].frame('session.state_changed', next.as_of_seq); });
}

describe('the Agents list', () => {
  it('shows the skeleton on the first load, then the header line, the pinned coordinator and the groups with counts', async () => {
    let answer!: () => void;
    const held = new Promise<void>(done => { answer = done; });
    const answerState = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/factory/state')) await held;
      return answerState(url, init);
    });
    render(<Window />);
    expect(await screen.findByRole('region', { name: 'Loading' })).toHaveAttribute('aria-busy', 'true');
    answer();

    await screen.findByRole('region', { name: 'Needs you' });
    expect(screen.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible();
    expect(await screen.findByText('4 working or waiting on this Mac · memory pressure normal')).toBeVisible();
    const coordinator = within(screen.getByRole('region', { name: 'The coordinator' }));
    expect(coordinator.getByText('The general project · Claude Code · Opus 5.5 · open 2 h 40 min')).toBeVisible();
    expect(coordinator.getByText('Needs you')).toBeVisible();
    await userEvent.click(coordinator.getByRole('button', { name: /^Open the coordinator/ }));
    expect(onOpenCoordinator).toHaveBeenCalledExactlyOnceWith('coord');

    expect(screen.getByRole('button', { name: /^Ended\s*1$/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Ended' })).toBeNull();
    for (const [name, count] of [['Needs you', 2], ['Working', 2], ['Idle', 2], ['Stopped', 1]] as const) {
      expect(screen.getByRole('heading', { level: 2, name: new RegExp(`^${name}\\s*${count}$`) })).toBeVisible();
    }
    expect(within(group('Needs you')).queryByText('Coordinator')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Ended\s*1$/ }));
    expect(within(group('Ended')).getByText('Start work')).toBeVisible();
    /* An ended agent asks nothing: its row says only what Cowork can't see. */
    expect(row('e1')).toHaveTextContent('chat view unavailable');
    expect(row('e1')).not.toHaveTextContent('Asks show in its terminal');
  });

  it('keeps the last state and drops live Codex watch while the sidecar is disconnected', async () => {
    state.sessions = [
      agent('codex', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab' }),
      agent('stopped', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab', state: 'stopped', line_code: 'stopped', group: 'stopped' }),
      agent('ended', '00000001-0000-4000-8000-000000000001', { harness: 'codex_tab', state: 'done', line_code: 'done', group: 'ended' }),
      agent('claude', '00000001-0000-4000-8000-000000000001'),
    ];
    const view = render(<Window />);
    await screen.findByRole('region', { name: 'Working' });
    await openStream();
    await userEvent.click(screen.getByRole('button', { name: /^Ended\s*1$/ }));
    const unavailable = 'Asks show in its terminal · chat view and cost unavailable';
    expect(row('codex')).not.toHaveTextContent(unavailable);
    stateStatus = 503;
    await act(async () => { Stream.instances[0].onerror?.(); });
    view.rerender(<Window serverOnline={false} />);
    expect(row('codex')).toHaveTextContent(unavailable);
    expect(within(row('codex')).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    expect(group('Working')).toContainElement(row('codex'));
    for (const id of ['claude', 'stopped', 'ended']) expect(row(id)).not.toHaveTextContent('cost unavailable');

    stateStatus = 200;
    view.rerender(<Window />);
    expect(row('codex')).toHaveTextContent(unavailable);
    state = { ...state, as_of_seq: state.as_of_seq + 1, sessions: state.sessions.map((agent): InboxAgent => agent.session_id === 'codex'
      ? { ...agent, state: 'idle', group: 'idle', line_code: 'idle' } : agent) };
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    await openStream(1);
    expect(group('Idle')).toContainElement(row('codex'));
    expect(row('codex')).not.toHaveTextContent(unavailable);
  });

  it("shows a Codex tab's trust prompt, its telemetry-only coverage and its failed exit, each with Open Terminal", async () => {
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
        line_args: { exit_code: 1, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null },
      }),
    ];
    render(<Window />);
    await screen.findByRole('region', { name: 'Needs you' });

    expect(group('Needs you')).toContainElement(row('trust'));
    expect(within(row('trust')).getByText('Answer the trust prompt in its terminal')).toBeVisible();
    expect(row('trust')).not.toHaveTextContent('Asks show in its terminal');
    expect(group('Working')).toContainElement(row('telemetry'));
    expect(within(row('telemetry')).getByText('Asks show in its terminal: Codex doesn’t trust Cowork’s hooks yet; '
      + 'trust them in /hooks · chat view and cost unavailable')).toBeVisible();
    expect(group('Stopped')).toContainElement(row('exited'));
    expect(within(row('exited')).getByText('Failed: it exited with code 1')).toBeVisible();
    expect(row('exited')).not.toHaveTextContent('/hooks');
    for (const id of ['trust', 'telemetry', 'exited']) {
      expect(within(row(id)).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
    }
  });

  it("names this Mac's memory pressure from desktop main's reading", async () => {
    launch.memory = { level: 'warning', swap: '512.00M' };
    await loaded();
    expect(await screen.findByText('4 working or waiting on this Mac · memory pressure warning')).toBeVisible();
    expect(launch.readMemory).toHaveBeenCalled();
  });

  it('names no memory pressure while there is no reading', async () => {
    launch.memory = null;
    await loaded();
    await waitFor(() => expect(launch.readMemory).toHaveBeenCalled());
    expect(screen.getByText('4 working or waiting on this Mac')).toBeVisible();
    expect(screen.queryByText(/memory pressure/)).toBeNull();
  });

  it("shows each row's kind over its work item, its picks, its state line and its time", async () => {
    await loaded();
    expect(row('n1')).toHaveTextContent('Build');
    expect(row('n1')).not.toHaveTextContent('build-1');
    expect(row('n1')).toHaveTextContent('Fix the flaky login test');
    expect(row('n1')).toHaveTextContent('Claude Code · Opus 5.5 · High');
    expect(row('n1')).toHaveTextContent('waiting 17 min');
    expect(row('n2')).toHaveTextContent('Ultracode');
    expect(row('n2')).toHaveTextContent('waiting 2 min');
    expect(row('w1')).toHaveTextContent('Review');
    expect(row('w1')).toHaveTextContent('Codex · GPT-6.1 Sol · High · Full access');
    expect(row('w1')).toHaveTextContent('running 49 min');
    expect(row('i1')).toHaveTextContent('Waits for CI on PR #815 · up to 10 min');
    expect(row('i1')).toHaveTextContent('waiting 3 h');
    expect(row('s1')).toHaveTextContent(`stopped ${clock(minutesAgo(60))}`);
    expect(row('w2')).toHaveTextContent(
      'Asks show in its terminal: managed settings block Cowork’s hooks · chat view unavailable');
    expect(row('n1')).not.toHaveTextContent('managed settings');
    expect(within(row('n1')).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    expect(row('s1')).toHaveTextContent('Asks show in its terminal: Cowork restarted while it ran · chat view unavailable');
    /* A wait that ended shows the clock time it ended. */
    expect(row('i2')).toHaveTextContent('Its wait ended: CI on PR #809');
    expect(row('i2')).toHaveTextContent(clock(minutesAgo(5)));
    expect(row('i2')).not.toHaveTextContent('idle');
    expect(row('n1')).not.toHaveTextContent('Full access');

    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    await userEvent.click(within(row('w2')).getByRole('button', { name: 'Open Terminal' }));
    await userEvent.click(within(row('n1')).getByRole('button', { name: 'Build · Fix the flaky login test' }));
    stop();
    expect(opened.mock.calls).toEqual([['w2'], ['n1']]);
  });

  it('shows the day a wait ended when it ended before today', async () => {
    const ended = minutesAgo(3 * 24 * 60);
    state = snapshot({ sessions: [agent('i2', null, { name: 'build-3', group: 'idle', state: 'idle', state_since: ended,
      line_code: 'wait_ended', line_args: { exit_code: null, background_tasks: 0, recurring_crons: 0, reason: 'CI', until: null, cause: null } })] });
    render(<Window />);
    await screen.findByRole('region', { name: 'Idle' });
    expect(row('i2')).toHaveTextContent(new Date(ended).toLocaleDateString('en', { weekday: 'short' }));
    expect(row('i2')).not.toHaveTextContent(clock(ended));
  });

  it("leaves out the coordinator's open time when it never launched or has ended", async () => {
    const coordinator = (fields: Partial<InboxAgent>) => agent('coord', null, {
      name: 'coordinator', flow_agent: 'coordinator', pick: { model: 'claude-opus-5-5' }, ...fields,
    });
    state = snapshot({ sessions: [coordinator({ launched_at: null })] });
    const view = render(<Window />);
    const pinned = within(await screen.findByRole('region', { name: 'The coordinator' }));
    expect(pinned.getByText('The general project · Claude Code · Opus 5.5')).toBeVisible();
    view.unmount();

    state = snapshot({ sessions: [coordinator({ launched_at: minutesAgo(160), group: 'ended', state: 'done', line_code: 'done' })] });
    render(<Window />);
    const ended = within(await screen.findByRole('region', { name: 'The coordinator' }));
    expect(ended.getByText('The general project · Claude Code · Opus 5.5')).toBeVisible();
    expect(ended.getByText('Ended')).toBeVisible();
  });

  it("offers no Open on a coordinator whose project can't open its panel", async () => {
    const coordinator = (sessionId: string, projectId: string) => agent(sessionId, null, {
      name: sessionId, flow_agent: 'coordinator', project_id: projectId, pick: { model: 'claude-opus-5-5' },
    });
    state = snapshot({ sessions: [coordinator('coord', 'p1'), coordinator('coord-gone', 'p-gone')] });
    render(<Window canOpenCoordinator={projectId => projectId === 'p1'} />);
    await screen.findByRole('region', { name: 'The coordinator' });
    await waitFor(() => expect(row('coord-gone')).toBeTruthy());
    expect(within(row('coord-gone')).queryByRole('button', { name: /^Open the coordinator/ })).toBeNull();
    await userEvent.click(within(row('coord')).getByRole('button', { name: /^Open the coordinator/ }));
    expect(onOpenCoordinator).toHaveBeenCalledExactlyOnceWith('coord');
  });

  it('says so when there are no agents yet', async () => {
    state = snapshot();
    render(<Window />);
    expect(await screen.findByText('No agents yet.')).toBeVisible();
    expect(screen.getByText('An agent shows here when a work item starts one.')).toBeVisible();
  });

  it('says no agents match the saved filters, and Clear filters saves both filters as All', async () => {
    saved = { work_item_id: workItemUuid(1), harness: 'codex_engine', show_cost: false };
    render(<Window />);
    const clear = await screen.findByRole('button', { name: 'Clear filters' });
    expect(screen.getByText('No agents match these filters.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'The coordinator' })).toBeVisible();
    await userEvent.click(clear);
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeVisible();
    expect(patches).toEqual([{ work_item_id: null, harness: null }]);
  });

  it("names a saved work item as saved until the snapshot loads, then as another account's if the snapshot doesn't list it, each with its short ID", async () => {
    saved = { work_item_id: workItemUuid(6), harness: null, show_cost: false };
    let answer!: () => void;
    const held = new Promise<void>(done => { answer = done; });
    const answerState = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/factory/state')) await held;
      return answerState(url, init);
    });
    render(<Window />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^Saved work item · 00000006$/));
    answer();
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^Another account’s work item · 00000006$/);
  });

  it('adds the short ID to each work item whose title another shares, and keeps a title no other has alone', async () => {
    state = snapshot({
      work_items: [workItem(1, { title: 'Fix login' }), workItem(2, { title: 'Fix login' }), workItem(3, { title: 'Other' })],
      sessions: [agent('b1', workItemUuid(1), { name: 'build-00000001' }), agent('b2', workItemUuid(2), { name: 'build-00000002' }),
        agent('b3', workItemUuid(3), { name: 'build-00000003' })],
    });
    render(<Window />);
    await userEvent.click(await screen.findByRole('combobox', { name: 'Work item' }));
    expect(screen.getAllByRole('option').map(option => option.textContent))
      .toEqual(['All work items', 'Fix login · 00000001', 'Fix login · 00000002', 'Other']);
    await userEvent.click(screen.getByRole('option', { name: 'Fix login · 00000002' }));
    await waitFor(() => expect(row('b1')).toBeNull());
    expect(row('b2')).not.toBeNull();
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent(/^Fix login · 00000002$/);
  });

  it('shows the load error with Retry, and Retry loads the list', async () => {
    stateStatus = 500;
    render(<Window />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByText('Couldn’t load your agents.')).toBeVisible();
    stateStatus = 200;
    await userEvent.click(retry);
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeVisible();
    expect(screen.queryByText('Couldn’t load your agents.')).toBeNull();
  });

  it('keeps every row while the stream reconnects, and says what time the states are from', async () => {
    await loaded();
    await openStream();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await screen.findByText(/^Reconnecting… states as of /)).toBeVisible();
    expect(screen.getByText('Each row keeps its last state.')).toBeVisible();
    /* ST-Lists: the first line sits in a filled bar behind a gray dot, and
       the rows line sits under the bar as plain text. */
    const bar = screen.getByRole('status');
    expect(bar).toHaveTextContent(/^Reconnecting… states as of /);
    expect(bar).toHaveClass('rounded-[7px]', 'px-2', 'py-[5px]', 'text-[11.5px]', 'text-ink-3');
    expect(bar.querySelector('span[aria-hidden="true"]')).toHaveClass('h-[7px]', 'w-[7px]', 'rounded-full', 'bg-ink-4');
    expect(bar).not.toHaveTextContent('Each row keeps its last state.');
    expect(screen.getByText('Each row keeps its last state.')).toHaveClass('text-[12px]', 'text-ink-3');
    expect(row('n1')).toBeVisible();
    expect(row('coord')).toBeVisible();
  });

  it('replaces the rows on a reload: no duplicates, a removed row goes, and a new state moves its row', async () => {
    await loaded();
    await openStream();
    const next = board();
    next.as_of_seq = 41;
    next.sessions = next.sessions.filter(session => session.session_id !== 'w1');
    next.sessions[1] = { ...next.sessions[1], group: 'working', state: 'working', line_code: 'working', state_since: minutesAgo(0) };
    await frame(next);
    await waitFor(() => expect(row('w1')).toBeNull());
    expect(names('Needs you')).toEqual(['n2']);
    expect(names('Working')).toEqual(['w2', 'n1']);
    expect(document.querySelectorAll('[data-session-id="n1"]')).toHaveLength(1);
    expect(screen.getByText('3 working or waiting on this Mac · memory pressure normal')).toBeVisible();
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
    expect(names('Needs you')).toEqual(['n2']);
    expect(names('Working')).toEqual(['w2', 'n1']);
    expect(screen.getByRole('button', { name: /^Ended\s*2$/ })).toBeVisible();
    expect(row('w1')).toBeNull();
    for (const id of ['coord', 'n1', 'n2', 'w2', 'i1', 'i2', 's1']) {
      expect(document.querySelectorAll(`[data-session-id="${id}"]`)).toHaveLength(1);
    }
    expect(row('n1')).toHaveTextContent('running 1 min');
    expect(screen.getByText('3 working or waiting on this Mac · memory pressure normal')).toBeVisible();
  });
});

/* The line under the title, read whole: the day's cost is its own element. */
function findHeader(text: string) {
  return screen.findByText((_, element) => element?.tagName === 'P' && element.textContent === text);
}

describe("today's total", () => {
  it('keeps a locale that puts the cost last in its own word order', () => {
    const t = (_key: string, vars?: Record<string, unknown>) => `${String(vars?.time)} heute, ${String(vars?.cost)}`;
    render(<p data-testid="line">{todayTotal(t, '$4.21', '2 h 5 min')}</p>);
    expect(screen.getByTestId('line')).toHaveTextContent('2 h 5 min heute, $4.21');
    expect(screen.getByText('$4.21')).toHaveClass('font-medium', 'text-ink');
  });

  it('shows the plain line when a translation leaves the cost out', () => {
    const t = (_key: string, vars?: Record<string, unknown>) => `heute ${String(vars?.time)}`;
    render(<p data-testid="line">{todayTotal(t, '$4.21', '2 h 5 min')}</p>);
    expect(screen.getByTestId('line')).toHaveTextContent('heute 2 h 5 min');
    expect(screen.getByTestId('line').querySelector('span')).toBeNull();
  });
});

describe("the Agents list's cost", () => {
  it('shows no cost anywhere with Show cost off', async () => {
    await loaded();
    expect(screen.getByRole('switch', { name: 'Show cost' })).not.toBeChecked();
    expect(document.body.textContent).not.toContain('$');
    /* The watch line still says what Cowork can't see; only the cost cell goes. */
    expect(screen.queryByText('cost unavailable')).toBeNull();
  });

  it("puts each row's cost beside its time in state, with its notes under its lines, and today's total", async () => {
    saved = { ...saved, show_cost: true };
    await loaded();
    const header = await findHeader('4 working or waiting on this Mac · memory pressure normal · today $4.21 and 2 h 5 min');
    expect(header).toBeVisible();
    /* D-Cost: the day's cost alone is white at weight 500; the line stays gray. */
    expect(header).toHaveClass('text-ink-3');
    expect(within(header).getByText('$4.21')).toHaveClass('font-medium', 'text-ink');
    expect(header.querySelectorAll('span')).toHaveLength(1);
    /* Each row keeps the time in state it shows with Show cost off, and its
       cost names the time the agent worked for it. */
    expect(within(row('n1')).getByText('waiting 17 min')).toBeVisible();
    expect(within(row('n1')).getByText('$3.10 · 42 min')).toBeVisible();
    expect(row('n1')).not.toHaveTextContent(/conversations|served by|no price/);
    expect(within(row('n2')).getByText('waiting 2 min')).toBeVisible();
    expect(within(row('n2')).getByText('$0.84 · 49 min')).toBeVisible();
    expect(within(row('n2')).getByText('2 conversations')).toBeVisible();
    expect(within(row('n2')).getByText('served by Sonnet 5.5')).toBeVisible();
    expect(within(row('w1')).getByText('running 49 min')).toBeVisible();
    expect(within(row('w1')).getByText('$0.06 · 3 min')).toBeVisible();
    expect(within(row('w1')).getByText('2 requests have no price')).toBeVisible();
    /* No cost entry, or a cost Cowork can't count, keeps the time in state. */
    expect(row('i1')).toHaveTextContent('waiting 3 h');
    expect(row('i1')).not.toHaveTextContent('$');
    expect(within(row('s1')).getByText('cost unavailable')).toBeVisible();
    expect(row('s1')).toHaveTextContent(`stopped ${clock(minutesAgo(60))}`);
    expect(row('w2')).not.toHaveTextContent('cost unavailable');
    expect(within(row('w2')).getByText('$0.21 · 3 min')).toBeVisible();
    expect(row('w2')).toHaveTextContent('running 3 min');
  });

  it("names today's unpriced requests beside today's total", async () => {
    saved = { ...saved, show_cost: true };
    state.today = { since: minutesAgo(720), usd_priced: 4_210_000, unpriced_requests: 2, working_seconds: 7500 };
    await loaded();
    const header = await findHeader(
      '4 working or waiting on this Mac · memory pressure normal · today $4.21 and 2 h 5 min · 2 requests have no price');
    expect(header).toBeVisible();
    /* Only the cost is white: the unpriced count keeps the line's gray. */
    expect(header.querySelectorAll('span')).toHaveLength(1);
    expect(within(header).getByText('$4.21')).toHaveClass('font-medium', 'text-ink');
  });

  it("leaves out totals that count from an earlier midnight, since they aren't today's", async () => {
    saved = { ...saved, show_cost: true };
    state.today = { since: minutesAgo(720 + 24 * 60), usd_priced: 4_210_000, unpriced_requests: 0, working_seconds: 7500 };
    await loaded();
    expect(await screen.findByText('4 working or waiting on this Mac · memory pressure normal')).toBeVisible();
    expect(screen.queryByText(/today/)).toBeNull();
  });

  it('with Show cost on, reads the costs again when a request settles', async () => {
    saved = { ...saved, show_cost: true };
    await loaded();
    await openStream();
    /* Let the read that turning Show cost on makes finish first, so only the
       frame below can read the new cost. */
    await act(async () => { await new Promise(resolve => setTimeout(resolve, INBOX_FRAME_READ_MS * 2)); });
    expect(within(row('n1')).getByText('$3.10 · 42 min')).toBeVisible();
    const next = board();
    next.as_of_seq = 41;
    next.session_costs = next.session_costs.map(entry => (entry.session_id === 'n1'
      ? { ...entry, usd_priced: 4_000_000, working_seconds: 2700 } : entry));
    state = next;
    await act(async () => { Stream.instances[0].frame('usage.request', 41); });
    await waitFor(() => expect(within(row('n1')).getByText('$4.00 · 45 min')).toBeVisible(), { timeout: 2_000 });
    expect(within(row('n1')).getByText('waiting 17 min')).toBeVisible();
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
    expect(within(group('Ended')).getByText('Start work')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('Fix the flaky login test');
    expect(screen.getByRole('combobox', { name: 'Harness' })).toHaveTextContent('Codex');
    expect(row('w1')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /^Ended/ }));
    expect(row('e1')).toBeNull();
    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    view.rerender(<Window />);
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    expect(row('e1')).toBeNull();
    expect(patches).toEqual([]);
  });

  it('loads the saved filters and Show cost, saves only the field that changed, and reads them back on a remount', async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: true };
    const view = render(<Window />);
    await screen.findByRole('region', { name: 'Needs you' });
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('Fix the flaky login test');
    expect(screen.getByRole('switch', { name: 'Show cost' })).toBeChecked();
    expect(row('n2')).toBeNull();
    expect(row('n1')).toHaveTextContent('$3.10 · 42 min');

    await userEvent.click(screen.getByRole('combobox', { name: 'Harness' }));
    /* The engine and the user's own Codex each have their own name, and Anton has its own. */
    expect(screen.getAllByRole('option').map(option => option.textContent))
      .toEqual(['All harnesses', 'Claude Code', 'Codex', 'Codex · your sign-in', 'Anton']);
    await userEvent.click(screen.getByRole('option', { name: 'Codex' }));
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }]));
    expect(await screen.findByText('No agents match these filters.')).toBeVisible();
    await userEvent.click(screen.getByRole('switch', { name: 'Show cost' }));
    await waitFor(() => expect(patches).toEqual([{ harness: 'codex_engine' }, { show_cost: false }]));

    view.unmount();
    render(<Window />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Harness' })).toHaveTextContent('Codex'));
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('Fix the flaky login test');
    expect(screen.getByRole('switch', { name: 'Show cost' })).not.toBeChecked();
  });

  it('lists an Anton agent as Anton and its model, offers Anton in the harness filter, and saves that filter', async () => {
    state = board();
    state.sessions.push(agent('a1', workItemUuid(2), { name: 'answer-2b', flow_agent: 'answer', harness: 'anton', group: 'idle',
      state: 'idle', line_code: 'idle', state_since: minutesAgo(180), pick: { model: 'claude-sonnet-5-5', effort: null } }));
    await loaded();
    /* The Anton agent has idled as long as answer-2, so the two keep their ids' order. */
    expect(names('Idle')).toEqual(['a1', 'i1', 'i2']);
    expect(row('a1')).toHaveTextContent('Answer');
    expect(row('a1')).toHaveTextContent('Add retry to the uploader');
    expect(row('a1')).toHaveTextContent('Anton · Sonnet 5.5');
    expect(row('a1')).toHaveTextContent('idle 3 h');

    await userEvent.click(screen.getByRole('combobox', { name: 'Harness' }));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(expect.arrayContaining(['All harnesses', 'Claude Code', 'Codex', 'Anton']));
    await userEvent.click(screen.getByRole('option', { name: 'Anton' }));
    await waitFor(() => expect(patches).toEqual([{ harness: 'anton' }]));
    await waitFor(() => expect(row('n1')).toBeNull());
    expect(names('Idle')).toEqual(['a1']);
    expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Harness' })).toHaveTextContent('Anton');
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

  it("names an Anton coordinator's MindsHub model in the pinned coordinator as the composer does", async () => {
    state = snapshot({ sessions: [agent('coord', null, {
      name: 'coordinator', flow_agent: 'coordinator', harness: 'anton', launched_at: null, pick: { model: 'gpt-sol-6-1' },
    })] });
    render(<Window models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]} />);
    const pinned = within(await screen.findByRole('region', { name: 'The coordinator' }));
    expect(pinned.getByText('The general project · Anton · GPT-6.1 Sol')).toBeVisible();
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
    expect(await screen.findByText(/^4 working or waiting on this Mac/)).toBeVisible();
    expect(screen.getByRole('region', { name: 'Loading' })).toHaveAttribute('aria-busy', 'true');
    expect(row('n1')).toBeNull();
    expect(row('n2')).toBeNull();

    answer();
    await screen.findByRole('region', { name: 'Needs you' });
    expect(row('n2')).toBeNull();
    expect(row('n1')).toHaveTextContent('$3.10 · 42 min');
  });

  it("shows the list with the default view when the saved view can't load", async () => {
    savedStatus = 500;
    render(<Window />);
    expect(await screen.findByText('Couldn’t load or save your filters.')).toBeVisible();
    expect(await screen.findByRole('region', { name: 'Needs you' })).toBeVisible();
    expect(row('n2')).toBeVisible();
  });

  it("reads the saved view again when the window's store changes", async () => {
    saved = { work_item_id: workItemUuid(1), harness: null, show_cost: false };
    const view = render(<Window storeKey="account-1" />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('Fix the flaky login test'));
    saved = { work_item_id: null, harness: 'codex_engine', show_cost: false };
    view.rerender(<Window storeKey="account-2" />);
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Harness' })).toHaveTextContent('Codex'));
    expect(screen.getByRole('combobox', { name: 'Work item' })).toHaveTextContent('All work items');
  });
});

describe("the Agents list's Stop all", () => {
  it('sits on the title line after Show cost, and opens its dialog, which Cancel closes without stopping anything', async () => {
    await loaded();
    const showCost = screen.getByRole('switch', { name: 'Show cost' });
    const stopAll = screen.getByRole('button', { name: 'Stop all' });
    expect(showCost.compareDocumentPosition(stopAll) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(stopAll);
    const dialog = await screen.findByRole('dialog', { name: 'Stop all agents?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop all agents?' })).toBeNull());
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it('stops every agent from its dialog with Stop all, once, and closes it', async () => {
    await loaded();
    await userEvent.click(screen.getByRole('button', { name: 'Stop all' }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop all agents?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop all' }));
    expect(launch.stopAll).toHaveBeenCalledOnce();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Stop all agents?' })).toBeNull());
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
    await screen.findByRole('region', { name: 'Idle' });
    await userEvent.click(within(row('a1')).getByRole('button', { name: 'More for Answer' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'End Answer?' }));
    expect(dialog.getByText('It stops now, without writing a note. Its findings stay on this work item.')).toBeVisible();
    expect(dialog.getByText(
      'The work item keeps going. You can start a new Answer from its page. To stop it and resume it later, use Stop instead.',
    )).toBeVisible();
    await waitFor(() => expect(dialog.getByRole('button', { name: 'End agent' })).toBeEnabled());
    await userEvent.click(dialog.getByRole('button', { name: 'End agent' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(launch.endAgent).toHaveBeenCalledExactlyOnceWith('a1', []);
  });

  it("deletes a stopped agent's records behind their confirm, and its row then says so without waiting for a frame", async () => {
    await loaded();
    expect(row('s1')).toHaveTextContent(`stopped ${clock(minutesAgo(60))}`);
    await userEvent.click(within(row('s1')).getByRole('button', { name: 'More for PR review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete PR review’s records?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete records' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(deletedRecords).toEqual(['s1']);
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(within(row('s1')).getByText('records deleted')).toBeVisible();
    expect(row('s1')).not.toHaveTextContent(`stopped ${clock(minutesAgo(60))}`);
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

    await userEvent.click(screen.getByRole('button', { name: /^Ended\s*1$/ }));
    await userEvent.click(within(row('e1')).getByRole('button', { name: 'More for Start work' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
    await screen.findByRole('dialog', { name: 'Delete Start work’s records?' });

    await act(async () => { answer(); });
    expect(await within(row('s1')).findByText('Records deleted · its findings and PRs stay')).toBeVisible();
    expect(screen.getByRole('dialog', { name: 'Delete Start work’s records?' })).toBeVisible();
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
    expect(await screen.findByRole('menuitem', { name: 'Delete records… (once it stops)' }))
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
    await screen.findByRole('region', { name: 'Needs you' });
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Harness' })).not.toHaveAttribute('data-disabled'));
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

    view.rerender(<Window revealAgent={{ id: 'e1' }} />);
    await waitFor(() => expect(row('e1')?.querySelector('[data-item-activator]')).toHaveFocus());
    expect(within(row('e1')).getByText('Records deleted · its findings and PRs stay')).toHaveClass('text-ink-2');
    expect(within(row('e1')).getByText('records deleted')).toBeVisible();
    /* A failed agent keeps its state line's tone above its records line. */
    const failed = within(row('i2')).getByText('Failed');
    expect(failed).toHaveClass('text-danger');
    expect(failed.compareDocumentPosition(within(row('i2')).getByText('Records deleted · its findings and PRs stay'))
      & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(failure).toHaveTextContent('Couldn’t delete PR review’s records. Try again.');
    expect(failure.compareDocumentPosition(stale) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stale.compareDocumentPosition(row('coord')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row('s1')).not.toHaveTextContent('Records deleted');
  });

  it("names the agent by its kind in End agent's confirm, and by its handle where the design keeps it", async () => {
    runningTurn = true;
    state = snapshot({
      work_items: [workItem(12, { title: 'Document the Library tray' })],
      sessions: [agent('sw', workItemUuid(12), { name: 'start-work-12b', flow_agent: 'start_work' })],
    });
    render(<Window />);
    await screen.findByRole('region', { name: 'Working' });
    expect(row('sw')).toHaveTextContent('Start work');
    expect(row('sw')).not.toHaveTextContent('start-work-12b');
    await userEvent.click(within(row('sw')).getByRole('button', { name: 'More for Start work' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    const dialog = await screen.findByRole('dialog', { name: 'End Start work?' });
    expect(within(dialog).getByText(/start a new Start work from its page/)).toBeVisible();
    expect(await within(dialog).findByText('start-work-12b is mid-turn.')).toBeVisible();
  });
});
