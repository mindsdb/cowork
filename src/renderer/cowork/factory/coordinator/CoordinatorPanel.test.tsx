import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeScrollBox, type FakeScrollBox } from '../../../../../tests/helpers/scrollBox';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { pickQueuedAction } from '../../../../../tests/helpers/queuedActions';
import { expectTurnedOff, expectTurnedOn } from '../../../../../tests/helpers/turnedOff';
import { host as platformHost } from '../../../platform/host';
import { FactorySignInProvider } from '../account/FactorySignIn';
import { setFactoryServiceAnswering } from '../account/useFactoryAccount';
import type {
  CoordinatorLifecycle, FactoryCoordinator, FactoryCoordinatorStart, SendRecordRow, SessionEvent, ToolUsedData, TurnStartedData, WorkItemMode,
} from '../../../../shared/factory-contract';
import type { CodexBundledModel, FactoryHealthBridge } from '../../../../shared/factory-cli';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { ClaudePermissionReading, CodexPermissionReading, PermissionReadRequest } from '../../../../shared/factory-permission';
import { sharedTranslator } from '../../../lib/i18n';
import type { FactorySendQueueBridge, ReturnedText, SendHoldReason, SendQueueSnapshot } from '../../../../shared/factory-send-queue';
import { HubUsageContext, type HubUsageContextValue } from '../../lib/hubUsageContext';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import { useSessionEvents, type SessionEvents } from '../agent/useSessionEvents';
import { captureSelection } from '../capture/captureSelection';
import { readCloseCheck } from '../agents/agentsRequests';
import type { FactoryAsk } from '../asks/types';
import { followFactoryEvents } from '../followFactoryEvents';
import { useFactoryAsks, useFollowPart } from '../asks/useFactoryAsks';
import { WorkItemFrameCounter } from '../asks/workItemChanges';
import { agent, ask, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxSnapshot } from '../inbox/inboxModel';
import { useFactoryInbox } from '../inbox/useFactoryInbox';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { listSendRecords } from '../queue/sendRecords';
import { copyText } from '../../lib/clipboard';
import { __resetDraftsForTests, setDraft } from '../../lib/draftStore';
import { FactoryReadFailed } from '../factoryRead';
import type { ResolvedStartPrefill } from '../start/firstStart';
import { readStartPrefill, StartRequestError } from '../start/startRequest';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import { readCoordinator, startCoordinator, type CoordinatorStartAnswer } from './coordinatorApi';
import { CoordinatorPage } from './CoordinatorPage';
import { CoordinatorPanel, type CoordinatorPanelProps } from './CoordinatorPanel';
import { heldCoordinatorStart, holdCoordinatorStart, releaseCoordinatorStart } from './heldStart';
import { storeComposerPick } from './composerPick';
import { bringCoordinator, bringCoordinatorWithNoClick, startAsCoordinatorBring, type NoClickBring } from './coordinatorOnStart';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { noteModePick, noteModeSetting } from '../start/useStartPrefill';

const host = vi.hoisted(() => ({
  previewStoppedAgent: vi.fn(), promptStoppedCoordinator: vi.fn(), continueStoppedAgent: vi.fn(),
  supportsHostedClaude: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(), readMemory: vi.fn(), launch: vi.fn(), write: vi.fn(),
  agentStatus: vi.fn(), onOpened: () => () => {}, onExit: () => () => {}, onData: () => () => {},
  readPermission: vi.fn(), previewWorktree: vi.fn(), checkBranch: vi.fn(), heldSetup: vi.fn(),
}));
const fetchProject = vi.hoisted(() => vi.fn());
/* No shell bridge unless a test gives one, as in the web build. */
const health = vi.hoisted(() => ({ bridge: null as FactoryHealthBridge | null }));
vi.mock('../../../platform/host', async importActual => {
  const actual = await importActual<typeof import('../../../platform/host')>();
  return { ...actual, factoryLaunch: host, host: { ...actual.host, get factoryHealth() { return health.bridge; } } };
});
vi.mock('../start/startRequest', async importActual => ({
  ...await importActual<typeof import('../start/startRequest')>(), readStartPrefill: vi.fn(),
}));
vi.mock('../../code/api', () => ({
  codingApi: { project: fetchProject }, projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../../api', async importActual => ({
  ...await importActual<typeof import('../../api')>(), fetchSkills: vi.fn(async () => ({ skills: [] })),
}));
vi.mock('./coordinatorApi', async importActual => ({
  ...await importActual<typeof import('./coordinatorApi')>(), readCoordinator: vi.fn(), startCoordinator: vi.fn(),
}));
vi.mock('../../lib/clipboard', async actual => ({ ...await actual<typeof import('../../lib/clipboard')>(), copyText: vi.fn() }));
vi.mock('../inbox/useFactoryInbox', () => ({ useFactoryInbox: vi.fn() }));
vi.mock('../asks/useFactoryAsks', async actual => ({
  ...await actual<typeof import('../asks/useFactoryAsks')>(), useFactoryAsks: vi.fn(), useFollowPart: vi.fn(),
}));
vi.mock('../agent/agentPage', async actual => ({
  ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn(), openFactoryAgentTerminal: vi.fn(),
}));
vi.mock('../followFactoryEvents', () => ({ followFactoryEvents: vi.fn() }));
vi.mock('../agent/useSessionEvents', () => ({ useSessionEvents: vi.fn() }));
vi.mock('../queue/sendRecords', () => ({ listSendRecords: vi.fn() }));
vi.mock('../agents/agentsRequests', async importActual => ({
  ...await importActual<typeof import('../agents/agentsRequests')>(), readCloseCheck: vi.fn(),
}));

const none: FactoryCoordinator = { project_id: 'p1', name: 'alpha coordinator', coordinator: null, replies: [], started: [] };
const running: FactoryCoordinator = {
  ...none, coordinator: { session_id: 'coord-1', name: 'alpha coordinator', state: 'working', launched_at: '2026-12-04T11:00:00Z', launch_seq: 2, harness: 'claude_code', left_stopped: false },
};
const reply = { id: 'm1', sender: 'alpha coordinator', subject: 'Review queue', body: 'Two items wait on review.', sent_at: '2026-12-04T11:05:00Z' };
/* The clock time on the test runner's clock, since its time zone varies: "6:05 AM". */
const clock = (at: string) => new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
const started: FactoryCoordinatorStart = {
  ask_id: 'a1', flow_agent: 'review', work_item_id: '00000012-0000-4000-8000-000000000012', work_item_title: 'Add retry to the sync job', started_at: '2026-12-04T11:04:00Z',
};
const success = { ok: true, agent: { sessionId: 'coord-1', workItemId: null } };
const starting: FactoryCoordinator = { ...running, coordinator: { ...running.coordinator!, state: 'starting' } };
const warning: LaunchCheck = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } };
const props: CoordinatorPanelProps = {
  storeKey: 'user1/project1', projectId: 'p1', projectName: 'alpha', serverOnline: true,
};
/* The asks' stream, which also tells the panel when the store moved. */
let asksState: { asks: FactoryAsk[]; error: boolean };
let storeMoved: (() => void) | undefined;
/* The window store's subscription, which keeps the chat's listener in `storeMoved`. */
function followStoreMoves(listener: () => void) {
  storeMoved = listener;
  return () => { if (storeMoved === listener) storeMoved = undefined; };
}

type CardHarness = 'claude_code' | 'codex_tab';
/* The sidecar's opening for a start card's harness: the harness's own
   defaults unless `fields` names a model and an effort, in Manual unless
   `mode` says otherwise. */
function opening(harness: CardHarness, source: ResolvedStartPrefill['prefill_source'] = 'harness_default',
  fields: { model: string | null; effort: string | null } = { model: null, effort: null }, mode: WorkItemMode = 'manual'): ResolvedStartPrefill {
  return { prefill_source: source, prefill: {
    harness, launch_mode: harness === 'claude_code' ? 'own_login' : null, ...fields, ultracode: false, mode,
  } };
}

const REC = 'rec_' + 'a'.repeat(32);
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

/* Desktop main's send queue as a test drives it: `push` hands the window a
   new snapshot, as main does after each change. */
function fakeQueue(initial: SendQueueSnapshot = { queues: [], returned: [] }) {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const bridge = {
    type: vi.fn<FactorySendQueueBridge['type']>(),
    act: vi.fn<FactorySendQueueBridge['act']>(),
    snapshot: vi.fn(async () => initial),
    onChanged: (next: (snapshot: SendQueueSnapshot) => void) => {
      listener = next;
      return () => { listener = null; };
    },
  };
  return {
    bridge, store: createSendQueueStore(bridge),
    push: async (snapshot: SendQueueSnapshot) => {
      act(() => { listener?.(snapshot); });
      await settle();
    },
  };
}

function renderWith(queue: ReturnType<typeof fakeQueue>) {
  return render(<SendQueueStoreProvider value={queue.store}><CoordinatorPanel {...props} /></SendQueueStoreProvider>);
}

function queuedSnapshot(reason: SendHoldReason = 'needs_you'): SendQueueSnapshot {
  return {
    queues: [{ sessionId: 'coord-1', agentName: 'Coordinator', items: [{
      kind: 'text', id: REC, sessionId: 'coord-1', agentName: 'Coordinator', box: 'dock', text: 'also log the wait', reason,
      queuedAt: '2026-12-09T10:00:00Z',
    }] }],
    returned: [],
  };
}

/* The asks' stream, with `inbox` as the Inbox snapshot it holds. */
function withInbox(inbox: InboxSnapshot) {
  vi.mocked(useFactoryAsks).mockImplementation(() => {
    return { ...asksState, loading: false, answer: vi.fn(), undoRuleSave: vi.fn(), snapshot: inbox, syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0,
      retry: vi.fn(), followUsage: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}), live: true, epoch: inbox.epoch, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves };
  });
}

function returned(more: Partial<ReturnedText> = {}): ReturnedText {
  return {
    id: REC, sessionId: 'coord-1', agentName: 'Coordinator', box: 'dock', text: 'also log the wait', cause: 'removed_by_user',
    returnedAt: '2026-12-09T10:05:00Z', ...more,
  };
}

/* What the coordinator's session holds, as its stored events; none unless a test lists some. */
function history(state: Partial<SessionEvents> = {}) {
  vi.mocked(useSessionEvents).mockReturnValue({ events: [], loaded: true, error: false, unavailable: false, syncedAt: null, retry: vi.fn(), ...state });
}

function sessionEvent(seq: number, at: string, harness: 'claude_code' | 'codex_tab' = 'claude_code') {
  return { seq, at, session_id: 'coord-1', harness, source: 'hook', prompt_id: null, partial_fields: [] };
}

function prompted(seq: number, at: string, prompt: string, harness?: 'claude_code' | 'codex_tab'): SessionEvent {
  const data: TurnStartedData = { turn_index: seq, opened_by: 'user', prompt, spans: [], command: null };
  return { ...sessionEvent(seq, at, harness), kind: 'turn.started', data };
}

function stepped(seq: number, at: string, more: Partial<ToolUsedData>, harness?: 'claude_code' | 'codex_tab'): SessionEvent {
  const data: ToolUsedData = {
    tool_name: 'Bash', tool_use_id: `t${seq}`, turn_index: null, success: true, input: null, output: null, from_agent: false, measurement_source: null, ...more,
  };
  return { ...sessionEvent(seq, at, harness), kind: 'tool.used', data };
}

function answered(seq: number, at: string, reply: string | null, harness?: 'claude_code' | 'codex_tab'): SessionEvent {
  return { ...sessionEvent(seq, at, harness), kind: 'turn.ended', data: {
    turn_index: 1, reason: 'stop', reply, historical: false, phantom: false, restored: false,
  } };
}

/* The send's line under the panel's box. */
const footLine = () => screen.getByRole('region', { name: 'Coordinator' }).querySelector('footer > p[role="status"]');
/* The coordinator runs: its chat shows its messages area, empty here. */
const runs = async () => expect(await screen.findByText('No messages yet.')).toBeVisible();

const cardTitle = () => screen.queryByRole('heading', { name: 'Start a coordinator for alpha?' });
const startButton = () => screen.getByRole('button', { name: 'Start the coordinator' });
const send = () => screen.getByRole('button', { name: 'Send' });
/* The box, which names the project it starts in while the project has no coordinator. */
const box = () => screen.getByPlaceholderText(/^(Ask the coordinator|Send starts the coordinator for alpha)$/);

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  __resetDraftsForTests();
  host.supportsHostedClaude.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.readMemory.mockResolvedValue({ level: 'normal', swap: '' });
  /* No permission settings read, so the start card names no mode, unless a test gives some. */
  host.readPermission.mockResolvedValue(null);
  host.launch.mockResolvedValue(success);
  fetchProject.mockResolvedValue({ resources: [{ kind: 'repository', local_path: '/work/project' }] });
  health.bridge = null;
  /* The sidecar recommends no pick unless a test says so. */
  vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => opening(harness === 'codex_tab' ? harness : 'claude_code'));
  /* The coordinator's send records, none unless a test lists some. */
  vi.mocked(followFactoryEvents).mockImplementation(follow => {
    follow.read();
    return () => {};
  });
  vi.mocked(listSendRecords).mockResolvedValue([]);
  history();
  asksState = { asks: [], error: false };
  storeMoved = undefined;
  vi.mocked(useFactoryAsks).mockImplementation(() => {
    return { ...asksState, loading: false, answer: vi.fn(), undoRuleSave: vi.fn(), snapshot: null, syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(),
      followUsage: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}), live: false, epoch: undefined, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves };
  });
});

/* Desktop main says whether Factory has an account (useFactoryAccount).
   Only its signed-out answer turns the start off and offers Sign in. */
describe('while Factory is signed out', () => {
  const realRead = platformHost.getFactoryAccountState;
  const realFollow = platformHost.onFactoryAccountChanged;
  afterEach(() => {
    Object.assign(platformHost, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow });
    act(() => setFactoryServiceAnswering(true));
  });
  const LINE = 'Sign in to Cowork to start a coordinator.';
  const signInLine = () => document.querySelector<HTMLElement>('footer p[data-factory-signed-out]');

  it('turns Start the coordinator off and offers Sign in under it, until main says signed in', async () => {
    const account = fakeFactoryAccount('signed_out');
    Object.assign(platformHost, account.host);
    vi.mocked(readCoordinator).mockResolvedValue(none);
    const signIn = vi.fn();
    render(<FactorySignInProvider signIn={signIn}><CoordinatorPanel {...props} /></FactorySignInProvider>);
    expect(await screen.findByText('No coordinator yet.')).toBeVisible();
    await waitFor(() => expect(signInLine()).toHaveTextContent(LINE + ' Sign in'));
    expectTurnedOff(startButton());
    expect(startButton().compareDocumentPosition(signInLine()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(within(signInLine()!).getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledOnce();

    await act(async () => { account.push('signed_in'); });
    await waitFor(() => expectTurnedOn(startButton()));
    expect(signInLine()).toBeNull();
  });

  it("reads the coordinator as signed in, with no line or Sign in, while Cowork's service doesn't answer", async () => {
    Object.assign(platformHost, fakeFactoryAccount('signed_out').host);
    act(() => setFactoryServiceAnswering(false));
    vi.mocked(readCoordinator).mockRejectedValue(new Error('offline'));
    render(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} serverOnline={false} /></FactorySignInProvider>);
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the coordinator.');
    await settle();
    expect(signInLine()).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

    /* Once the service answers, main's signed_out shows again, with no read. */
    const reads = vi.mocked(readCoordinator).mock.calls.length;
    act(() => setFactoryServiceAnswering(true));
    await waitFor(() => expect(signInLine()).toHaveTextContent(LINE + ' Sign in'));
    expect(screen.queryByRole('alert')).toBeNull();
    expectTurnedOff(startButton());
    expect(vi.mocked(readCoordinator).mock.calls.length).toBe(reads);
  });

  /* Signed out, the stream's drop says nothing of Cowork's service, and
     the stream tries again on its own (useFactoryAsks). */
  it("says no Reconnecting when the stream drops while signed out and Cowork's service answers", async () => {
    Object.assign(platformHost, fakeFactoryAccount('signed_out').host);
    vi.mocked(readCoordinator).mockResolvedValue(none);
    const panel = render(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} /></FactorySignInProvider>);
    await waitFor(() => expect(signInLine()).toHaveTextContent(LINE + ' Sign in'));
    asksState.error = true;
    panel.rerender(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} /></FactorySignInProvider>);
    expect(screen.queryByText('Reconnecting…')).toBeNull();
    expect(screen.queryByText('Send waits until Cowork reconnects.')).toBeNull();
    expect(signInLine()).toHaveTextContent(LINE + ' Sign in');

    /* Down, the service's state comes first: Reconnecting, and no Sign in. */
    act(() => setFactoryServiceAnswering(false));
    panel.rerender(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} serverOnline={false} /></FactorySignInProvider>);
    expect(await screen.findByText('Reconnecting…')).toBeVisible();
    expect(signInLine()).toBeNull();
  });

  it.each([['signed in', 'signed_in' as const], ['not known yet', null]])('offers no Sign in while the account is %s', async (_case, state) => {
    Object.assign(platformHost, fakeFactoryAccount(state).host);
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} /></FactorySignInProvider>);
    await waitFor(() => expectTurnedOn(startButton()));
    expect(signInLine()).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('reads no coordinator, whose read would be refused, and shows no load error, until main says signed in', async () => {
    const account = fakeFactoryAccount('signed_out');
    Object.assign(platformHost, account.host);
    vi.mocked(readCoordinator).mockRejectedValue(new FactoryReadFailed('401', 401, 'factory_assertion_required'));
    render(<FactorySignInProvider signIn={vi.fn()}><CoordinatorPanel {...props} /></FactorySignInProvider>);
    await waitFor(() => expect(signInLine()).toHaveTextContent(LINE + ' Sign in'));
    await settle();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText('Couldn’t load the coordinator.')).toBeNull();
    expect(screen.queryByRole('status', { name: 'Loading…' })).toBeNull();
    expect(cardTitle()).toBeVisible();
    expectTurnedOff(startButton());
    /* A read made before main answered stops once it says signed out. */
    const reads = vi.mocked(readCoordinator).mock.calls;
    expect(reads.every(([, signal]) => signal.aborted)).toBe(true);
    const before = reads.length;

    vi.mocked(readCoordinator).mockResolvedValue(none);
    await act(async () => { account.push('signed_in'); });
    await waitFor(() => expectTurnedOn(startButton()));
    expect(reads.length).toBe(before + 1);
    expect(signInLine()).toBeNull();
  });
});

describe('with no coordinator', () => {
  it('offers the start card, with no Work item field, and both Claude modes and own-sign-in Codex', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByText('No coordinator yet.')).toBeVisible();
    expect(cardTitle()).toBeVisible();
    expect(screen.getByText('It watches this project’s work items, answers your questions and proposes changes to them. '
      + 'A proposal waits for your approval.')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: /work item/i })).toBeNull();
    expect(readCoordinator).toHaveBeenCalledWith('p1', expect.any(AbortSignal));
    await waitFor(() => expect(startButton()).toBeEnabled());

    /* The card holds words and no button, with no Not now, since every Cowork
       project has a coordinator. Start the coordinator stands in Send's
       place, in the composer's row with the picks, right under the card. */
    const card = cardTitle()!.closest('section')!;
    expect(within(card).getByText('No coordinator yet.')).toBeVisible();
    expect(within(card).queryAllByRole('button')).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    const composer = box().closest('footer')!;
    expect(composer).toContainElement(card);
    expect(card.compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Start the coordinator' })).toHaveLength(1);

    /* The picks show their whole labels beside Start the coordinator. */
    const harness = screen.getByRole('button', { name: 'Agents Claude · your sign-in' });
    expect(within(harness).getByText('Agents')).toHaveClass('sr-only');
    expect(within(harness).getByText('Claude · your sign-in')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent(/^Effort$/);
    expect(harness.parentElement).toContainElement(screen.getByRole('combobox', { name: 'Model' }));
    expect(harness.parentElement!.compareDocumentPosition(startButton()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/keeps its model and effort/)).toBeNull();

    await userEvent.click(harness);
    const menu = await screen.findByRole('menu', { name: 'Who runs Coordinator' });
    expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual([
      expect.stringContaining('your Claude plan'),
      expect.stringContaining('your MindsHub credits'),
      expect.stringContaining('your ChatGPT plan or key'),
    ]);
  });

  it('posts the start, launches its go, and shows the coordinator once it runs', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    /* With no coordinator, the box says Send starts this project's coordinator, and the start is this project's (ENG-5719). */
    expect(screen.getByPlaceholderText('Send starts the coordinator for alpha')).toBeVisible();
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } }));
    /* The go records the memory level the panel read. */
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: 'p1', pick: { model: null, effort: null, ultracode: false }, memory_level: 'normal',
    });
    await runs();
    /* The coordinator runs, so focus goes to its box, which asks it again. */
    expect(screen.getByPlaceholderText('Ask the coordinator')).toHaveFocus();
    expect(cardTitle()).toBeNull();
  });

  it.each([
    ['in place in a checkout with no remote', { kind: 'repository', local_path: '/work/project' }, { path: '/work/project', baseRef: null, includeCopy: false }],
    ['at the default branch of a checkout with a remote, with no include copy',
      { id: 'app', kind: 'repository', local_path: '/work/project', repository: 'acme/app', default_branch: 'main' },
      { path: '/work/project', baseRef: 'main', includeCopy: false }],
  ])("starts on the user's own Codex %s: reads Codex's checks there, posts the Codex pick, and launches a Codex tab", async (_case, row, checkout) => {
    fetchProject.mockResolvedValue({ resources: [row] });
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Codex' }));
    /* The menu's one Codex row says Codex alone; the trigger names its path. */
    expect(screen.getByRole('button', { name: 'Agents Codex · your sign-in' })).toBeVisible();
    await waitFor(() => expect(host.preflight).toHaveBeenCalledWith('codex_tab', [checkout]));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined,
      { harness: 'codex_tab', codexCheckouts: [checkout] }));
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith({ request_id: expect.any(String), project_id: 'p1',
      pick: { harness: 'codex_tab', model: null, effort: null, ultracode: false }, memory_level: 'normal' });
  });

  it("keeps Start off while the user's own Codex isn't installed", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    host.preflight.mockImplementation(async (harness?: string) => harness === 'codex_tab' ? [{ code: 'codex_missing', level: 'refusal' }] : []);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Codex' }));
    expect(await screen.findByText("The Codex CLI isn't installed on this computer")).toBeVisible();
    expect(startButton()).toBeDisabled();
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it('starts anyway past a warning, and launches with the warning the user saw and its project', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    host.preflight.mockResolvedValue([warning]);
    render(<CoordinatorPanel {...props} />);
    const anyway = await screen.findByRole('button', { name: 'Start anyway' });
    await waitFor(() => expect(anyway).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
    expect(host.preflight).toHaveBeenCalledWith();
    expect(host.projectChecks).toHaveBeenCalledWith({ projectId: 'p1', flowAgent: 'coordinator' });
    const shown = screen.getByRole('region', { name: 'Coordinator' }).querySelector('footer')!.textContent;
    await userEvent.click(anyway);
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined, { acknowledgedWarnings: [warning], checkContext: { projectId: 'p1', flowAgent: 'coordinator' } }));
    await runs();
    /* The running coordinator's footer keeps none of the checks the start showed. */
    const footer = screen.getByRole('region', { name: 'Coordinator' }).querySelector('footer')!;
    expect(shown).toMatch(/Claude Code needs an update/);
    expect(footer).not.toHaveTextContent(/Claude Code needs an update/);
  });

  it('launches a held go again as recorded, with its picks frozen, and posts no second start', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'row_pending', sessionId: 'coord-1' } });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeEnabled();
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    /* The next Start launches the go the sidecar recorded, so a changed pick
       would never reach it. */
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeDisabled());
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(host.launch).toHaveBeenLastCalledWith('ask7', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } });
    expect(startCoordinator).toHaveBeenCalledOnce();
  });

  it.each(['before', 'after'] as const)('launches the go the Start box held, held %s the panel opened, and posts no start', async when => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    const held = { askId: 'box-ask', pick: DEFAULT_START_PICK };
    if (when === 'before') holdCoordinatorStart('p1', held);
    render(<CoordinatorPanel {...props} />);
    if (when === 'after') {
      await waitFor(() => expect(startButton()).toBeEnabled());
      act(() => holdCoordinatorStart('p1', held));
    }
    /* The go's picks are frozen, as for the panel's own held go. */
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeDisabled());
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('box-ask', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } }));
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(heldCoordinatorStart('p1')).toBeNull();
    await runs();
  });

  /* The go check's session.launching frame reads the coordinator as
     starting, which unmounts the start card while desktop main still
     prepares and spawns. The card that comes back says why the launch failed. */
  it.each([
    ['says why a failed launch started nothing once the card comes back', { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } }, true],
    ['shows no note after a launch that started', success, false],
  ] as const)('%s', async (_label, outcome, noted) => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    let finish!: (value: typeof outcome) => void;
    host.launch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    vi.mocked(readCoordinator).mockResolvedValue(starting);
    act(() => storeMoved?.());
    await runs();
    expect(cardTitle()).toBeNull();
    /* Desktop main ends the launch, and the sidecar ends it with it. */
    vi.mocked(readCoordinator).mockResolvedValue(none);
    await act(async () => finish(outcome));
    expect(await screen.findByRole('heading', { name: 'Start a coordinator for alpha?' })).toBeVisible();
    if (!noted) {
      expect(screen.queryByRole('alert')).toBeNull();
      return;
    }
    expect(screen.getByRole('alert')).toHaveTextContent("Coordinator didn't start: Claude Code didn't start.");
    /* The note lasts until the next click, which shows its own outcome. */
    vi.mocked(startCoordinator).mockRejectedValue(new StartRequestError('Sign in to Cowork and try again.'));
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Sign in to Cowork and try again.'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(host.launch).toHaveBeenCalledOnce();
  });

  it('says once why a launch started nothing while the card stays', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    host.launch.mockResolvedValue({ ok: false, refusal: { code: 'go_refused', go: 'go_cancelled' } });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await screen.findByText('This start was cancelled.')).toBeVisible();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it("shows a refused start in the sidecar's own words", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    vi.mocked(startCoordinator).mockRejectedValue(new StartRequestError('Sign in to Cowork and try again.'));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign in to Cowork and try again.');
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('launches the go when the page closes while the start is posted', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    let answer!: (value: CoordinatorStartAnswer) => void;
    vi.mocked(startCoordinator).mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const panel = render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    panel.unmount();
    await act(async () => answer({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } }));
    await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } }));
  });

  it('starts once on a double click', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    const button = startButton();
    /* Both clicks land before the panel renders again. */
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    await runs();
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } });
  });

  /* Entering Factory brings the coordinator outside the card: the card
     shows Preparing and takes no click until that bring ends, so a click
     sends no second start beside it. */
  it('shows its starting state and takes no click while a bring runs for the project', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    let answer!: (value: CoordinatorStartAnswer) => void;
    vi.mocked(startCoordinator).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    /* A test that fails early still ends the bring, so the next tests' panels see none. */
    onTestFinished(() => answer?.({ kind: 'running' }));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    let brought!: Promise<boolean>;
    act(() => { brought = bringCoordinator('p1', { kind: 'start' }); });
    const preparing = await screen.findByRole('button', { name: 'Preparing' });
    expect(preparing).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Agents Claude · your sign-in' })).toBeDisabled();
    fireEvent.click(preparing);
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    await act(async () => answer({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } }));
    await expect(brought).resolves.toBe(true);
    /* The bring's end reads the coordinator, which runs now. */
    await runs();
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('ask7', undefined, { checkContext: { projectId: 'p1', flowAgent: 'coordinator' } });
  });

  /* Entering Factory claims the project before its read, so the card takes
     no click while that read runs, and the coordinator starts once. */
  it('sends no start of its own while an entry bring still reads the coordinator', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    /* The entry's start goes on MindsHub, which the card keeps. */
    storeComposerPick(props.storeKey, 'p1', { pick: { ...DEFAULT_START_PICK, launch_mode: 'mindshub' }, own: false });
    let answerRead!: (value: FactoryCoordinator) => void;
    vi.mocked(readCoordinator).mockImplementationOnce(() => new Promise(resolve => { answerRead = resolve; })).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    let brought!: Promise<NoClickBring>;
    act(() => { brought = bringCoordinatorWithNoClick('p1', props.storeKey, {}, new AbortController().signal); });
    /* A test that fails early still ends the bring, so the next tests' panels see none. */
    onTestFinished(() => answerRead?.(none));
    fireEvent.click(await screen.findByRole('button', { name: 'Preparing' }));
    await settle();
    expect(startCoordinator).not.toHaveBeenCalled();
    await act(async () => answerRead(none));
    await expect(brought).resolves.toBe('start');
    await runs();
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: expect.objectContaining({ launch_mode: 'mindshub' }) }));
    expect(host.launch).toHaveBeenCalledOnce();
  });

  /* The card's start is the project's bring: entering Factory meanwhile
     waits for it and sends no start of its own. */
  it('makes an entry bring wait for its own start, which sends the one start', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    let answer!: (value: CoordinatorStartAnswer) => void;
    vi.mocked(startCoordinator).mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    onTestFinished(() => answer?.({ kind: 'running' }));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    /* The entry would start on MindsHub, which the card keeps. */
    storeComposerPick(props.storeKey, 'p1', { pick: { ...DEFAULT_START_PICK, launch_mode: 'mindshub' }, own: false });
    const brought = bringCoordinatorWithNoClick('p1', props.storeKey, {}, new AbortController().signal);
    await settle();
    await act(async () => answer({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } }));
    await expect(brought).resolves.toBe('joined');
    await runs();
    expect(startCoordinator).toHaveBeenCalledOnce();
    expect(host.launch).toHaveBeenCalledOnce();
  });

  /* A bring whose start lost its answer leaves that start for the card's
     click, which sends it again with its request_id, so the sidecar answers
     the one go it recorded. */
  it('sends again with its request_id a start an earlier bring lost the answer to', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(startCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    await act(async () => { await bringCoordinator('p1', { kind: 'start' }); });
    const lost = vi.mocked(startCoordinator).mock.calls[0][0];
    vi.mocked(readCoordinator).mockResolvedValue(running);
    await userEvent.click(startButton());
    await runs();
    expect(startCoordinator).toHaveBeenCalledTimes(2);
    expect(vi.mocked(startCoordinator).mock.calls[1][0].request_id).toBe(lost.request_id);
  });

  /* A changed pick is a new start: the lost one's pick goes no more. */
  it('sends a new start on the card’s pick after the user changed the pick a lost start went on', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(startCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    await act(async () => { await bringCoordinator('p1', { kind: 'start' }); });
    const lost = vi.mocked(startCoordinator).mock.calls[0][0];
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    vi.mocked(readCoordinator).mockResolvedValue(running);
    await userEvent.click(startButton());
    await runs();
    expect(startCoordinator).toHaveBeenCalledTimes(2);
    const sent = vi.mocked(startCoordinator).mock.calls[1][0];
    expect(sent.request_id).not.toBe(lost.request_id);
    expect(sent.pick).toEqual(expect.objectContaining({ effort: 'high' }));
  });

  /* The card's pick decides: a lost start on another pick isn't sent again. */
  it('sends a new start when a lost start went on a pick the card doesn’t show', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    /* The card keeps the effort the user set in this window. */
    storeComposerPick(props.storeKey, 'p1', { pick: { ...DEFAULT_START_PICK, effort: 'high' }, own: true });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(startCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    /* A Create's start of the coordinator goes on its own untouched pick. */
    await act(async () => { await bringCoordinator('p1', { kind: 'start' }); });
    const lost = vi.mocked(startCoordinator).mock.calls[0][0];
    expect(lost.pick.effort).not.toBe('high');
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledTimes(2));
    const sent = vi.mocked(startCoordinator).mock.calls[1][0];
    expect(sent.request_id).not.toBe(lost.request_id);
    expect(sent.pick.effort).toBe('high');
  });

  /* A pick change drops a lost start, so a later bring with no click goes on
     the card's new pick rather than the lost one's. */
  it('lets a bring with no click go on the card’s new pick after the user changed a lost start’s pick', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(startCoordinator).mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    await act(async () => { await bringCoordinator('p1', { kind: 'start' }); });
    await userEvent.click(screen.getByRole('button', { name: 'Agents Claude · your sign-in' }));
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Who runs Coordinator' }))
      .getAllByRole('menuitemradio').find(item => item.textContent?.includes('your MindsHub credits'))!);
    let brought!: Promise<NoClickBring>;
    await act(async () => { brought = bringCoordinatorWithNoClick('p1', props.storeKey, {}, new AbortController().signal); await brought; });
    await expect(brought).resolves.toBe('start');
    expect(vi.mocked(startCoordinator).mock.calls[1][0].pick.launch_mode).toBe('mindshub');
  });

  /* A held go another launch used is gone: the card's Start sends its own. */
  it('launches no held go that another launch used meanwhile', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    act(() => holdCoordinatorStart('p1', { askId: 'used-elsewhere', pick: DEFAULT_START_PICK }));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    act(() => releaseCoordinatorStart('p1', 'used-elsewhere'));
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
    vi.mocked(readCoordinator).mockResolvedValue(running);
    await userEvent.click(startButton());
    await runs();
    expect(host.launch).not.toHaveBeenCalledWith('used-elsewhere', expect.anything(), expect.anything());
    expect(host.launch).toHaveBeenCalledWith('ask7', undefined, expect.anything());
  });

  it('reads the coordinator again when one already runs, and launches nothing', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    vi.mocked(startCoordinator).mockResolvedValue({ kind: 'running' });
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await runs();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('keeps the card while a launch check refuses the start, with no Not now', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    host.preflight.mockResolvedValue([{ code: 'cli_missing', level: 'refusal' }]);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(host.preflight).toHaveBeenCalled());
    expect(startButton()).toBeDisabled();
    expect(cardTitle()).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
  });

  describe('with text in the box', () => {
    const started = { kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } } as const;

    it('starts the coordinator with the picks and types the text into it as its first message', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      const queue = fakeQueue();
      queue.bridge.type.mockResolvedValue({ kind: 'queued', id: REC, agentName: 'Coordinator', reason: 'needs_you' });
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
      await userEvent.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
      await userEvent.type(box(), 'What waits on me?');
      expect(queue.bridge.type).not.toHaveBeenCalled();
      await userEvent.click(startButton());
      await runs();
      expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pick: expect.objectContaining({ effort: 'high' }) }));
      expect(host.launch).toHaveBeenCalledOnce();
      /* To the session the launch answered with, once, after the launch. */
      expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What waits on me?' });
      expect(host.launch.mock.invocationCallOrder[0]).toBeLessThan(queue.bridge.type.mock.invocationCallOrder[0]);
      expect(box()).toHaveValue('');
      expect(send()).toBeVisible();
    });

    it('starts on Enter in the box, as a click on Start the coordinator does', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      const queue = fakeQueue();
      queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: 'Coordinator', state: 'typed' });
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), 'What waits on me?{Enter}');
      await runs();
      expect(startCoordinator).toHaveBeenCalledOnce();
      expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What waits on me?' });
    });

    it('starts nothing on Enter in an empty box', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(none);
      renderWith(fakeQueue());
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), '{Enter}');
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(startCoordinator).not.toHaveBeenCalled();
      expect(host.launch).not.toHaveBeenCalled();
      expect(startButton()).toBeEnabled();
    });

    it('starts with an empty box and types nothing', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      const queue = fakeQueue();
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      await runs();
      expect(host.launch).toHaveBeenCalledOnce();
      expect(queue.bridge.type).not.toHaveBeenCalled();
    });

    it('keeps the text in the box and types nothing when the launch starts no coordinator', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(none);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      host.launch.mockResolvedValue({ ok: false, refusal: { code: 'go_refused', go: 'go_cancelled' } });
      const queue = fakeQueue();
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), 'What waits on me?');
      await userEvent.click(startButton());
      expect(await screen.findByText('This start was cancelled.')).toBeVisible();
      expect(box()).toHaveValue('What waits on me?');
      expect(queue.bridge.type).not.toHaveBeenCalled();
      expect(startButton()).toBeVisible();
      /* The Composer's own error, in its menu, says the coordinator didn't start. */
      await userEvent.click(screen.getByRole('button', { name: 'Add context' }));
      expect(await screen.findByText('Couldn’t start the coordinator. Try again.')).toBeVisible();
    });

    it('keeps the text and types nothing at a warning first seen at the launch, until Start anyway', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'checks', checks: [warning] } }).mockResolvedValue(success);
      const queue = fakeQueue();
      queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: 'Coordinator', state: 'typed' });
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), 'What waits on me?');
      await userEvent.click(startButton());
      const anyway = await screen.findByRole('button', { name: 'Start anyway' });
      expect(box()).toHaveValue('What waits on me?');
      expect(queue.bridge.type).not.toHaveBeenCalled();
      await waitFor(() => expect(anyway).toBeEnabled());
      await userEvent.click(anyway);
      await runs();
      expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What waits on me?' });
      expect(box()).toHaveValue('');
    });

    it('keeps the text for Send when another window started the coordinator first', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue({ kind: 'running' });
      const queue = fakeQueue();
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), 'What waits on me?');
      await userEvent.click(startButton());
      await runs();
      expect(host.launch).not.toHaveBeenCalled();
      expect(queue.bridge.type).not.toHaveBeenCalled();
      expect(box()).toHaveValue('What waits on me?');
      expect(send()).toBeEnabled();
      /* The running coordinator's composer shows no note of the start. */
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('turns Start the coordinator off after a failed setup, whose note offers Retry', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(none);
      vi.mocked(startCoordinator).mockResolvedValue({ kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } });
      host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'setup_failed', output: '', timedOut: false } });
      renderWith(fakeQueue());
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.click(startButton());
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeVisible();
      expect(startButton()).toBeDisabled();
    });

    it('keeps the text in the box, with its line, when the new coordinator can’t take it', async () => {
      vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
      vi.mocked(startCoordinator).mockResolvedValue(started);
      const queue = fakeQueue();
      queue.bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'command' });
      renderWith(queue);
      await waitFor(() => expect(startButton()).toBeEnabled());
      await userEvent.type(box(), '/status');
      await userEvent.click(startButton());
      await runs();
      expect(box()).toHaveValue('/status');
      expect(footLine()).not.toBeEmptyDOMElement();
    });
  });
});

it("keeps an ended coordinator's replies over the start card", async () => {
  vi.mocked(readCoordinator).mockResolvedValue({ ...none, replies: [reply] });
  render(<CoordinatorPanel {...props} />);
  expect(await screen.findByText('No coordinator yet.')).toBeVisible();
  const lines = screen.getByRole('list', { name: 'Messages' });
  expect(within(lines).getByText('Two items wait on review.')).toBeVisible();
  expect(lines.compareDocumentPosition(cardTitle()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

describe("the ended coordinator's Chat on its page", () => {
  const ended = agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', group: 'ended', state: 'done',
    launched_at: '2026-12-04T11:00:00Z', launch_seq: 2, line_code: null });
  const prompt = 'What is left on the retry?';

  function page(listed: InboxSnapshot, route: WorkspaceRoute) {
    const windowAsks = { ...asksState, answer: vi.fn(), undoRuleSave: vi.fn(), snapshot: listed, subscribeStoreMoved: followStoreMoves,
      followPart: vi.fn(() => () => {}) };
    const load = { snapshot: listed, loading: false, failed: false, stale: false, live: true, syncedAt: null, retry: vi.fn() };
    return <CoordinatorPage {...props} route={route} active focused onOpenHarness={vi.fn()} onBack={vi.fn()} onOutcome={vi.fn()}
      inbox={{ windowAsks, load, latest: [], asks: [], answer: windowAsks.answer }} />;
  }

  beforeEach(() => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    host.agentStatus.mockResolvedValue({ hosted: null, starting: false, restarted: true });
  });

  it.each(['claude_code', 'codex_tab'] as const)('shows the saved %s prompt on a Terminal link and on Open Chat', async harness => {
    const listed = snapshot({ sessions: [{ ...ended, harness }] });
    history({ events: [{ ...prompted(3, '2026-12-04T11:01:00Z', prompt, harness), partial_fields: ['prompt'] }] });
    render(page(listed, { kind: 'coordinator', projectId: 'p1', section: 'terminal' }));
    const checkChat = async () => {
      await waitFor(() => expect(screen.getByText(prompt)).toBeVisible());
      expect(useSessionEvents).toHaveBeenLastCalledWith('coord-1', { active: true, recordsDeleted: false, store: listed });
      expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
      expect(screen.getByText('Showing the first 8,192 characters of this prompt.')).toBeVisible();
      expect(startButton()).toBeVisible();
      expect(screen.getByPlaceholderText('Send starts the coordinator for alpha')).toBeVisible();
    };
    await checkChat();
    await userEvent.click(screen.getByRole('tab', { name: 'Terminal' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open Chat' }));
    await checkChat();
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it('drops the old history as soon as another coordinator owns the project, before its row arrives', async () => {
    const route: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1' };
    history({ events: [prompted(3, '2026-12-04T11:01:00Z', prompt)] });
    const view = render(page(snapshot({ sessions: [ended] }), route));
    expect(await screen.findByText(prompt)).toBeVisible();
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: { ...running.coordinator!, session_id: 'coord-2' } });
    act(() => storeMoved?.());
    await waitFor(() => expect(screen.queryByText(prompt)).toBeNull());
    expect(screen.getByPlaceholderText('Ask the coordinator')).toBeVisible();
    const replacement = agent('coord-2', null, { flow_agent: 'coordinator' });
    history({ events: [{ ...prompted(5, '2026-12-04T11:06:00Z', 'Another prompt'), session_id: 'coord-2', partial_fields: ['prompt'] }] });
    view.rerender(page(snapshot({ sessions: [ended, replacement] }), route));
    expect(screen.getByText('Another prompt')).toBeVisible();
    expect(useSessionEvents).toHaveBeenLastCalledWith('coord-2', expect.objectContaining({ active: true }));
    expect(screen.getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  it('keeps the start card without reading deleted history', async () => {
    render(page(snapshot({ sessions: [{ ...ended, records_deleted: true }] }), { kind: 'coordinator', projectId: 'p1' }));
    expect(await screen.findByText('No coordinator yet.')).toBeVisible();
    expect(useSessionEvents).not.toHaveBeenCalled();
  });
});

describe("the coordinator's rule request", () => {
  const request = ask('rule/1', { kind: 'rule_proposal', session_id: 'coord-1', agent_name: 'alpha coordinator', summary: 'Remember a rule',
    answerable_in: ['inbox'], storeEpoch: 1, rules: [{ slot: 'rules', rule_kind: 'always', text: 'Log retries.', quote: 'please log each retry',
      quote_turn_id: 't1', scope: 'project', replaces: null, learned_by_anton: false }] });
  const lead = (fields: Partial<InboxAgent> = {}) => agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', ...fields });
  const partFollow = vi.fn(() => () => {});
  /* The asks' stream with these agents, whose answer and Undo the test reads. */
  function withRules(sessions: InboxAgent[]) {
    const answer = vi.fn().mockResolvedValue(undefined);
    const undoRuleSave = vi.fn().mockResolvedValue(undefined);
    const inbox = snapshot({ sessions });
    vi.mocked(useFactoryAsks).mockImplementation(() => ({
      ...asksState, loading: false, answer, undoRuleSave, syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(),
      followUsage: vi.fn(() => () => {}), snapshot: inbox, live: true, epoch: inbox.epoch, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves, followPart: partFollow,
    }));
    return { answer, undoRuleSave };
  }

  it("shows the rule's text with Save and Drop in the chat, and answers it there", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    asksState.asks = [request];
    const { answer } = withRules([lead()]);
    const onOpenMemories = vi.fn();
    render(<CoordinatorPanel {...props} onOpenMemories={onOpenMemories} />);
    const card = within((await screen.findByRole('heading', { name: 'Coordinator wants to remember 1 rule' })).closest('article')!);
    expect(card.getByText('Log retries.')).toBeVisible();
    /* The card names the project's repositories, so the chat asks the store for them. */
    expect(useFollowPart).toHaveBeenLastCalledWith(partFollow, 'repositories', true);
    expect(card.getByRole('button', { name: 'Drop all' })).toBeEnabled();
    expect(card.queryByText(/has ended/)).toBeNull();
    /* One card, and the chat doesn't read as empty over it. */
    expect(screen.getAllByRole('article')).toHaveLength(1);
    expect(screen.queryByText('No messages yet.')).toBeNull();
    await userEvent.click(card.getByRole('button', { name: 'Edit rules in Memories' }));
    expect(onOpenMemories).toHaveBeenCalledOnce();
    await userEvent.click(card.getByRole('button', { name: 'Save selected' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('rule/1', { items: [{ index: 0, decision: 'save' }] });
  });

  it('offers Undo after a save while it holds, and shows nothing of a save it no longer holds', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const saved = { ...request, state: 'answered' as const, answered_at: new Date().toISOString(),
      rules: [{ ...request.rules![0], decision: 'save' as const }] };
    asksState.asks = [{ ...saved, undoAvailable: true }];
    const { undoRuleSave } = withRules([lead()]);
    const view = render(<CoordinatorPanel {...props} />);
    const undo = await screen.findByRole('button', { name: /^Undo/ });
    expect(undo.closest('[role="status"]')).toHaveTextContent('Rule saved. Log retries. (This project)');
    expect(screen.queryByText('No messages yet.')).toBeNull();
    await userEvent.click(undo);
    expect(undoRuleSave).toHaveBeenCalledExactlyOnceWith('rule/1');
    view.unmount();
    asksState.asks = [saved];
    withRules([lead()]);
    render(<CoordinatorPanel {...props} />);
    await runs();
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull();
  });

  it('keeps the request after its coordinator ended, and leaves out other agents’, other projects’ and an earlier store’s', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    const other = (id: string, fields: Partial<FactoryAsk>) => ({ ...request, ask_id: id, rules: [{ ...request.rules![0], text: id }], ...fields });
    asksState.asks = [request, other('from build', { session_id: 'b1' }), other('from p2', { project_id: 'p2' }), other('from epoch 0', { storeEpoch: 0 })];
    withRules([lead({ group: 'ended', state: 'done' }), agent('b1', workItemUuid(1))]);
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByText('Coordinator has ended. You can still review these rules.')).toBeVisible();
    expect(screen.getByText('Log retries.')).toBeVisible();
    expect(screen.queryByText(/^from /, { selector: '.factory-rule-item *' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Save selected' })).toHaveLength(1);
  });
});

/* A coordinator proposed the agent that a hand-off waits to start. The hand-off's
   own card shows elsewhere, and the proposal's Start here answers it. */
describe("the coordinator's proposal of a later agent", () => {
  it("starts through the open hand-off, and asks the store for its work item's repositories", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const proposal = { flow_agent: 'build' as const, harness: 'claude_code' as const, launch_mode: 'own_login' as const, model: null, effort: null, ultracode: false,
      start_line: 'Build the export.', proposed_by_session_id: 'coord-1', proposed_by_name: 'alpha coordinator' };
    const next = ask('next', { kind: 'next_agent', session_id: 'plan-1', work_item_id: workItemUuid(12), opened_seq: 12, storeEpoch: 1,
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, proposal: { ...proposal, proposed_by_session_id: null, proposed_by_name: null } });
    asksState.asks = [ask('proposed', { kind: 'next_agent', session_id: 'coord-1', work_item_id: workItemUuid(12), opened_seq: 30, storeEpoch: 1, proposal }), next];
    host.readPermission.mockResolvedValue(null);
    host.previewWorktree.mockResolvedValue({ kind: 'unreachable' });
    host.checkBranch.mockResolvedValue({ ok: false, error: 'unavailable' });
    host.heldSetup.mockResolvedValue(null);
    const followPart = vi.fn(() => () => {});
    const inbox = snapshot({ sessions: [agent('coord-1', null, { flow_agent: 'coordinator' })], work_items: [workItem(12)] });
    vi.mocked(useFactoryAsks).mockImplementation(() => ({
      ...asksState, loading: false, answer: vi.fn(), undoRuleSave: vi.fn(), snapshot: inbox, syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() },
      streamOpens: 0, retry: vi.fn(), followUsage: vi.fn(() => () => {}), followPart, live: true, epoch: inbox.epoch, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves,
    }));
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(document.querySelector('[data-factory-ask="proposed"]')).not.toBeNull());
    expect(useFollowPart).toHaveBeenLastCalledWith(followPart, 'repositories', true);
    expect(document.querySelector('[data-factory-ask="next"]')).toBeNull();
    expect(screen.queryByText('Start turns on once the work item’s current agent hands off to Build.')).toBeNull();
  });
});

/* The checks the sign-off shows of the next agent's start read its work
   item's repositories, which a lean read leaves out. */
it("asks the store for the repositories while a sign-off in its chat starts the next agent", async () => {
  vi.mocked(readCoordinator).mockResolvedValue(running);
  asksState.asks = [ask('sign-off', { kind: 'sign_off', session_id: 'coord-1', opened_seq: 7,
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: true,
      then: { next_agent: 'build', goes_on: null, next_pick: null, send_back_to: 'start_work' } } })];
  render(<CoordinatorPanel {...props} />);
  expect(await screen.findByRole('button', { name: 'Start build' })).toBeVisible();
  expect(useFollowPart).toHaveBeenLastCalledWith(expect.any(Function), 'repositories', true);
});

describe("the coordinator's change card", () => {
  const LOGIN = workItemUuid(12);
  const raise = {
    action: 'set_priority', work_item_id: LOGIN, target_id: null, target_title: null, value: 2, before: null, reason: 'It blocks the release.',
    selected: true, title: 'Fix the flaky login test', outcome: null, refusal: null, undo: false,
  } as const;
  const change = ask('change/1', { kind: 'work_item_change', session_id: 'coord-1', agent_name: 'alpha coordinator', summary: 'Plan',
    answerable_in: ['inbox'], changes: [raise] });
  /* The asks' stream with this snapshot, whose answer the test reads. */
  function withChangeCard(sessions: InboxAgent[]) {
    const answer = vi.fn().mockResolvedValue(undefined);
    const inbox = snapshot({ sessions, work_items: [workItem(12, { title: 'Fix the flaky login test', priority: 3 })] });
    vi.mocked(useFactoryAsks).mockImplementation(() => ({
      ...asksState, loading: false, answer, undoRuleSave: vi.fn(), syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(),
      followUsage: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}), snapshot: inbox, live: true, epoch: inbox.epoch, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves,
    }));
    return answer;
  }

  it("shows the card in the chat, apart from the coordinator's own asks, and answers it there", async () => {
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply] });
    asksState.asks = [change];
    const answer = withChangeCard([agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator' })]);
    render(<CoordinatorPanel {...props} />);
    const card = await screen.findByRole('group', { name: 'Changes the coordinator proposes' });
    expect(within(card).getByRole('checkbox', { name: 'Make Fix the flaky login test high priority' })).toBeChecked();
    expect(within(card).queryByText('The coordinator ended. You can still apply these changes.')).toBeNull();
    /* No ask card of its own, and the card follows the coordinator's lines. */
    expect(screen.queryByRole('heading', { name: 'Plan' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Messages' }).compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(within(card).getByRole('button', { name: 'Apply selected' }));
    expect(answer).toHaveBeenCalledExactlyOnceWith('change/1', { items: [{ index: 0, apply: true }] });
  });

  it('keeps the card after its coordinator ended, under its lines and over the start card, with the ended line', async () => {
    vi.mocked(readCoordinator).mockResolvedValue({ ...none, replies: [reply] });
    asksState.asks = [change];
    withChangeCard([agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', group: 'ended', state: 'done' })]);
    render(<CoordinatorPanel {...props} />);
    const card = await screen.findByRole('group', { name: 'Changes the coordinator proposes' });
    expect(within(card).getByText('The coordinator ended. You can still apply these changes.')).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Apply selected' })).toHaveTextContent('Apply selected⌘↵');
    const start = cardTitle()!;
    const lines = screen.getByRole('list', { name: 'Messages' });
    expect(lines.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says the coordinator ended once the panel reads no coordinator, while the snapshot still lists it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    asksState.asks = [change];
    withChangeCard([agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator' })]);
    render(<CoordinatorPanel {...props} />);
    const card = await screen.findByRole('group', { name: 'Changes the coordinator proposes' });
    expect(within(card).getByText('The coordinator ended. You can still apply these changes.')).toBeVisible();
  });

  it("leaves out another project's card", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    asksState.asks = [{ ...change, project_id: 'p2' }];
    withChangeCard([]);
    render(<CoordinatorPanel {...props} />);
    await runs();
    expect(screen.queryByRole('group', { name: 'Changes the coordinator proposes' })).toBeNull();
  });
});

describe('with a running coordinator', () => {
  /* A bring runs for the project, as on entering Factory: the box sends
     nothing until it ends. */
  it('sends nothing while a bring runs for the project', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    render(<CoordinatorPanel {...props} />);
    await runs();
    fireEvent.change(box(), { target: { value: 'What is next?' } });
    expect(send()).toBeEnabled();
    let finish!: () => void;
    act(() => { void startAsCoordinatorBring('p1', () => new Promise(resolve => { finish = () => resolve(null); })); });
    onTestFinished(() => finish?.());
    expect(send()).toBeDisabled();
    await act(async () => finish());
    await waitFor(() => expect(send()).toBeEnabled());
  });

  it('shows the agents it started, its replies and its own asks, and opens its Terminal from its card', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    asksState.asks = [
      ask('own', { session_id: 'coord-1', agent_name: 'alpha coordinator', summary: 'Merge the two drafts?' }),
      ask('other', { session_id: 'build-2', summary: 'Another agent asks' }),
    ];
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply], started: [started] });
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByRole('heading', { name: 'Merge the two drafts?' })).toBeVisible();
    expect(cardTitle()).toBeNull();
    expect(screen.queryByText('No coordinator yet.')).toBeNull();
    const messages = within(screen.getByRole('list', { name: 'Messages' }));
    const [first, second] = messages.getAllByRole('listitem');
    expect(first).toHaveTextContent('Started Review on Add retry to the sync job, after your approval');
    expect(within(second).getByText('Review queue')).toBeVisible();
    expect(within(second).getByText('Two items wait on review.')).toBeVisible();
    expect(within(second).getByText('Coordinator')).toBeVisible();
    /* The time element holds the time alone, after the sender's name, as the full date and time every Factory hover shows. */
    const time = second.querySelector('time')!;
    expect(time).toHaveAttribute('dateTime', reply.sent_at);
    expect(time.textContent).toMatch(new RegExp(`^Friday, December 4, 2026(?:,| at) ${clock(reply.sent_at)}$`));
    expect(within(second).getByTitle('alpha coordinator · ' + time.textContent)).toBeVisible();
    expect(second.querySelector('.sr-only')?.textContent?.trim()).toBe('alpha coordinator ' + time.textContent);
    expect(screen.queryByText('No messages yet.')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Merge the two drafts?' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Another agent asks' })).toBeNull();
    /* Its card's Open Terminal opens the coordinator's Terminal, not its page's default section. */
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('coord-1', 'p1');
    expect(openFactoryAgentPage).not.toHaveBeenCalled();
  });

  it('shows its own Claude Code plan in full, named by its kind, with no way to open the agent from its card', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    asksState.asks = [{
      ...ask('plan'), kind: 'plan_review', source: 'hook', harness: 'claude_code', handoff: null, session_id: 'coord-1',
      work_item_id: null, agent_name: 'alpha coordinator', state: 'open', summary: 'ExitPlanMode', answerable_in: ['inbox', 'tab'],
      plan: '## Merge the two drafts\n\n- Keep the newer title.',
    }];
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByRole('heading', { name: 'Approve Coordinator’s plan?' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Plan approval' })).toHaveTextContent('Keep the newer title.');
    expect(screen.getByRole('button', { name: 'Keep planning' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Open the agent' })).toBeNull();
    expect(screen.queryByText(/alpha coordinator ·/)).toBeNull();
  });

  it("shows its own request to end with a coordinator's lines, not a work item agent's", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    vi.mocked(readCloseCheck).mockResolvedValue({
      session_id: 'coord-1', name: 'alpha coordinator', open_asks: [], running_turn: false, background_tasks: 0,
      recurring_crons: 0, pending_wakeups: 0, closes_question: false,
    });
    asksState.asks = [{
      ...ask('close'), kind: 'session_close', session_id: 'coord-1', work_item_id: null, agent_name: 'alpha coordinator',
      state: 'open', summary: 'End Coordinator?', answerable_in: ['inbox'],
    }];
    render(<CoordinatorPanel {...props} />);
    const region = await screen.findByRole('region', { name: /End agent$/ });
    const tray = within(region);
    await waitFor(() => expect(tray.getByRole('button', { name: 'End agent' })).toBeEnabled());
    expect(readCloseCheck).toHaveBeenCalledWith('coord-1', expect.any(AbortSignal));
    expect(tray.queryByText(/this work item/)).toBeNull();
    expect(tray.queryByText(/The work item keeps going/)).toBeNull();
    expect(tray.getByText('It stops now, without writing a note.')).toBeVisible();
    expect(tray.getByText('Its project’s work items keep going. You can start a new coordinator from the coordinator’s panel.')).toBeVisible();
    expect(tray.getByRole('heading', { name: 'End Coordinator?' })).toBeVisible();
    expect(region).toHaveAccessibleName('Coordinator · End agent');
  });

  it("shows a question on its own findings page and opens the page at the item's line", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    asksState.asks = [{
      ...ask('pq'), kind: 'question', grant: null, session_id: 'coord-1', work_item_id: null, agent_name: 'alpha coordinator',
      state: 'open', summary: 'Ship both parts together?', answerable_in: ['inbox'],
      questions: [{ text: 'Ship both parts together?', options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 7, item_key: 'q1', page_title: 'Release plan',
    }];
    const onOpenPage = vi.fn();
    render(<CoordinatorPanel {...props} onOpenPage={onOpenPage} />);
    expect(await screen.findByText(/^From the finding Release plan · Needs your word/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open the finding' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'pg_plan', title: 'Release plan', line: 7 }));
  });

  it("answers a page question left by a coordinator that ended, and leaves out another project's and one on a work item", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    const left = (id: string, fields: Partial<FactoryAsk> = {}): FactoryAsk => ({
      ...ask(id), kind: 'question', grant: null, session_id: 'coord-ended', work_item_id: null, state: 'open', summary: `Question ${id}?`,
      answerable_in: ['inbox'], questions: [{ text: `Question ${id}?`, options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 7, item_key: 'q1', page_title: 'Release plan', ...fields });
    asksState.asks = [left('mine'), left('other', { project_id: 'p-other' }), left('item', { work_item_id: 'w1' }),
      left('answered', { state: 'answered' })];
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByRole('heading', { name: 'Question mine?' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Your answer' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Answer' })).toBeVisible();
    for (const id of ['other', 'item', 'answered']) expect(screen.queryByText(`Question ${id}?`)).toBeNull();
  });

  it("shows an Anton coordinator's question as its own Anton card, and answers it on Anton's route with no Inbox source", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    /* As cowork-server's anton_stream adapter opens a coordinator's
       question: on no work item, on the chat whose conversation is the session. */
    asksState.asks = [ask('anton-coord', {
      kind: 'question', source: 'anton_stream', harness: 'anton', session_id: 'coord-1', work_item_id: null,
      agent_name: 'alpha coordinator', conversation_id: 'coord-1', question_id: 'ask:1', summary: 'Which database?',
      expiry_effect: 'model_told',
      questions: [{ text: 'Which database?', multi_select: false, is_other: false, options: [
        { label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
    })];
    const answer = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useFactoryAsks).mockImplementation(() => ({
      ...asksState, loading: false, answer, undoRuleSave: vi.fn(), snapshot: null, syncedAt: null, fileRead: 0, libraryWrites: { workItems: new Map(), pages: new Map() }, streamOpens: 0, retry: vi.fn(),
      followUsage: vi.fn(() => () => {}), followPart: vi.fn(() => () => {}), live: false, epoch: undefined, workItemChanges: new WorkItemFrameCounter(),
      subscribeStoreMoved: followStoreMoves,
    }));
    render(<CoordinatorPanel {...props} />);
    expect(await screen.findByRole('heading', { name: 'Anton asks: Which database?' })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Postgres' }));
    /* The panel passes no source, so the sidecar records the answer as given in the tab. */
    expect(answer).toHaveBeenCalledExactlyOnceWith('anton-coord', { answers: [{ index: 0, values: ['pg'], text: null }] });
  });

  it('runs no launch checks, memory reading or project read while it runs, and reads again when the store moves', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    render(<CoordinatorPanel {...props} />);
    await runs();
    expect(host.preflight).not.toHaveBeenCalled();
    expect(host.readMemory).not.toHaveBeenCalled();
    expect(fetchProject).not.toHaveBeenCalled();
    expect(useFactoryInbox).not.toHaveBeenCalled();
    expect(readCoordinator).toHaveBeenCalledOnce();
    act(() => storeMoved?.());
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledTimes(2));
  });

  /* A kept page that doesn't show sends no read of its own while the store
     moves, and reads once when it shows again. */
  it('reads nothing while its kept page is hidden, and reads once when it shows again', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const panel = (shown: boolean) => <WorkspaceViewShownContext.Provider value={shown}><CoordinatorPanel {...props} /></WorkspaceViewShownContext.Provider>;
    const view = render(panel(true));
    await runs();
    expect(readCoordinator).toHaveBeenCalledOnce();
    view.rerender(panel(false));
    act(() => { storeMoved?.(); storeMoved?.(); storeMoved?.(); });
    await act(async () => {});
    expect(readCoordinator).toHaveBeenCalledOnce();
    view.rerender(panel(true));
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(readCoordinator).toHaveBeenCalledTimes(2);
    view.rerender(panel(true));
    await act(async () => {});
    expect(readCoordinator).toHaveBeenCalledTimes(2);
  });

  it('shows its harness as words with no menu, its model and effort turned off, and says why', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    /* The coordinator's row names the Claude path it runs on. */
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator' })] }));
    render(<CoordinatorPanel {...props} />);
    const why = await screen.findByText('Coordinator keeps its model and effort while it runs.');
    expect(why).toBeVisible();
    expect(box().compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const harness = screen.getByText('Claude · your sign-in');
    expect(harness).toBeVisible();
    expect(harness.closest('button, [role="combobox"]')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Agents/ })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Effort' })).toBeDisabled();
    expect(send()).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
  });

  it.each([
    ['mindshub', 'Claude · MindsHub'],
    ['own_login', 'Claude · your sign-in'],
    [null, 'Claude'],
  ] as const)('names the Claude path its row says it runs on, %s, and no path where the row names none', async (launchMode, name) => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, {
      name: 'alpha coordinator', flow_agent: 'coordinator', pick: { launch_mode: launchMode, model: 'claude-opus-5-5', effort: 'high' },
    })] }));
    render(<CoordinatorPanel {...props} />);
    await screen.findByText('Coordinator keeps its model and effort while it runs.');
    await waitFor(() => expect(document.querySelector('.harness-menu-trigger [title]')).toHaveTextContent(new RegExp(`^${name}$`)));
  });

  /* The panel's own pick, which the row's replaces once it loads, may name a
     path the coordinator doesn't run on. */
  it('names no Claude path before its row loads', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [] }));
    render(<CoordinatorPanel {...props} />);
    await screen.findByText('Coordinator keeps its model and effort while it runs.');
    expect(document.querySelector('.harness-menu-trigger [title]')).toHaveTextContent(/^Claude$/);
  });

  it.each(['stopped', 'interrupted', 'failed', 'done'] as const)('says nothing about running picks once it is %s', async state => {
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: { ...running.coordinator!, state } });
    render(<CoordinatorPanel {...props} />);
    await screen.findByText('No messages yet.');
    expect(screen.queryByText('Coordinator keeps its model and effort while it runs.')).toBeNull();
  });

  it('shows the picks it runs on, from its row, in place of the panel’s own', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator',
      pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false } })] }));
    render(<CoordinatorPanel {...props} />);
    await runs();
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model).toBeDisabled();
    expect(model).toHaveTextContent('Opus 5.5');
    expect(screen.getByRole('button', { name: 'Effort' })).toHaveTextContent('High');
  });

  it('links a quote taken from its messages back to it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply] });
    render(<div data-factory-key-view=""><CoordinatorPanel {...props} /></div>);
    window.getSelection()!.selectAllChildren(await screen.findByText('Two items wait on review.'));
    expect(captureSelection()).toEqual({
      quote: 'Two items wait on review.', origin: { page_id: null, session_id: 'coord-1', url: null, line: null }, sourceLabel: 'From Coordinator’s chat',
    });
  });

  it("draws its picks as Cowork's own composer pills", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    render(<CoordinatorPanel {...props} />);
    await runs();
    const picks = [document.querySelector('.harness-menu-trigger')!, screen.getByRole('combobox', { name: 'Model' }), screen.getByRole('button', { name: 'Effort' })];
    for (const pick of picks) expect(pick).toHaveClass('meta-pill');
    expect(picks[1]).not.toHaveClass('border');
  });

  it("copies a message with its subject, and keeps only the newest reply's Copy in view", async () => {
    const copied = vi.mocked(copyText).mockResolvedValue(true);
    const later = { ...reply, id: 'later', subject: '', body: 'Both are **merged**.', sent_at: '2026-12-04T11:09:00Z' };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply, later], started: [started] });
    render(<CoordinatorPanel {...props} />);
    const copies = await screen.findAllByRole('button', { name: 'Copy response' });
    /* The line for a started agent is no reply, so it has no Copy. */
    expect(copies).toHaveLength(2);
    expect(copies.map(copy => copy.closest('.turn-actions')!.classList.contains('is-last'))).toEqual([false, true]);
    for (const copy of copies) expect(copy.closest('.answer-turn')).not.toBeNull();
    await userEvent.click(copies[0]);
    expect(copied).toHaveBeenLastCalledWith('Review queue\n\nTwo items wait on review.');
    await userEvent.click(copies[1]);
    expect(copied).toHaveBeenLastCalledWith('Both are **merged**.');
  });

  describe('what its session shows', () => {
    const coordinatorRow = (harness: 'claude_code' | 'codex_tab') => snapshot({ sessions: [agent('coord-1', null, {
      name: 'alpha coordinator', flow_agent: 'coordinator', harness,
    })] });
    /* Each row of the messages area, as its first words. */
    const rows = () => [...screen.getByRole('list', { name: 'Messages' }).children].map(row => row.textContent ?? '');

    it("lists a Claude Code coordinator's prompts, tool steps with their output and answers, in time order with its own lines", async () => {
      vi.mocked(readCoordinator).mockResolvedValue({ ...running, started: [started], replies: [reply] });
      const inbox = coordinatorRow('claude_code');
      withInbox(inbox);
      history({ events: [
        prompted(1, '2026-12-04T11:01:00Z', 'What’s left on the sync job retry?'),
        stepped(2, '2026-12-04T11:02:00Z', { input: { command: 'cowork factory items' }, output: 'Add retry to the sync job: Build' }),
        answered(3, '2026-12-04T11:03:00Z', 'Add retry to the sync job is in Build.'),
        prompted(4, '2026-12-04T11:06:00Z', 'Start its review.'),
      ] });
      render(<CoordinatorPanel {...props} />);
      await waitFor(() => expect(rows()).toHaveLength(4));
      /* The first turn, the agent it started at 11:04, its message at 11:05, then the later prompt. */
      expect(rows()[0]).toContain('What’s left on the sync job retry?');
      expect(rows()[0]).toContain('cowork factory items');
      expect(rows()[0]).toContain('Add retry to the sync job is in Build.');
      expect(rows()[1]).toContain('Started Review on Add retry to the sync job');
      expect(rows()[2]).toContain('Two items wait on review.');
      expect(rows()[3]).toContain('Start its review.');
      const answer = screen.getByRole('article', { name: 'Coordinator’s reply' });
      expect(answer).toHaveTextContent('Add retry to the sync job is in Build.');
      /* Its message came after its answer, so the message's Copy is the one in view. */
      const copies = screen.getAllByRole('button', { name: 'Copy response' });
      expect(answer).toContainElement(copies[0]);
      expect(copies.map(copy => copy.closest('.turn-actions')!.classList.contains('is-last'))).toEqual([false, true]);
      /* The coordinator's name sits over its answer, as over its message. */
      expect(answer.previousElementSibling).toHaveTextContent(/^Coordinator$/);
      /* A step opens on its output, as on an agent's Chat. */
      expect(screen.queryByText('Add retry to the sync job: Build')).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: /cowork factory items/ }));
      expect(screen.getByText('Add retry to the sync job: Build')).toBeVisible();
      expect(useSessionEvents).toHaveBeenLastCalledWith('coord-1', { active: true, recordsDeleted: false, store: inbox });
      expect(screen.queryByText('No messages yet.')).toBeNull();
    });

    it("lists a Codex coordinator's prompts and steps, and says its replies show in its terminal", async () => {
      vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: { ...running.coordinator!, harness: 'codex_tab' } });
      withInbox(coordinatorRow('codex_tab'));
      history({ events: [
        prompted(1, '2026-12-04T11:01:00Z', 'Which items are blocked?', 'codex_tab'),
        stepped(2, '2026-12-04T11:02:00Z', { tool_name: 'exec_command', input: { command: 'cowork factory items' }, output: 'none blocked' }, 'codex_tab'),
        answered(3, '2026-12-04T11:03:00Z', null, 'codex_tab'),
      ] });
      render(<CoordinatorPanel {...props} />);
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(rows()[0]).toContain('Which items are blocked?');
      expect(rows()[0]).toContain('cowork factory items');
      expect(rows()[0]).toContain('replies show in the terminal');
    });

    it('opens its Terminal from a note under an item the store cut', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      history({ events: [{ ...prompted(1, '2026-12-04T11:01:00Z', 'A long prompt'), partial_fields: ['prompt'] }] });
      render(<CoordinatorPanel {...props} />);
      await userEvent.click(await screen.findByRole('button', { name: 'Open Terminal' }));
      expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('coord-1');
    });

    it('says a first read failed, with Retry, and says nothing of no messages meanwhile', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      const retry = vi.fn();
      history({ loaded: false, error: true, retry });
      render(<CoordinatorPanel {...props} />);
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Couldn’t load this agent’s chat.');
      expect(screen.queryByText('No messages yet.')).toBeNull();
      await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
      expect(retry).toHaveBeenCalledOnce();
    });

    it('keeps the list, with no alert, when a later read fails', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      history({ error: true, events: [prompted(1, '2026-12-04T11:01:00Z', 'What’s left on the sync job retry?')] });
      render(<CoordinatorPanel {...props} />);
      await waitFor(() => expect(rows()).toHaveLength(1));
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('says nothing of no messages before the first read answers', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      history({ loaded: false });
      render(<CoordinatorPanel {...props} />);
      await waitFor(() => expect(useSessionEvents).toHaveBeenCalledWith('coord-1', expect.anything()));
      expect(screen.getByPlaceholderText('Ask the coordinator')).toBeVisible();
      expect(screen.queryByText('No messages yet.')).toBeNull();
    });

    it('shows a session that holds only its opening mark as no messages', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      history({ events: [{ ...sessionEvent(1, '2026-12-04T11:00:00Z'), kind: 'conversation.started', data: { opened_by: 'startup' } }] });
      render(<CoordinatorPanel {...props} />);
      expect(await screen.findByText('No messages yet.')).toBeVisible();
      expect(screen.queryByRole('list', { name: 'Messages' })).toBeNull();
    });

    it('reads no session events while its chat is not the section in view', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(running);
      withInbox(coordinatorRow('claude_code'));
      render(<CoordinatorPanel {...props} active={false} />);
      await runs();
      expect(useSessionEvents).toHaveBeenLastCalledWith('coord-1', expect.objectContaining({ active: false }));
    });
  });

  it('opens the Chat of a coordinator a Replace started with whose note it started from, and Open note opens that note', async () => {
    const from = { page_id: 'pg_note', version: 4, writer_name: 'coord-alpha', written_at: '2026-12-04T11:40:00Z' };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: { ...running.coordinator!, started_from: from } });
    const onOpenPage = vi.fn();
    render(<CoordinatorPanel {...props} onOpenPage={onOpenPage} />);
    const line = await screen.findByText(/^Started from coord-alpha’s note, written /);
    expect(line).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Open note' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'pg_note', projectId: 'p1', title: 'Note' });
  });

  it('draws no Started from line for a coordinator no Replace started', async () => {
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply] });
    render(<CoordinatorPanel {...props} onOpenPage={vi.fn()} />);
    expect(await screen.findByText('Two items wait on review.')).toBeVisible();
    expect(screen.queryByText(/^Started from /)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open note' })).toBeNull();
  });

  it('shows one card at most of the start card, the restart card and the replace card', async () => {
    const note = { page_id: 'n', version: 1, markdown: 'Next step', written_at: '2026-12-04T11:40:00Z',
      writer_name: 'alpha coordinator', writer_kind: 'session' as const, changed_since_stop: false };
    const stopped = { ...running.coordinator!, state: 'stopped' as const };
    const cards = () => ['Start a coordinator for alpha?', 'Restart the coordinator from its note?', 'Replace the coordinator?', 'Starting the new coordinator…']
      .filter(title => screen.queryByRole('heading', { name: title }));
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped,
      lifecycle: { ask_id: 'a', kind: 'coordinator_restart', stage: 'offer', session_id: stopped.session_id, note, stopped_at: note.written_at } });
    const restart = render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(cards()).toEqual(['Restart the coordinator from its note?']));
    restart.unmount();
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped, lifecycle: { ask_id: 'c', kind: 'coordinator_replace',
      stage: 'starting', session_id: stopped.session_id, note, stopped_at: note.written_at } });
    const starting = render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(cards()).toEqual(['Starting the new coordinator…']));
    starting.unmount();
    vi.mocked(readCoordinator).mockResolvedValue({ ...running,
      lifecycle: { ask_id: 'b', kind: 'coordinator_replace', stage: 'offer', session_id: running.coordinator!.session_id, note: null, stopped_at: null } });
    const replace = render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(cards()).toEqual(['Replace the coordinator?']));
    replace.unmount();
    vi.mocked(readCoordinator).mockResolvedValue(none);
    render(<CoordinatorPanel {...props} />);
    await waitFor(() => expect(cards()).toEqual(['Start a coordinator for alpha?']));
  });

  describe('its restart or replace card', () => {
    const note = { page_id: 'n', version: 1, markdown: 'Next step', written_at: '2026-12-04T11:40:00Z',
      writer_name: 'alpha coordinator', writer_kind: 'session' as const, changed_since_stop: false };
    const listed = snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', harness: 'claude_code' })] });
    const offer = (kind: CoordinatorLifecycle['kind']): FactoryCoordinator => {
      const restart = kind === 'coordinator_restart';
      return { ...running, coordinator: { ...running.coordinator!, state: restart ? 'stopped' : 'working' }, lifecycle: {
        ask_id: 'offer', kind, stage: 'offer', session_id: 'coord-1', note: restart ? note : null, stopped_at: restart ? note.written_at : null,
      } };
    };
    const card = async (kind: CoordinatorLifecycle['kind']) => (await screen.findByRole('heading', {
      name: kind === 'coordinator_restart' ? 'Restart the coordinator from its note?' : 'Replace the coordinator?',
    })).closest('section')!;

    it.each(['coordinator_restart', 'coordinator_replace'] as const)(
      'draws the %s card last, after the messages, an answered question, a rule card and a change card', async kind => {
        vi.mocked(readCoordinator).mockResolvedValue({ ...offer(kind), replies: [reply] });
        withInbox(listed);
        history({ events: [prompted(31, '2026-12-04T11:06:00Z', 'What waits on me?'), answered(32, '2026-12-04T11:07:00Z', 'Two reviews.')] });
        const own = { session_id: 'coord-1', agent_name: 'alpha coordinator', storeEpoch: listed.epoch };
        asksState.asks = [
          ask('question', { ...own, kind: 'question', summary: 'Which goes first?', state: 'answered', decision: 'The login test',
            questions: [{ text: 'Which goes first?', options: [], multi_select: false, is_other: true }] }),
          ask('rule', { ...own, kind: 'rule_proposal', summary: 'Remember this?', answerable_in: ['inbox'], rules: [{
            text: 'Run the tests first.', rule_kind: 'always', quote: 'run them first', quote_turn_id: 't1', slot: 'rules', scope: 'project',
            replaces: null, learned_by_anton: false }] }),
          ask('change', { ...own, kind: 'work_item_change', summary: 'Plan', answerable_in: ['inbox'], changes: [] }),
        ];
        render(<CoordinatorPanel {...props} />);
        const last = await card(kind);
        const before = [screen.getByRole('list', { name: 'Messages' }), screen.getByText('Which goes first?'), screen.getByText('Run the tests first.'),
          screen.getByRole('group', { name: 'Changes the coordinator proposes' })];
        for (const part of before) expect(part.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        /* Only the scroller's own reserved room follows it. */
        expect(last.nextElementSibling).toHaveClass('chat-scroller__reserve');
      });

    it.each([true, false])('says nothing of no messages beside its card, its session in the snapshot = %s', async inSnapshot => {
      vi.mocked(readCoordinator).mockResolvedValue(offer('coordinator_restart'));
      if (inSnapshot) withInbox(listed);
      render(<CoordinatorPanel {...props} />);
      expect(await card('coordinator_restart')).toBeVisible();
      expect(screen.queryByText('No messages yet.')).toBeNull();
    });

    it('says why Replace is offered, as its ask names it, and the general line when the ask names none', async () => {
      vi.mocked(readCoordinator).mockResolvedValue(offer('coordinator_replace'));
      const proposal = { harness: 'claude_code' as const, effort: null, flow_agent: 'coordinator' as const, launch_mode: 'own_login' as const, model: null,
        ultracode: false, start_line: '', replaces: 'coord-1', proposed_by_session_id: null, proposed_by_name: null };
      asksState.asks = [ask('offer', { kind: 'coordinator_replace', session_id: 'coord-1', proposal: { ...proposal, replace_reason: 'compacted' } })];
      const named = render(<CoordinatorPanel {...props} />);
      expect(await card('coordinator_replace')).toHaveTextContent('Its context filled up and was compacted.');
      expect(screen.queryByText('When it’s stuck or its context is full')).toBeNull();
      named.unmount();
      asksState.asks = [ask('offer', { kind: 'coordinator_replace', session_id: 'coord-1', proposal })];
      render(<CoordinatorPanel {...props} />);
      expect(await card('coordinator_replace')).toHaveTextContent('When it’s stuck or its context is full');
    });

    describe('in a chat the page kept', () => {
      let fake: FakeScrollBox;
      const log = () => screen.getByRole('log');
      const request = (more: Partial<WorkspaceRoute> = {}): WorkspaceRoute => ({ kind: 'coordinator', projectId: 'p1', section: 'chat', ...more });
      beforeEach(() => {
        fake = fakeScrollBox(el => el.getAttribute('role') === 'log');
        fake.height = 2000;
        fake.client = 600;
      });
      afterEach(() => { fake.restore(); });

      it('shows the end once for each open for a request, and stays where the user reads for anything else', async () => {
        vi.mocked(readCoordinator).mockResolvedValue({ ...running, replies: [reply] });
        const view = render(<CoordinatorPanel {...props} openedFor={null} />);
        await screen.findByText(reply.body);
        act(() => { fake.scrollReaderTo(log(), 1400); fake.scrollReaderTo(log(), 200); });

        /* The card arrives while the user reads further up. */
        vi.mocked(readCoordinator).mockResolvedValue({ ...offer('coordinator_restart'), replies: [reply] });
        act(() => { storeMoved?.(); });
        await card('coordinator_restart');
        expect(log().scrollTop).toBe(200);

        const first = request();
        view.rerender(<CoordinatorPanel {...props} openedFor={first} />);
        expect(log().scrollTop).toBe(1400);

        /* The user scrolls up again: neither a later render nor Back to the same step moves the chat. */
        act(() => fake.scrollReaderTo(log(), 300));
        view.rerender(<CoordinatorPanel {...props} openedFor={first} serverOnline={false} />);
        expect(log().scrollTop).toBe(300);
        view.rerender(<CoordinatorPanel {...props} openedFor={null} />);
        view.rerender(<CoordinatorPanel {...props} openedFor={first} />);
        expect(log().scrollTop).toBe(300);

        view.rerender(<CoordinatorPanel {...props} openedFor={request()} />);
        expect(log().scrollTop).toBe(1400);
      });

      it('leaves the chat where the user reads on Back and Forward between two opens for a request', async () => {
        vi.mocked(readCoordinator).mockResolvedValue({ ...offer('coordinator_restart'), replies: [reply] });
        const first = request();
        const view = render(<CoordinatorPanel {...props} openedFor={first} />);
        await card('coordinator_restart');
        const second = request();
        view.rerender(<CoordinatorPanel {...props} openedFor={second} />);
        expect(log().scrollTop).toBe(1400);
        act(() => fake.scrollReaderTo(log(), 300));
        /* Back gives the kept page the first open again, and Forward the second. */
        view.rerender(<CoordinatorPanel {...props} openedFor={first} />);
        expect(log().scrollTop).toBe(300);
        view.rerender(<CoordinatorPanel {...props} openedFor={second} />);
        expect(log().scrollTop).toBe(300);
      });
    });
  });

  it('types Send into its tab through the send queue, empties the box, and says how it went', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: 'alpha coordinator', state: 'next_step' });
    renderWith(queue);
    expect(await screen.findByText('No messages yet.')).toBeVisible();
    expect(screen.queryByRole('note')).toBeNull();
    await userEvent.type(box(), 'What is blocked?');
    await userEvent.click(send());
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What is blocked?' });
    expect(box()).toHaveValue('');
    expect(footLine()).toHaveTextContent('Coordinator reads it at its next step');
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    /* Desktop main types it; the panel writes nothing to the pty itself. */
    expect(host.write).not.toHaveBeenCalled();
  });

  it.each([false, true])('sends the user’s prompt once to a stopped coordinator, lifecycle available = %s', async available => {
    const note = { page_id: 'n', version: 1, markdown: 'Next step', written_at: '2026-12-04T11:40:00Z',
      writer_name: 'alpha coordinator', writer_kind: 'session' as const, changed_since_stop: false };
    const stopped = { ...running.coordinator!, state: 'stopped' as const };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped, ...(available && {
      lifecycle: { ask_id: 'a', kind: 'coordinator_restart', stage: 'offer', session_id: stopped.session_id, note, stopped_at: note.written_at },
    }) });
    host.previewStoppedAgent.mockResolvedValue({ revision: 'rev', coordinator: null, agent: {
      ...stopped, project_id: 'p1', flow_agent: 'coordinator', note,
    } });
    host.promptStoppedCoordinator.mockResolvedValue({ ok: true });
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: stopped.name, state: 'typed' });
    renderWith(queue);
    /* The Restart card stands in for "No messages yet." */
    await screen.findByText(available ? 'Restart the coordinator from its note?' : 'No messages yet.');
    await userEvent.type(box(), 'What is blocked?');
    await userEvent.click(send());
    await waitFor(() => expect(box()).toHaveValue(''));
    if (available) {
      expect(host.promptStoppedCoordinator).toHaveBeenCalledExactlyOnceWith(stopped.session_id, 'rev', 'What is blocked?');
      expect(queue.bridge.type).not.toHaveBeenCalled();
    } else {
      expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: stopped.session_id, box: 'dock', text: 'What is blocked?' });
    }
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('opens the requested terminal and keeps the unsent coordinator message in the composer', async () => {
    const stopped = { ...running.coordinator!, state: 'stopped' as const };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped, lifecycle: {
      ask_id: 'a', kind: 'coordinator_restart', stage: 'offer', session_id: stopped.session_id, note: null, stopped_at: stopped.launched_at,
    } });
    host.previewStoppedAgent.mockResolvedValue({ revision: 'r', coordinator: null, agent: {
      ...stopped, project_id: 'p1', flow_agent: 'coordinator', note: null,
    } });
    host.promptStoppedCoordinator.mockResolvedValue({ ok: false, reason: 'open_terminal', session_id: stopped.session_id });
    const queue = fakeQueue();
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'Which tasks are open?');
    await userEvent.click(send());
    await waitFor(() => expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith(stopped.session_id));
    expect(box()).toHaveValue('Which tasks are open?');
    expect(queue.bridge.type).not.toHaveBeenCalled();
    expect(footLine()).toBeEmptyDOMElement();
  });

  it('says why a message resumed no coordinator, and keeps it in the composer', async () => {
    const stopped = { ...running.coordinator!, state: 'stopped' as const };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped, lifecycle: {
      ask_id: 'a', kind: 'coordinator_restart', stage: 'offer', session_id: stopped.session_id, note: null, stopped_at: stopped.launched_at,
    } });
    host.previewStoppedAgent.mockResolvedValue({ revision: 'r', coordinator: null, agent: {
      ...stopped, project_id: 'p1', flow_agent: 'coordinator', note: null,
    } });
    host.promptStoppedCoordinator.mockResolvedValue({ ok: false, reason: 'unsent_text', session_id: stopped.session_id });
    renderWith(fakeQueue());
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'Which tasks are open?');
    await userEvent.click(send());
    await waitFor(() => expect(footLine()).toHaveTextContent('Nothing was sent to Coordinator. Its Terminal holds text that wasn’t sent.'));
    expect(box()).toHaveValue('Which tasks are open?');
    expect(openFactoryAgentTerminal).not.toHaveBeenCalled();
  });

  it('shows what became of its typed messages, from its own box, with Retry and Resolve where they wait on the user', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const record = (letter: string, more: Partial<SendRecordRow>): SendRecordRow => ({
      record_id: 'rec_' + letter.repeat(32), session_id: 'coord-1', agent_name: 'alpha coordinator', box: 'dock', state: 'read',
      reason: null, text: 'What is blocked?', created_at: '2026-12-04T11:06:00Z', updated_at: '2026-12-04T11:06:00Z',
      written_at: '2026-12-04T11:06:00Z', taken_at: null, read_at: '2026-12-04T11:06:01Z', answered_at: null, resolved_at: null,
      ...more,
    });
    vi.mocked(listSendRecords).mockResolvedValue([
      record('b', { state: 'needs_attention', reason: 'turn_error', text: 'Which items wait on review?' }),
      record('c', { box: 'chat_view', state: 'finished_unanswered', text: 'From Chat' }),
    ]);
    renderWith(fakeQueue());
    const list = await screen.findByRole('list', { name: 'Your messages to Coordinator' });
    expect(list.closest('footer')).not.toBeNull();
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByText('Needs attention: Coordinator’s turn ended with an error')).toBeVisible();
    expect(within(list).getAllByRole('button').map(button => button.textContent)).toEqual(['Retry', 'Resolve']);
    expect(listSendRecords).toHaveBeenCalledWith('coord-1', expect.any(AbortSignal));
  });

  it('lists a queued send with its line, and empties the box', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'queued', id: REC, agentName: 'Coordinator', reason: 'needs_you' });
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'also log the wait');
    await userEvent.click(send());
    await queue.push(queuedSnapshot());
    expect(box()).toHaveValue('');
    const list = screen.getByRole('region', { name: 'Queued for Coordinator:' });
    expect(within(list).getByText('also log the wait')).toBeVisible();
    expect(within(list).getByText('Waits for your answer in Coordinator.')).toBeVisible();
    expect(within(list).getByRole('button', { name: 'Send now' })).toBeDisabled();
  });

  /* Desktop main types a send to a Codex tab mid-turn with no ask open at
     once, as to a Claude Code one: the agent reads it at its next step, and
     nothing waits in its queue. */
  it('says a Codex tab coordinator mid-turn with no ask open reads the text at its next step, and lists nothing queued', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, {
      name: 'alpha coordinator', flow_agent: 'coordinator', harness: 'codex_tab', state: 'working', group: 'working',
    })] }));
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'typed', id: REC, agentName: 'alpha coordinator', state: 'next_step' });
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'What is blocked?');
    await userEvent.click(send());
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What is blocked?' });
    expect(box()).toHaveValue('');
    expect(footLine()).toHaveTextContent('Coordinator reads it at its next step');
    expect(footLine()).not.toHaveTextContent(/queue/i);
    expect(screen.queryByRole('region', { name: /^Queued for/ })).toBeNull();
    expect(screen.queryByText('What is blocked?')).toBeNull();
  });

  /* Below full watch the text may wait until the user acts, so its line
     names the coordinator row's watch cause. */
  it.each([
    ['a watch cause', { watch_level: 'agent_list', watch_cause: 'no_hooks' }, 'Waits until Coordinator’s turn ends.'],
    ['a sidecar restart', { watch_level: 'none', watch_cause: 'sidecar_restarted' },
      'Waits until Coordinator is idle in its tab with no dialog: Cowork restarted while it ran.'],
  ] as const)('says why a queued text waits for its coordinator, with %s', async (_label, fields, line) => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', ...fields })] }));
    renderWith(fakeQueue(queuedSnapshot('no_input_state')));
    const list = await screen.findByRole('region', { name: 'Queued for Coordinator:' });
    expect(within(list).getByText(line)).toBeVisible();
    expect(within(list).getByRole('button', { name: 'Send now' })).toBeEnabled();
  });

  /* The Restart card restarts a stopped coordinator from its note, so a
     held item's line offers no Resume beside it. */
  it.each([true, false])("offers Resume beside a held item's line only with no Restart card (card %s)", async restartCard => {
    const stopped = { ...running.coordinator!, state: 'stopped' as const };
    vi.mocked(readCoordinator).mockResolvedValue({ ...running, coordinator: stopped, ...(restartCard && {
      lifecycle: { ask_id: 'a', kind: 'coordinator_restart', stage: 'offer', session_id: stopped.session_id, note: null, stopped_at: stopped.launched_at },
    }) });
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator', group: 'stopped', state: 'stopped',
      line_code: null, action_code: 'resume' })] }));
    renderWith(fakeQueue(queuedSnapshot('stopped')));
    const list = await screen.findByRole('region', { name: 'Queued for Coordinator:' });
    expect(within(list).getByText('Waits until Coordinator resumes.')).toBeVisible();
    expect(within(list).queryByRole('button', { name: 'Resume Coordinator' }) === null).toBe(restartCard);
  });

  /* Desktop main names the coordinator by its handle, as the sidecar's
     session row does. Its queue names it as its tab, its Agents row and
     the command refusal do. */
  it('names the coordinator in its queue as its tab does, not by its handle', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'coord-general', flow_agent: 'coordinator' })] }));
    const handle = queuedSnapshot();
    renderWith(fakeQueue({ ...handle, queues: handle.queues.map(view => ({
      ...view, agentName: 'coord-general', items: view.items.map(item => ({ ...item, agentName: 'coord-general' })),
    })) }));
    const list = await screen.findByRole('region', { name: 'Queued for Coordinator:' });
    expect(within(list).getByText('Waits for your answer in Coordinator.')).toBeVisible();
    expect(screen.queryByText(/coord-general/)).toBeNull();
  });

  it('keeps a command in the box, with the line that says where to type it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'command' });
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), '/compact');
    await userEvent.click(send());
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledOnce();
    expect(box()).toHaveValue('/compact');
    expect(footLine()).toHaveTextContent('Cowork doesn’t type a command. Type it in Coordinator’s Terminal.');
  });

  it('keeps the text in the box when desktop main can’t be reached', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.type.mockRejectedValue(new Error('no handler'));
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'What is blocked?');
    await userEvent.click(send());
    await settle();
    expect(box()).toHaveValue('What is blocked?');
    expect(footLine()).toHaveTextContent('Cowork couldn’t reach Coordinator’s queue. Try again in a moment.');
  });

  /* Some of the words may sit in the coordinator's input, so the line says
     how to clear it before sending again. */
  it('keeps the text in the box, with its line, when the typing stopped after Cowork’s first key', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.type.mockResolvedValue({ kind: 'failed', failure: 'not_delivered' });
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'What is blocked?');
    await userEvent.click(send());
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledOnce();
    expect(box()).toHaveValue('What is blocked?');
    expect(footLine()).toHaveTextContent(
      'Not sent: Coordinator was stopped while Cowork typed, and some of these words may be in its input. There, press Ctrl+U until it’s empty, then send this again.',
    );
    expect(queue.bridge.act).not.toHaveBeenCalled();
  });

  it('puts a queued text the typing stopped after Cowork’s first key back in the box once, with its line', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.act.mockResolvedValue({ kind: 'taken' });
    renderWith(queue);
    await screen.findByText('No messages yet.');
    const back = returned({ agentName: 'alpha coordinator', cause: 'not_delivered' });
    await queue.push({ queues: [], returned: [back] });
    await queue.push({ queues: [], returned: [back] });
    expect(box()).toHaveValue('also log the wait');
    expect(footLine()).toHaveTextContent(
      'Not sent: Coordinator was stopped while Cowork typed, and some of these words may be in its input. There, press Ctrl+U until it’s empty, then send this again.',
    );
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
  });

  it('puts text that came back after the draft, once, with its line, and takes it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.act.mockResolvedValue({ kind: 'taken' });
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'Draft');
    const back = returned({ cause: 'restarted' });
    await queue.push({ queues: [], returned: [back] });
    expect(box()).toHaveValue('Draft\nalso log the wait');
    expect(footLine()).toHaveTextContent('Cowork restarted before this was sent.');
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
    /* A push that still lists it, before main dropped it, adds nothing. */
    await queue.push({ queues: [], returned: [back] });
    expect(box()).toHaveValue('Draft\nalso log the wait');
    expect(queue.bridge.act).toHaveBeenCalledOnce();
  });

  /* A quit while a send typed leaves its words both in the box's saved draft
     and in the restart return: they show once. */
  it.each([
    ['the whole draft', 'also log the wait', 'also log the wait'],
    ['a line of the draft', 'Draft\nalso log the wait \n', 'Draft\nalso log the wait \n'],
    ['only inside a longer line, so it is added', 'also log the wait twice', 'also log the wait twice\nalso log the wait'],
  ])('takes text that came back with words that are %s, and adds them only once', async (_name, draft, after) => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    setDraft(JSON.stringify(['factory-coordinator', props.storeKey, props.projectId]), draft);
    const queue = fakeQueue();
    queue.bridge.act.mockResolvedValue({ kind: 'taken' });
    renderWith(queue);
    await screen.findByText('No messages yet.');
    expect(box()).toHaveValue(draft);
    await queue.push({ queues: [], returned: [returned({ cause: 'restarted' })] });
    expect(box()).toHaveValue(after);
    expect(footLine()).toHaveTextContent('Cowork restarted before this was sent.');
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
  });

  it('takes text that waited while the panel was closed when it opens', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue({ queues: [], returned: [returned({ cause: 'switched_accounts' })] });
    renderWith(queue);
    expect(await screen.findByText('Cowork switched accounts before this was sent.')).toBeVisible();
    expect(box()).toHaveValue('also log the wait');
  });

  it("takes an ended coordinator's text of this project, and leaves another project's", async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [
      agent('old-coord', null, { flow_agent: 'coordinator', project_id: 'p1' }),
      agent('far-coord', null, { flow_agent: 'coordinator', project_id: 'p2' }),
    ] }));
    const queue = fakeQueue();
    renderWith(queue);
    await screen.findByText('No messages yet.');
    await queue.push({ queues: [], returned: [
      returned({ id: 'rec_' + 'c'.repeat(32), sessionId: 'far-coord', text: 'not here' }),
      returned({ sessionId: 'old-coord', agentName: 'alpha coordinator', cause: 'agent_ended' }),
    ] });
    expect(box()).toHaveValue('also log the wait');
    expect(footLine()).toHaveTextContent('Coordinator ended before this was sent.');
  });

  /* Text for a coordinator this store's Inbox doesn't list comes here only
     when desktop main names it as this store's, so another account's or
     organization's words never land in this box. */
  it('leaves text for a coordinator the Inbox doesn’t list unless desktop main names it this store’s', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [] }));
    const queue = fakeQueue();
    queue.bridge.act.mockResolvedValue({ kind: 'taken' });
    renderWith(queue);
    await screen.findByText('No messages yet.');
    const elsewhere = { sessionId: 'gone-coord', agentName: 'beta coordinator', cause: 'switched_accounts' } as const;
    await queue.push({ queues: [], returned: [returned({ ...elsewhere, text: 'rotate the staging key' })], scope: 'store-b' });
    await queue.push({ queues: [], returned: [returned({ ...elsewhere, text: 'rotate the staging key', scope: 'store-a' })], scope: 'store-b' });
    await queue.push({ queues: [], returned: [returned({ ...elsewhere, text: 'rotate the staging key', scope: null })], scope: null });
    expect(box()).toHaveValue('');
    expect(queue.bridge.act).not.toHaveBeenCalled();
    await queue.push({ queues: [], returned: [returned({ ...elsewhere, cause: 'not_delivered', scope: 'store-b' })], scope: 'store-b' });
    expect(box()).toHaveValue('also log the wait');
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
  });

  /* Only the sent words leave the box once the send went through: what the
     user typed meanwhile stays. */
  it('holds text that comes back to the box until the send on its way settles, so the box keeps it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    queue.bridge.act.mockResolvedValue({ kind: 'taken' });
    let answer: (outcome: Awaited<ReturnType<FactorySendQueueBridge['type']>>) => void = () => {};
    queue.bridge.type.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'What is blocked?');
    await userEvent.click(send());
    await queue.push({ queues: [], returned: [returned({ cause: 'switched_accounts' })] });
    expect(queue.bridge.act).not.toHaveBeenCalled();
    await act(async () => { answer({ kind: 'queued', id: 'rec_' + 'b'.repeat(32), agentName: 'Coordinator', reason: 'needs_you' }); });
    await settle();
    expect(queue.bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id: REC });
    expect(box()).toHaveValue('also log the wait');
  });

  it('types once on a second Enter while the send is on its way', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue();
    let answer: (outcome: Awaited<ReturnType<FactorySendQueueBridge['type']>>) => void = () => {};
    queue.bridge.type.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    renderWith(queue);
    await userEvent.type(await screen.findByPlaceholderText('Ask the coordinator'), 'What is blocked?');
    fireEvent.keyDown(box(), { key: 'Enter' });
    fireEvent.keyDown(box(), { key: 'Enter' });
    await userEvent.type(box(), '{Enter}');
    expect(queue.bridge.type).toHaveBeenCalledOnce();
    await act(async () => { answer({ kind: 'typed', id: REC, agentName: 'alpha coordinator', state: 'typed' }); });
    await settle();
    expect(queue.bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coord-1', box: 'dock', text: 'What is blocked?' });
    expect(box()).toHaveValue('');
  });

  it('puts a removed queued text back in the box with its line', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    const queue = fakeQueue(queuedSnapshot());
    queue.bridge.act.mockImplementation(async action => (action.action === 'remove'
      ? { kind: 'removed', text: 'also log the wait' } : { kind: 'taken' }));
    renderWith(queue);
    const list = await screen.findByRole('region', { name: 'Queued for Coordinator:' });
    await pickQueuedAction(list, 'Remove');
    await queue.push({ queues: [], returned: [] });
    expect(box()).toHaveValue('also log the wait');
    expect(footLine()).toHaveTextContent('Removed from the queue. Your text is back in the box.');
    expect(screen.queryByRole('region', { name: 'Queued for Coordinator:' })).toBeNull();
    expect(queue.bridge.act.mock.calls).toEqual([[{ action: 'remove', id: REC }], [{ action: 'take_returned', id: REC }]]);
  });

  it("draws no usage bar over its composer, even with the chat's free allowance nearly gone", async () => {
    /* A chat on MindsHub with 5% of the free allowance left and no balance,
       which a Cowork composer warns about. */
    const hubUsage: HubUsageContextValue = {
      providerType: 'minds-cloud',
      usage: {
        reachable: true,
        freeTokens: { limit: 100, remaining: 5, resetsAt: '2099-09-11T12:00:00Z' },
        balance: null,
        autoTopUp: null,
      },
    };
    vi.mocked(readCoordinator).mockResolvedValue(running);
    render(<HubUsageContext.Provider value={hubUsage}><CoordinatorPanel {...props} /></HubUsageContext.Provider>);
    await runs();
    expect(box()).toBeInTheDocument();
    /* Neither the bar's title nor its announcement region. */
    expect(screen.queryAllByText(/of your free allowance left/)).toEqual([]);
  });
});

it('shows the first load as a status, with no start card, until the read answers', async () => {
  vi.mocked(readCoordinator).mockReturnValue(new Promise(() => {}));
  render(<CoordinatorPanel {...props} />);
  expect(screen.getByRole('status', { name: 'Loading…' })).toBeVisible();
  expect(cardTitle()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
});

it('shows a failed load with Retry and no start card, then loads on Retry', async () => {
  vi.mocked(readCoordinator).mockRejectedValueOnce(new Error('500')).mockResolvedValue(none);
  render(<CoordinatorPanel {...props} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t load the coordinator.');
  expect(cardTitle()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  /* Retry goes with the error, so focus stays on the panel. */
  expect(screen.getByRole('region', { name: 'Coordinator' })).toHaveFocus();
  expect(await screen.findByRole('heading', { name: 'Start a coordinator for alpha?' })).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows a running coordinator after Retry, with no start card', async () => {
  vi.mocked(readCoordinator).mockRejectedValueOnce(new Error('500')).mockResolvedValue(running);
  render(<CoordinatorPanel {...props} />);
  await userEvent.click(await screen.findByRole('button', { name: 'Retry' }));
  await runs();
  expect(cardTitle()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Start the coordinator' })).toBeNull();
  expect(host.preflight).not.toHaveBeenCalled();
});

it('keeps its content while reconnecting, holds Send and Start, and reads again once the stream is back', async () => {
  vi.mocked(readCoordinator).mockResolvedValue(none);
  const panel = render(<CoordinatorPanel {...props} />);
  await waitFor(() => expect(startButton()).toBeEnabled());
  /* The reconnecting line's live region is there before its words come. */
  const reconnectingLine = screen.getAllByRole('status').find(region => !region.hasAttribute('aria-label'));
  expect(reconnectingLine).toBeEmptyDOMElement();

  asksState.error = true;
  panel.rerender(<CoordinatorPanel {...props} />);
  expect(reconnectingLine).toHaveTextContent('Reconnecting…');
  expect(screen.getByText('Reconnecting…')).toBeVisible();
  expect(screen.getByText('Send waits until Cowork reconnects.')).toBeVisible();
  expect(cardTitle()).toBeVisible();
  expect(startButton()).toBeDisabled();
  await userEvent.type(box(), 'Still there?');
  expect(startButton()).toBeDisabled();

  vi.mocked(readCoordinator).mockResolvedValue(running);
  asksState.error = false;
  panel.rerender(<CoordinatorPanel {...props} />);
  act(() => storeMoved?.());
  await runs();
  expect(screen.queryByText('Reconnecting…')).toBeNull();

  panel.rerender(<CoordinatorPanel {...props} serverOnline={false} />);
  expect(screen.getByText('Reconnecting…')).toBeVisible();
  expect(screen.getByText('No messages yet.')).toBeVisible();
  expect(send()).toBeDisabled();
});

describe("the start card's picks", () => {
  const hub = [{ id: 'opus-5-5', name: 'Claude Opus 5.5' }, { id: 'haiku-5-5', name: 'Claude Haiku 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }];
  const every = { efforts: ['low', 'medium', 'high', 'xhigh'] };
  const meta = {
    modelProviders: { 'opus-5-5': 'anthropic', 'haiku-5-5': 'anthropic', 'gpt-sol-6-1': 'openai' },
    modelFamilies: { 'opus-5-5': 'opus', 'haiku-5-5': 'haiku', 'gpt-sol-6-1': 'gpt-sol' },
    modelEfforts: { 'opus-5-5': every, 'haiku-5-5': { efforts: ['low'] }, 'gpt-sol-6-1': every },
  };
  const catalog = { models: hub, modelMeta: meta };
  const RECOMMENDED = {
    claude_code: { model: 'claude-opus-5-5', effort: 'high' }, codex_tab: { model: 'gpt-6.1-sol', effort: 'medium' },
  } as const;
  const sol: CodexBundledModel = { id: 'gpt-6.1-sol', name: 'GPT-6.1-Sol', efforts: ['low', 'medium', 'high', 'xhigh'] };
  const luna: CodexBundledModel = { id: 'gpt-6-luna', name: 'GPT-6-Luna', efforts: ['low', 'medium', 'high'] };
  const started = { kind: 'started', receipt: { proposal_ask_id: 'ask7', name: 'alpha coordinator' } } as const;

  /* The user's own Codex ships with `models`. */
  function codexShips(models: readonly CodexBundledModel[]) {
    health.bridge = {
      cliVersions: async () => ({ claude: { kind: 'not_installed' }, codex: { kind: 'not_installed' } }),
      codexModels: async () => ({ kind: 'models', models }),
    };
  }
  /* The sidecar recommends a pick for each harness, and answers `mode` for
     the project's next work item with no kind. */
  function recommends(mode: WorkItemMode = 'manual') {
    vi.mocked(readStartPrefill).mockImplementation(async (_project, _kind, _signal, harness) => {
      const asked = harness === 'codex_tab' ? harness : 'claude_code';
      return opening(asked, 'recommended', RECOMMENDED[asked], mode);
    });
  }
  /* The model and effort the picks show; a model that takes no level shows no effort. */
  const picks = () => [screen.getByRole('combobox', { name: 'Model' }).textContent, screen.queryByRole('button', { name: 'Effort' })?.textContent ?? null];
  /* The path, model and effort the card shows. */
  const shown = () => [screen.getByRole('button', { name: /^Agents / }).textContent?.replace(/^Agents\s*/, ''), ...picks()];
  async function switchTo(row: 'Claude · your sign-in' | 'Claude · MindsHub' | 'Codex') {
    await userEvent.click(screen.getByRole('button', { name: /^Agents / }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: row }));
  }
  async function pickModel(name: string) {
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    await userEvent.click(await screen.findByRole('option', { name }));
  }
  async function opened(more: Partial<CoordinatorPanelProps> = catalog) {
    const view = render(<CoordinatorPanel {...props} {...more} />);
    await waitFor(() => expect(startButton()).toBeEnabled());
    return view;
  }

  beforeEach(() => {
    vi.mocked(readCoordinator).mockResolvedValue(none);
    vi.mocked(startCoordinator).mockResolvedValue(started);
    codexShips([sol, luna]);
    recommends();
  });

  it('opens on the recommended pick for Claude on both paths, and starts on it', async () => {
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    /* One read for the picks, and one for the mode the card names. */
    const read = ['p1', null, expect.any(AbortSignal), 'claude_code'];
    expect(vi.mocked(readStartPrefill).mock.calls).toEqual([read, read]);
    await switchTo('Claude · MindsHub');
    expect(shown()).toEqual(['Claude · MindsHub', 'Opus 5.5', 'High']);
    /* Both Claude paths run one harness, so the change reads nothing again. */
    expect(readStartPrefill).toHaveBeenCalledTimes(2);
    await switchTo('Claude · your sign-in');
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith({
      request_id: expect.any(String), project_id: 'p1', pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: false }, memory_level: 'normal',
    }));
  });

  it("opens on the recommended pick for the user's own Codex, and starts on it", async () => {
    await opened();
    await switchTo('Codex');
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
    expect(readStartPrefill).toHaveBeenLastCalledWith('p1', null, expect.any(AbortSignal), 'codex_tab');
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { harness: 'codex_tab', model: 'gpt-6.1-sol', effort: 'medium', ultracode: false },
    })));
  });

  it("opens on the user's saved default as the sidecar answers it, a model outside the menu included", async () => {
    vi.mocked(readStartPrefill).mockResolvedValue(opening('claude_code', 'user_default', { model: 'claude-fable-5-2', effort: null }));
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Fable 5.2', 'Effort']));
  });

  it("takes the new harness's recommendation on a change of harness while the picks are untouched", async () => {
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    await switchTo('Codex');
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
    await switchTo('Claude · your sign-in');
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
  });

  it("keeps the user's model on a change to a path that offers it, and takes the recommendation on one that doesn't", async () => {
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    await pickModel('Haiku');
    /* Haiku takes no High, so its effort is Haiku's own. */
    expect(shown()).toEqual(['Claude · your sign-in', 'Haiku', null]);
    await switchTo('Claude · MindsHub');
    expect(shown()).toEqual(['Claude · MindsHub', 'Haiku 5.5', 'Effort']);
    /* Codex lists no Haiku, so the card opens on Codex's recommendation. */
    await switchTo('Codex');
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
  });

  it('keeps a pick the user changed across a remount, for its store and project alone', async () => {
    const first = await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    await userEvent.click(screen.getByRole('button', { name: 'Effort' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Low' }));
    expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'Low']);
    first.unmount();
    vi.mocked(readStartPrefill).mockClear();
    const second = await opened();
    expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'Low']);
    /* The user's own pick reads no opening: the one read is for the mode the card names. */
    expect(readStartPrefill).toHaveBeenCalledOnce();
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { model: 'claude-opus-5-5', effort: 'low', ultracode: false },
    })));
    second.unmount();
    /* Another project's card, and another store's, open on the recommendation. */
    const other = await opened({ ...catalog, projectId: 'p2' });
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    other.unmount();
    await opened({ ...catalog, storeKey: 'user2/project1' });
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
  });

  it('keeps the harness the user changed to across a remount, and opens on its recommendation', async () => {
    const first = await opened();
    await switchTo('Codex');
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
    first.unmount();
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
  });

  it("keeps a held go's picks frozen on what its go recorded, and launches it again", async () => {
    host.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'row_pending', sessionId: 'coord-1' } });
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled());
    /* The card reads no opening while it holds the go, and shows the go's picks. */
    expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']);
    await waitFor(() => expect(startButton()).toBeEnabled());
    vi.mocked(readCoordinator).mockResolvedValue(running);
    await userEvent.click(startButton());
    await waitFor(() => expect(host.launch).toHaveBeenCalledTimes(2));
    expect(startCoordinator).toHaveBeenCalledOnce();
  });

  it('shows the picks of a go the Start box held, in place of the recommendation', async () => {
    holdCoordinatorStart('p1', { askId: 'box-ask', pick: { ...DEFAULT_START_PICK, model: 'claude-haiku-5-5', effort: 'low' } });
    await opened();
    expect(shown()).toEqual(['Claude · your sign-in', 'Haiku 5.5', 'Low']);
    expect(screen.getByRole('combobox', { name: 'Model' })).toBeDisabled();
    /* The one read is for the mode the card names. */
    expect(readStartPrefill).toHaveBeenCalledOnce();
    /* The go is used or refused elsewhere, and the card opens as untouched. */
    act(() => releaseCoordinatorStart('p1', 'box-ask'));
  });

  it("shows the harness's own default where the catalog lists no Claude model, as offline", async () => {
    await opened({});
    /* The picks' read, and the read for the mode the card names. */
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalledTimes(2));
    await settle();
    expect(shown()).toEqual(['Claude · your sign-in', 'Model', 'Effort']);
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { model: null, effort: null, ultracode: false },
    })));
  });

  it("shows Codex's own default where the Codex the user runs ships without the recommended model", async () => {
    /* A Codex whose list moved on from the recommended model. */
    codexShips([{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'medium', 'high'] }, luna]);
    await opened();
    await switchTo('Codex');
    await waitFor(() => expect(readStartPrefill).toHaveBeenLastCalledWith('p1', null, expect.any(AbortSignal), 'codex_tab'));
    await settle();
    expect(shown()).toEqual(['Codex · your sign-in', 'Model', 'Effort']);
    await userEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    expect(within(await screen.findByRole('listbox')).getAllByRole('option').map(row => row.textContent))
      .toEqual(['Default model', 'GPT-6.2-Sol', 'GPT-6-Luna']);
  });

  it("shows the recommended model at its own default effort where the catalog's model takes no such level", async () => {
    await opened({ models: hub, modelMeta: { ...meta, modelEfforts: { ...meta.modelEfforts, 'opus-5-5': { efforts: ['low', 'medium'] } } } });
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'Effort']));
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { model: 'claude-opus-5-5', effort: null, ultracode: false },
    })));
  });

  it("leaves the harness's own default, with Start usable, when the read fails", async () => {
    vi.mocked(readStartPrefill).mockRejectedValue(new StartRequestError('Couldn’t load the starting picks.'));
    await opened();
    await waitFor(() => expect(readStartPrefill).toHaveBeenCalledTimes(2));
    await settle();
    expect(shown()).toEqual(['Claude · your sign-in', 'Model', 'Effort']);
    expect(screen.queryByText('Couldn’t load the starting picks.')).toBeNull();
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { model: null, effort: null, ultracode: false },
    })));
  });

  it('starts on the harness default while the read is still on its way', async () => {
    vi.mocked(readStartPrefill).mockReturnValue(new Promise(() => {}));
    await opened();
    expect(shown()).toEqual(['Claude · your sign-in', 'Model', 'Effort']);
    await userEvent.click(startButton());
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      pick: { model: null, effort: null, ultracode: false },
    })));
  });

  it('drops a late answer for a harness the user already left', async () => {
    const answerClaude: ((answer: ResolvedStartPrefill) => void)[] = [];
    vi.mocked(readStartPrefill).mockImplementation((_project, _kind, _signal, harness) => harness === 'codex_tab'
      ? Promise.resolve(opening('codex_tab', 'recommended', RECOMMENDED.codex_tab))
      : new Promise(resolve => { answerClaude.push(resolve); }));
    await opened();
    await switchTo('Codex');
    await waitFor(() => expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']));
    await act(async () => answerClaude.forEach(answer => answer(opening('claude_code', 'recommended', RECOMMENDED.claude_code))));
    await settle();
    expect(shown()).toEqual(['Codex · your sign-in', 'GPT-6.1-Sol', 'Medium']);
  });

  it('shows what a running coordinator runs, and reads no opening for it', async () => {
    vi.mocked(readCoordinator).mockResolvedValue(running);
    withInbox(snapshot({ sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator',
      pick: { harness: 'claude_code', launch_mode: 'own_login', model: 'claude-haiku-5-5', effort: 'low', ultracode: false } })] }));
    render(<CoordinatorPanel {...props} {...catalog} />);
    await runs();
    expect(picks()).toEqual(['Haiku 5.5', 'Low']);
    expect(readStartPrefill).not.toHaveBeenCalled();
  });

  it('shows the pick its start took until the coordinator’s row loads', async () => {
    vi.mocked(readCoordinator).mockResolvedValueOnce(none).mockResolvedValue(running);
    await opened();
    await waitFor(() => expect(shown()).toEqual(['Claude · your sign-in', 'Opus 5.5', 'High']));
    await userEvent.click(startButton());
    await runs();
    expect(picks()).toEqual(['Opus 5.5', 'High']);
  });

  /* The card says how its coordinator starts in the words of a work item's
     agent card: the Mode the project's next work item with no kind starts in,
     on the pick the composer shows. */
  describe('and how the card says the coordinator starts', () => {
    const claudeReading = (fields: Partial<ClaudePermissionReading> = {}): ClaudePermissionReading => ({
      harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false, ...fields,
    });
    const codexReading = (fields: Partial<CodexPermissionReading> = {}): CodexPermissionReading => ({
      harness: 'codex_tab', approvalPolicy: null, sandboxMode: null, defaultPermissions: null, unknown: null, adminFile: null, managed: null,
      configFile: '/Users/dev/.codex/config.toml', codexHomeFromEnv: false, ...fields,
    });
    /* The settings files each harness's read answers. */
    function settingsRead(claude = claudeReading(), codex = codexReading()) {
      host.readPermission.mockImplementation(async ({ harness }: PermissionReadRequest) => harness === 'codex_tab' ? codex : claude);
    }
    const words = sharedTranslator('factory');
    const line = (key: 'autoModeClaude' | 'askInInboxClaude' | 'codexAsks') => words('permission.' + key, { agent: 'Coordinator' });
    /* The card's whole line, or null while it shows none. */
    const says = () => cardTitle()!.closest('section')!.querySelector('[data-factory-permission]')?.textContent ?? null;

    beforeEach(() => settingsRead());

    it.each([
      { name: 'auto mode in Auto', mode: 'auto', fields: {}, key: 'autoModeClaude' },
      { name: 'Inbox asks in Manual', mode: 'manual', fields: {}, key: 'askInInboxClaude' },
      { name: 'Inbox asks in Auto where a settings file turns auto mode off', mode: 'auto', fields: { autoModeDisabled: true }, key: 'askInInboxClaude' },
    ] as const)('names $name on Claude Code', async ({ mode, fields, key }) => {
      recommends(mode);
      settingsRead(claudeReading(fields));
      await opened();
      await waitFor(() => expect(says()).toBe(line(key)));
      expect(host.readPermission).toHaveBeenLastCalledWith({ harness: 'claude_code', workingFolder: null, baseRef: null });
    });

    it.each([
      { model: 'claude-haiku-4-5', key: 'askInInboxClaude' }, { model: 'claude-opus-5-5', key: 'autoModeClaude' },
    ] as const)('goes by the model the user picked in Auto: $model', async ({ model, key }) => {
      recommends('auto');
      storeComposerPick(props.storeKey, props.projectId, { pick: { ...DEFAULT_START_PICK, model }, own: true });
      await opened();
      await waitFor(() => expect(says()).toBe(line(key)));
    });

    it.each(['manual', 'auto'] as const)('says a Codex coordinator asks in the Inbox, with the project in %s', async mode => {
      recommends(mode);
      await opened();
      await switchTo('Codex');
      await waitFor(() => expect(says()).toBe(line('codexAsks')));
    });

    it('names no mode while the read runs, and names it once the read answers', async () => {
      const answers: ((answer: ResolvedStartPrefill) => void)[] = [];
      vi.mocked(readStartPrefill).mockImplementation(() => new Promise(resolve => { answers.push(resolve); }));
      await opened();
      await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
      await settle();
      expect(says()).toBeNull();
      await act(async () => answers.forEach(answer => answer(opening('claude_code', 'harness_default', undefined, 'auto'))));
      await waitFor(() => expect(says()).toBe(line('autoModeClaude')));
    });

    it('names no mode after the read fails, and names it once Factory’s access comes back', async () => {
      vi.mocked(readStartPrefill).mockRejectedValue(new StartRequestError('Couldn’t load the starting picks.'));
      await opened();
      await waitFor(() => expect(host.readPermission).toHaveBeenCalled());
      await settle();
      expect(says()).toBeNull();
      recommends('auto');
      act(() => { setFactoryServiceAnswering(false); setFactoryServiceAnswering(true); });
      await waitFor(() => expect(says()).toBe(line('autoModeClaude')));
    });

    /* The sidecar's next answers carry another model too, which the picks
       would show if they read again. */
    it('follows a Mode pick and a save of the setting, and leaves the picks as they are', async () => {
      const answers = (model: string, mode: WorkItemMode) => vi.mocked(readStartPrefill)
        .mockResolvedValue(opening('claude_code', 'user_default', { model, effort: null }, mode));
      answers('claude-opus-5-5', 'manual');
      await opened();
      const held = ['Claude · your sign-in', 'Opus 5.5', 'Effort'];
      await waitFor(() => expect(shown()).toEqual(held));
      await waitFor(() => expect(says()).toBe(line('askInInboxClaude')));
      answers('claude-fable-5-2', 'auto');
      act(() => noteModePick(props.projectId));
      expect(shown()).toEqual(held);
      await waitFor(() => expect(says()).toBe(line('autoModeClaude')));
      expect(shown()).toEqual(held);
      answers('claude-fable-5-2', 'manual');
      act(() => noteModeSetting());
      expect(shown()).toEqual(held);
      await waitFor(() => expect(says()).toBe(line('askInInboxClaude')));
      expect(shown()).toEqual(held);
    });

    const unread = claudeReading({ unreadable: { scope: 'user', problem: 'not_json' } });
    const UNREAD_ROW = /^Permissions: unknown, since ~\/\.claude\/settings\.json/;

    /* The launcher refuses this file only after the worktrees exist, and no
       launch check names it before. */
    it('names a settings file it can’t read, and keeps Start off until the file reads', async () => {
      settingsRead(unread);
      render(<CoordinatorPanel {...props} {...catalog} />);
      await waitFor(() => expect(says()).toMatch(UNREAD_ROW));
      expect(startButton()).toBeDisabled();
      settingsRead();
      act(() => { window.dispatchEvent(new Event('focus')); });
      await waitFor(() => expect(startButton()).toBeEnabled());
      expect(says()).toBe(line('askInInboxClaude'));
    });

    it('names that file with no mode after the read of the mode fails', async () => {
      vi.mocked(readStartPrefill).mockRejectedValue(new StartRequestError('Couldn’t load the starting picks.'));
      settingsRead(unread);
      render(<CoordinatorPanel {...props} {...catalog} />);
      await waitFor(() => expect(says()).toMatch(UNREAD_ROW));
      expect(says()).not.toContain('Coordinator starts');
      expect(startButton()).toBeDisabled();
    });

    /* The user's own config.toml holds the setting. The launch check names it
       only where the Project's checkouts settle on it. */
    describe('and Codex no longer supports a setting', () => {
      const retired: LaunchCheck = { code: 'codex_config_retired_setting', level: 'refusal',
        detail: { file: '/Users/dev/.codex/config.toml', key: 'approval_policy', setting: 'approval_policy = "untrusted"', fix: 'remove' } };
      /* Holds each Codex launch check read until the test answers it. */
      let answer: (checks: LaunchCheck[]) => Promise<void>;
      const codexRead = () => waitFor(() =>
        expect(host.readPermission).toHaveBeenCalledWith(expect.objectContaining({ harness: 'codex_tab' })));

      beforeEach(async () => {
        const held: ((checks: LaunchCheck[]) => void)[] = [];
        answer = async checks => {
          await waitFor(() => expect(held.length).toBeGreaterThan(0));
          await act(async () => held.splice(0).forEach(resolve => resolve(checks)));
        };
        host.preflight.mockImplementation((harness?: string) => harness === 'codex_tab'
          ? new Promise(resolve => { held.push(resolve); }) : Promise.resolve([]));
        settingsRead(claudeReading(), codexReading({ approvalPolicy: 'untrusted' }));
        await opened();
        await switchTo('Codex');
        await codexRead();
        await settle();
      });

      it('leaves it to the launch check that names it, also while the checks are read', async () => {
        expect(says()).toBeNull();
        await answer([retired]);
        expect(await screen.findByText(/sets approval_policy = "untrusted", which Codex no longer supports/)).toBeVisible();
        expect(says()).toBeNull();
        act(() => { window.dispatchEvent(new Event('focus')); });
        await settle();
        expect(says()).toBeNull();
        await answer([retired]);
        expect(says()).toBeNull();
      });

      it('names it where no launch check does, also while the checks are read again', async () => {
        await answer([]);
        await waitFor(() => expect(says()).toContain('approval_policy = "untrusted"'));
        act(() => { window.dispatchEvent(new Event('focus')); });
        await settle();
        expect(says()).toContain('approval_policy = "untrusted"');
        await answer([]);
        expect(says()).toContain('approval_policy = "untrusted"');
      });
    });
  });
});
