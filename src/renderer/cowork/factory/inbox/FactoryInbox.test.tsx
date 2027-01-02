import { cleanup, act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { namedBy, openDetails, openMore, pickMore } from '../asks/askRowsTesting';
import userEvent from '@testing-library/user-event';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch, submitAnswer } from '../../api';
import { ToastProvider } from '../../components/ui/Toast';
import type { ModelPickerSource } from '../../lib/modelPickerOptions';
import { countOpenFactoryAsks, type FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { factoryLaunch, host } from '../../../platform/host';
import { fakeFactoryAccount } from '../../../../../tests/helpers/factoryAccount';
import { FactorySignInProvider } from '../account/FactorySignIn';
import { setFactoryServiceAnswering } from '../account/useFactoryAccount';
import { FactoryAgentTab } from '../agent/FactoryAgentTab';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { useWorkspaceItems } from '../workspace/useWorkspaceItems';
import { INBOX_FRAME_READ_MS } from '../asks/useFactoryAsks';
import { LibraryPage, type OpenLibraryTab } from '../library/LibraryPage';
import type { PageSummary, PageVersion } from '../library/pages';
import { FactoryAskCards } from '../asks/FactoryAskCards';
import { forgetReplacedAsks } from '../asks/replacedAsks';
import { forgetReplies } from '../asks/replies';
import { askProjectionKey, type AskProposal, type AskQuestion, type FactoryAsk } from '../asks/types';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { factoryCountsOf, waitingCoordinatorProject } from '../workspace/counts';
import agentWords from '../../../../shared/i18n/locales/en/factoryAgents.json';
import { usesMacShortcuts } from '../../lib/shortcutLabel';
import { resetDismissedEnvLines } from './EnvNotice';
import { beginStart, forgetStartRecords, type StartRun } from '../start/startRecord';
import { FactoryInboxMain, InboxReconnectingLine, InboxSidebarSection, useFactoryInbox, useIgnoredEnvLines, WorkItemOpenerProvider } from './FactoryInbox';
import { agent, ask, fourGroups, keptAsk, minutesAgo, NOW, snapshot, trustAndPermission, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxSnapshot } from './inboxModel';
import { InboxSnapshotProvider } from './inboxSnapshot';
import { dateTitle, dayLabel } from './inboxLabels';
import type { SideBarSelection } from './InboxSidebarSection';
import { notificationOpensAgent } from './useFactoryInbox';
import { WorkItemPage } from './WorkItemPage';
import { FactoryKeysHost } from '../keys/FactoryKeysHost';
import { FactoryWorkItemActions, WorkItemActionsProvider } from '../keys/workItemActions';
import { WorkItemLifecycleHost } from './WorkItemLifecycleHost';
import { WorkItemRemindHost } from './WorkItemRemindHost';
import { versionListOf } from '../library/versionListFixtures';

/* The work item page's account line reads the Project's connections (useAccountLine); here the read waits. */
vi.mock('../../api', () => ({ authFetch: vi.fn(), submitAnswer: vi.fn(), fetchFactoryProjectConnections: vi.fn(() => new Promise(() => {})),
  BASE: 'http://localhost/api/v1' }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../agent/AgentTerminal', () => ({
  AgentTerminal: ({ sessionId }: { sessionId: string }) => <div data-testid="terminal">{sessionId}</div>,
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  frame(kind: string, seq: number, data: unknown = {}) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data, project_id: 'p1' }) }));
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const ignoredLine = { kind: 'env_line_ignored', file: '/Users/tester/.cowork-factory/.env', name: 'COWORK_TRUST_IDENTITY_HEADERS', value: 'true', at: '2026-12-04T11:00:00Z' };

let state: InboxSnapshot;
let envAnswer: () => Response;
let stateStatus = 200;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  resetDismissedEnvLines();
  forgetStartRecords();
  forgetReplacedAsks();
  forgetReplies();
  state = fourGroups();
  stateStatus = 200;
  envAnswer = () => json({ events: [] });
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    const path = String(url);
    if (path.split('?')[0].endsWith('/factory/state')) return json(state, stateStatus);
    if (path.endsWith('/security/events')) return envAnswer();
    return json({ detail: 'not_found' }, 404);
  });
});
afterEach(() => {
  /* Unmount before the mocks reset: a component still mounted can start a
     read, and a reset authFetch answers it with undefined. */
  cleanup();
  vi.restoreAllMocks(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

function Window({ onOpen = () => {}, storeKey = 'account-1', projectName = id => id === 'p1' ? 'Engineering' : undefined,
  inboxEnabled = true, showInbox = true, sidebar = true, visible = true, notificationsUnavailable, target, onOpenPage, models, openTodo }: {
  onOpen?: (next: Parameters<Parameters<typeof useFactoryInbox>[0]['onOpen']>[0]) => void; storeKey?: string; projectName?: (id: string) => string | undefined;
  inboxEnabled?: boolean; showInbox?: boolean; sidebar?: boolean; visible?: boolean;
  notificationsUnavailable?: boolean; target?: FactoryNotificationTarget; onOpenPage?: OpenLibraryTab;
  models?: ModelPickerSource[];
  /* A to-do Capture's Open opens, by its ID. */
  openTodo?: string;
}) {
  const inbox = useFactoryInbox({ enabled: inboxEnabled, storeKey, onOpen });
  const lines = useIgnoredEnvLines(true, true);
  return <>
    <nav aria-label="Test sidebar">
      <button type="button" onClick={inbox.showList}>Inbox</button>
      {target && <button type="button" onClick={() => inbox.showNotification(target)}>Notification</button>}
      {openTodo && <button type="button" onClick={() => inbox.showAdded(openTodo, 'Captured to-do')}>Open captured to-do</button>}
      {sidebar && <InboxSidebarSection inbox={inbox} active visible={visible} envLines={lines}
        notificationsUnavailable={notificationsUnavailable} />}
      {sidebar && <InboxReconnectingLine stale={inbox.load.stale} />}
    </nav>
    <main>{showInbox && <FactoryInboxMain inbox={inbox} storeKey={storeKey} projectName={projectName} onOpenPage={onOpenPage}
      models={models} />}</main>
  </>;
}

/* This window runs the same pane controller and agent routing as the app while
   keeping the Inbox stream alive as the selected work item changes. */
function InboxWithAgentTabs() {
  const panes = useWorkspaceTabs('account-1');
  const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: next => {
    if (next.kind === 'item') panes.open({ kind: 'workItem', id: next.id });
  } });
  const lines = useIgnoredEnvLines(true, true);
  const items = useWorkspaceItems('account-1', panes, inbox, null, true, true, () => {});
  const route = panes.route;
  return <>
    <nav aria-label="Test sidebar"><InboxSidebarSection inbox={inbox} active visible envLines={lines} /></nav>
    <main>{route?.kind === 'agent' && route.id
      ? <FactoryAgentTab sessionId={route.id} section={route.section} active inbox={inbox}
        receipt={items.receipts.get(route.id)} onOutcome={() => {}} onBack={() => panes.history(-1)} />
      : <FactoryInboxMain inbox={inbox} storeKey="account-1" />}</main>
  </>;
}

const group = (name: string) => screen.getByRole('list', { name });
const rowTitles = (name: string) => within(group(name)).getAllByRole('button').map(button => button.textContent);

/* The rows of the coordinators' requests in the Work items list's Needs you group, in the order it draws them. */
function requestRows(): HTMLElement[] {
  const needsYou = within(screen.getByTestId('factory-work-items')).queryByRole('region', { name: 'Needs you' });
  return needsYou ? Array.from(needsYou.querySelectorAll<HTMLElement>('.factory-request-row')) : [];
}
/* What each request's row asks, in order. */
const requestTexts = () => requestRows().map(row => row.querySelector('.factory-ask-row__text')?.textContent);
/* The one row of a coordinator's request whose line says `text`. */
function requestRow(text: string | RegExp): HTMLElement {
  const rows = requestRows().filter(row => {
    const said = row.querySelector('.factory-ask-row__text')?.textContent ?? '';
    return typeof text === 'string' ? said === text : text.test(said);
  });
  expect(rows).toHaveLength(1);
  return rows[0];
}
const findRequestRow = (text: string | RegExp) => waitFor(() => requestRow(text));
/* The words of the app's open hints (Tooltip), which Base UI draws in a portal. */
const hints = () => Array.from(document.querySelectorAll('[data-side]'), element => element.textContent ?? '');
/* Opens the work item page's Answer, which shows the current agent's open
   asks in a popover under the stage row while that agent asks, each as its
   full card (AskCardsInFull), and returns queries inside the popover.
   `stage` is the agent's stage, which names it. */
/* Opens the stage row's Answer: the line's own, not an Answer of a card
   under the row. */
async function openAnswers(stage = 'Build') {
  const row = await screen.findByRole('region', { name: 'Stage' });
  const line = await waitFor(() => row.querySelector<HTMLElement>('.factory-stage-row__line')!);
  await userEvent.click(await within(line).findByRole('button', { name: /^Answer/ }));
  return within(await screen.findByRole('dialog', { name: `What ${stage} asks` }));
}
/* The full card in the open Answer popover whose heading says `question`,
   as queries inside it. The card holds all that a row's Details held. */
function answerCard(question: string | RegExp) {
  const answers = within(screen.getByRole('dialog', { name: /^What .+ asks$/ }));
  return within(answers.getByRole('heading', { name: question }).closest<HTMLElement>('[data-factory-ask]')!);
}

/* Sets the Work items list's "Rules to review" chip from its filter menu. */
async function filterRules() {
  await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: 'Filter' }));
  await userEvent.click(within(await screen.findByRole('dialog', { name: 'Filter' })).getByRole('button', { name: 'Rules to review' }));
}

async function openStream() {
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances.forEach(stream => stream.onopen?.()); });
}

async function frame(next: InboxSnapshot, kind = 'ask.opened', data: unknown = {}) {
  state = next;
  await act(async () => { Stream.instances.forEach(stream => stream.frame(kind, next.as_of_seq, data)); });
}

/* The pointer and the focus leave the Work items list, which a click put
   there, so the list holds no more. */
function leaveList() {
  fireEvent.pointerLeave(screen.getByTestId('factory-work-items'));
  act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
}

describe('the side bar', () => {
  it.each(['work item page', 'agent tab'])('keeps setup retry in the %s after the answered hand-off closes', async surface => {
    const row = ask('offer', { kind: 'next_agent', work_item_id: workItemUuid(1), session_id: 'a1', opened_seq: 39,
      summary: 'Ready for Answer', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null,
        effort: null, ultracode: false, start_line: 'Inspect parser.', repositories: [], proposed_by_session_id: null, proposed_by_name: null } });
    state.open_asks = [row];
    const prior = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (url.endsWith('/factory/asks/offer/answer') && init?.method === 'POST') {
        state.open_asks = [];
        return json({ ask_id: row.ask_id, state: 'answered' });
      }
      /* The go the sidecar saved, which the work item's page reads again once the ask closes. */
      if (String(url).includes('/launch-opening') && !state.open_asks.length) {
        return json({ work_item_id: workItemUuid(1), ask_id: 'offer', opened_seq: 39, original_opening: false, state: 'approved',
          pick: { model: null, effort: null, ultracode: false }, work_kind: 'general', flow_agent: 'answer', start_line: 'Inspect parser.', session_id: null });
      }
      return prior(url, init);
    });
    const setupFailed = { code: 'setup_failed', output: 'Checkout needs attention.', timedOut: false } as const;
    vi.spyOn(factoryLaunch, 'heldSetup').mockImplementation(async () => (refused ? setupFailed : null));
    const current = { sessionId: 'a1', name: 'start-work-1', workItemId: workItemUuid(1), flowAgent: 'start_work', cliVersion: '2.1.322',
      model: null, effort: null, ultracode: false, permissionMode: 'default', cwd: '/work', commit: null, running: true, exitCode: null };
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([current]);
    vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
    vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
    let refused = false;
    let refuse!: () => void;
    const launch = vi.spyOn(factoryLaunch, 'launch').mockImplementationOnce(() => new Promise(done => {
      refuse = () => { refused = true; done({ ok: false, refusal: setupFailed }); };
    }));
    function Surface() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'test', onOpen: () => {} });
      return surface === 'work item page' ? <FactoryInboxMain inbox={inbox} storeKey="test" />
        : <FactoryAgentTab sessionId={current.sessionId} receipt={current} inbox={inbox} active
            onOutcome={() => {}} onBack={() => {}} />;
    }
    render(<Surface />);
    await openStream();
    if (surface === 'work item page') await userEvent.click(await screen.findByRole('button', { name: 'A asks' }));
    const start = await screen.findByRole('button', { name: 'Start' });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(launch).toHaveBeenCalledOnce());
    await act(async () => refuse());
    /* Each shows the failed Start as an error row, and Details holds its log and Retry. */
    await openDetails(/^Error/);
    expect(await screen.findByText('Checkout needs attention.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  });

  it.each([
    ['next-agent', { kind: 'next_agent', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
        start_line: 'Inspect parser.', repositories: [], proposed_by_session_id: null, proposed_by_name: null } }, 'Start'],
    ['sign-off', { kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } }, 'Sign off'],
  ] as const)("lists an open %s ask as its work item's row alone, with its card on the work item's page", async (_kind, fields, action) => {
    state.open_asks = [ask('offer', { ...fields, work_item_id: workItemUuid(1), session_id: 'a1', opened_seq: 39,
      summary: 'Ready for Answer' } as Partial<FactoryAsk>)];
    vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
    vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
    render(<Window storeKey="test" />);
    await openStream();
    const main = within(screen.getByRole('main'));
    const row = within(await main.findByRole('region', { name: 'Needs you' })).getByRole('button', { name: 'A asks' });
    expect(within(row.closest<HTMLElement>('[data-work-item-id]')!).getByText('1 ask')).toBeVisible();
    expect(main.queryByRole('article')).toBeNull();
    expect(main.queryByText('Ready for Answer')).toBeNull();
    expect(main.queryByRole('button', { name: action })).toBeNull();
    await userEvent.click(row);
    expect(await main.findByRole('button', { name: action })).toBeVisible();
  });

  describe("a Start that Auto sent and whose launch started no agent", () => {
    const pick = { model: null, effort: null, ultracode: false };
    const offer = ask('offer', { kind: 'next_agent', work_item_id: workItemUuid(1), session_id: 'a1', opened_seq: 39,
      summary: 'Ready for Answer', handoff: { kind: 'next', flow_agent: 'start_work', report_written: true }, auto: { decision: 'start' },
      proposal: { flow_agent: 'answer', harness: 'claude_code', launch_mode: 'own_login', ...pick, start_line: 'Inspect parser.', repositories: [],
        proposed_by_session_id: null, proposed_by_name: null } });
    const setupFailed = { code: 'setup_failed', output: 'Checkout needs attention.', timedOut: false } as const;
    /* The go as the sidecar saved it for Auto's Start, with the line it recorded for the pick. */
    const savedGo = { work_item_id: workItemUuid(1), ask_id: 'offer', opened_seq: 39, original_opening: false, state: 'approved', pick,
      work_kind: 'general', flow_agent: 'answer', start_line: 'Inspect parser.', session_id: null };

    /* The sidecar takes Auto's Start and closes the ask, and answers the
       saved go's read with `go`, or 404 for null. */
    function sidecar(go: () => object | null) {
      state.open_asks = [offer];
      const posted: unknown[] = [];
      const prior = vi.mocked(authFetch).getMockImplementation()!;
      vi.mocked(authFetch).mockImplementation(async (url, init) => {
        if (url.endsWith('/factory/asks/offer/answer') && init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)));
          state.open_asks = [];
          return json({ ask_id: 'offer', state: 'answered' });
        }
        if (String(url).includes('/launch-opening?ask_id=offer')) {
          const saved = go();
          return saved ? json(saved) : json({ detail: 'not_found' }, 404);
        }
        return prior(url, init);
      });
      vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
      vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
      return posted;
    }

    it('stays in the Inbox as a click’s kept Start does, over the go the sidecar saved, and its Retry launches that go', async () => {
      const posted = sidecar(() => savedGo);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(setupFailed);
      const started = { sessionId: 'b7', name: 'answer-1', workItemId: workItemUuid(1), flowAgent: 'answer', cliVersion: '2.1.322',
        model: null, effort: null, ultracode: false, permissionMode: 'default', cwd: '/work', commit: null, running: true, exitCode: null };
      const launch = vi.spyOn(factoryLaunch, 'launch').mockResolvedValueOnce({ ok: false, refusal: setupFailed })
        .mockResolvedValue({ ok: true, agent: started });
      render(<Window storeKey="test" />);
      await openStream();
      /* No click: Auto's Start goes once the view is live, and its launch ends on the failed setup. */
      await waitFor(() => expect(launch).toHaveBeenCalledOnce());
      expect(posted).toEqual([{ decision: 'start', opened_seq: 39, pick, memory_level: null, by_auto: true }]);
      expect(launch.mock.calls[0].slice(0, 2)).toEqual(['offer', undefined]);
      expect(await screen.findByText('Checkout needs attention.')).toBeVisible();
      const retry = screen.getByRole('button', { name: 'Retry' });
      await waitFor(() => expect(retry).toBeEnabled());
      await userEvent.click(retry);
      await waitFor(() => expect(launch).toHaveBeenCalledTimes(2));
      expect(launch.mock.calls[1].slice(0, 2)).toEqual(['offer', 'retry']);
      expect(launch.mock.calls[1][2]).toMatchObject({ expectedOpenedSeq: 39 });
      expect(posted).toHaveLength(1);
      /* The Retry started the agent, so the kept Start leaves. */
      await waitFor(() => expect(screen.queryByText('Checkout needs attention.')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    });

    it('names the agent that asked by its kind on its card', async () => {
      state.sessions = state.sessions.map(row => row.session_id === 'a1' ? { ...row, name: 'build-8cb51212', flow_agent: 'build' } : row);
      sidecar(() => savedGo);
      state.open_asks = [{ ...offer, agent_name: 'build-8cb51212' }];
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(setupFailed);
      vi.spyOn(factoryLaunch, 'launch').mockResolvedValue({ ok: false, refusal: setupFailed });
      render(<Window storeKey="test" />);
      await openStream();
      const main = screen.getByRole('main');
      expect(await within(main).findByText(/^Build · A asks/)).toBeVisible();
      expect(main).not.toHaveTextContent('build-8cb51212');
    });

    /* The card's Repositories row and its Remove read them, and a read of the state leaves them out. */
    it.each([
      ['a kept Start of Build', 'build', true, true], ['a kept Start of an agent that makes no branch', 'answer', true, false], ['no kept Start', 'build', false, false],
    ] as const)('asks for the repositories on the list only where its card needs them: %s', async (_case, flow_agent, auto, asks) => {
      state.open_asks = [{ ...offer, proposal: { ...offer.proposal!, flow_agent }, ...(!auto && { auto: undefined }) }];
      const prior = vi.mocked(authFetch).getMockImplementation()!;
      vi.mocked(authFetch).mockImplementation(async (url, init) => {
        if (url.endsWith('/factory/asks/offer/answer') && init?.method === 'POST') return json({ detail: 'failed' }, 500);
        if (String(url).includes('/launch-opening?ask_id=offer')) return json({ detail: 'failed' }, 503);
        return prior(url, init);
      });
      vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
      vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
      vi.spyOn(factoryLaunch, 'previewWorktree').mockResolvedValue({ kind: 'ok', value: { held_by: null, holder_session_id: null, holder_busy: false,
        holder_background: false, holder_state_since: null, uncommitted: [], ports: {} } });
      const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => /include=[^&]*repositories/.test(String(url))).length;
      render(<Window storeKey="test" />);
      await openStream();
      const main = within(screen.getByRole('main'));
      expect(await main.findByRole('button', { name: 'A asks' })).toBeVisible();
      if (auto) expect(await main.findByRole('article')).toBeVisible();
      else expect(main.queryByRole('article')).toBeNull();
      if (asks) await waitFor(() => expect(reads()).toBeGreaterThan(0));
      else expect(reads()).toBe(0);
    });

    it('shows its failure once, on the open ask’s own card, and the saved go’s once the ask closes', async () => {
      state.open_asks = [offer];
      const posted = vi.fn();
      const prior = vi.mocked(authFetch).getMockImplementation()!;
      vi.mocked(authFetch).mockImplementation(async (url, init) => {
        /* The answer and the go's read both fail while the ask is open, so Auto keeps a Start whose ask still waits. */
        if (url.endsWith('/factory/asks/offer/answer') && init?.method === 'POST') {
          posted();
          return json({ detail: 'failed' }, 500);
        }
        if (String(url).includes('/launch-opening?ask_id=offer')) return state.open_asks.length ? json({ detail: 'failed' }, 503) : json(savedGo);
        return prior(url, init);
      });
      vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
      vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(setupFailed);
      render(<Window storeKey="test" />);
      await openStream();
      await waitFor(() => expect(posted).toHaveBeenCalled());
      await act(async () => { await new Promise(resolve => { setTimeout(resolve, 100); }); });
      const main = within(screen.getByRole('main'));
      expect(main.getByRole('button', { name: 'A asks' })).toBeVisible();
      expect(main.getAllByRole('article')).toHaveLength(1);
      expect(main.getByText(ANSWER_FAILED)).toBeVisible();
      await frame({ ...state, open_asks: [], as_of_seq: state.as_of_seq + 1 }, 'ask.answered', { ask_id: 'offer', opened_seq: 39, decision: 'start' });
      expect(await main.findByText('Checkout needs attention.')).toBeVisible();
      expect(main.getByRole('button', { name: 'Retry' })).toBeVisible();
    });

    it('announces changed skill warnings when Auto kept the Start and the saved opening cannot be read', async () => {
      vi.mocked(authFetch).mockResolvedValue(json({ detail: 'unavailable' }, 503));
      const started = vi.fn();
      const answer = vi.fn();
      const refusal = { code: 'go_refused', go: 'skill_warnings_changed' } as const;
      const kept = new Map([[askProjectionKey(offer), { ask: offer, refusal }]]);
      render(<FactoryAskCards asks={[]} retainStarts autoStarts={{ kept, answered: vi.fn(), started }}
        onAnswer={answer} onOpenTerminal={() => {}} />);
      const explanation = await screen.findByText('The skill warnings changed. Review the updated warnings before starting again.');
      expect(explanation.closest('[role="alert"]')).toBeVisible();
      expect(answer).not.toHaveBeenCalled();
      expect(started).not.toHaveBeenCalled();
    });

    it.each([
      ['the sidecar holds no go for the ask, as when it closed another way', null],
      ['the go is for another opening of the ask', { ...savedGo, opened_seq: 40 }],
      ["the go's agent started", { ...savedGo, state: 'used', session_id: 'b7' }],
    ])('leaves the list once %s', async (_case, go) => {
      vi.mocked(authFetch).mockImplementation(async url => (
        go && String(url).includes('/launch-opening?ask_id=offer') ? json(go) : json({ detail: 'not_found' }, 404)));
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
      const started = vi.fn();
      const kept = new Map([[askProjectionKey(offer), { ask: offer, refusal: { code: 'worktree_busy' } as const }]]);
      render(<FactoryAskCards asks={[]} retainStarts autoStarts={{ kept, answered: vi.fn(), started }} onAnswer={async () => undefined}
        onOpenTerminal={() => {}} />);
      await waitFor(() => expect(started).toHaveBeenCalledOnce());
      expect(started.mock.calls[0][0]).toMatchObject({ ask_id: 'offer', opened_seq: 39 });
      expect(screen.queryByRole('article')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open work item' })).toBeNull();
    });

    /* The sidecar declined Auto's Start and recorded no go: the ask waits on
       the user's own Start, as in Manual. The user's Start elsewhere then
       closes it with a go the sidecar holds, which no card of Auto's shows. */
    /* A kept Start's failure, under its card (startBox.answerFailed). */
    const ANSWER_FAILED = 'Couldn’t start this agent. Try again.';
    async function userStartsElsewhere(launches: number) {
      await waitFor(() => expect(factoryLaunch.launch).toHaveBeenCalledTimes(launches));
      await frame({ ...state, open_asks: [], as_of_seq: state.as_of_seq + 1 }, 'ask.answered', { ask_id: 'offer', opened_seq: 39, decision: 'start' });
      await act(async () => { await new Promise(resolve => { setTimeout(resolve, 50); }); });
    }

    it('keeps nothing of a Start whose answer the sidecar declined with 409 auto_declined, and shows no alert', async () => {
      state.open_asks = [offer];
      const posted: unknown[] = [];
      const prior = vi.mocked(authFetch).getMockImplementation()!;
      vi.mocked(authFetch).mockImplementation(async (url, init) => {
        if (url.endsWith('/factory/asks/offer/answer') && init?.method === 'POST') {
          posted.push(JSON.parse(String(init.body)));
          return json({ reason: 'auto_declined' }, 409);
        }
        /* No go of Auto's: its read finds the opening still open, and after the user's Start, the user's go. */
        if (String(url).includes('/launch-opening?ask_id=offer')) return json(posted.length && !state.open_asks.length ? savedGo : { ...savedGo, state: 'open' });
        return prior(url, init);
      });
      vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
      vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
      vi.spyOn(factoryLaunch, 'launch').mockResolvedValue({ ok: false, refusal: setupFailed });
      render(<Window storeKey="test" />);
      await openStream();
      await waitFor(() => expect(posted).toEqual([{ decision: 'start', opened_seq: 39, pick, memory_level: null, by_auto: true }]));
      await userStartsElsewhere(0);
      expect(screen.queryByText(ANSWER_FAILED)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open work item' })).toBeNull();
    });

    it("keeps nothing of a Start whose answer the branch route declined with auto_declined, and shows no alert", async () => {
      const build = { ...offer, proposal: { ...offer.proposal!, flow_agent: 'build' as const, work_kind: 'feature' as const } };
      state.open_asks = [build];
      vi.mocked(authFetch).mockImplementation(async (url) => {
        const path = String(url);
        if (path.split('?')[0].endsWith('/factory/state')) return json(state);
        if (path.includes('/launch-opening?ask_id=offer')) return json({ ...savedGo, flow_agent: 'build', work_kind: 'feature' });
        return json({ detail: 'not_found' }, 404);
      });
      vi.spyOn(factoryLaunch, 'supportsHostedClaude').mockReturnValue(true);
      vi.spyOn(factoryLaunch, 'preflight').mockResolvedValue([]);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
      vi.spyOn(factoryLaunch, 'previewWorktree').mockResolvedValue({ kind: 'ok', value: {
        held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
      } });
      const launch = vi.spyOn(factoryLaunch, 'launch').mockResolvedValue({ ok: false, refusal: { code: 'start_answer_refused', reason: 'auto_declined' } });
      render(<Window storeKey="test" />);
      await openStream();
      await userStartsElsewhere(1);
      expect(launch.mock.calls[0][2]).toMatchObject({ branchApproval: { decision: 'start', opened_seq: 39, by_auto: true },
        branch: { workItemId: workItemUuid(1), flowAgent: 'build', workKind: 'feature', name: null } });
      expect(screen.queryByText('The launch request changed. Check the picks and click Start to try again.')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Open work item' })).toBeNull();
    });

    /* The sidecar took Auto's Start, and the launch call after it failed: the
       go stands, so its card stays with the failure and a Start that launches it. */
    it('keeps a Start that failed after the sidecar took its answer, with the alert and a Start for its go', async () => {
      sidecar(() => savedGo);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
      vi.spyOn(factoryLaunch, 'launch').mockRejectedValueOnce(new Error('launch IPC failed'));
      render(<Window storeKey="test" />);
      await openStream();
      expect(await screen.findByText(ANSWER_FAILED)).toHaveAttribute('role', 'alert');
      expect(screen.getByRole('button', { name: 'Open work item' })).toBeVisible();
      await waitFor(() => expect(screen.getByRole('button', { name: /^Start$/ })).toBeEnabled());
    });

    /* No composer ran Auto's launch, so the kept Start's note names a held
       refusal that only a launching composer holds. */
    it.each([
      ['a busy folder', { code: 'worktree_busy' }, /Another agent is working in this branch/],
      ['an unconfirmed Anton start', { code: 'anton_start_unconfirmed' }, /Cowork couldn’t confirm whether Anton started/],
    ] as const)("shows the launch's refusal under the kept Start while the sidecar holds its go: %s", async (_case, refusal, text) => {
      sidecar(() => savedGo);
      vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
      vi.spyOn(factoryLaunch, 'launch').mockResolvedValue({ ok: false, refusal });
      render(<Window storeKey="test" />);
      await openStream();
      expect(await screen.findByText(text)).toBeVisible();
      expect(screen.getByRole('button', { name: 'Open work item' })).toBeVisible();
      /* The Done tab lists none of the work item, so it shows none of its kept Start either. */
      await userEvent.click(screen.getByRole('tab', { name: /^Done/ }));
      expect(screen.queryByText(text)).toBeNull();
      await userEvent.click(screen.getByRole('tab', { name: /^Open/ }));
      expect(await screen.findByText(text)).toBeVisible();
      /* A restored store starts a new epoch, whose list keeps nothing of the
         old one. A restore reaches the stream as a state change. */
      state = { ...state, epoch: state.epoch + 1, as_of_seq: 5 };
      await act(async () => { Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })); });
      await waitFor(() => expect(Stream.instances[1]).toBeDefined());
      await waitFor(() => expect(screen.queryByText(text)).toBeNull());
      await act(async () => { Stream.instances[1].onopen?.(); });
      expect(screen.queryByText(text)).toBeNull();
    });
  });

  it('shares one snapshot and stream across the list and cards and releases them when Factory closes', async () => {
    const view = render(<Window inboxEnabled={false} />);
    const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.split('?')[0].endsWith('/factory/state'));
    expect(reads()).toHaveLength(0);
    view.rerender(<Window storeKey="account-1" />);
    await openStream();
    expect(reads()).toHaveLength(2); // initial snapshot plus stream-open reconciliation
    expect(Stream.instances).toHaveLength(1);
    view.rerender(<Window inboxEnabled={false} />);
    expect(Stream.instances[0].close).toHaveBeenCalledOnce();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(reads()).toHaveLength(2);
  });

  it("answers a sign-off on the work item's page, whose row alone lists it in the Inbox", async () => {
    const handoff = ask('signoff', { kind: 'sign_off', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 39,
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    state.open_asks = [handoff];
    const calls = vi.mocked(authFetch);
    const original = calls.getMockImplementation()!;
    calls.mockImplementation(async (url, init) => {
      if (url.endsWith('/factory/asks/signoff/answer') && init?.method === 'POST') {
        state.open_asks = [];
        return json({ ask_id: handoff.ask_id, state: 'answered' });
      }
      return original(url, init);
    });
    render(<Window />);
    await openStream();
    for (const tab of [/^Open/, /^Done/, /^Dropped/, /^All/]) {
      await userEvent.click(screen.getByRole('tab', { name: tab }));
      expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    }
    await userEvent.click(within(group('Needs you')).getByRole('button', { name: /A asks/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Sign off' }));
    /* The answered sign-off leaves the page for its History. */
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: /^Inbox$/ }));
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    const posts = calls.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ decision: 'sign_off', opened_seq: 39 }]);
  });

  it('leaves a sign-off unanswered by plain keys after a close check opened over its row is cancelled', async () => {
    const handoff = ask('signoff', { kind: 'sign_off', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 39,
      summary: 'Review the parser change.', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } });
    state.open_asks = [handoff];
    const calls = vi.mocked(authFetch);
    const original = calls.getMockImplementation()!;
    calls.mockImplementation(async (url, init) => {
      if (url.endsWith(`/factory/work-items/${workItemUuid(1)}/done`) && init?.method === 'POST') {
        return json({ kind: 'transition', closed: false, dropped: false, needs_confirm: true, results: [],
          open_asks: [{ work_item_id: workItemUuid(1), ask_id: 'signoff', summary: 'Review the parser change.' }], running_agents: [],
          uncommitted_files: [], unpushed_branches: [], unavailable: [], confirmation_token: 'confirm-1', undo_token: null, undo_until: null });
      }
      return original(url, init);
    });
    /* The page with the app's work item shortcuts and close check. */
    function WithKeys() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      return <>
        <main data-factory-key-view=""><FactoryInboxMain inbox={inbox} storeKey="account-1" /></main>
        {inbox.load.snapshot && <WorkItemLifecycleHost storeKey="account-1" inbox={inbox} showPending />}
        <FactoryKeysHost inbox={inbox} pageVisible />
      </>;
    }
    render(<ToastProvider><FactoryWorkItemActions><WithKeys /></FactoryWorkItemActions></ToastProvider>);
    await openStream();
    await userEvent.click((await screen.findAllByRole('button', { name: /A asks/ }))[0]);
    await screen.findByRole('button', { name: 'Sign off' });
    /* A moves to the sign-off's row, and E opens the close's check over it. */
    await userEvent.keyboard('a');
    const row = document.querySelector<HTMLElement>('[data-factory-ask="signoff"]')!;
    expect(row).toHaveFocus();
    await userEvent.keyboard('e');
    expect(await screen.findByRole('dialog')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(row).toHaveFocus());
    await userEvent.keyboard('{Enter} ');
    expect(calls.mock.calls.filter(([url]) => String(url).endsWith('/answer'))).toEqual([]);
    expect(screen.getByRole('button', { name: 'Sign off' })).toBeEnabled();
  });

  it('refreshes the open description after an outside edit at the same event cursor', async () => {
    state.work_items[1] = { ...state.work_items[1], notes_page_id: 'note-2' };
    let version = 1;
    const fetch = vi.mocked(authFetch);
    const original = fetch.getMockImplementation()!;
    /* Each version builds on the one before it, so Overview's open document
       takes a newer version in by itself (followsNewer). */
    const saved = (number: number): PageVersion => ({ page_id: 'note-2', version: number, sha256: 'sha-' + number,
      base_version: number > 1 ? number - 1 : null, actor: { kind: 'user', id: 'owner' }, summary: null, restored_from: null,
      created_at: '2026-12-04T11:00:00Z' });
    fetch.mockImplementation(async (url, init) => {
      if (url.endsWith('/factory/library/pages/note-2')) {
        return json({ page_id: 'note-2', kind: 'user_story', project_id: 'p1', version, head_version: version,
          file_state: 'ok', body_markdown: 'Description version ' + version });
      }
      if (url.endsWith('/factory/library/pages/note-2/versions')) {
        return json(versionListOf(Array.from({ length: version }, (_, index) => saved(version - index))));
      }
      const number = url.match(/\/factory\/library\/pages\/note-2\/versions\/(\d+)$/)?.[1];
      if (number) return json({ ...saved(Number(number)), body_markdown: 'Description version ' + number });
      return original(url, init);
    });
    render(<Window />);
    await openStream();
    await userEvent.click(within(group('In progress')).getByRole('button', { name: /B runs/ }));
    /* Overview's document is the note open for typing. */
    const overview = () => screen.getByRole('tabpanel', { name: 'Overview' });
    expect(await within(overview()).findByText('Description version 1')).toBeInTheDocument();
    expect(await within(overview()).findByRole('textbox', { name: 'Markdown' })).toBeInTheDocument();

    const snapshotReads = () => fetch.mock.calls.filter(([url]) => url.split('?')[0].endsWith('/factory/state')).length;
    const previousReads = snapshotReads();
    const noteReads = () => fetch.mock.calls.filter(([url]) => url.endsWith('/factory/library/pages/note-2')).length;
    const previousNoteReads = noteReads();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await act(async () => {
      Stream.instances[0].frame('work_item.changed', state.as_of_seq + 1);
      await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
    });
    expect(snapshotReads()).toBeGreaterThan(previousReads);
    expect(noteReads()).toBe(previousNoteReads);

    version = 2;
    await act(async () => {
      Stream.instances[0].dispatchEvent(new Event('factory-state-changed'));
      await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
    });
    /* The note's read, then its versions' reads, before the document takes version 2. */
    await act(async () => { await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS); });
    expect(within(overview()).getByText('Description version 2')).toBeInTheDocument();
    expect(Stream.instances).toHaveLength(1);
  });

  it("draws an open coordinator question as a row whose name and Answer open the coordinator's Chat, and nothing once it is answered", async () => {
    const question = ask('coordinator-question', {
      kind: 'question', harness: 'codex_engine', session_id: 'coordinator-1', work_item_id: null, opened_seq: 40,
      summary: 'Which milestone comes first?', questions: [{ text: 'Milestone', options: [], multi_select: false, is_other: true }],
      source: 'mcp', expiry_effect: 'no_answer', expires_at: minutesAgo(-10),
    });
    state = snapshot({ open_asks: [question,
      ask('unrelated', { kind: 'question', project_id: 'other', summary: 'Library question' }),
      { ...question, ask_id: 'item-question', opened_seq: 39, work_item_id: workItemUuid(1), summary: 'For the item' },
    ], sessions: [agent('coordinator-1', null, { harness: 'codex_engine', flow_agent: 'coordinator' })] });
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} projectName={id => id === 'p1' ? 'Compiler' : undefined} />);
    await openStream();
    const row = within(await findRequestRow('Which milestone comes first?'));
    expect(row.getAllByRole('button').map(button => button.textContent)).toEqual(['Coordinator · Compiler', 'Answer']);
    expect(row.queryByRole('textbox')).toBeNull();
    expect(screen.queryByText('For the item')).toBeNull();
    /* A question no agent and no work item owns has its own project's row. */
    expect(within(requestRow('Library question')).getByRole('button', { name: 'Coordinator · other' })).toBeVisible();
    for (const name of ['Coordinator · Compiler', 'Answer']) {
      onOpen.mockClear();
      await userEvent.click(row.getByRole('button', { name }));
      expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator', notification: {
        kind: 'coordinator', projectId: 'p1', section: 'chat', askId: 'coordinator-question', storeEpoch: 1, openedSeq: 40,
      } });
    }
    leaveList();
    state = snapshot({ as_of_seq: 41 });
    await act(async () => {
      Stream.instances[0].dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({
        kind: 'ask.answered', seq: 41, project_id: 'p1', data: { ask_id: question.ask_id, opened_seq: 40 },
      }) }));
    });
    await waitFor(() => expect(requestTexts()).not.toContain('Which milestone comes first?'));
    expect(screen.queryByText('Which milestone comes first?')).toBeNull();
    expect(screen.queryByText(/Answered/)).toBeNull();
  });

  it("lists no request row for the coordinator's kept plan, and counts none: its own page holds the card", async () => {
    const kept = keptAsk('kept-plan', {
      original_kind: 'plan_review', shown: { shows: 'plan', plan: '1. Read the logs.', plan_truncated: false }, actions: ['ask_again', 'dismiss'],
      answer_max_chars: null, original_opened_at: minutesAgo(25),
    }, { session_id: 'coordinator-1', work_item_id: null, summary: 'Plan', opened_seq: 40, opened_at: minutesAgo(1) });
    state = snapshot({ open_asks: [kept], sessions: [agent('coordinator-1', null, { flow_agent: 'coordinator' })] });
    const question = ask('coordinator-question', { kind: 'question', session_id: 'coordinator-1', work_item_id: null, opened_seq: 41,
      summary: 'Which milestone comes first?', source: 'mcp', expiry_effect: 'no_answer' });
    state = { ...state, open_asks: [...state.open_asks, question] };
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <FactoryInboxMain inbox={inbox} storeKey="account-1" />;
    }
    render(<Counted />);
    await openStream();
    /* Its live question still has a row and still counts. */
    await findRequestRow('Which milestone comes first?');
    expect(requestTexts()).toEqual(['Which milestone comes first?']);
    expect(openAskCount).toBe(1);
  });

  it("keeps the coordinator's question under a Kind chip, narrows it by Project, and hides it under Rules", async () => {
    state = snapshot({ open_asks: [ask('coordinator-question', {
      kind: 'question', harness: 'codex_engine', session_id: 'coordinator-1', work_item_id: null, opened_seq: 40,
      summary: 'Which milestone comes first?', questions: [{ text: 'Milestone', options: [], multi_select: false, is_other: true }],
      source: 'mcp', expiry_effect: 'no_answer', expires_at: minutesAgo(-10),
    })], work_items: [workItem(1, { work_kind: 'feature' }), workItem(2, { project_id: 'p2', work_kind: 'small_fix' })],
    sessions: [agent('coordinator-1', null, { harness: 'codex_engine', flow_agent: 'coordinator' })] });
    render(<Window storeKey="account-1" projectName={id => ({ p1: 'Compiler', p2: 'Billing' } as Record<string, string>)[id]} />);
    await openStream();
    const main = within(screen.getByRole('main'));
    const pick = async (property: string, value: string) => {
      await userEvent.click(main.getByRole('button', { name: 'Filter' }));
      const menu = within(await screen.findByRole('dialog', { name: 'Filter' }));
      await userEvent.click(menu.getByRole('button', { name: property }));
      await userEvent.click(menu.getByRole('checkbox', { name: value }));
      await userEvent.keyboard('{Escape}');
    };
    expect(await findRequestRow('Which milestone comes first?')).toBeVisible();
    // A Kind chip hides the Compiler work item, and its project's question stays.
    await pick('Kind', 'Small fix');
    expect(main.queryByRole('button', { name: 'Work item 1' })).toBeNull();
    expect(requestTexts()).toEqual(['Which milestone comes first?']);
    await pick('Project', 'Billing');
    expect(requestRows()).toEqual([]);
    await userEvent.click(main.getByRole('button', { name: 'Clear' }));
    expect(requestTexts()).toEqual(['Which milestone comes first?']);
    await filterRules();
    expect(requestRows()).toEqual([]);
  });

  it("keeps a Claude Code coordinator's own plan and question under a Kind chip, and hides them under Rules", async () => {
    const hook: Partial<FactoryAsk> = { source: 'hook', harness: 'claude_code', session_id: 'coordinator-1', work_item_id: null,
      answerable_in: ['inbox', 'tab'] };
    state = snapshot({ open_asks: [
      ask('coordinator-plan', { ...hook, kind: 'plan_review', opened_seq: 40, summary: 'ExitPlanMode', handoff: null,
        plan: '## Split the epic' }),
      ask('coordinator-hook-question', { ...hook, kind: 'question', opened_seq: 41, summary: 'AskUserQuestion',
        questions: [{ text: 'Which milestone comes first?', options: [{ label: 'Compile', description: null },
          { label: 'Verify', description: null }], multi_select: false, is_other: true }] }),
    ], work_items: [workItem(1, { work_kind: 'feature' })],
    sessions: [agent('coordinator-1', null, { harness: 'claude_code', flow_agent: 'coordinator', name: 'coordinator-1' })] });
    render(<Window storeKey="account-1" projectName={id => id === 'p1' ? 'Compiler' : undefined} />);
    await openStream();
    const main = within(screen.getByRole('main'));
    expect(await findRequestRow('Coordinator’s plan is ready')).toBeVisible();
    await userEvent.click(main.getByRole('button', { name: 'Filter' }));
    const menu = within(await screen.findByRole('dialog', { name: 'Filter' }));
    await userEvent.click(menu.getByRole('button', { name: 'Kind' }));
    await userEvent.click(menu.getByRole('checkbox', { name: 'Small fix' }));
    await userEvent.keyboard('{Escape}');
    expect(main.queryByRole('button', { name: 'Work item 1' })).toBeNull();
    expect(requestTexts()).toEqual(['Coordinator’s plan is ready', 'Which milestone comes first?']);
    await userEvent.click(main.getByRole('button', { name: 'Clear' }));
    await filterRules();
    expect(requestRows()).toEqual([]);
  });

  it('shows both projects of a grouped notification with their Replace and Restart rows, and leaves out a Replace whose note is being written', async () => {
    const offers = [
      ask('replace', { kind: 'coordinator_replace', project_id: 'p1', work_item_id: null, session_id: 'coord-1', opened_seq: 40 }),
      ask('restart', { kind: 'coordinator_restart', project_id: 'p2', work_item_id: null, session_id: 'coord-2', opened_seq: 41 }),
      ask('writing', { kind: 'coordinator_replace', project_id: 'p3', work_item_id: null, session_id: 'coord-3', opened_seq: 42, coordinator_writing: true }),
    ];
    state = snapshot({ open_asks: offers });
    render(<Window target={{ kind: 'inbox', needsYou: true }} onOpenPage={vi.fn()} />);
    await openStream();
    await userEvent.click(screen.getByRole('button', { name: 'Notification' }));
    const restart = within(requestRow(/^Restart the coordinator from its note\?/));
    expect(restart.getByRole('button', { name: 'Coordinator · p2' })).toBeVisible();
    expect(restart.getByRole('button', { name: 'Restart' })).toBeVisible();
    expect(restart.getByRole('button', { name: 'Leave it stopped' })).toBeVisible();
    expect(restart.getByRole('button', { name: /^More actions / })).toBeVisible();
    const replace = within(requestRow(/^Replace the coordinator\?/));
    expect(replace.getByRole('button', { name: 'Coordinator · Engineering' })).toBeVisible();
    expect(replace.getByRole('button', { name: 'Replace' })).toBeEnabled();
    expect(replace.getByRole('button', { name: 'Keep this one' })).toBeEnabled();
    expect(requestRows()).toHaveLength(2);
  });

  it("draws the coordinator's request to end as a row that says what it asks, with an Answer and no End agent", async () => {
    state = snapshot({ open_asks: [ask('coordinator-close', {
      kind: 'session_close', harness: 'codex_engine', session_id: 'coordinator-1', work_item_id: null, opened_seq: 40,
      agent_name: 'coordinator-1', summary: 'End coordinator-1?', answerable_in: ['inbox'],
    })], sessions: [agent('coordinator-1', null, { harness: 'codex_engine', flow_agent: 'coordinator', name: 'coordinator-1' })] });
    render(<Window projectName={id => id === 'p1' ? 'Compiler' : undefined} />);
    await openStream();
    const row = within(await findRequestRow('End Coordinator?'));
    expect(row.getAllByRole('button').map(button => button.textContent)).toEqual(['Coordinator · Compiler', 'Answer']);
    expect(row.queryByRole('button', { name: 'End agent' })).toBeNull();
  });

  it('leaves the asks of a work item reminded later out of the open-ask count', async () => {
    state = snapshot({
      work_items: [workItem(1, { id: workItemUuid(1), snoozed_until: new Date(NOW + 3_600_000).toISOString() }),
        workItem(2, { id: workItemUuid(2) })],
      open_asks: [ask('reminded', { work_item_id: workItemUuid(1), opened_seq: 40 }),
        ask('shown', { work_item_id: workItemUuid(2), opened_seq: 41 })],
    });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return null;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(openAskCount).toBe(1));
  });

  it('moves a work item to In progress while its next agent starts, out of the open-ask count, and names the start that failed', async () => {
    const pick = { launch_mode: 'own_login', model: null, effort: null, ultracode: false } as const;
    const build = ask('next', { kind: 'next_agent', work_item_id: workItemUuid(1), session_id: 'plan-1', opened_seq: 40, summary: 'Plan is done.',
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'build', harness: 'claude_code', ...pick, start_line: 'Build it.', proposed_by_session_id: null, proposed_by_name: null } });
    state = snapshot({ work_items: [workItem(1, { id: workItemUuid(1), title: 'Login flake' })], open_asks: [build],
      unread: [{ entry_key: workItemUuid(1), last_read_seq: 2, marked_seq: 40, unread_reason: 'ask.next_agent', unread_params: { agent: 'start_work', other_agent: 'build' } }] });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <InboxSidebarSection inbox={inbox} active visible envLines={[]} />;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(openAskCount).toBe(1));
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('Plan is done. Build is next.')]);
    let run: StartRun | null = null;
    act(() => { run = beginStart({ ask_id: 'next', opened_seq: 40, store_epoch: undefined, work_item_id: workItemUuid(1), agent: 'build', pick, own_pick: false }); });
    expect(openAskCount).toBe(0);
    /* The start is later than the change that made the row New, so the row says how the start stands. */
    expect(rowTitles('In progress')).toEqual([expect.stringMatching(/^Login flake(?!.*is next)/)]);
    act(() => run!.held({ by: 'read_failed' }));
    expect(openAskCount).toBe(1);
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('Build didn’t start')]);
  });

  it('names and counts only the asks that still wait while the next agent of their work item starts', async () => {
    const pick = { launch_mode: 'own_login', model: null, effort: null, ultracode: false } as const;
    const build = ask('next', { kind: 'next_agent', work_item_id: workItemUuid(1), session_id: 'plan-1', opened_seq: 40, summary: 'Plan is done.', opened_at: minutesAgo(9),
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
      proposal: { flow_agent: 'build', harness: 'claude_code', ...pick, start_line: 'Build it.', proposed_by_session_id: null, proposed_by_name: null } });
    const question = ask('q1', { kind: 'question', work_item_id: workItemUuid(1), session_id: 'plan-1', opened_seq: 41, summary: 'Which export comes first?', opened_at: minutesAgo(1) });
    state = snapshot({ work_items: [workItem(1, { id: workItemUuid(1), title: 'Login flake' })], open_asks: [build, question] });
    render(<Window />);
    await openStream();
    const line = () => within(group('Needs you')).getByRole('button', { name: /Login flake/ });
    const listed = () => within(screen.getByTestId('factory-work-items')).getByRole('button', { name: 'Login flake' }).closest<HTMLElement>('[data-work-item-id]')!;
    await waitFor(() => expect(listed()).toHaveTextContent('2 asks'));
    expect(line()).not.toHaveTextContent('Which export comes first?');
    act(() => { beginStart({ ask_id: 'next', opened_seq: 40, store_epoch: undefined, work_item_id: workItemUuid(1), agent: 'build', pick, own_pick: false }); });
    expect(listed()).toHaveTextContent('1 ask');
    expect(line()).toHaveTextContent('Which export comes first?');
  });

  it("lists an Anton coordinator's question as a row that opens its Chat, and counts it as open", async () => {
    state = snapshot({ open_asks: [ask('anton-coordinator', {
      kind: 'question', harness: 'anton', source: 'anton_stream', session_id: 'coordinator-1', work_item_id: null, opened_seq: 40,
      conversation_id: 'coordinator-1', question_id: 'ask:1', summary: 'Which milestone comes first?', expiry_effect: 'model_told',
      expires_at: minutesAgo(-10), questions: [{ text: 'Which milestone comes first?', options: [], multi_select: false, is_other: true }],
    })], sessions: [agent('coordinator-1', null, { harness: 'anton', flow_agent: 'coordinator', name: 'Anton' })] });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      const lines = useIgnoredEnvLines(true, true);
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <>
        <nav aria-label="Test sidebar"><InboxSidebarSection inbox={inbox} active visible envLines={lines} /></nav>
        <main><FactoryInboxMain inbox={inbox} storeKey="account-1" projectName={id => id === 'p1' ? 'Compiler' : undefined} /></main>
      </>;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(openAskCount).toBe(1));
    expect(screen.getByRole('tablist', { name: 'Work items' })).toBeVisible();
    const row = within(await findRequestRow('Anton asks: Which milestone comes first?'));
    expect(row.getAllByRole('button').map(button => button.textContent)).toEqual(['Coordinator · Compiler', 'Answer']);
    expect(row.queryByRole('textbox')).toBeNull();
  });

  it('drops the row of a coordinator question that expired', async () => {
    const question = ask('coordinator-question', {
      kind: 'question', harness: 'codex_engine', session_id: 'coordinator-1', work_item_id: null, opened_seq: 40,
      summary: 'Pick a milestone', questions: [], source: 'mcp', expiry_effect: 'no_answer', expires_at: minutesAgo(-10),
    });
    state = snapshot({ open_asks: [question] });
    render(<Window />);
    await openStream();
    expect(await findRequestRow('Pick a milestone')).toBeVisible();
    state = snapshot({ as_of_seq: 41 });
    await act(async () => {
      Stream.instances[0].dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({
        kind: 'ask.expired', seq: 41, data: { ask_id: question.ask_id, opened_seq: 40 },
      }) }));
    });
    await waitFor(() => expect(screen.queryByText('Pick a milestone')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Open the agent' })).toBeNull();
  });

  it('keeps a question that expired before the first visit off the work item page, and drops it on account change', async () => {
    const expired = ask('ended', {
      kind: 'question', harness: 'claude_code', session_id: 'a1', work_item_id: workItemUuid(1), state: 'expired',
      summary: 'Which commit?', opened_seq: 20, source: 'mcp', expiry_effect: 'no_answer', expires_at: minutesAgo(12),
    });
    state.recent_expired_asks = [expired];
    const view = render(<Window storeKey="account-1" />);
    await openStream();
    await userEvent.click(within(screen.getByRole('list', { name: 'Needs you' })).getByRole('button', { name: /A asks/ }));
    expect(await screen.findByRole('heading', { name: 'A asks' })).toBeVisible();
    /* An expired ask is closed, so the page's History holds it. */
    expect(screen.queryByText('Which commit?')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Your answer' })).toBeNull();
    state = fourGroups();
    view.rerender(<Window storeKey="account-2" />);
    await waitFor(() => expect(Stream.instances).toHaveLength(2));
    await userEvent.click(within(screen.getByRole('list', { name: 'Needs you' })).getByRole('button', { name: /A asks/ }));
    expect(screen.queryByText('Which commit?')).toBeNull();
  });

  it.each(['work item page', 'agent tab'])(
    'keeps an Anton ask that a quit withdrew off the %s, and the agent tab lists it in History as Cowork restarted, from the snapshot alone',
    async surface => {
      /* A window that loads after a quit and relaunch never hears the
         ask.withdrawn, so only the snapshot names the close: its
         recent_restarted_asks, as FactoryState in cowork-server's
         cowork/factory/schemas.py sends it. */
      const withdrawn = ask('anton-1', {
        kind: 'question', harness: 'anton', source: 'anton_stream', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 30,
        conversation_id: 'a1', question_id: 'ask:1', summary: 'Which database?', expires_at: minutesAgo(1), expiry_effect: 'model_told',
        questions: [{ text: 'Which database?', multi_select: false, is_other: true,
          options: [{ label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
        state: 'withdrawn', withdrawal_reason: 'Cowork restarted', closed_at: minutesAgo(4),
      });
      state.open_asks = [];
      state.sessions[0] = agent('a1', workItemUuid(1), { name: 'answer-1', flow_agent: 'answer', harness: 'anton', state: 'interrupted',
        group: 'stopped', line_code: 'interrupted' });
      state.recent_restarted_asks = [withdrawn];
      vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([]);
      function AgentTab() {
        const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
        return <FactoryAgentTab sessionId="a1" inbox={inbox} active onOutcome={() => {}} onBack={() => {}} />;
      }
      render(surface === 'agent tab' ? <AgentTab /> : <Window storeKey="account-1" />);
      await openStream();
      if (surface === 'work item page') {
        const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
        await userEvent.click(await sidebar.findByRole('button', { name: /A asks/ }));
      }
      if (surface === 'agent tab') {
        await userEvent.click(await screen.findByRole('tab', { name: /^History/ }));
        expect(await within(screen.getByRole('region', { name: /^Your answers to / })).findByRole('listitem'))
          .toHaveTextContent('Cowork restarted');
      } else expect(await screen.findByRole('heading', { name: 'A asks' })).toBeVisible();
      expect(screen.queryByRole('heading', { name: 'Anton asked: Which database?' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Postgres' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'More time' })).toBeNull();
      expect(screen.queryByText(/Anton waits/)).toBeNull();
    });

  it("holds an arriving coordinator request back while the pointer is over the list, then draws it after the Needs you group's work items", async () => {
    render(<Window storeKey="account-1" />);
    await openStream();
    const list = screen.getByTestId('factory-work-items');
    const row = within(list).getByRole('button', { name: 'A asks' });
    fireEvent.pointerEnter(list);
    const question = ask('coordinator', { session_id: 'c', summary: 'Where next?', opened_seq: 41,
      kind: 'question', source: 'mcp', expiry_effect: 'no_answer', work_item_id: null });
    await frame({ ...state, as_of_seq: 41, open_asks: [...state.open_asks, question] });
    /* The side bar says the held list has an update, and the request waits for it. */
    expect(await screen.findByRole('button', { name: '1 update · show it' })).toBeVisible();
    expect(within(list).queryByText('Where next?')).toBeNull();
    fireEvent.pointerLeave(list);
    const heading = await within(list).findByText('Where next?');
    expect(row.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'A asks' })).toBe(row);
  });

  it('answers the agent question from its Inbox row and reads only that ask’s conflict hunks', async () => {
    const question = ask('merge/12', {
      kind: 'question', harness: 'claude_code', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 40,
      summary: 'Merge conflict', questions: [{ text: 'Which side wins?', multi_select: false, is_other: true,
        options: [{ label: 'part a', description: null }, { label: 'part b', description: null }] }],
      files: ['src/auth.ts'], expires_at: minutesAgo(-10), source: 'mcp', expiry_effect: 'no_answer',
    });
    state.open_asks = [question];
    const calls = vi.mocked(authFetch);
    const original = calls.getMockImplementation()!;
    calls.mockImplementation(async (url, options) => {
      if (url.endsWith('/factory/asks/~bWVyZ2UvMTI/hunks?id_encoding=base64url')) {
        return json({ files: [{ path: 'src/auth.ts', repository: 'auth', hunks: '<<<<<<< HEAD\nleft\n=======\nright\n>>>>>>> part-b' }] });
      }
      if (url.endsWith('/factory/asks/~bWVyZ2UvMTI/answer?id_encoding=base64url') && options?.method === 'POST') {
        state.open_asks = [];
        return json({ ask_id: question.ask_id, state: 'answered' });
      }
      return original(url, options);
    });
    render(<Window storeKey="account-1" />);
    await openStream();
    const needsYou = await screen.findByRole('list', { name: 'Needs you' });
    await userEvent.click(within(needsYou).getByRole('button', { name: /A asks/ }));
    await openAnswers();
    const card = answerCard('Merge conflict');
    expect(await card.findByText('src/auth.ts')).toBeVisible();
    expect(card.getByText('auth')).toBeVisible();
    /* A lone one-pick question draws compact, naming the stage that asks. */
    expect(card.getByText('Build asks')).toBeVisible();
    expect(card.getByText(/<<<<<<< HEAD/)).toHaveTextContent('left ======= right');
    const choice = card.getByRole('button', { name: 'part b' });
    await waitFor(() => expect(choice).toBeEnabled());
    await userEvent.click(choice);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'part b' })).toBeNull());
    const posts = calls.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ answers: [{ index: 0, values: ['part b'], text: null }] });
  });

  it("answers an Anton agent's question on its work item's page as given in the Inbox, on Anton's own route", async () => {
    /* As cowork-server's anton_stream adapter opens it: the agent's
       session is its chat, and each option carries Anton's value. */
    const question = ask('anton-1', {
      kind: 'question', harness: 'anton', source: 'anton_stream', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 40,
      conversation_id: 'a1', question_id: 'ask:1', summary: 'Which database?', expires_at: minutesAgo(-4), expiry_effect: 'model_told',
      questions: [{ text: 'Which database?', multi_select: false, is_other: true,
        options: [{ label: 'Postgres', description: null, value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
    });
    state.open_asks = [question];
    state.sessions = state.sessions.map(row => row.session_id === 'a1' ? { ...row, harness: 'anton' } : row);
    vi.mocked(submitAnswer).mockResolvedValue({ accepted: true });
    render(<Window storeKey="account-1" />);
    await openStream();
    const needsYou = await screen.findByRole('list', { name: 'Needs you' });
    await userEvent.click(within(needsYou).getByRole('button', { name: /A asks/ }));
    await openAnswers();
    const choice = answerCard('Anton asks: Which database?').getByRole('button', { name: 'Postgres' });
    await waitFor(() => expect(choice).toBeEnabled());
    await userEvent.click(choice);
    await waitFor(() => expect(submitAnswer).toHaveBeenCalledOnce());
    expect(submitAnswer).toHaveBeenCalledWith('a1', 'ask:1', { values: ['pg'] }, { source: 'inbox', signal: expect.any(AbortSignal) });
    expect(vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'POST')).toEqual([]);
  });

  it('keeps an opening seen while collapsed pending until its drawer row is on screen', async () => {
    const page = render(<Window sidebar={false} />);
    await openStream();
    screen.getByRole('button', { name: 'Inbox' }).focus();
    const next = fourGroups();
    next.as_of_seq = 41;
    next.open_asks.push(ask('new-b', { session_id: 'b1', opened_seq: 41 }));
    await frame(next);
    await waitFor(() => expect(within(screen.getByRole('main')).getByRole('region', { name: 'Needs you' }).querySelectorAll('[data-work-item-id]')).toHaveLength(2));
    page.rerender(<Window visible={false} />);
    expect(await screen.findByText('1 new')).toBeInTheDocument();
    const row = within(group('Needs you')).getByText('B runs').closest('li')!;
    const bounds = vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(-230, 50, 230, 30));
    page.rerender(<Window />);
    fireEvent.scroll(window);
    expect(screen.getByText('1 new')).toBeInTheDocument();
    bounds.mockReturnValue(new DOMRect(10, 50, 230, 30));
    fireEvent.transitionEnd(row);
    await waitFor(() => expect(screen.queryByText('1 new')).toBeNull());
  });

  it.each(['inert', 'aria-hidden'])('waits for a sidebar covered by %s and an active window before clearing the cue', async attribute => {
    render(<Window />);
    await openStream();
    const button = screen.getByRole('button', { name: 'Inbox' });
    button.focus();
    const nav = screen.getByRole('navigation');
    nav.setAttribute(attribute, attribute === 'inert' ? '' : 'true');
    const next = fourGroups();
    next.as_of_seq = 41;
    next.open_asks.push(ask('covered', { session_id: 'b1', opened_seq: 41 }));
    await frame(next);
    expect(await screen.findByText('1 new')).toBeInTheDocument();
    const row = nav.querySelector<HTMLElement>(`[data-needs-you-item="${workItemUuid(2)}"]`)!;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 50, 230, 30));
    fireEvent.scroll(window);
    expect(screen.getByText('1 new')).toBeInTheDocument();
    // The OS can close a dialog while another application has focus.
    const inactive = attribute === 'inert' ? vi.spyOn(document, 'hasFocus').mockReturnValue(false) : undefined;
    try {
      await act(async () => { nav.removeAttribute(attribute); });
      if (inactive) expect(screen.getByText('1 new')).toBeInTheDocument();
    } finally { inactive?.mockRestore(); }
    if (inactive) fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText('1 new')).toBeNull());
  });

  it('shows a polite notification status with its Settings action only while delivery is unavailable', async () => {
    const page = render(<Window notificationsUnavailable />);
    const message = screen.getByText(/macOS shows no notifications/).closest('[role=status]')!;
    expect(within(message as HTMLElement).getByRole('button', { name: 'Open System Settings › Notifications' })).toBeVisible();
    page.rerender(<Window />);
    expect(screen.queryByText(/macOS shows no notifications/)).toBeNull();
  });

  it('releases held rows and unfolds Needs you on a grouped notification click', async () => {
    render(<Window target={{ kind: 'inbox', needsYou: true }} />);
    await openStream();
    const toggle = await within(screen.getByTestId('factory-inbox-groups')).findByRole('button', { name: /^Needs you \d+$/ });
    await userEvent.click(toggle);
    fireEvent.pointerEnter(screen.getByTestId('factory-inbox-groups'));
    const next = fourGroups();
    next.as_of_seq = 41;
    next.open_asks.push(ask('new-b', { session_id: 'b1', opened_seq: 41 }));
    await frame(next);
    await screen.findByRole('button', { name: '1 update · show it' });
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(within(group('Needs you')).getByText('B runs')).toBeVisible();
  });

  it("hands a coordinator's notification to its coordinator page, and opens the list for a store that has moved on", async () => {
    state.sessions.push(agent('planner', null, { project_id: 'p1', name: 'Planning session', flow_agent: 'coordinator' }));
    state.open_asks.push(ask('change', { kind: 'work_item_change', session_id: 'planner', opened_seq: 35, summary: 'Move this task?' }));
    const target = { kind: 'coordinator' as const, projectId: 'p1', sessionId: 'planner', askId: 'change', openedSeq: 35, storeEpoch: 1 };
    const onOpen = vi.fn();
    const view = render(<Window target={target} onOpen={onOpen} />);
    await openStream();
    expect(await screen.findByRole('tablist', { name: 'Work items' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator', notification: target });
    /* The Inbox's own view stays on its list. */
    expect(screen.getByRole('tablist', { name: 'Work items' })).toBeVisible();
    view.unmount();

    const restored = structuredClone(state);
    restored.epoch = 2;
    state = restored;
    const later = vi.fn();
    render(<Window target={target} onOpen={later} />);
    expect(await screen.findByRole('tablist', { name: 'Work items' })).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Notification' })).toBeVisible());
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    expect(later).toHaveBeenLastCalledWith({ kind: 'list', tab: 'open' });
  });

  /* A question on a coordinator's page belongs to no work item, and waits after
     its coordinator ends: its row opens the Chat, which answers it. */
  it.each([true, false])("draws a page question with no work item as a row, with its coordinator there: %s", async running => {
    state = snapshot({ open_asks: [ask('page-question', {
      kind: 'question', session_id: 'coordinator-1', work_item_id: null, opened_seq: 42, answerable_in: ['inbox'],
      summary: 'Ship both together?', questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
      page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan',
    })], sessions: running ? [agent('coordinator-1', null, { harness: 'codex_engine', flow_agent: 'coordinator' })] : [] });
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} projectName={id => id === 'p1' ? 'Compiler' : undefined} />);
    await openStream();
    const row = within(await findRequestRow('Ship both together?'));
    expect(row.queryByRole('button', { name: 'Open the finding' })).toBeNull();
    await userEvent.click(row.getByRole('button', { name: 'Coordinator · Compiler' }));
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator',
      notification: expect.objectContaining({ projectId: 'p1', section: 'chat', askId: 'page-question' }) });
  });

  it.each(['claude_code', 'codex_tab', 'codex_engine'] as const)("opens a %s agent's ask notification where that agent answers", async harness => {
    state.sessions = state.sessions.map(row => row.session_id === 'b1' ? { ...row, harness } : row);
    state.open_asks.push(ask('permission', { session_id: 'b1', opened_seq: 39, work_item_id: workItemUuid(2), summary: 'Run this check?' }));
    const target = { kind: 'agent' as const, workItemId: workItemUuid(2), sessionId: 'b1', askId: 'permission', openedSeq: 39, storeEpoch: 1 };
    const onOpen = vi.fn();
    render(<Window target={target} onOpen={onOpen} />);
    await openStream();
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    /* A hosted agent, Claude Code's or a Codex tab's, opens on its page above
       its Terminal; the engine's ask stays on the work item's page, as its
       card in the open Answer. */
    if (harness !== 'codex_engine') {
      expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'agent', sessionId: 'b1', workItemId: workItemUuid(2), notification: target });
      /* The Inbox's own view stays on its list. */
      expect(screen.getByRole('tablist', { name: 'Work items' })).toBeVisible();
    } else {
      expect(onOpen).toHaveBeenCalledExactlyOnceWith({ kind: 'item', id: workItemUuid(2), notification: target });
      await screen.findByRole('dialog', { name: 'What Build asks' });
      expect(answerCard('Run this check?').getByRole('region', { name: 'Build · Permission' })).toBeVisible();
    }
  });

  describe("an agent ask notification's landing", () => {
    const target = { kind: 'agent' as const, workItemId: workItemUuid(2), sessionId: 'b1', askId: 'clicked', openedSeq: 39, storeEpoch: 1 };
    const clicked = (fields: Parameters<typeof ask>[1] = {}) =>
      ask('clicked', { session_id: 'b1', work_item_id: workItemUuid(2), opened_seq: 39, storeEpoch: 1, ...fields });
    const known = () => fourGroups();

    it("opens the agent for an ask its page shows, and the work item's page for any other", () => {
      expect(notificationOpensAgent(target, known(), [clicked()])).toBe(true);
      expect(notificationOpensAgent(target, known(), [clicked({ kind: 'question', answerable_in: ['inbox', 'tab'] })])).toBe(false);
      expect(notificationOpensAgent(target, known(), [clicked({ kind: 'reaches_people' })])).toBe(false);
    });

    it("opens a Codex tab agent for a held or tab-only permission its page shows, and the work item's page for its agent question", () => {
      const codex = known();
      codex.sessions = codex.sessions.map(row => row.session_id === 'b1' ? { ...row, harness: 'codex_tab' } : row);
      const hook = { harness: 'codex_tab', source: 'hook' } as const;
      expect(notificationOpensAgent(target, codex, [clicked({ ...hook, answerable_in: ['inbox'] })])).toBe(true);
      expect(notificationOpensAgent(target, codex, [clicked({ ...hook, answerable_in: ['tab'] })])).toBe(true);
      expect(notificationOpensAgent(target, codex, [clicked({ kind: 'question', source: 'mcp', expiry_effect: 'no_answer' })])).toBe(false);
    });

    it("opens the work item's page before the first snapshot, for another harness, and when the agent's work item is gone", () => {
      expect(notificationOpensAgent(target, null, [clicked()])).toBe(false);
      const engine = known();
      engine.sessions = engine.sessions.map(row => row.session_id === 'b1' ? { ...row, harness: 'codex_engine' } : row);
      expect(notificationOpensAgent(target, engine, [clicked()])).toBe(false);
      const gone = known();
      gone.work_items = gone.work_items.filter(item => item.id !== workItemUuid(2));
      expect(notificationOpensAgent(target, gone, [clicked()])).toBe(false);
    });

    it('opens the agent for an ask the store no longer holds', () => {
      expect(notificationOpensAgent(target, known(), [])).toBe(true);
    });
  });

  it('refreshes the shared Inbox and selected work-item ask with one read on focus', async () => {
    state.open_asks.push(ask('permission', { opened_seq: 39, work_item_id: workItemUuid(2), summary: 'Run this check?' }));
    const target = { kind: 'work-item' as const, workItemId: workItemUuid(2), askId: 'permission', openedSeq: 39, storeEpoch: 1 };
    render(<Window target={target} />);
    await openStream();
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    expect(await screen.findByRole('group', { name: /Run this check\?$/ })).toBeVisible();
    vi.mocked(authFetch).mockClear();
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    const snapshots = vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).split('?')[0].endsWith('/factory/state'));
    expect(snapshots).toHaveLength(1);
  });

  it('marks a newly arrived ask below the fold, then clears its cue when it scrolls into view', async () => {
    render(<Window />);
    await openStream();
    const button = screen.getByRole('button', { name: 'Inbox' });
    button.focus();
    const next = fourGroups();
    next.as_of_seq = 41;
    next.open_asks.push(ask('new-b', { session_id: 'b1', opened_seq: 41 }));
    await frame(next);
    expect(await screen.findByText('1 new')).toBeVisible();
    expect(button).toHaveFocus();
    const needsYou = screen.getByRole('list', { name: 'Needs you' });
    const row = within(needsYou).getByText('B runs').closest('li')!;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 230, 30));
    fireEvent.scroll(window);
    await waitFor(() => expect(screen.queryByText('1 new')).not.toBeInTheDocument());
  });

  it('groups the four work items, follows the stream from the snapshot cursor, and moves an answered ask to In progress', async () => {
    render(<Window />);
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]));
    expect(rowTitles('In progress')).toEqual([expect.stringContaining('B runs')]);
    expect(rowTitles('Idle')).toEqual([expect.stringContaining('C stopped')]);
    expect(rowTitles('To-dos')).toEqual([expect.stringContaining('D to-do')]);
    expect(Stream.instances[0].url).toBe('http://localhost/api/v1/factory/stream?after=1%3A40');
    await openStream();

    const answered = fourGroups();
    answered.as_of_seq = 41;
    answered.open_asks = [];
    answered.sessions[0] = agent('a1', workItemUuid(1), { state_since: minutesAgo(0) });
    /* The sidecar moves A's changed seq to the answer. */
    answered.work_items[0] = { ...answered.work_items[0], changed_seq: 41 };
    const started = performance.now();
    await frame(answered, 'ask.answered');
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Needs you' })).toBeNull(), { timeout: 1_000 });
    expect(performance.now() - started).toBeLessThan(1_000);
    /* The user's answer is the user's last action on A, so A, changed last, leads. */
    expect(rowTitles('In progress')).toEqual([expect.stringContaining('A asks'), expect.stringContaining('B runs')]);
  });

  it("puts a New row's cyan dot in its state dot's place and its line under the title, and leaves a reminded item out", async () => {
    state.unread = [{ entry_key: workItemUuid(1), last_read_seq: 2, marked_seq: 39, unread_reason: 'ask.permission.command',
      unread_params: { agent: 'build', target: 'npm test' } }];
    state.work_items[2] = { ...state.work_items[2], snoozed_until: new Date(NOW + 3_600_000).toISOString() };
    render(<Window />);
    const needs = await waitFor(() => within(group('Needs you')).getByRole('button'));
    expect(within(needs).getByRole('img', { name: 'New' })).toHaveClass('factory-new-dot');
    expect(needs.querySelector('.factory-dot')).toBeNull();
    expect(within(needs).getByText('Build asks to run npm test')).toHaveClass('factory-new-line');
    expect(needs.querySelector('[data-wait-line]')).toBeNull();
    expect(within(needs).getByText('Waiting 2 min')).toBeInTheDocument();
    const running = within(group('In progress')).getByRole('button');
    expect(within(running).queryByRole('img', { name: 'New' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Idle' })).toBeNull();
  });

  it("shows a row's title and its dot, then its bar, what it waits for or its step, and its time", async () => {
    render(<Window />);
    const needs = await waitFor(() => within(group('Needs you')).getByRole('button'));
    expect(needs).toHaveTextContent('A asks');
    expect(within(needs).getByText('Needs you')).toBeInTheDocument();
    expect(needs.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
    /* What it waits for takes the step's place, and the bar names the agent and step on hover. */
    expect(needs.querySelector('[data-wait-line]')).toBeInTheDocument();
    expect(within(needs).queryByText('Build · Build plan')).toBeNull();
    expect(within(needs).getByRole('img', { name: /^Build · Build plan\. / })).toHaveAttribute('title', 'Build · Build plan');
    expect(within(needs).getByText('Waiting 2 min')).toBeInTheDocument();
    const running = within(group('In progress')).getByRole('button');
    expect(within(running).getByText('Build · Build plan')).toBeInTheDocument();
    expect(running.querySelector('[data-wait-line]')).toBeNull();
    expect(within(running).getByText('Running 31 min')).toBeInTheDocument();
    expect(running.querySelector('.factory-dot')).toHaveAttribute('data-state', 'working');
    expect(within(running).queryByText('Needs you')).toBeNull();
    const idle = within(group('Idle')).getByRole('button');
    expect(idle.querySelector('.factory-dot')).toHaveAttribute('data-state', 'idle');
    expect(within(idle).getByText(/^Idle /)).toBeInTheDocument();
    const todo = within(group('To-dos')).getByRole('button');
    expect(todo).toHaveTextContent(/^D to-doPlanadded /);
    /* A to-do has no agent, so no dot, and keeps its words for its time, with no icon. */
    expect(todo.querySelector('.factory-dot')).toBeNull();
    expect(todo.querySelector('.factory-time')).toHaveTextContent(/^added /);
    expect(todo.querySelector('.factory-time svg')).toBeNull();
  });

  it('names the agent a to-do’s Start starts on its side bar row', async () => {
    state.work_items[3] = { ...state.work_items[3], item_type: 'todo', flow_step: null };
    render(<Window />);
    await waitFor(() => expect(within(group('To-dos')).getByRole('button')).toHaveTextContent(/^D to-doPlanadded /));
  });

  it('counts each group in its header and folds it', async () => {
    render(<Window />);
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    const header = await sidebar.findByRole('button', { name: /^Needs you\s*1$/ });
    expect(header).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(header);
    expect(header).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('list', { name: 'Needs you' })).toBeNull();
  });

  it('counts the To-dos in their heading and offers no Capture button in the side bar', async () => {
    render(<Window />);
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    expect(await sidebar.findByRole('button', { name: /^To-dos\s*1$/ })).toBeVisible();
    expect(rowTitles('To-dos')).toEqual([expect.stringContaining('D to-do')]);
    expect(sidebar.queryByRole('button', { name: 'Capture a to-do (C)' })).toBeNull();
  });

  it('counts no To-dos in their heading while every work item stands elsewhere', async () => {
    state = fourGroups();
    state.work_items = state.work_items.filter(item => item.title !== 'D to-do');
    render(<Window />);
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    expect(await sidebar.findByRole('button', { name: /^To-dos\s*0$/ })).toBeVisible();
    expect(sidebar.getByRole('button', { name: /^Needs you\s*1$/ })).toBeVisible();
  });

  it('holds the rows while the pointer is on the groups, counts the change, and applies it on click', async () => {
    render(<Window />);
    await waitFor(() => expect(rowTitles('In progress')).toHaveLength(1));
    await openStream();
    fireEvent.pointerEnter(screen.getByTestId('factory-inbox-groups'));
    const asked = fourGroups();
    asked.as_of_seq = 41;
    asked.open_asks.push(ask('ask-b', { session_id: 'b1', opened_at: minutesAgo(0) }));
    await frame(asked);
    const updates = await screen.findByRole('button', { name: '1 update · show it' });
    expect(rowTitles('In progress')).toEqual([expect.stringContaining('B runs')]);
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]);
    await userEvent.click(updates);
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks'), expect.stringContaining('B runs')]);
    expect(screen.queryByRole('button', { name: /update/ })).toBeNull();
  });

  it('drops focused item 14 when a new ask moves 9 behind the updates line', async () => {
    const drop = vi.fn();
    state = snapshot({
      work_items: [workItem(9), workItem(12), workItem(14)],
      sessions: [agent('start-9', workItemUuid(9)), agent('start-12', workItemUuid(12)), agent('start-14', workItemUuid(14))],
    });
    render(<WorkItemActionsProvider value={{ drop }}><Window /></WorkItemActionsProvider>);
    const list = await screen.findByRole('list', { name: 'In progress' });
    await openStream();
    // 14 is first in this group. The ask will put 9 first across the visible groups.
    const title = within(list).getByRole('button', { name: /Work item 14/ });
    await act(async () => { title.focus(); });
    await frame({ ...state, as_of_seq: 41, open_asks: [ask('ask-9', { session_id: 'start-9' })] });
    expect(await screen.findByRole('button', { name: '1 update · show it' })).toBeVisible();
    expect(title).toHaveFocus();
    await userEvent.keyboard('x');
    expect(drop).toHaveBeenCalledExactlyOnceWith([workItemUuid(14)]);
    await userEvent.click(screen.getByRole('button', { name: '1 update · show it' }));
    expect(document.activeElement).toHaveAttribute('data-work-item-id', workItemUuid(14));
    await userEvent.keyboard('x');
    expect(drop).toHaveBeenCalledTimes(2);
    expect(drop).toHaveBeenLastCalledWith([workItemUuid(14)]);
  });

  it('keeps the last list marked stale while the stream reconnects, then catches up from its cursor', async () => {
    render(<Window />);
    await openStream();
    await waitFor(() => expect(rowTitles('Needs you')).toHaveLength(1));
    await act(async () => { Stream.instances[0].onerror?.(); });
    /* The Work items list shows its own bar over rows at 60%; the side bar leaves its bar out and closes with the foot line. */
    const main = within(screen.getByRole('main'));
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    expect(await main.findByText(/^Reconnecting… showing the list as of .+\. Answers wait until Cowork reconnects\.$/)).toBeVisible();
    expect(main.getByRole('region', { name: 'Needs you' }).parentElement).toHaveClass('opacity-60');
    expect(sidebar.queryByText(/^Reconnecting… showing the Inbox/)).toBeNull();
    expect(sidebar.getByRole('list', { name: 'Needs you' }).parentElement).not.toHaveClass('opacity-[.55]');
    expect(sidebar.getByText('Reconnecting to Cowork…')).toBeVisible();
    /* Main hasn't answered whether Factory is signed in, which never reads as signed out. */
    expect(sidebar.queryByText(/Signed out of Cowork/)).toBeNull();
    expect(sidebar.queryByRole('button', { name: 'Sign in' })).toBeNull();
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]);

    const later = fourGroups();
    later.as_of_seq = 44;
    later.work_items.push(workItem(5, { title: 'E new', state: 'draft', flow_step: 'start_work', agent_step: null }));
    state = later;
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    /* Replay from the last consumed event to recover receipts missed during the outage. */
    expect(Stream.instances[1].url).toBe('http://localhost/api/v1/factory/stream?after=1%3A40');
    /* Until the new stream opens, the lists stay stale. */
    expect(screen.getAllByText(/^Reconnecting…/)).not.toHaveLength(0);
    await act(async () => { Stream.instances[1].onopen?.(); });
    await waitFor(() => expect(screen.queryAllByText(/^Reconnecting…/)).toHaveLength(0));
    expect(main.getByRole('region', { name: 'Needs you' }).parentElement).not.toHaveClass('opacity-60');
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]);
    expect(rowTitles('To-dos')).toEqual([expect.stringContaining('D to-do'), expect.stringContaining('E new')]);
  });

  it('shows the side bar’s own stale bar over faded groups while a work item’s page is open', async () => {
    render(<Window />);
    await openStream();
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    await userEvent.click(await sidebar.findByRole('button', { name: /A asks/ }));
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await sidebar.findByText(/^Reconnecting… showing the Inbox as of /)).toBeVisible();
    /* The page says when it last loaded and what waits, as ST-Pages' work item cell does. */
    const page = within(screen.getByRole('article', { name: 'A asks' }));
    expect(page.getByText(/^Reconnecting… as of .+\. Answers wait until Cowork reconnects\.$/)).toBeVisible();
    expect(sidebar.getByRole('list', { name: 'Needs you' }).parentElement).toHaveClass('opacity-[.55]');
    expect(sidebar.getByText('Reconnecting to Cowork…')).toBeVisible();
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    await act(async () => { Stream.instances[1].onopen?.(); });
    await waitFor(() => expect(sidebar.queryAllByText(/^Reconnecting/)).toHaveLength(0));
    expect(sidebar.getByRole('list', { name: 'Needs you' }).parentElement).not.toHaveClass('opacity-[.55]');
  });

  it('follows a new epoch from its own start when the store is restored', async () => {
    render(<Window />);
    await openStream();
    const main = within(screen.getByTestId('factory-work-items'));
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    fireEvent.click(main.getByRole('button', { name: 'B runs' }), { metaKey: true });
    const oldBox = main.getByRole('checkbox', { name: 'Select B runs' });
    expect(oldBox).toBeChecked();
    expect(main.getByRole('button', { name: 'Due' })).toBeVisible();
    const restored = fourGroups();
    restored.work_items[1].title = 'Restored item';
    restored.epoch = 2;
    restored.as_of_seq = 5;
    state = restored;
    /* A restore reaches the stream as a state change, not as an event. */
    await act(async () => { Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })); });
    await waitFor(() => expect(Stream.instances[1]).toBeDefined());
    expect(Stream.instances[0].close).toHaveBeenCalled();
    expect(Stream.instances[1].url).toBe('http://localhost/api/v1/factory/stream?after=2%3A5');
    expect(oldBox).not.toBeInTheDocument();
    expect(main.queryByRole('checkbox', { name: 'Select B runs' })).toBeNull();
    expect(main.queryByRole('button', { name: 'Due' })).toBeNull();
    /* The restore cleared the selection, so the checkboxes went with it. */
    expect(main.queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(main.getByRole('button', { name: 'Restored item' }), { metaKey: true });
    expect(main.getByRole('checkbox', { name: 'Select Restored item' })).toBeChecked();
    expect(main.getByRole('button', { name: 'Due' })).toBeVisible();
    expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]);
  });

  it('lets go of the hold when a row click swaps Work items for the page, so the side bar moves again', async () => {
    render(<Window />);
    await waitFor(() => expect(rowTitles('In progress')).toHaveLength(1));
    await openStream();
    const list = screen.getByTestId('factory-work-items');
    fireEvent.pointerEnter(list);
    await userEvent.click(within(list).getByRole('button', { name: 'B runs' }));
    expect(screen.queryByTestId('factory-work-items')).toBeNull();
    const asked = fourGroups();
    asked.as_of_seq = 41;
    asked.open_asks.push(ask('ask-b', { session_id: 'b1', opened_at: minutesAgo(0) }));
    await frame(asked);
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks'), expect.stringContaining('B runs')]),
      { timeout: 1_000 });
    expect(screen.queryByRole('button', { name: /update/ })).toBeNull();
  });

  it('shows the load error with Retry when the first read fails, and the empty state with no work items', async () => {
    stateStatus = 500;
    render(<Window />);
    const retry = (await screen.findAllByRole('button', { name: 'Retry' }))[0];
    /* The Work items list words its error for itself; the side bar keeps the Inbox's. */
    expect(within(screen.getByRole('main')).getByText('Couldn’t load your work items.')).toBeVisible();
    expect(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByText('Couldn’t load the Inbox.')).toBeVisible();
    stateStatus = 200;
    state = snapshot();
    await userEvent.click(retry);
    expect(await screen.findAllByText('No work items yet.')).toHaveLength(2);
  });
});

describe('the Needs you line', () => {
  /* A side bar row, and the line under its title. */
  const sideBarRow = (id: string) => document.querySelector<HTMLElement>(`[data-factory-inbox-sidebar] [data-work-item-id="${id}"]`)!;
  const waitLine = (id: string) => sideBarRow(id).querySelector<HTMLElement>('[data-wait-line]');
  const codes = (element: Element) => Array.from(element.querySelectorAll('code'), code => code.textContent);

  it('lists a trust wait above a newer ask, each with its own time, and the Work items list names both Needs you', async () => {
    state = trustAndPermission();
    render(<Window />);
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('Work item 13'), expect.stringContaining('Work item 14')]));
    expect(within(sideBarRow(workItemUuid(13))).getByText('Waiting 5 min')).toBeInTheDocument();
    expect(within(sideBarRow(workItemUuid(14))).getByText('Waiting 2 min')).toBeInTheDocument();
    const needsYou = within(screen.getByRole('main')).getByRole('region', { name: 'Needs you' });
    const row13 = needsYou.querySelector<HTMLElement>(`[data-work-item-id="${workItemUuid(13)}"]`)!;
    expect(within(row13).getByText('Waiting 5 min')).toBeInTheDocument();
    expect(needsYou.querySelector(`[data-work-item-id="${workItemUuid(14)}"]`)).not.toBeNull();
  });

  it.each([
    ['the trust prompt', 'waiting_on_trust', agentWords.line.waitingOnTrust],
    ["the managed settings' approval", 'waiting_on_approval', agentWords.line.waitingOnApproval],
  ] as const)('words a wait at %s as the Agents list does', async (_, line, words) => {
    state = trustAndPermission();
    state.sessions[0] = { ...state.sessions[0], state: line, line_code: line };
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(13))?.textContent).toBe(words));
  });

  it("takes the time and place of an entry with an open ask and an older terminal wait from the wait, and its line from the ask", async () => {
    state = trustAndPermission();
    state.work_items[1] = workItem(14, { session_ids: ['build-14', 'trust-14'] });
    state.sessions.push(agent('trust-14', workItemUuid(14), {
      state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(9),
    }));
    render(<Window />);
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('Work item 14'), expect.stringContaining('Work item 13')]));
    expect(waitLine(workItemUuid(14))?.textContent).toBe('Run git push --dry-run?');
    /* The line may be cut with …, so its tooltip holds it whole. */
    expect(waitLine(workItemUuid(14))).toHaveAttribute('title', 'Run git push --dry-run?');
    expect(within(sideBarRow(workItemUuid(14))).getByText('Waiting 9 min')).toBeInTheDocument();
  });

  it("names the step on the wait line of a row with no bar, such as a step outside its kind, with a stored picks step as the agent's first", async () => {
    state = snapshot({
      work_items: [workItem(20, { work_kind: 'pr_review', flow_step: 'start_work', agent_step: 'picks', session_ids: ['start-20'] })],
      sessions: [agent('start-20', workItemUuid(20), { name: 'Start work', state: 'needs_you', group: 'needs_you', line_code: 'needs_you' })],
      open_asks: [ask('ask-20', {
        session_id: 'start-20', agent_name: 'Start work', summary: 'Bash',
        grant: { type: 'command', command: 'git status', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] },
      })],
    });
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(20))?.textContent).toBe('Run git status?'));
    expect(sideBarRow(workItemUuid(20)).querySelector('.factory-progress-bar')).toBeNull();
    /* With no bar to hover, the line's tooltip and a screen reader name the step before the wait. */
    expect(waitLine(workItemUuid(20))).toHaveAttribute('title', 'Plan · Research. Run git status?');
    expect(waitLine(workItemUuid(20))).toHaveAttribute('aria-hidden', 'true');
    expect(within(sideBarRow(workItemUuid(20))).getByText('Plan · Research. Run git status?', { selector: '.sr-only' })).toBeInTheDocument();
  });

  it.each([
    ['fix_plan', 'Review’s fix plan is ready'],
    ['verify', 'Review’s plan is ready'],
  ])("reads Review's own plan as its card does, by the step Review is at (%s)", async (step, words) => {
    state = snapshot({
      work_items: [workItem(21, { flow_step: 'review', agent_step: step, session_ids: ['review-21'] })],
      sessions: [agent('review-21', workItemUuid(21), {
        name: 'review-21', flow_agent: 'review', state: 'needs_you', group: 'needs_you', line_code: 'needs_you',
      })],
      open_asks: [ask('plan-21', {
        kind: 'plan_review', source: 'hook', harness: 'claude_code', session_id: 'review-21', work_item_id: workItemUuid(21),
        summary: 'ExitPlanMode', handoff: null, plan: '## Handle the empty header', answerable_in: ['inbox', 'tab'],
      })],
    });
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(21))?.textContent).toBe(words));
  });

  it("names the trust prompt of a row whose joined agent has waited longer on another work item's ask", async () => {
    state = snapshot({
      work_items: [workItem(12, { session_ids: [] }), workItem(13, { session_ids: ['build-13', 'review-12'] })],
      sessions: [agent('build-13', workItemUuid(13), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust', state_since: minutesAgo(3) }),
        agent('review-12', workItemUuid(12), { name: 'Review', flow_agent: 'review', state: 'needs_you', group: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(5) })],
      open_asks: [ask('ask-12', { session_id: 'review-12', opened_at: minutesAgo(5), summary: 'Merge into 12?' })],
    });
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(13))?.textContent).toBe(agentWords.line.waitingOnTrust));
    expect(within(sideBarRow(workItemUuid(13))).getByText('Waiting 5 min')).toBeInTheDocument();
    expect(waitLine(workItemUuid(12))?.textContent).toBe('Merge into 12?');
  });

  const proposal: AskProposal = {
    flow_agent: 'review', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: 'Review work item 00000014.', repositories: [], proposed_by_session_id: null, proposed_by_name: null,
  };
  it.each<[string, Partial<FactoryAsk>, string, string[]]>([
    ['a command permission', {}, 'Run git push --dry-run?', ['git push --dry-run']],
    ['a file write', { summary: 'Write', grant: { type: 'file_write', command: null, paths: ['/repo/a.ts'], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } },
      'Write to /repo/a.ts?', ['/repo/a.ts']],
    ['a next-agent ask', { kind: 'next_agent', opened_seq: 39, summary: 'Build is done.', grant: null,
      handoff: { kind: 'next', flow_agent: 'build', report_written: true }, proposal }, 'Start Review?', []],
    ['a question', { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', summary: 'Which parser?', grant: null,
      questions: [{ text: 'Which parser?', options: [{ label: 'peg', description: null }], multi_select: false, is_other: true }] },
      'Which parser?', []],
    ['a request to end an agent', { kind: 'session_close', summary: 'End build-14?', grant: null }, 'End Build?', []],
  ])("reads the card's heading under the row for %s", async (_, fields, words, values) => {
    state = trustAndPermission();
    const open = { ...state.open_asks[0], ...fields };
    state.open_asks = [open];
    const sessions = state.sessions;
    render(<Window showInbox={false} />);
    const card = render(<FactoryAskCards asks={[open]} onAnswer={vi.fn()} onOpenTerminal={vi.fn()}
      agentRow={id => sessions.find(a => a.session_id === id)} />).container;
    const heading = card.querySelector('h3')!;
    expect(heading.textContent).toBe(words);
    expect(codes(heading)).toEqual(values);
    await waitFor(() => expect(waitLine(workItemUuid(14))).not.toBeNull());
    expect(waitLine(workItemUuid(14))!.textContent).toBe(heading.textContent);
    expect(codes(waitLine(workItemUuid(14))!)).toEqual(codes(heading));
    /* An ellipsis may cut the line, so its tooltip holds all of it. */
    expect(waitLine(workItemUuid(14))!.title).toBe(heading.textContent);
  });

  it("shows the older of a work item's two open asks", async () => {
    state = trustAndPermission();
    state.open_asks.unshift(ask('ask-14-newer', { session_id: 'build-14', opened_at: minutesAgo(1), summary: 'Run the release check?' }));
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(14))?.textContent).toBe('Run git push --dry-run?'));
  });

  it('shows no line under a row in In progress, Idle or To-dos', async () => {
    /* Lines the Agents list words, so a row that showed any agent's line would fail. */
    state = fourGroups();
    state.sessions[1] = { ...state.sessions[1], state: 'starting', line_code: 'starting' };
    state.sessions[2] = { ...state.sessions[2], line_code: 'trust_not_accepted' };
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(1))?.textContent).toBe('Run npm test?'));
    for (const name of ['In progress', 'Idle', 'To-dos']) expect(rowTitles(name)).toHaveLength(1);
    for (const id of [workItemUuid(2), workItemUuid(3), workItemUuid(4)]) expect(waitLine(id)).toBeNull();
  });

  it("says which part failed while a split's part has failed and nothing else waits on the user, and how many when more than one has", async () => {
    const part = (label: string, state: 'running' | 'done' | 'failed') => ({
      label, behavior: 'Behavior ' + label, repository_ids: [], low_hours: 1, high_hours: 2, session_id: null, branch: null,
      ticket_ref: null, state, agent_step: null, failure: state === 'failed' ? '2 tests fail on a 503' : null,
    });
    const waiting = (id: string, n: number) => agent(id, workItemUuid(n), { state: 'needs_you', group: 'needs_you', line_code: 'needs_you',
      state_since: minutesAgo(n) });
    state = snapshot({
      work_items: [
        workItem(17, { work_kind: 'feature', flow_step: 'build', session_ids: ['build-17'], parts: [part('a', 'running'), part('b', 'done'), part('c', 'failed')] }),
        workItem(18, { work_kind: 'feature', flow_step: 'build', session_ids: ['build-18'], parts: [part('a', 'failed'), part('b', 'failed')] }),
        workItem(19, { work_kind: 'feature', flow_step: 'build', session_ids: ['build-19'], parts: [part('a', 'failed')] }),
      ],
      sessions: [waiting('build-17', 17), waiting('build-18', 18), waiting('build-19', 19)],
      open_asks: [ask('ask-19', { session_id: 'build-19', work_item_id: workItemUuid(19), opened_at: minutesAgo(2), summary: 'Run part a again?' })],
    });
    render(<Window />);
    await waitFor(() => expect(waitLine(workItemUuid(17))?.textContent).toBe('Part c failed'));
    expect(waitLine(workItemUuid(18))?.textContent).toBe('2 parts failed');
    expect(waitLine(workItemUuid(19))?.textContent).toBe('Run part a again?');
  });

  /* A stop the user asked for gives the waiting agent a stop line, which names no prompt in its terminal. */
  it.each(['needs_you', 'stop_pending_ask'] as const)('lists the work item of an agent whose ask counts toward another work item as waiting in its terminal (line %s)', async lineCode => {
    state = snapshot({
      work_items: [workItem(15, { session_ids: ['review-15'] }), workItem(16)],
      sessions: [agent('review-15', workItemUuid(15), { state: 'needs_you', group: 'needs_you', line_code: lineCode, state_since: minutesAgo(4) })],
      open_asks: [ask('ask-16', { session_id: 'review-15', work_item_id: workItemUuid(16), opened_at: minutesAgo(3), summary: 'Merge into 16?' })],
    });
    render(<Window />);
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('Work item 15'), expect.stringContaining('Work item 16')]));
    expect(waitLine(workItemUuid(15))?.textContent).toBe('Waiting in its terminal');
    expect(within(sideBarRow(workItemUuid(15))).getByText('Waiting 4 min')).toBeInTheDocument();
    expect(waitLine(workItemUuid(16))?.textContent).toBe('Merge into 16?');
  });

  it("lists the coordinator's change card as a row, and counts it and lights the coordinator", async () => {
    state = snapshot({
      sessions: [agent('coord-1', null, { name: 'alpha coordinator', flow_agent: 'coordinator' })],
      open_asks: [ask('change', { kind: 'work_item_change', session_id: 'coord-1', work_item_id: null, summary: 'Plan',
        answerable_in: ['inbox'], opened_seq: 40, changes: [] })],
    });
    let counts: ReturnType<typeof factoryCountsOf> | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { counts = factoryCountsOf(inbox, waitingCoordinatorProject(inbox.load.snapshot, () => true)); });
      return <>
        <InboxSidebarSection inbox={inbox} active visible envLines={[]} />
        <FactoryInboxMain inbox={inbox} storeKey="account-1" projectName={() => 'Engineering'} />
      </>;
    }
    render(<Counted />);
    await waitFor(() => expect(counts?.coordinatorWaiting).toBe(true));
    expect(counts?.openAsks).toBe(1);
    expect(within(await findRequestRow('Plan')).getByRole('button', { name: 'Coordinator · Engineering' })).toBeEnabled();
    /* The side bar has one row for the coordinator, so its count matches the Inbox's. */
    expect(within(group('Needs you')).getAllByRole('button')).toHaveLength(1);
    expect(group('Needs you')).toHaveTextContent('Suggests a change');
  });

  it("shows Undo for a change card's applied row on its work item's page", async () => {
    state = snapshot({
      work_items: [workItem(2, { title: 'Fix the flaky login test', priority: 2 })],
      recent_change_cards: [ask('change', {
        kind: 'work_item_change', session_id: 'coord-1', work_item_id: null, summary: 'Plan', answerable_in: ['inbox'],
        state: 'answered', answered_at: minutesAgo(3), opened_seq: 30, undo_available: [0],
        changes: [{ action: 'set_priority', work_item_id: workItemUuid(2), target_id: null, value: 2, reason: 'It blocks the release.',
          selected: true, title: 'Fix the flaky login test', target_title: null, outcome: 'applied', refusal: null, before: 3, undo: true }],
      })],
    });
    const target = { kind: 'work-item' as const, workItemId: workItemUuid(2), askId: 'change', openedSeq: 30, storeEpoch: 1 };
    render(<Window target={target} />);
    await openStream();
    fireEvent.click(screen.getByRole('button', { name: 'Notification' }));
    const receipt = await screen.findByRole('group', { name: 'The coordinator’s change' });
    expect(receipt).toHaveTextContent('The coordinator made this high priorityApplied 3 min ago · Undo');
    expect(within(receipt).getByRole('button', { name: 'Undo: The coordinator made this high priority' })).toBeVisible();
  });

  it('counts only open asks on the Inbox and the switch while a trust wait adds a Needs you row', async () => {
    state = trustAndPermission();
    let openAsks: number | null | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAsks = factoryCountsOf(inbox).openAsks; });
      return <InboxSidebarSection inbox={inbox} active visible envLines={[]} />;
    }
    render(<Counted />);
    await waitFor(() => {
      expect(rowTitles('Needs you')).toHaveLength(2);
      expect(openAsks).toBe(1);
    });
  });
});

describe('the .env notice', () => {
  it('names the ignored line once for a fixture body, with Why and Dismiss', async () => {
    envAnswer = () => json({ events: [ignoredLine] });
    render(<Window />);
    expect(await screen.findByText('Cowork ignored a line in .env')).toBeVisible();
    expect(screen.getByText('COWORK_TRUST_IDENTITY_HEADERS in /Users/tester/.cowork-factory/.env')).toBeVisible();
    expect(screen.queryByText('true')).toBeNull();
    expect(screen.getAllByText('Cowork ignored a line in .env')).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Why' }));
    expect(screen.getByText(/doesn’t change them/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Cowork ignored a line in .env')).toBeNull();
    expect(rowTitles('Needs you')).toHaveLength(1);
  });

  it.each([
    ['an empty list', () => json({ events: [] })],
    ['a 404', () => json({ detail: 'Not Found' }, 404)],
    ['a failed read', () => json({ detail: 'boom' }, 500)],
  ])('shows no notice for %s, and the groups still load', async (_name, answer) => {
    envAnswer = answer;
    render(<Window />);
    await waitFor(() => expect(rowTitles('Needs you')).toHaveLength(1));
    await waitFor(() => expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/security/events', expect.anything()));
    expect(screen.queryByText('Cowork ignored a line in .env')).toBeNull();
  });
});

describe('Work items and the work item page', () => {
  function withClosed() {
    const all = fourGroups();
    all.work_items.push(workItem(5, { title: 'E done', state: 'done', closed_reason: 'done' }),
      workItem(6, { title: 'F dropped', state: 'dropped', closed_reason: 'dropped' }));
    return all;
  }

  /* The state sends dropped work items and repositories only on a read that
     asks (followPart): Open asks for neither and counts no Dropped or All,
     the Dropped pill asks for dropped items, and a work item's page for its
     repositories. */
  it('asks the state for dropped items on the Dropped pill and for repositories on a work item page, and for neither on Open', async () => {
    state = withClosed();
    serveLeanState();
    render(<Window />);
    await openStream();
    const main = within(screen.getByRole('main'));
    await waitFor(() => expect(main.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Open 4', 'Done 1', 'Dropped or combined', 'All']));
    expect(asked().every(parts => parts === '')).toBe(true);
    await userEvent.click(main.getByRole('tab', { name: /^Dropped/ }));
    await waitFor(() => expect(main.getByRole('tab', { name: /^Dropped/ })).toHaveTextContent('Dropped or combined 1'));
    expect(main.getByText('F dropped')).toBeVisible();
    expect(asked().at(-1)).toBe('dropped');
    await userEvent.click(main.getByRole('tab', { name: /^Open/ }));
    const sidebar = screen.getByRole('navigation', { name: 'Test sidebar' });
    await userEvent.click(await within(sidebar).findByRole('button', { name: /A asks/ }));
    /* The page asks for the dropped items too, so a drop from elsewhere keeps it on its item. */
    await waitFor(() => expect(asked().at(-1)).toBe('dropped+repositories'));
  });

  /* The pointer over Work items holds the list, and a read the Dropped pill
     asks for still brings its rows into the held list (withReadParts). */
  it('shows the dropped items a read brings while the pointer holds the list', async () => {
    state = withClosed();
    serveLeanState();
    render(<Window />);
    await openStream();
    const main = within(screen.getByRole('main'));
    await waitFor(() => expect(main.getAllByRole('tab').map(tab => tab.textContent)).toContain('Open 4'));
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    await userEvent.click(main.getByRole('tab', { name: /^Dropped/ }));
    expect(await main.findByText('F dropped')).toBeVisible();
    expect(main.getByRole('tab', { name: /^Dropped/ })).toHaveTextContent('Dropped or combined 1');
  });

  /* Until the read with the dropped items lands, the Dropped pill shows it
     loads: the lean list it holds has none of them. */
  it('shows the Dropped pill loading, not empty, until the read with the dropped items lands', async () => {
    state = withClosed();
    serveLeanState();
    const lean = vi.mocked(authFetch).getMockImplementation()!;
    let land!: () => void;
    const held = new Promise<void>(resolve => { land = resolve; });
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (new URL(String(url)).searchParams.getAll('include').includes('dropped')) await held;
      return lean(url, init);
    });
    render(<Window />);
    await openStream();
    const main = within(screen.getByRole('main'));
    await userEvent.click(await main.findByRole('tab', { name: /^Dropped/ }));
    await waitFor(() => expect(asked().at(-1)).toBe('dropped'));
    expect(main.queryByText(/^No work items in/)).toBeNull();
    expect(main.getByLabelText(/loading/i)).toHaveAttribute('aria-busy', 'true');
    land();
    expect(await main.findByText('F dropped')).toBeVisible();
  });

  /* A drop the page didn't make, from another window or an agent, leaves the
     page on its item, now dropped, instead of a blank "Loading" page. */
  it('keeps a work item page on its item when a drop from elsewhere lands', async () => {
    state = fourGroups();
    serveLeanState();
    render(<Window />);
    await openStream();
    const sidebar = screen.getByRole('navigation', { name: 'Test sidebar' });
    await userEvent.click(await within(sidebar).findByRole('button', { name: /A asks/ }));
    const main = within(screen.getByRole('main'));
    await waitFor(() => expect(asked().at(-1)).toBe('dropped+repositories'));
    const heading = await main.findByRole('heading', { name: 'A asks' });
    const dropped = fourGroups();
    dropped.work_items[0] = { ...dropped.work_items[0], state: 'dropped', closed_reason: 'dropped' };
    dropped.as_of_seq = 41;
    await frame(dropped, 'work_item.updated', { work_item_id: dropped.work_items[0].id });
    await waitFor(() => expect(asked().length).toBeGreaterThan(1));
    expect(main.queryByText(/Loading the Inbox/)).toBeNull();
    expect(heading).toBeInTheDocument();
  });

  it('opens on Open again when Inbox is clicked while another tab shows', async () => {
    state = withClosed();
    render(<Window />);
    const main = screen.getByRole('main');
    await userEvent.click(await within(main).findByRole('tab', { name: /^Done/ }));
    expect(within(main).getByRole('tab', { name: /^Done/ })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Inbox' }));
    expect(within(main).getByRole('tab', { name: /^Open/ })).toHaveAttribute('aria-selected', 'true');
  });

  it("shows main's restore card above the tabs, and reads it again for another store", async () => {
    const read = vi.spyOn(factoryLaunch, 'restoreCard').mockResolvedValue({
      closedAt: new Date(NOW).toISOString(), agentCount: 1,
      agents: [{ sessionId: 'a1', name: 'build-1', flowAgent: 'build', workItemTitle: 'A asks', projectLabel: null, back: 'back' }],
    });
    const view = render(<Window />);
    const main = within(screen.getByRole('main'));
    const header = await main.findByText(/^Cowork closed unexpectedly today, .+\. 1 agent was open\.$/);
    expect(header.compareDocumentPosition(await main.findByRole('tablist')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
    view.rerender(<Window storeKey="account-2" />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('moves keyboard focus to the selected pill when the restore card is dismissed', async () => {
    vi.spyOn(factoryLaunch, 'restoreCard').mockResolvedValue({
      closedAt: new Date(NOW).toISOString(), agentCount: 1,
      agents: [{ sessionId: 'a1', name: 'build-1', flowAgent: 'build', workItemTitle: 'A asks', projectLabel: null, back: 'back' }],
    });
    render(<Window />);
    const main = within(screen.getByRole('main'));
    const dismiss = await main.findByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    await userEvent.keyboard('{Enter}');
    expect(main.queryByText(/^Cowork closed unexpectedly/)).toBeNull();
    expect(main.getByRole('tab', { name: /^Open/ })).toHaveFocus();
  });

  function commandAsk() {
    return ask('ask-a', { opened_seq: 37, harness: 'claude_code', session_id: 'a1',
      grant: { type: 'command', command: 'touch probe.txt', arguments: [], patch: null, withheld: null, program: null, choices: [], paths: [], hosts: [] } });
  }

  async function openFirstItem() {
    const sidebar = screen.getByRole('navigation', { name: 'Test sidebar' });
    await userEvent.click(await within(sidebar).findByRole('button', { name: /A asks/ }));
    return within(screen.getByRole('main'));
  }

  /* The page read the go between the answer and the launch taking its
     session. The launch's agent then joins the work item, and the page
     reads the go again, so the started Start leaves the rows for History. */
  it("takes a started Start off the work item's rows once its agent joins the work item", async () => {
    const pick = { model: null, effort: null, ultracode: false };
    const savedGo = { work_item_id: workItemUuid(1), ask_id: 'offer', opened_seq: 39, original_opening: false, state: 'approved', pick,
      work_kind: 'general', flow_agent: 'answer', start_line: 'Inspect parser.', session_id: null };
    let go: object = savedGo;
    const prior = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => String(url).endsWith('/launch-opening') ? json(go) : prior(url, init));
    vi.spyOn(factoryLaunch, 'heldSetup').mockResolvedValue(null);
    state.open_asks = [];
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    const rows = await page.findByRole('region', { name: '1 needs you' });
    expect(within(rows).getByRole('group', { name: /^Start Answer\?/ })).toBeVisible();

    go = { ...savedGo, state: 'used', session_id: 'n1' };
    await frame({ ...state, as_of_seq: 41,
      work_items: state.work_items.map(item => item.id === workItemUuid(1) ? { ...item, session_ids: ['a1', 'n1'] } : item),
      sessions: [...state.sessions, agent('n1', workItemUuid(1), { name: 'Answer', flow_agent: 'answer', state: 'starting' })] }, 'session.state');
    await waitFor(() => expect(page.queryByRole('region', { name: /^\d+ needs? you$/ })).toBeNull());
  });

  it.each([
    ['Allow once', 'allow_once', 'Allowed once by you'],
    ['Deny', 'deny', 'Denied by you'],
  ])('answers %s on the work item, and the answered ask leaves the page', async (label, decision, outcome) => {
    state.open_asks = [commandAsk(), ask('ask-b', {
      work_item_id: workItemUuid(2), session_id: 'a1', harness: 'claude_code', summary: 'Another work item',
    }), ask('wrong-project', {
      project_id: 'other', work_item_id: workItemUuid(1), session_id: 'a1', harness: 'claude_code', summary: 'Another project',
    })];
    const fetch = vi.mocked(authFetch);
    const read = fetch.getMockImplementation()!;
    fetch.mockImplementation(async (url, options) => {
      if (!url.endsWith('/asks/ask-a/answer')) return read(url, options);
      const sentAt = minutesAgo(0);
      state.open_asks = state.open_asks.map(open => open.ask_id === 'ask-a' ? { ...open, sent_at: sentAt } : open);
      return json({ ask_id: 'ask-a', state: 'open', sent_at: sentAt });
    });
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    const answers = await openAnswers();
    const card = answerCard(/touch probe\.txt/);
    for (const other of [page, answers]) {
      expect(other.queryByText('Another work item')).toBeNull();
      expect(other.queryByText('Another project')).toBeNull();
    }
    await userEvent.click(card.getByRole('button', { name: label }));
    expect(fetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/ask-a/answer', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ decision }),
    }));
    /* The card's line says the answer is sent. */
    expect(await card.findByText('Build · Sent')).toBeVisible();
    await frame({ ...state, as_of_seq: 41, open_asks: [] }, 'ask.answered', {
      ask_id: 'ask-a', opened_seq: 37, answered_in: 'inbox', decision,
    });
    /* The answered ask leaves the work item page. */
    await waitFor(() => expect(screen.queryByRole('heading', { name: /touch probe\.txt/ })).toBeNull());
    expect(page.queryByText(new RegExp(`· ${outcome}$`))).toBeNull();
  });

  it('keeps the Start proposal, agent question and incoming Claude permission on the same work item', async () => {
    const proposal = ask('start-work', {
      kind: 'next_agent', summary: 'Start the first agent', work_item_id: workItemUuid(1), opened_seq: 36,
      proposal: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
        start_line: 'Start the work.', proposed_by_session_id: null, proposed_by_name: null },
    });
    const question = ask('agent-question', {
      kind: 'question', summary: 'Which task comes first?', work_item_id: workItemUuid(1), opened_seq: 35,
      source: 'mcp', expiry_effect: 'no_answer', harness: 'claude_code', answerable_in: ['inbox'],
      questions: [{ text: 'Which task comes first?', options: [{ label: 'Run tests', description: null }], multi_select: false, is_other: true }],
    });
    state.open_asks = [proposal, question];
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    /* A Create's open first start, with no go, is Plan's card while the coordinator prepares the work item. */
    expect(await page.findByRole('region', { name: 'Plan' })).toBeVisible();
    const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.split('?')[0].endsWith('/factory/state')).length;
    const prior = reads();
    const permission = commandAsk();
    await frame({ ...state, as_of_seq: 41, open_asks: [proposal, question, permission] }, 'ask.opened', permission);
    /* A's own permission waits behind Answer, alone; the work item's other
       asks stay in the strip at the top of the left pane. */
    const answers = await openAnswers();
    expect(answerCard(/touch probe\.txt/).getByRole('button', { name: 'More actions' })).toBeEnabled();
    expect(answers.queryByRole('region', { name: 'Plan' })).toBeNull();
    const under = within(document.querySelector<HTMLElement>('.factory-wi__strip > .factory-stage-row__cards')!);
    expect(under.getByRole('region', { name: 'Plan' })).toBeVisible();
    expect(reads()).toBe(prior + 1);
    expect(Stream.instances).toHaveLength(1);
    /* The question's row, under the row, with its own Answer. */
    const asked = under.getByRole('group', { name: /Which task comes first\?/ });
    expect(within(asked).getByRole('button', { name: /^Answer/ })).toBeEnabled();
  });

  it('keeps a Terminal receipt while another route is open and shares one snapshot read per ask event', async () => {
    state.open_asks = [commandAsk()];
    const view = render(<Window />);
    await openStream();
    await openFirstItem();
    expect(Stream.instances).toHaveLength(1);
    view.rerender(<Window showInbox={false} />);
    const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => url.split('?')[0].endsWith('/factory/state')).length;
    const before = reads();
    await frame({ ...state, as_of_seq: 41, open_asks: [] }, 'ask.answered', {
      ask_id: 'ask-a', opened_seq: 37, answered_in: 'tab',
    });
    view.rerender(<Window />);
    await waitFor(() => expect(screen.queryByRole('group', { name: /touch probe\.txt/ })).toBeNull());
    expect(reads()).toBe(before + 1);
    expect(Stream.instances).toHaveLength(1);
  });

  it('shows an interrupted refresh on the work item and disables stale Inbox decisions', async () => {
    state.open_asks = [commandAsk()];
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    const answers = await openAnswers();
    expect(answers.getByRole('button', { name: 'Allow once' })).toBeEnabled();
    act(() => Stream.instances[0].onerror?.());
    expect(page.getByText(/^Reconnecting… as .+ Answers wait until Cowork reconnects\.$/)).toBeVisible();
    expect(answers.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  });

  /* The open asks' cards sit in the right half on every view, once. The
     Activity timeline says once that Review ended, and draws no card. */
  it("keeps the open asks' cards in the right half on Activity and Overview, and draws none in the timeline", async () => {
    state.work_items[0] = workItem(1, { title: 'A asks', session_ids: ['a1', 'r1'], work_kind: 'feature', flow_step: 'review' });
    state.sessions.push(agent('r1', workItemUuid(1), { name: 'Review', flow_agent: 'review', state: 'done', group: 'ended',
      state_since: minutesAgo(9) }));
    const ended = ask('ended-review', { kind: 'next_agent', session_id: 'r1', agent_name: 'Review', work_item_id: workItemUuid(1),
      opened_seq: 38, opened_at: minutesAgo(9), summary: 'Review ended without a hand-off.',
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false } });
    const question = ask('agent-question', {
      kind: 'question', summary: 'Which task comes first?', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 35,
      source: 'mcp', expiry_effect: 'no_answer', harness: 'claude_code', answerable_in: ['inbox'],
      questions: [{ text: 'Which task comes first?', options: [{ label: 'Run tests', description: null }], multi_select: false, is_other: true }],
    });
    state.open_asks = [ended, question];
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    expect(await page.findByRole('button', { name: 'Run again' })).toBeVisible();
    await userEvent.click(page.getByRole('tab', { name: 'Activity' }));
    const view = page.getByRole('tabpanel');
    /* The end entry says it once, and no card heads itself with it. */
    expect(view.textContent?.match(/Review ended without a hand-off/g)).toHaveLength(1);
    expect(Array.from(view.querySelectorAll('.factory-wi-event__text'), node => node.textContent)
      .filter(text => text?.includes('ended without a hand-off'))).toEqual(['Review ended without a hand-off']);
    expect(within(view).queryByRole('button', { name: 'Run again' })).toBeNull();
    expect(within(view).queryByRole('group', { name: /Which task comes first\?/ })).toBeNull();
    /* The stage row holds the open asks on every tab. */
    expect(page.getByRole('button', { name: 'Run again' })).toBeVisible();
    expect(page.getAllByRole('group', { name: /Which task comes first\?/ })).toHaveLength(1);
    await userEvent.click(page.getByRole('tab', { name: 'Overview' }));
    expect(page.getAllByRole('button', { name: 'Run again' })).toHaveLength(1);
  });

  it('opens the requesting agent’s Terminal, and the work-item card leaves once the agent answers in its tab', async () => {
    state.open_asks = [commandAsk()];
    const agent = {
      sessionId: 'b1', name: 'build-2', workItemId: workItemUuid(2), flowAgent: 'build', cliVersion: '2.1.322',
      model: null, effort: null, ultracode: false, permissionMode: 'default', cwd: '/work', commit: null,
      running: true, exitCode: null,
    };
    vi.spyOn(factoryLaunch, 'agents').mockResolvedValue([agent, { ...agent, sessionId: 'a1', name: 'build-1', workItemId: workItemUuid(1) }]);
    render(<InboxWithAgentTabs />, { wrapper: ToastProvider });
    await openStream();
    const page = await openFirstItem();
    /* The agent's tab takes the work item page's place, and its Terminal is
       the one shown. A work item page shows a Terminal of its own, in its
       session window. */
    async function agentTab() {
      await waitFor(() => expect(screen.queryByRole('article', { name: 'A asks' })).toBeNull());
      expect(screen.getByTestId('terminal')).toHaveTextContent('a1');
    }
    await openAnswers();
    await pickMore('Open Terminal', screen.getByRole('dialog'));
    await agentTab();
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    await userEvent.click(sidebar.getByRole('button', { name: /B runs/ }));
    expect(page.getByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(page.getByRole('article', { name: 'B runs' })).toContainElement(screen.getByTestId('terminal'));
    await openFirstItem();
    await openAnswers();
    await pickMore('Open Terminal', screen.getByRole('dialog'));
    await agentTab();
    await frame({ ...state, as_of_seq: 41, open_asks: [] }, 'ask.answered', {
      ask_id: 'ask-a', opened_seq: 37, answered_in: 'tab',
    });
    await userEvent.click(sidebar.getByRole('button', { name: /A asks/ }));
    expect(await page.findByRole('heading', { name: 'A asks' })).toBeVisible();
    expect(page.getByRole('article', { name: 'A asks' })).toContainElement(screen.getByTestId('terminal'));
    expect(screen.queryByRole('group', { name: /touch probe\.txt/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(vi.mocked(authFetch).mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });

  it.each([
    ['fix_plan', 'Approve Review’s fix plan?', 'Approve fix plan'],
    ['verify', 'Approve Review’s plan?', 'Approve plan'],
  ])("names Review's own plan on its work item's page by the step Review is at (%s)", async (step, name, approve) => {
    state.work_items[0] = { ...state.work_items[0], flow_step: 'review', agent_step: step };
    state.sessions[0] = { ...state.sessions[0], flow_agent: 'review', name: 'review-1' };
    state.open_asks = [ask('plan', {
      kind: 'plan_review', source: 'hook', harness: 'claude_code', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 37,
      summary: 'ExitPlanMode', handoff: null, plan: '## Handle the empty header', answerable_in: ['inbox', 'tab'],
    })];
    render(<Window />);
    await openStream();
    await openFirstItem();
    await openAnswers('Review');
    const card = answerCard(name);
    expect(card.getByRole('region', { name: 'Plan approval' })).toHaveTextContent('Handle the empty header');
    expect(card.getByRole('button', { name: approve })).toHaveTextContent(approve + 'Ctrl↵');
  });

  it("gives the work item's Fix plan step to its newest Review alone, so an older Review's plan reads as a plan", async () => {
    state.work_items[0] = { ...state.work_items[0], flow_step: 'review', agent_step: 'fix_plan', session_ids: ['a1', 'a2'] };
    state.sessions = [{ ...state.sessions[0], flow_agent: 'review', name: 'review-1' },
      agent('a2', workItemUuid(1), { flow_agent: 'review', name: 'review-2' }), ...state.sessions.slice(1)];
    state.open_asks = [ask('plan', {
      kind: 'plan_review', source: 'hook', harness: 'claude_code', session_id: 'a1', work_item_id: workItemUuid(1), opened_seq: 37,
      summary: 'ExitPlanMode', handoff: null, plan: '## Handle the empty header', answerable_in: ['inbox', 'tab'],
    })];
    render(<Window />);
    await openStream();
    const line = () => document.querySelector(`[data-factory-inbox-sidebar] [data-work-item-id="${workItemUuid(1)}"] [data-wait-line]`);
    await waitFor(() => expect(line()?.textContent).toBe('Review’s plan is ready'));
    const page = await openFirstItem();
    const row = await page.findByRole('group', { name: 'Plan approval Review’s plan is ready' });
    expect(within(row).getAllByRole('button').map(button => button.textContent)).toEqual(['Approve planCtrl↵', 'Details']);
  });

  it("shows Build's own question compact behind Answer, its plan under the row, and an outside edit's card on its work item's page", async () => {
    const hook: Partial<FactoryAsk> = { source: 'hook', harness: 'claude_code', session_id: 'a1', work_item_id: workItemUuid(1),
      handoff: null, answerable_in: ['inbox', 'tab'] };
    state.open_asks = [
      ask('plan', { ...hook, kind: 'plan_review', opened_seq: 37, summary: 'ExitPlanMode', plan: '## Retry the sync job' }),
      ask('question', { ...hook, kind: 'question', opened_seq: 38, summary: 'AskUserQuestion', questions: [{
        text: 'Which parser?', multi_select: false, is_other: true,
        options: [{ label: 'Streaming', description: null }, { label: 'Batch', description: null }],
      }] }),
      ask('mem1', { kind: 'memory_change', work_item_id: null, session_id: null, opened_seq: 39,
        memory_change: { scope: 'project', slot: 'rules', external_version_id: '2', diff: '+rule', initial_snapshot: false } }),
    ];
    render(<Window />);
    await openStream();
    const page = await openFirstItem();
    const answers = await openAnswers();
    expect(answers.queryByRole('region', { name: /needs? you/ })).toBeNull();
    expect(answers.getAllByRole('article')).toHaveLength(1);
    expect(answers.queryByText(/Retry the sync job/)).toBeNull();
    const under = document.querySelector<HTMLElement>('.factory-wi__strip > .factory-stage-row__cards')!;
    expect(under).toHaveTextContent('Build’s plan');
    const question = answerCard('Which parser?');
    expect(question.getByText('Build asks')).toBeVisible();
    expect(within(question.getByRole('group', { name: 'Which parser?' })).getAllByRole('button').map(button => button.textContent))
      .toEqual(['Streaming', 'Batch']);
    expect(question.getByRole('textbox', { name: 'Your answer' })).toBeEnabled();
    expect(question.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(page.getByRole('heading', { name: 'Your rules changed outside Cowork' })).toBeVisible();
    expect(page.getByRole('button', { name: 'Keep' })).toBeEnabled();
  });

  it('offers only Open Terminal when Claude Code keeps its own question', async () => {
    state.open_asks = [ask('question', {
      kind: 'question', harness: 'claude_code', work_item_id: workItemUuid(1), session_id: 'a1',
      summary: 'Which branch?', answerable_in: ['tab'],
    })];
    render(<Window />);
    await openStream();
    await openFirstItem();
    await openAnswers();
    expect(answerCard('Which branch?').getByRole('button', { name: 'Open Terminal' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Send answer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });

  /* The sidecar opens this ask from the agent list's poll when the agent's
     screen shows a permission dialog that no hook reported, as a connector
     tool's can be: no grant, only its Terminal answers, and nothing sent. */
  it("offers only Open Terminal on a permission the agent's screen showed, in the Inbox and on the work item page", async () => {
    const summary = 'Permission: Claude Docs — Create doc, tab, or comment';
    state.open_asks = [ask('screen-permission', {
      kind: 'permission', harness: 'claude_code', source: 'agent_view', work_item_id: workItemUuid(1), session_id: 'a1',
      summary, grant: null, answerable_in: ['tab'], sent_at: null,
    })];
    render(<Window />);
    await openStream();
    await waitFor(() => expect(rowTitles('Needs you')).toEqual([expect.stringContaining('A asks')]));
    await openFirstItem();
    await openAnswers();
    const card = answerCard(summary);
    expect(card.getByRole('button', { name: 'Open Terminal' })).toBeEnabled();
    expect(card.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(card.queryByRole('textbox')).toBeNull();
  });

  /* An AskUserQuestion whose multi-select option label holds ", " is one the
     Inbox can't answer, so the sidecar leaves it to the tab and keeps its
     questions for display; a blank text keeps its place too. */
  it('reads a Claude Code question only its tab can answer by its text on its Needs you line and its row, never the tool', async () => {
    const checks = { text: 'Which checks run?', multi_select: true, is_other: false,
      options: [{ label: 'Lint, format', description: null }, { label: 'Unit tests', description: null }] };
    const question = (questions: AskQuestion[]) => ask('question', {
      kind: 'question', source: 'hook', harness: 'claude_code', work_item_id: workItemUuid(1), session_id: 'a1', opened_seq: 37,
      summary: 'AskUserQuestion', answerable_in: ['tab'], questions,
    });
    state.open_asks = [question([checks])];
    const view = render(<Window />);
    await openStream();
    const line = () => document.querySelector(`[data-factory-inbox-sidebar] [data-work-item-id="${workItemUuid(1)}"] [data-wait-line]`);
    await waitFor(() => expect(line()?.textContent).toBe('Which checks run?'));
    await openFirstItem();
    await openAnswers();
    expect(answerCard('Which checks run?').getByRole('button', { name: 'Open Terminal' })).toBeEnabled();
    expect(document.body).not.toHaveTextContent('AskUserQuestion');
    view.unmount();
    state.open_asks = [question([{ ...checks, text: '' }])];
    render(<Window />);
    await openStream();
    await waitFor(() => expect(line()?.textContent).toBe('Claude Code asks a question in its Terminal'));
    expect(document.body).not.toHaveTextContent('AskUserQuestion');
  });

  /* Z on a row that J reached, and a pick from the keyboard: the menu puts
     focus back on the row, whose list holds what it showed before the write. */
  it('takes a row reminded from the keyboard out of the list once the snapshot holds the reminder', async () => {
    const reminded = workItemUuid(1);
    const prior = vi.mocked(authFetch).getMockImplementation()!;
    /* The PUT answers when the test lets it, so focus is checked while the write is in flight. */
    let answer!: () => void;
    const answered = new Promise<void>(resolve => { answer = resolve; });
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith(`/factory/work-items/${reminded}/snooze`) && init?.method === 'PUT') {
        await answered;
        const { until } = JSON.parse(String(init.body)) as { until: string };
        const updated = { ...state.work_items[0], snoozed_until: until, updated_at: new Date(NOW).toISOString() };
        state = { ...state, as_of_seq: state.as_of_seq + 1, work_items: [updated, ...state.work_items.slice(1)] };
        return json(updated);
      }
      return prior(url, init);
    });
    function RemindWindow() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      return <ToastProvider><FactoryWorkItemActions>
        <main><FactoryInboxMain inbox={inbox} storeKey="account-1" /></main>
        {inbox.load.snapshot && <WorkItemRemindHost inbox={inbox} />}
      </FactoryWorkItemActions></ToastProvider>;
    }
    render(<RemindWindow />);
    const main = screen.getByRole('main');
    await within(main).findByRole('button', { name: 'A asks' });
    await openStream();
    const list = main.querySelector<HTMLElement>('[data-work-item-list-focus]')!;
    await act(async () => { list.focus(); });
    await userEvent.keyboard('j');
    expect(document.activeElement).toHaveAttribute('data-work-item-id', reminded);
    await userEvent.keyboard('z');
    await screen.findByRole('menu', { name: 'Remind me later' });
    await userEvent.keyboard('{ArrowDown}{Enter}');
    /* The pick puts focus back on the row, so the list holds what it showed. */
    expect(document.activeElement?.closest('[data-work-item-id]')).toHaveAttribute('data-work-item-id', reminded);
    answer();
    await waitFor(() => expect(state.work_items[0].snoozed_until).toBe(new Date(NOW + 6 * 3_600_000).toISOString()));
    await waitFor(() => expect(within(main).queryByRole('button', { name: 'A asks' })).toBeNull());
  });

  it('opens on Open, counts each tab, and lists a done work item under Done and All but not Open', async () => {
    state = withClosed();
    render(<Window />);
    const main = screen.getByRole('main');
    const tabs = within(main).getAllByRole('tab');
    await waitFor(() => expect(tabs.map(tab => tab.textContent)).toEqual(['Open 4', 'Done 1', 'Dropped or combined 1', 'All 6']));
    expect(within(main).getByRole('tab', { name: /^Open/ })).toHaveAttribute('aria-selected', 'true');
    expect(within(main).queryByText('E done')).toBeNull();
    await userEvent.click(within(main).getByRole('tab', { name: /^Done/ }));
    expect(within(main).getByText('E done')).toBeVisible();
    await userEvent.click(within(main).getByRole('tab', { name: /^All/ }));
    expect(within(main).getByText('E done')).toBeVisible();
    expect(within(main).getByText('F dropped')).toBeVisible();
  });

  it('shows each due date bare: "today" marked as today, the weekday within six days, else the month and day', async () => {
    state = fourGroups();
    const dues = ['2026-12-04', '2026-12-09', '2026-12-18', '2026-12-01'];
    state.work_items.forEach((item, index) => { item.due = dues[index]; });
    render(<Window />);
    const main = screen.getByRole('main');
    await within(main).findByText('A asks');
    /* The due column shows the day after a calendar icon, and a screen reader hears "Due Wed". */
    const due = (id: string) => main.querySelector<HTMLElement>(`[data-work-item-id="${id}"] .factory-row__due .factory-time`)!;
    const shown = (id: string) => due(id).querySelector('[aria-hidden="true"]:not(svg)');
    expect(shown(workItemUuid(1))).toHaveTextContent(/^Today$/);
    expect(due(workItemUuid(1))).toHaveClass('factory-time--due-today');
    expect(within(due(workItemUuid(1))).getByText('Due today')).toHaveClass('sr-only');
    expect(shown(workItemUuid(2))).toHaveTextContent(/^Wed$/);
    expect(within(due(workItemUuid(2))).getByText('Due Wed')).toHaveClass('sr-only');
    expect(shown(workItemUuid(3))).toHaveTextContent(/^Dec 18$/);
    expect(shown(workItemUuid(4))).toHaveTextContent(/^Dec 1$/);
    for (const id of [workItemUuid(2), workItemUuid(3), workItemUuid(4)]) expect(due(id)).not.toHaveClass('factory-time--due-today');
  });

  it("gives each row its group's dot and its time: a wait, a run, the day it went idle, or the day it was added", async () => {
    render(<Window />);
    const main = screen.getByRole('main');
    const row = (id: number) => main.querySelector<HTMLElement>(`[data-work-item-id="${workItemUuid(id)}"]`)!;
    expect(await within(main).findByText('Waiting 2 min')).toHaveClass('sr-only');
    expect(within(row(2)).getByText('Running 31 min')).toHaveClass('sr-only');
    expect(within(row(3)).getByText(/^Idle /)).toHaveClass('sr-only');
    expect(within(row(4)).getByText('To-do')).toBeVisible();
    expect(within(row(4)).getByText(/^added /)).toBeVisible();
    expect([1, 2, 3, 4].map(id => row(id).querySelector('.factory-dot')?.getAttribute('data-state')))
      .toEqual(['needs_you', 'working', 'idle', 'idle']);
  });

  it('reopens a Factory engine Chat from the work item agent list', async () => {
    const { onOpenFactoryAgentPage } = await import('../agent/agentPage');
    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    try {
      state = fourGroups();
      state.sessions = state.sessions.map(row => row.session_id === 'b1' ? { ...row, harness: 'codex_engine' } : row);
      render(<Window />);
      await userEvent.click(await waitFor(() => within(group('In progress')).getByRole('button')));
      await userEvent.click(within(screen.getByRole('main')).getByRole('button', { name: /^Build( · |$)/ }));
      expect(opened).toHaveBeenCalledExactlyOnceWith({
        harness: 'codex_engine', sessionId: 'b1', name: 'Build', workItemId: workItemUuid(2), flowAgent: 'build',
      });
    } finally { stop(); }
  });

  it("names an Anton agent on its work item's page as the Agents list does: Anton, the composer's model name and no effort", async () => {
    state = fourGroups();
    state.sessions[1] = agent('b1', workItemUuid(2), { name: 'answer-2', flow_agent: 'answer', harness: 'anton', state: 'idle', group: 'idle',
      pick: { model: 'gpt-sol-6-1', effort: 'high' } });
    render(<Window models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }, { id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }]} />);
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    await userEvent.click(await sidebar.findByRole('button', { name: /B runs/ }));
    const main = within(screen.getByRole('main'));
    const row = main.getByRole('button', { name: /^Answer · Anton · GPT-6\.1 Sol · Done / });
    expect(Array.from(row.querySelectorAll('.factory-chip'), chip => chip.textContent)).toEqual(['Anton · GPT-6.1 Sol']);
  });

  it('opens the page from a row, shows the same page on a second click, and lays out its chips, rows, description, agents and folded Details', async () => {
    state = fourGroups();
    state.work_items[1] = workItem(2, { title: 'B runs', session_ids: ['b1', 'b2', 'b3', 'b4'], priority: 2, notes_page_id: 'note-2',
      work_kind: 'feature' });
    state.open_asks = [ask('b4-permission', { session_id: 'b4', work_item_id: workItemUuid(2), opened_seq: 41, harness: 'claude_code' })];
    state.sessions.push(agent('b2', workItemUuid(2), { name: 'review-2', flow_agent: 'review', state: 'idle', group: 'idle' }),
      agent('b3', workItemUuid(2), { name: 'debug-2', flow_agent: 'debug', state: 'done', group: 'ended',
        pick: { model: 'Opus 5.5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } }),
      agent('b4', workItemUuid(2), { name: 'build-3', state: 'needs_you', group: 'needs_you' }));
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} />);
    /* b4 waits on the user, so B runs sits under Needs you. */
    const row = await waitFor(() => within(group('Needs you')).getByRole('button', { name: /B runs/ }));
    await userEvent.click(row);
    await userEvent.click(row);
    const main = screen.getByRole('main');
    expect(within(main).getAllByRole('heading', { name: 'B runs' })).toHaveLength(1);
    expect(onOpen).toHaveBeenCalledTimes(2);
    expect(within(main).queryByRole('button', { name: 'Work items' })).toBeNull();
    expect(within(main).getByRole('button', { name: 'Priority: High' })).toBeVisible();
    expect(within(main).getByRole('button', { name: 'Due: Set due date' })).toBeVisible();
    expect(within(main).getByText('Feature · Engineering')).toBeVisible();
    /* Overview's document is the note bare, with no card around it. */
    const description = within(main).getByRole('region', { name: 'User story' });
    expect(description.closest('[role="tabpanel"]')).toHaveAccessibleName('Overview');
    expect(description.closest('[role="group"]')).toBeNull();
    expect(within(description).getByRole('heading', { name: 'User story' })).toHaveClass('sr-only');
    /* The open asks wait behind the stage row's Answer, above the agents. */
    const stage = within(main).getByRole('region', { name: 'Stage' });
    expect(stage.compareDocumentPosition(main.querySelector('.factory-wi-agents') as Node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((await openAnswers()).queryByRole('region', { name: /needs? you/ })).toBeNull();
    expect(answerCard('Run npm test?').getByRole('region', { name: 'Build 2 · Permission' })).toBeVisible();
    expect(Array.from(main.querySelectorAll('.factory-group-bar__name'), bar => bar.textContent)).toEqual(['Needs you', 'Working', 'Paused or stopped', 'Done']);
    const agents = Array.from(main.querySelectorAll<HTMLElement>('.factory-wi-agent'));
    expect(agents.map(row => row.querySelector('.factory-row__name')?.textContent)).toEqual(['Build', 'Build', 'Review', 'Debug']);
    expect(Array.from(agents[3].querySelectorAll('.factory-chip'), chip => chip.textContent))
      .toEqual(['Claude · your sign-in · Opus 5.5', 'XhighEffort: Xhigh, 4 of 5', 'Ultracode']);
    /* The ask row has a Details button of its own. */
    const details = within(main).getByRole('button', { name: /^Details ?ID/ });
    expect(details).toHaveTextContent('DetailsID, sources, repositories, parts');
    expect(details).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(details);
    const fields = details.closest('[data-open]') as HTMLElement;
    expect(within(fields).getByText('ID')).toBeVisible();
    for (const gone of ['Priority', 'Due date', 'Kind of work', 'Project', 'Agents']) {
      expect(within(fields).queryByText(gone)).toBeNull();
    }
    expect(within(fields).getByText('Open asks')).toBeVisible();
    for (const empty of ['Branch', 'Sources', 'Repositories', 'Parts', 'PRs and CI', 'Combined from']) {
      expect(within(fields).queryByText(empty)).toBeNull();
    }
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: 'Inbox' }));
    expect(within(main).getByRole('tab', { name: /^Open/ })).toHaveAttribute('aria-selected', 'true');
  });
});

it.each([
  ['names its work item', workItemUuid(2)],
  ['names only its agent', null],
] as const)("shows an agent's request to end on its work item's page, named by the agent's kind, when the ask %s", async (_case, workItemId) => {
  state = fourGroups();
  /* a1 also sits on B runs' list of agents, while its own work item stays A
     asks, where its request to end counts. */
  state.work_items[1] = workItem(2, { title: 'B runs', session_ids: ['b1', 'a1'] });
  state.sessions[0] = agent('a1', workItemUuid(1), { name: 'review-1', flow_agent: 'review', state: 'needs_you', group: 'needs_you' });
  state.sessions[1] = agent('b1', workItemUuid(2), { name: 'build-2' });
  state.open_asks.push(ask('close-a', {
    kind: 'session_close', session_id: 'a1', work_item_id: null, agent_name: 'review-1', summary: 'End Review?',
    answerable_in: ['inbox'],
  }), ask('close-b', {
    kind: 'session_close', session_id: 'b1', work_item_id: workItemId, agent_name: 'build-2', summary: 'End Build?',
    answerable_in: ['inbox'],
  }));
  const inboxAnswer = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, options) => String(url).endsWith('/factory/sessions/b1/close-check')
    ? json({ session_id: 'b1', name: 'build-2', open_asks: [], running_turn: true, background_tasks: 0, recurring_crons: 0, pending_wakeups: 0 })
    : inboxAnswer(url, options));
  render(<Window storeKey="account-1" />);
  /* The request puts its work item under Needs you. */
  await waitFor(() => expect(rowTitles('Needs you')).toContainEqual(expect.stringContaining('B runs')));
  const row = within(group('Needs you')).getAllByRole('button').find(button => button.textContent?.includes('B runs'));
  await userEvent.click(row!);
  const main = screen.getByRole('main');
  expect(within(main).getByRole('heading', { name: 'B runs' })).toBeVisible();
  const endRow = within(await within(main).findByRole('group', { name: /End Build\?$/ }));
  expect(endRow.getByRole('button', { name: 'End agent' })).toBeVisible();
  expect(endRow.getByRole('button', { name: 'Cancel' })).toBeVisible();
  /* The same read brought a1's request, which stays on A asks' page. */
  expect(within(main).getAllByRole('group', { name: /End \w+\?$/ })).toHaveLength(1);
  expect(within(main).queryByRole('group', { name: /End Review\?/ })).toBeNull();
  const details = await openDetails(/End Build\?$/);
  expect(details.getByRole('heading', { name: 'End Build?' })).toBeVisible();
  expect(await details.findByText('build-2 is mid-turn.')).toBeVisible();
});

it("opens the work item's page from its title in a Library page's Properties", async () => {
  const summary: PageSummary = {
    page_id: 'p1', project_id: 'auth', project_name: 'Auth', kind: 'findings', title: 'The retry race', path: 'findings/retry-race.md',
    work_item_id: workItemUuid(12), work_item_title: 'Fix login', writer_session_id: 'start-12',
    writer_flow_agent: 'start_work', read_at: null, asked: null, head_version: 1, updated_at: '2026-12-03T11:10:00Z',
    trashed_at: null, file_missing: false,
  };
  const open = vi.fn();
  render(<WorkItemOpenerProvider value={open}>
    <LibraryPage summary={summary} listed connected onList={() => {}} onLinkedPage={() => {}} onDisplayed={() => {}}
      onMarkUnread={() => {}} markDisabled markError={null} />
  </WorkItemOpenerProvider>);
  const properties = screen.getByRole('group', { name: 'Properties' });
  const title = within(properties).getByRole('button', { name: 'Fix login' });
  expect(title).toHaveClass('library-props__link');
  await userEvent.click(title);
  expect(open).toHaveBeenCalledWith(workItemUuid(12), 'Fix login');
  expect(within(properties).getByText('Plan')).toBeVisible();
});

it("says the Inbox is loading, or failed with Retry, for a page opened before the Inbox loads", async () => {
  const retry = vi.fn();
  const { rerender } = render(<WorkItemPage entry={undefined} load={{ loading: true, failed: false, snapshot: null, retry }}
    titleOf={() => undefined} models={undefined} />);
  expect(screen.getByRole('heading', { name: 'Loading the Inbox…' })).toBeVisible();
  rerender(<WorkItemPage entry={undefined} load={{ loading: false, failed: true, snapshot: null, retry }}
    titleOf={() => undefined} models={undefined} />);
  /* The alert alone says it, with no title that repeats it. */
  expect(screen.getAllByText('Couldn’t load this work item.')).toHaveLength(1);
  expect(screen.queryByRole('heading')).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load this work item.');
  await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(retry).toHaveBeenCalledOnce();
  rerender(<WorkItemPage entry={undefined} load={{ loading: false, failed: false, snapshot: snapshot(), retry }}
    titleOf={() => undefined} models={undefined} />);
  expect(screen.getByRole('heading', { name: 'This work item isn’t in the Inbox.' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Work items' })).toBeNull();
});

it('shows no breadcrumb while loading or after a failed load, and no empty box or Agents section for a bare work item', () => {
  const retry = vi.fn();
  const { rerender } = render(<WorkItemPage entry={undefined} load={{ loading: true, failed: false, snapshot: null, retry }}
    titleOf={() => undefined} models={undefined} />);
  expect(screen.queryByRole('button', { name: 'Work items' })).toBeNull();
  rerender(<WorkItemPage entry={undefined} load={{ loading: false, failed: true, snapshot: null, retry }}
    titleOf={() => undefined} models={undefined} />);
  expect(screen.queryByRole('button', { name: 'Work items' })).toBeNull();
  const [entry] = buildEntries(snapshot({ work_items: [workItem(1, { priority: 0, due: null, notes_page_id: null })], sessions: [] }));
  rerender(<WorkItemPage entry={entry} titleOf={() => undefined} models={undefined} />);
  expect(screen.queryByRole('button', { name: 'Work items' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Priority: No priority' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Due: Set due date' })).toBeVisible();
  expect(screen.queryByRole('region', { name: 'User story' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Agents/ })).toBeNull();
  expect(screen.getByRole('button', { name: /^Details ID, sources/ })).toHaveAttribute('aria-expanded', 'false');
});

it("shows where a captured work item came from beside its times", async () => {
  const entries = buildEntries(snapshot({ work_items: [workItem(1, {
    origin: { page_id: null, session_id: null, url: 'https://github.com/example/repo/issues/7', line: null },
  })] }));
  render(<WorkItemPage entry={entries[0]} titleOf={() => undefined} models={undefined} />);
  await userEvent.click(screen.getByRole('button', { name: /^Details ID, sources/ }));
  expect(screen.getByText('Captured from')).toBeVisible();
  expect(screen.getByRole('link', { name: 'https://github.com/example/repo/issues/7' })).toBeVisible();
});

it("links a source only when its address is http or https", async () => {
  const entries = buildEntries(snapshot({ work_items: [workItem(1, { sources: [
    { provider: 'linear', ref: 'ENG-1', url: 'https://linear.app/example/issue/ENG-1' },
    { provider: 'github', ref: 'PR 2', url: 'javascript:alert(1)' },
  ] })] }));
  render(<WorkItemPage entry={entries[0]} titleOf={() => undefined} models={undefined} />);
  const toggle = screen.getByRole('button', { name: /^Details ID, sources/ });
  await userEvent.click(toggle);
  const details = within(toggle.closest('[data-open]') as HTMLElement);
  expect(details.getByRole('link', { name: 'ENG-1' })).toHaveAttribute('href', 'https://linear.app/example/issue/ENG-1');
  expect(details.queryByRole('link', { name: 'PR 2' })).toBeNull();
  expect(details.getByText('PR 2')).toBeVisible();
});

it('filters work items by open rules, shows their chip and opens the card on an in-progress item', async () => {
  state.open_asks.push(ask('rule-3', { kind: 'rule_proposal', session_id: 'b1', work_item_id: null,
    rules: [{ slot: 'rules', rule_kind: 'always', text: 'Log retries.', quote: 'please log each retry', quote_turn_id: 't1',
      scope: 'project', replaces: null, learned_by_anton: false }] }));
  state.open_asks.push({ ...state.open_asks.at(-1)!, ask_id: 'another-project', project_id: 'another-project' });
  render(<Window />);
  await openStream();
  const main = screen.getByRole('main');
  await filterRules();
  expect(within(main).queryByRole('button', { name: 'A asks' })).toBeNull();
  expect(rowTitles('In progress')).toContainEqual(expect.stringContaining('B runs'));
  await userEvent.click(within(main).getByRole('button', { name: '1 rule to review' }));
  const chip = await within(main).findByRole('button', { name: '1 rule to review' });
  await userEvent.click(chip);
  expect(within(main).getByText('Log retries.').closest('article')).toHaveFocus();
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: 'Inbox' }));
  // The chip stays set when the list comes back.
  expect(within(main).getByRole('button', { name: 'Remove filter: Rules to review' })).toBeVisible();
  await userEvent.click(within(main).getByRole('button', { name: 'B runs' }));
  expect(within(main).getByRole('heading', { name: 'Build wants to remember 1 rule' })).toBeVisible();
});

it.each(['rule', 'ended', 'plan'])('names the agent of a %s card by its kind, in its Details too', async card => {
  const handle = 'build-8cb51212';
  state.sessions = state.sessions.map(row => row.session_id === 'b1' ? { ...row, name: handle } : row);
  const item = state.sessions.find(row => row.session_id === 'b1')!.work_item_id;
  const cards: Record<string, FactoryAsk> = {
    rule: ask('rule-8', { kind: 'rule_proposal', session_id: 'b1', agent_name: handle, work_item_id: null,
      rules: [{ slot: 'rules', rule_kind: 'always', text: 'Log retries.', quote: 'please log each retry', quote_turn_id: 't1',
        scope: 'project', replaces: null, learned_by_anton: false }] }),
    ended: ask('ended-8', { kind: 'next_agent', session_id: 'b1', agent_name: handle, work_item_id: item, opened_seq: 38,
      summary: 'Build ended without a hand-off.', handoff: { kind: 'ended', flow_agent: 'build', report_written: false } }),
    plan: ask('plan-8', { kind: 'plan_review', source: 'hook', harness: 'claude_code', session_id: 'b1', agent_name: handle, work_item_id: item,
      opened_seq: 37, summary: 'ExitPlanMode', handoff: null, plan: '## Retry the sync job', answerable_in: ['inbox', 'tab'] }),
  };
  state.open_asks = [cards[card]];
  render(<Window />);
  await openStream();
  const main = screen.getByRole('main');
  await userEvent.click(await within(main).findByRole('button', { name: /^B runs/ }));
  if (card === 'rule') {
    expect(within(main).getByRole('heading', { name: 'Build wants to remember 1 rule' })).toBeVisible();
    expect(within(main).getByRole('button', { name: /^You, to Build/ })).toBeVisible();
  } else {
    const details = within(main).queryByRole('button', { name: 'Details' });
    if (details) await userEvent.click(details);
    expect(main).toHaveTextContent(/Build/);
  }
  expect(document.body.innerHTML.replaceAll(/data-[a-z-]+="[^"]*"/g, '')).not.toContain(handle);
});

it('keeps a second Build’s name on its card while the first Build’s ask comes and goes', async () => {
  const item = workItemUuid(2);
  const first = state.sessions.find(row => row.session_id === 'b1')!;
  state.sessions = [...state.sessions.filter(row => row !== first), { ...first, name: 'build-8cb51212' },
    agent('b2', item, { name: 'build-8cb51212-b' })];
  const question = (id: string, session: string, seq: number) => ask(id, { kind: 'question', source: 'mcp', expiry_effect: 'no_answer', harness: 'claude_code',
    session_id: session, agent_name: session, work_item_id: item, opened_seq: seq, summary: `Which task, ${id}?`, answerable_in: ['inbox'],
    questions: [{ text: `Which task, ${id}?`, options: [{ label: 'Run tests', description: null }], multi_select: false, is_other: true }] });
  for (const asks of [[question('one', 'b1', 35), question('two', 'b2', 36)], [question('two', 'b2', 36)]]) {
    state.open_asks = asks;
    const view = render(<Window />);
    await openStream();
    await userEvent.click(await within(screen.getByRole('main')).findByRole('button', { name: /^B runs/ }));
    /* The second Build asks, so its card waits behind Answer and names it. */
    await openAnswers();
    expect(answerCard('Which task, two?').getByRole('region', { name: 'Build 2 · Question' })).toBeVisible();
    view.unmount();
    Stream.instances = [];
  }
});

/* The state as the sidecar sends it on `include` (factory-state-include.md):
   without `repositories` each work item's are null, and without `dropped` no
   dropped work item is listed. */
function serveLeanState() {
  const prior = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    const read = new URL(String(url));
    if (!read.pathname.endsWith('/factory/state')) return prior(url, init);
    const included = read.searchParams.getAll('include');
    return json({ ...state, included,
      work_items: state.work_items.filter(item => included.includes('dropped') || item.state !== 'dropped')
        .map(item => ({ ...item, repositories: included.includes('repositories') ? item.repositories : null })) });
  });
}

/* Each state read's parts, joined by "+". */
function asked() {
  return vi.mocked(authFetch).mock.calls.flatMap(([url]) => {
    const read = new URL(String(url));
    return read.pathname.endsWith('/factory/state') ? [read.searchParams.getAll('include').join('+')] : [];
  });
}

/* The side bar marks a work item a repository's outside edit names, which
   needs the repositories, so the Inbox asks for them while such an edit waits. */
it('asks the state for repositories while a repository-scoped outside edit waits', async () => {
  state = snapshot({ work_items: [workItem(1, { repositories: [{ resource_id: 'r1', repo: 'repo-a', base_branch: 'main', branch_created_at: null, tier_key: 'repo-a' }] })] });
  serveLeanState();
  render(<Window />);
  await openStream();
  expect(asked().every(parts => parts === '')).toBe(true);
  const reads = asked().length;
  await frame({ ...state, as_of_seq: 41, open_asks: [ask('mem1', { kind: 'memory_change', work_item_id: null, session_id: null, opened_seq: 41,
    memory_change: { scope: 'repository', repo: 'repo-a', slot: 'rules', external_version_id: '2', diff: '+rule', initial_snapshot: false } })] },
  'ask.opened', { ask_id: 'mem1', opened_seq: 41 });
  await waitFor(() => expect(asked().slice(reads)).toContain('repositories'));
});

it('projects one outside edit onto each open project item and closes every projection on the first answer', async () => {
  const row = ask('mem1', { kind: 'memory_change', work_item_id: null, session_id: null, opened_seq: 35,
    memory_change: { scope: 'project', slot: 'rules', external_version_id: '2', diff: '+rule', initial_snapshot: true } });
  state = snapshot({ open_asks: [row], work_items: [
    workItem(1), workItem(2), workItem(3, { project_id: 'p2' }), workItem(4, { state: 'done' }),
  ] });
  const prior = vi.mocked(authFetch).getMockImplementation()!;
  vi.mocked(authFetch).mockImplementation(async (url, init) => {
    if (url.endsWith('/factory/asks/mem1/answer') && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ decision: 'keep', external_version_id: '3' });
      state = { ...state, open_asks: [], as_of_seq: state.as_of_seq + 1 };
      return json({ ask_id: 'mem1', state: 'answered' });
    }
    return prior(url, init);
  });
  render(<Window />);
  await openStream();
  const main = within(screen.getByRole('main'));
  await filterRules();
  expect(main.getByRole('button', { name: 'Work item 1' })).toBeVisible();
  expect(main.getByRole('button', { name: 'Work item 2' })).toBeVisible();
  expect(main.queryByRole('button', { name: 'Work item 3' })).toBeNull();
  expect(main.queryByRole('button', { name: /rule to review/i })).toBeNull();
  await userEvent.click(main.getByRole('button', { name: 'Work item 1' }));
  expect(await main.findByRole('heading', { name: 'Your rules changed outside Cowork' })).toBeVisible();
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: 'Inbox' }));
  await userEvent.click(main.getByRole('button', { name: 'Work item 2' }));
  const updated = { ...row, refused_at: new Date().toISOString(), memory_change: { ...row.memory_change!, external_version_id: '3', suspected_writer: 'Build' } };
  await frame({ ...state, open_asks: [updated], as_of_seq: state.as_of_seq + 1 }, 'ask.updated', {
    ask_id: row.ask_id, opened_seq: row.opened_seq, external_version_id: '3',
  });
  expect(await main.findByText(/Build may have edited/)).toBeVisible();
  expect(main.getByText('An answer came from outside this window. Cowork refused it.')).toBeVisible();
  expect(main.getAllByRole('heading', { name: 'Your rules changed outside Cowork' })).toHaveLength(1);
  await userEvent.click(main.getByRole('button', { name: 'Keep' }));
  await waitFor(() => expect(main.queryByRole('button', { name: 'Keep' })).toBeNull());
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: 'Inbox' }));
  await waitFor(() => expect(main.queryByRole('button', { name: 'Work item 1' })).toBeNull());
});

it('keeps an outside edit of a standard off work item pages, which show only memory slots', async () => {
  const change = { external_version_id: '2', diff: '+line', initial_snapshot: false };
  const slot = ask('mem1', { kind: 'memory_change', work_item_id: null, session_id: null, opened_seq: 35,
    memory_change: { ...change, scope: 'project', slot: 'rules' } });
  const standard = ask('std1', { kind: 'memory_change', work_item_id: null, session_id: null, opened_seq: 36,
    memory_change: { ...change, scope: 'standards', slot: 'coding' } });
  state = snapshot({ open_asks: [slot, standard], work_items: [workItem(1)] });
  render(<Window />);
  await openStream();
  const main = within(screen.getByRole('main'));
  await filterRules();
  await userEvent.click(main.getByRole('button', { name: 'Work item 1' }));
  expect(await main.findByRole('heading', { name: 'Your rules changed outside Cowork' })).toBeVisible();
  expect(main.queryByRole('heading', { name: 'Your coding standards changed outside Cowork' })).toBeNull();

  /* With only the standard's card open, the Rules filter has nothing to show. */
  await frame({ ...state, open_asks: [standard], as_of_seq: state.as_of_seq + 1 }, 'ask.answered', {
    ask_id: slot.ask_id, opened_seq: slot.opened_seq, decision: 'keep',
  });
  await userEvent.click(within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: 'Inbox' }));
  await waitFor(() => expect(main.queryByRole('button', { name: 'Work item 1' })).toBeNull());
  expect(main.queryByRole('heading', { name: 'Your coding standards changed outside Cowork' })).toBeNull();
});

it("shows a repository's outside edit on a work item with a checkout of it in another project", async () => {
  const checkout = { resource_id: 'res-1', repo: 'example-org/svc', base_branch: 'main', branch_created_at: null, tier_key: 'github.com/example-org/svc' };
  const row = ask('mem-repo', { kind: 'memory_change', project_id: 'p1', work_item_id: null, session_id: null, opened_seq: 35,
    memory_change: { scope: 'repository', repo: 'github.com/example-org/svc', slot: 'lessons', external_version_id: '2',
      diff: '+a line', initial_snapshot: false } });
  state = snapshot({ open_asks: [row], work_items: [workItem(1, { project_id: 'p2', repositories: [checkout] })] });
  render(<Window />);
  await openStream();
  const main = within(screen.getByRole('main'));
  await filterRules();
  await userEvent.click(main.getByRole('button', { name: 'Work item 1' }));
  expect(await main.findByRole('heading', { name: 'Facts about svc changed outside Cowork' })).toBeVisible();
});

it("names a repository on a work item's cards by as much of its key as tells it from the item's other checkouts", async () => {
  const fork = 'github.com/alice/cowork';
  const checkout = (owner: string) => ({ resource_id: 'res-' + owner, repo: owner + '/cowork', base_branch: 'main',
    branch_created_at: null, tier_key: `github.com/${owner}/cowork` });
  const rule = ask('fact-1', { kind: 'rule_proposal', work_item_id: workItemUuid(1), opened_seq: 34, rules: [{
    slot: 'lessons', scope: 'repository', repo: fork, repo_name: 'cowork', rule_kind: null, text: 'Build with npm run build.',
    quote: null, quote_turn_id: null, replaces: null, learned_by_anton: false, command: 'npm run build' }] });
  const change = ask('mem-fork', { kind: 'memory_change', work_item_id: null, opened_seq: 35,
    memory_change: { scope: 'repository', repo: fork, slot: 'lessons', external_version_id: '2', diff: '+a line', initial_snapshot: false } });
  state = snapshot({ open_asks: [rule, change],
    work_items: [workItem(1, { repositories: [checkout('mindsdb'), checkout('alice')] })] });
  render(<Window />);
  await openStream();
  const main = within(screen.getByRole('main'));
  await filterRules();
  await userEvent.click(main.getByRole('button', { name: 'Work item 1' }));
  // The fact and the outside edit name only alice's fork, and each says which of the two forks it is.
  expect(await main.findByRole('heading', { name: 'Facts about alice/cowork changed outside Cowork' })).toBeVisible();
  expect(main.getByText('Repository · alice/cowork')).toHaveAttribute('title', fork);
});

describe('a work item whose agent waits for a reply', () => {
  const WAIT = { question: 'Do you want me to fix it here too?', cut: false, turn_index: 3, since: minutesAgo(34) };
  const sideBarRow = () => within(screen.getByRole('navigation', { name: 'Test sidebar' })).getByRole('button', { name: /A asks/ });
  const main = () => within(screen.getByRole('main'));
  beforeEach(() => {
    state = fourGroups();
    state.work_items[0] = workItem(1, { title: 'A asks', flow_step: 'build', agent_step: 'code', session_ids: ['a1'] });
    state.sessions[0] = agent('a1', workItemUuid(1), { name: 'Build', state: 'idle', group: 'idle', line_code: null, reply_wait: WAIT });
    state.open_asks = [];
  });

  it('stands under Needs you with a Reply, adds nothing to the count, and sends the reply from its page, which clears the row', async () => {
    const type = vi.fn(async () => ({ kind: 'typed' as const, id: 'rec-1', agentName: 'Build', state: 'typed' as const }));
    const queue = createSendQueueStore({ type, act: vi.fn(), snapshot: async () => ({ queues: [], returned: [] }), onChanged: () => () => {} });
    /* The app hands the Inbox's newest snapshot to every view, which Send reads. */
    render(<SendQueueStoreProvider value={queue}><InboxSnapshotProvider value={state}><Window /></InboxSnapshotProvider></SendQueueStoreProvider>);
    await openStream();
    const needsYou = await main().findByRole('region', { name: 'Needs you' });
    expect(within(needsYou).getByText('Build is waiting for your reply')).toBeVisible();
    expect(sideBarRow()).toHaveTextContent('Waiting for your reply');
    expect(countOpenFactoryAsks(state.open_asks, state.sessions)).toBe(0);
    await userEvent.click(within(needsYou).getByRole('button', { name: 'Reply' }));
    /* The stage needs the user, and the strip holds the question. */
    expect(await main().findByRole('region', { name: 'Stage' })).toHaveTextContent('Build·Waiting for your reply');
    expect(main().getByText(WAIT.question)).toBeVisible();
    await userEvent.type(main().getByRole('textbox', { name: 'Your reply to Build' }), 'Yes, here.');
    await userEvent.click(main().getByRole('button', { name: /^Send/ }));
    expect(type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'a1', box: 'chat_view', text: 'Yes, here.' });
    /* The row, the stage's words and the group clear before the sidecar's next snapshot. */
    await waitFor(() => expect(main().queryByText(WAIT.question)).toBeNull());
    expect(main().getByRole('region', { name: 'Stage' })).toHaveTextContent('Build·Code·Idle');
    expect(sideBarRow()).not.toHaveTextContent('Waiting for your reply');
    expect(vi.mocked(authFetch).mock.calls.some(([url]) => String(url).includes('/answer'))).toBe(false);
  });

  it("reads Idle in the agent's own header", async () => {
    function AgentPage() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      return <FactoryAgentTab sessionId="a1" inbox={inbox} active onOutcome={() => {}} onBack={() => {}} />;
    }
    render(<AgentPage />);
    await openStream();
    expect((await screen.findAllByText('Idle')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Needs you')).toBeNull();
    expect(screen.queryByText('Waiting for your reply')).toBeNull();
  });
});

describe('a work item with a cut-off request', () => {
  beforeEach(() => {
    state = fourGroups();
    state.work_items[1] = workItem(2, { title: 'B runs', flow_step: 'build', agent_step: 'code', session_ids: ['b1'] });
    state.sessions[1] = agent('b1', workItemUuid(2), { name: 'Build', state: 'idle', group: 'idle', line_code: null });
    state.open_asks = [keptAsk('kept', {}, { work_item_id: workItemUuid(2), opened_seq: 7 })];
  });

  it('stays out of Needs you and the strip, and opens the request from the button on its stage row', async () => {
    render(<Window />);
    await openStream();
    const sidebar = within(screen.getByRole('navigation', { name: 'Test sidebar' }));
    await sidebar.findByRole('button', { name: /B runs/ });
    expect(rowTitles('Needs you').join()).not.toContain('B runs');
    expect(countOpenFactoryAsks(state.open_asks, state.sessions)).toBe(0);
    await userEvent.click(sidebar.getByRole('button', { name: /B runs/ }));
    const main = within(screen.getByRole('main'));
    const stage = await main.findByRole('region', { name: 'Stage' });
    expect(stage).toHaveTextContent('Build·Code·Idle');
    expect(main.queryByText('Which database should the export read?')).toBeNull();
    await userEvent.click(within(stage).getByRole('button', { name: '1 cut-off request' }));
    const popup = within(await screen.findByRole('dialog', { name: '1 request was cut off' }));
    expect(popup.getByRole('heading', { name: 'Which database should the export read?' })).toBeVisible();
    for (const name of ['Send answer', 'Ask again']) expect(popup.getByRole('button', { name })).toBeVisible();
    await userEvent.click(popup.getByRole('button', { name: 'More actions' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Dismiss' }));
    expect(vi.mocked(authFetch)).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/kept/answer', expect.objectContaining({ method: 'POST' }));
  });
});

describe('an ask that closed before the answer arrived', () => {
  const question = (id: string, seq: number, summary: string) => ask(id, { kind: 'question', session_id: 'a1', work_item_id: workItemUuid(1),
    agent_name: 'Build', harness: 'claude_code', source: 'mcp', expiry_effect: 'no_answer', opened_seq: seq, summary, grant: null, answerable_in: ['inbox'],
    questions: [{ text: summary, options: [{ label: 'Yes', description: null }], multi_select: false, is_other: true }] });
  const refused = (next: FactoryAsk[]) => {
    const read = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, options) => {
      if (!String(url).includes('/answer')) return read(url, options);
      state = { ...state, as_of_seq: 50, open_asks: next };
      return json({ reason: 'ask_closed', state: 'withdrawn' }, 409);
    });
  };
  async function answerFirst() {
    render(<Window />);
    await openStream();
    await userEvent.click(await within(screen.getByRole('navigation', { name: 'Test sidebar' })).findByRole('button', { name: /A asks/ }));
    const answers = await openAnswers();
    await userEvent.click(answers.getByRole('button', { name: 'Yes' }));
  }
  beforeEach(() => {
    state = fourGroups();
    state.work_items[0] = workItem(1, { title: 'A asks', flow_step: 'build', session_ids: ['a1'] });
    state.open_asks = [question('first', 40, 'Retry 3 times?')];
  });

  it('says within a second that it was replaced, above the one that took its place', async () => {
    refused([question('second', 45, 'Retry 5 times?')]);
    await answerFirst();
    const note = await screen.findByText('This ask was replaced. Answer the one below.', {}, { timeout: 1_000 });
    expect(await screen.findAllByText('Retry 5 times?')).not.toHaveLength(0);
    const below = screen.getAllByText('Retry 5 times?');
    expect(below.some(row => note.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it('says it over the line that asks the next one when the popover closed meanwhile', async () => {
    refused([question('second', 45, 'Retry 5 times?')]);
    const answer = vi.mocked(authFetch).getMockImplementation()!;
    let refuse = () => {};
    const held = new Promise<void>(resolve => { refuse = resolve; });
    vi.mocked(authFetch).mockImplementation(async (url, options) => {
      if (String(url).includes('/answer')) await held;
      return answer(url, options);
    });
    await answerFirst();
    await userEvent.keyboard('{Escape}');
    const stage = screen.getByRole('region', { name: 'Stage' });
    await waitFor(() => expect(within(stage).getByRole('button', { name: /^Answer/ })).toHaveAttribute('aria-expanded', 'false'));
    refuse();
    const note = await within(stage).findByText('This ask was replaced. Answer the one below.', {}, { timeout: 1_000 });
    const line = within(stage).getByText('Retry 5 times?');
    expect(note.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(stage).getByRole('button', { name: /^Answer/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('says only that it closed when nothing took its place', async () => {
    refused([]);
    await answerFirst();
    expect(await screen.findByText('This ask closed before your answer arrived.', {}, { timeout: 1_000 })).toBeInTheDocument();
    expect(screen.queryByText(/was replaced/)).toBeNull();
  });
});

describe("the side bar's work item in view", () => {
  const finding = (id: string, workItemId: string, updated: string): PageSummary => ({
    page_id: id, project_id: 'p1', project_name: 'Engineering', kind: 'findings', title: `Finding ${id}`, path: `findings/${id}.md`,
    work_item_id: workItemId, work_item_title: null, writer_session_id: 'b1', writer_flow_agent: 'build',
    read_at: null, asked: null, head_version: 1, updated_at: updated, trashed_at: null, file_missing: false,
  });
  const pages = [
    finding('f1', workItemUuid(2), '2026-12-03T09:00:00Z'), finding('f2', workItemUuid(2), '2026-12-03T12:00:00Z'),
    finding('f3', workItemUuid(2), '2026-12-03T10:00:00Z'), finding('f4', workItemUuid(2), '2026-12-03T11:00:00Z'),
  ];
  /* The Library answers with B runs' findings, so a side bar that read them would have them to draw. */
  beforeEach(() => {
    const original = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) =>
      String(url).includes('/factory/library/pages?') ? json({ pages }) : original(url, init));
  });

  function SideBar({ selection, onOpen }: { selection: SideBarSelection; onOpen: () => void }) {
    const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen });
    return <nav aria-label="Test sidebar">
      <InboxSidebarSection inbox={inbox} active visible envLines={[]} selection={selection} openWorkItemIds={new Set([workItemUuid(1), workItemUuid(2)])} />
    </nav>;
  }
  const sideBar = () => within(screen.getByRole('navigation', { name: 'Test sidebar' }));
  const row = (name: RegExp) => sideBar().getByRole('button', { name });
  const modifiedClick = usesMacShortcuts() ? { metaKey: true } : { ctrlKey: true };

  /* B runs has a working Build agent and four findings. The side bar draws no row for any of them, no group
     for either kind and no "Show all", and never reads the Library's pages. */
  function expectNoChildRows() {
    expect(sideBar().queryByRole('group', { name: /^Agents on / })).toBeNull();
    expect(sideBar().queryByRole('group', { name: /^Findings from / })).toBeNull();
    expect(sideBar().queryByRole('button', { name: /^Build/ })).toBeNull();
    expect(sideBar().queryByText(/^Finding /)).toBeNull();
    expect(sideBar().queryByRole('button', { name: 'Show all' })).toBeNull();
    expect(within(row(/^B runs/).closest('li')!).getAllByRole('button')).toHaveLength(1);
    expect(vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).includes('/factory/library/pages?'))).toEqual([]);
  }

  it('marks the open work item and draws no agent, finding or Show all under it', async () => {
    render(<SideBar selection={{ workItemId: workItemUuid(2) }} onOpen={vi.fn()} />);
    await openStream();
    expect(row(/^B runs/)).toHaveAttribute('aria-current', 'page');
    expect(row(/A asks/)).not.toHaveAttribute('aria-current');
    expect(within(row(/^B runs/)).getByRole('img', { name: 'Open in a tab' })).toBeVisible();
    expect(within(row(/A asks/)).getByRole('img', { name: 'Open in a tab' })).toBeVisible();
    expect(within(row(/C stopped/)).queryByRole('img', { name: 'Open in a tab' })).toBeNull();
    expectNoChildRows();
  });

  it('keeps the mark on the work item whose agent or finding is in view, with no row for either', async () => {
    const view = render(<SideBar selection={{ workItemId: workItemUuid(2), agentId: 'b1' }} onOpen={vi.fn()} />);
    await openStream();
    expect(row(/^B runs/)).toHaveAttribute('aria-current', 'true');
    expectNoChildRows();
    view.rerender(<SideBar selection={{ workItemId: workItemUuid(2), pageId: 'f2' }} onOpen={vi.fn()} />);
    expect(row(/^B runs/)).toHaveAttribute('aria-current', 'true');
    expect(row(/A asks/)).not.toHaveAttribute('aria-current');
    expectNoChildRows();
  });

  it('moves J and K from the open work item to the next work item and back, and Tab to the next group', async () => {
    render(<SideBar selection={{ workItemId: workItemUuid(2) }} onOpen={vi.fn()} />);
    await openStream();
    const open = row(/^B runs/);
    await act(async () => { open.focus(); });
    await userEvent.keyboard('j');
    expect(document.activeElement).toHaveAttribute('data-work-item-id', workItemUuid(3));
    await userEvent.keyboard('k');
    expect(document.activeElement).toHaveAttribute('data-work-item-id', workItemUuid(2));
    /* Nothing under the open row takes Tab: it goes on to the next group's heading. */
    await act(async () => { open.focus(); });
    await userEvent.tab();
    expect(sideBar().getByRole('button', { name: /^Idle\s*1$/ })).toHaveFocus();
  });

  it('opens a row normally on a modifier click and offers no split command', async () => {
    const onOpen = vi.fn();
    render(<SideBar selection={{ workItemId: workItemUuid(2) }} onOpen={onOpen} />);
    await openStream();
    fireEvent.click(row(/A asks/), modifiedClick);
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'item', id: workItemUuid(1) }));
    fireEvent.contextMenu(row(/^B runs/));
    expect(screen.queryByRole('menuitem', { name: 'Open in split view' })).toBeNull();
  });
});

describe("a to-do's page", () => {
  it("opens a to-do on its own page, reads its comments again when one is added, and leaves another work item's page without its card", async () => {
    state = fourGroups();
    const todo = state.work_items.findIndex(item => item.title === 'D to-do');
    state.work_items[todo] = { ...state.work_items[todo], item_type: 'todo', state: 'draft' };
    const todoId = state.work_items[todo].id;
    const comments = [{ id: 'c1', work_item_id: todoId, body: 'Seen twice on CI.', created_at: minutesAgo(30) }];
    const original = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => String(url).endsWith(`/factory/work-items/${todoId}/comments`)
      ? json({ comments }) : original(url, init));
    render(<Window />);
    await openStream();
    await userEvent.click(within(group('To-dos')).getByRole('button', { name: /D to-do/ }));
    const main = within(screen.getByRole('main'));
    /* The work item page itself, with the first agent's card and Start. */
    const card = within(await main.findByRole('region', { name: 'Plan' }));
    expect(card.getByRole('button', { name: /^Start/ })).toBeInTheDocument();
    expect(main.getByRole('heading', { name: 'D to-do' })).toBeVisible();
    await userEvent.click(main.getByRole('tab', { name: 'Activity' }));
    expect(await main.findByText('Seen twice on CI.')).toBeInTheDocument();

    comments.push({ id: 'c2', work_item_id: todoId, body: 'Fails on Linux only.', created_at: minutesAgo(1) });
    state = { ...state, as_of_seq: state.as_of_seq + 1 };
    await act(async () => {
      for (const stream of Stream.instances) stream.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({
        kind: 'work_item.comment_added', seq: state.as_of_seq, work_item_id: todoId, project_id: 'p1', data: { comment_id: 'c2' },
      }) }));
    });
    expect(await main.findByText('Fails on Linux only.')).toBeInTheDocument();

    await userEvent.click(within(group('In progress')).getByRole('button', { name: /B runs/ }));
    expect(await main.findByRole('heading', { name: 'B runs' })).toBeVisible();
    expect(main.queryByRole('region', { name: 'Plan' })).toBeNull();
  });

  it('names the agent of the kind the coordinator suggests, and of the one the user picks on the card, as the card does', async () => {
    state = fourGroups();
    const todo = state.work_items.findIndex(item => item.title === 'D to-do');
    state.work_items[todo] = { ...state.work_items[todo], item_type: 'todo', state: 'draft', work_kind: null, suggestion: {
      work_kind: 'pr_review', model: null, depth: null, reason: 'It reviews a pull request.', coordinator_name: 'coord-general', stored_at: minutesAgo(5) } };
    render(<Window />);
    await openStream();
    const sideRow = within(group('To-dos')).getByRole('button', { name: /D to-do/ });
    expect(sideRow).toHaveTextContent(/^D to-doPR reviewadded /);
    await userEvent.click(sideRow);
    const main = within(screen.getByRole('main'));
    const card = await main.findByRole('region', { name: 'PR review' });
    const stage = main.getByRole('region', { name: 'Stage' });
    expect(stage).toHaveTextContent(/^PR review·Needs you$/);
    await userEvent.click(within(card).getByRole('combobox', { name: 'Kind of work' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Debug' }));
    expect(await main.findByRole('region', { name: 'Plan' })).toBeVisible();
    expect(stage).toHaveTextContent(/^Plan·Needs you$/);
  });

  it("marks the coordinator's work item with the compass before its side bar row's time, and no other row", async () => {
    state = fourGroups();
    const asks = state.work_items.findIndex(item => item.title === 'A asks');
    state.work_items[asks] = { ...state.work_items[asks], origin: { page_id: null, session_id: 'coord-1', url: null, line: null, added_by: 'coordinator' as const } };
    render(<Window />);
    await openStream();
    const sideRow = within(group('Needs you')).getByRole('button', { name: /A asks/ });
    const mark = within(sideRow).getByRole('img', { name: 'Added by Coordinator' });
    expect(mark).toHaveAttribute('title', 'Added by Coordinator');
    // The compass leads the row's time, which follows it in the same span.
    expect(mark.parentElement!.lastElementChild).not.toBe(mark);
    expect(mark.parentElement).toHaveClass('ml-auto');
    expect(within(group('In progress')).queryByRole('img', { name: 'Added by Coordinator' })).toBeNull();
  });

  it('says a to-do opened from its row isn’t in the Inbox once the Inbox drops it', async () => {
    state = fourGroups();
    const todo = state.work_items.findIndex(item => item.title === 'D to-do');
    state.work_items[todo] = { ...state.work_items[todo], item_type: 'todo', state: 'draft' };
    const todoId = state.work_items[todo].id;
    render(<Window />);
    await openStream();
    await userEvent.click(within(group('To-dos')).getByRole('button', { name: /D to-do/ }));
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('heading', { name: 'D to-do' })).toBeVisible();
    await frame({ ...state, as_of_seq: state.as_of_seq + 1, work_items: state.work_items.filter(item => item.id !== todoId) },
      'work_item.deleted');
    expect(await main.findByText('This work item isn’t in the Inbox.')).toBeVisible();
  });

  it("keeps the page once Start turns the open to-do into a work item", async () => {
    state = fourGroups();
    const todo = state.work_items.findIndex(item => item.title === 'D to-do');
    state.work_items[todo] = { ...state.work_items[todo], item_type: 'todo', state: 'draft' };
    render(<Window />);
    await openStream();
    await userEvent.click(within(group('To-dos')).getByRole('button', { name: /D to-do/ }));
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('heading', { name: 'D to-do' })).toBeVisible();
    const started = state.work_items.map((item, index) => index === todo
      ? { ...item, item_type: 'work_item' as const, state: 'in_progress' as const } : item);
    await frame({ ...state, as_of_seq: state.as_of_seq + 1, work_items: started }, 'work_item.changed');
    expect(main.getByRole('heading', { name: 'D to-do' })).toBeVisible();
  });

  /* A to-do's comments stay on the record when Start makes it a work item
     (cowork-server's cowork/factory/todos.py), and the work item's page lists
     them with its history. */
  it("lists the to-do's comments in the work item's Activity once Start makes it a work item, and reads them again on a comment frame", async () => {
    state = fourGroups();
    const todo = state.work_items.findIndex(item => item.title === 'D to-do');
    state.work_items[todo] = { ...state.work_items[todo], item_type: 'todo', state: 'draft' };
    const todoId = state.work_items[todo].id;
    const comments = [
      { id: 'c1', work_item_id: todoId, body: 'Seen twice on CI.', created_at: minutesAgo(30) },
      { id: 'c2', work_item_id: todoId, body: 'Fails on Linux only.', created_at: minutesAgo(20) },
    ];
    const original = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith(`/factory/work-items/${todoId}/comments`)) return json({ comments });
      if (pathname.endsWith(`/factory/work-items/${todoId}/events`)) {
        return json({ items: [], as_of_seq: state.as_of_seq, epoch: Number(searchParams.get('epoch')), more: false });
      }
      if (searchParams.get('work_item_id') === todoId) return json({ sends: [] });
      return original(url, init);
    });
    render(<Window />);
    await openStream();
    await userEvent.click(within(group('To-dos')).getByRole('button', { name: /D to-do/ }));
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('heading', { name: 'D to-do' })).toBeVisible();

    const started = state.work_items.map((item, index) => index === todo
      ? { ...item, item_type: 'work_item' as const, state: 'in_progress' as const } : item);
    await frame({ ...state, as_of_seq: state.as_of_seq + 1, work_items: started }, 'work_item.changed');
    /* The panel's Activity card: each comment one line, newest first, with no words. */
    const panel = await main.findByRole('complementary');
    const cardLines = () => Array.from(panel.querySelectorAll('[data-type="todoComment"] .factory-wi-event__text'), row => row.textContent);
    await waitFor(() => expect(cardLines()).toEqual(['You commented · 20 min ago', 'You commented · 30 min ago']));
    expect(panel.querySelector('.factory-wi-event__body')).toBeNull();
    await userEvent.click(main.getByRole('tab', { name: 'Activity' }));
    const view = main.getByRole('tabpanel');
    const bodies = () => Array.from(view.querySelectorAll('[data-type="todoComment"] .factory-wi-event__body'), row => row.textContent);
    expect(bodies()).toEqual(['Fails on Linux only.', 'Seen twice on CI.']);
    expect(view).not.toHaveTextContent('Couldn’t load this work item’s activity.');

    /* A comment another window added just before Start reaches this window after it. */
    comments.push({ id: 'c3', work_item_id: todoId, body: 'Pinned the seed.', created_at: minutesAgo(10) });
    state = { ...state, as_of_seq: state.as_of_seq + 1 };
    await act(async () => {
      for (const stream of Stream.instances) stream.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({
        kind: 'work_item.comment_added', seq: state.as_of_seq, work_item_id: todoId, project_id: 'p1', data: { comment_id: 'c3' },
      }) }));
    });
    await waitFor(() => expect(bodies()).toEqual(['Pinned the seed.', 'Fails on Linux only.', 'Seen twice on CI.']));
  });

  it("waits for a to-do Capture just added, and shows it once the Inbox reads it", async () => {
    const todoId = workItemUuid(30);
    render(<Window openTodo={todoId} />);
    await openStream();
    await waitFor(() => expect(rowTitles('In progress')).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Open captured to-do' }));
    const main = within(screen.getByRole('main'));
    expect(main.getByText('Loading the Inbox…')).toBeVisible();
    expect(main.queryByText(/isn’t in the Inbox/)).toBeNull();
    await frame({ ...state, as_of_seq: state.as_of_seq + 1,
      work_items: [...state.work_items, workItem(30, { item_type: 'todo', state: 'draft', title: 'Captured note' })] }, 'work_item.created');
    expect(await main.findByRole('heading', { name: 'Captured note' })).toBeVisible();
  });

  it("says a to-do Capture opened couldn't load when the Inbox fails, and Retry shows it", async () => {
    stateStatus = 503;
    const todoId = workItemUuid(30);
    render(<Window openTodo={todoId} />);
    await userEvent.click(screen.getByRole('button', { name: 'Open captured to-do' }));
    const main = within(screen.getByRole('main'));
    expect(await main.findByRole('alert')).toHaveTextContent('Couldn’t load this work item.');
    stateStatus = 200;
    state = { ...state, work_items: [...state.work_items, workItem(30, { item_type: 'todo', state: 'draft', title: 'Captured note' })] };
    await userEvent.click(main.getByRole('button', { name: 'Retry' }));
    expect(await main.findByRole('heading', { name: 'Captured note' })).toBeVisible();
  });
});

describe("the coordinators' requests", () => {
  const coordinator = (sessionId: string, projectId = 'p1', fields: Partial<InboxAgent> = {}) =>
    agent(sessionId, null, { project_id: projectId, name: sessionId, flow_agent: 'coordinator', ...fields });
  const permission = (askId: string, command: string, fields: Partial<FactoryAsk> = {}) => ask(askId, {
    session_id: 'coord-1', harness: 'claude_code', grant: { type: 'command', command, paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] }, ...fields });
  const REPLACE: AskProposal = { harness: 'claude_code', effort: null, flow_agent: 'coordinator', launch_mode: 'own_login', model: null,
    ultracode: false, start_line: '', replaces: 'coord-1', proposed_by_session_id: null, proposed_by_name: null };
  const NOTE = { page_id: 'note-1', version: 2, markdown: 'Follow up with Build.', written_at: minutesAgo(31), writer_name: 'coord-1',
    writer_kind: 'session' as const, changed_since_stop: false };
  /* The coordinator's read (GET coordinator) with its Restart card. */
  const coordinatorRead = (lifecycle: unknown, projectId = 'p1', sessionId = 'coord-1') => ({ project_id: projectId, name: 'Engineering', replies: [],
    started: [], lifecycle, coordinator: { session_id: sessionId, name: sessionId, state: 'stopped', launched_at: minutesAgo(120), launch_seq: 1, harness: 'claude_code' } });
  const stoppedAgent = (note: typeof NOTE) => ({ agent: { harness: 'claude_code', session_id: 'coord-1', project_id: 'p1', flow_agent: 'coordinator',
    state: 'stopped', note }, coordinator: null, revision: 'reviewed' });
  const restartRead = (note = NOTE) => coordinatorRead({ ask_id: 'restart', session_id: 'coord-1', kind: 'coordinator_restart', stage: 'offer',
    stopped_at: minutesAgo(30), note });
  /* The requests' rows' asks, by id, in the order the list draws them. */
  const listed = () => requestRows().map(row => row.querySelector<HTMLElement>('[data-factory-ask]')?.dataset.factoryAsk);
  const needsYou = () => within(within(screen.getByTestId('factory-work-items')).getByRole('region', { name: 'Needs you' }));
  const answers = () => fetchMock().mock.calls.filter(([url]) => String(url).includes('/answer')).map(([url]) => String(url).replace(/^.*\/asks\//, ''));
  const fetchMock = () => vi.mocked(authFetch);
  /* Answers each path the test names, and the rest as the suite does. */
  function answering(routes: Record<string, () => Response>) {
    const read = fetchMock().getMockImplementation()!;
    fetchMock().mockImplementation(async (url, options) => {
      const route = Object.keys(routes).find(path => String(url).endsWith(path));
      return route ? routes[route]() : read(url, options);
    });
  }
  const lifecycle = vi.fn<NonNullable<typeof factoryLaunch.coordinatorLifecycle>>();
  beforeEach(() => {
    lifecycle.mockResolvedValue(true);
    factoryLaunch.coordinatorLifecycle = lifecycle;
  });
  afterEach(() => { delete factoryLaunch.coordinatorLifecycle; });

  it("draws a coordinator's permission as a row of the Needs you group, after its work items and in its count, with Deny, Allow once, Open Terminal and Details", async () => {
    state = fourGroups();
    state.sessions.push(coordinator('coord-1'));
    state.open_asks.push(permission('perm', 'touch probe.txt', { opened_seq: 40 }),
      permission('terminal-only', 'rm -rf build', { opened_seq: 41, answerable_in: ['tab'] }));
    answering({ '/asks/perm/answer': () => json({ ask_id: 'perm', state: 'open', sent_at: minutesAgo(0) }) });
    render(<Window />);
    await openStream();
    const row = within(await findRequestRow(/touch probe\.txt/));
    /* Its row is the group's, after the work item, and the group's count holds it. */
    expect(needsYou().getAllByRole('listitem').map(item => item.querySelector('.factory-work-title')?.textContent))
      .toEqual(['A asks', 'Coordinator · Engineering', 'Coordinator · Engineering']);
    expect(needsYou().getByRole('button', { name: /^Needs you\s*3$/ })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Engineering' })).toBeNull();
    expect(row.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(row.getByRole('button', { name: /^More actions / })).toBeEnabled();
    /* A prompt only its terminal answers says so, and offers no Allow. */
    const terminal = within(requestRow(/rm -rf build/));
    expect(terminal.getByText('Answer in its terminal')).toBeVisible();
    expect(terminal.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(listed()).toEqual(['perm', 'terminal-only']);
    await userEvent.click(row.getByRole('button', { name: 'Allow once' }));
    expect(fetchMock()).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/perm/answer', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ decision: 'allow_once' }),
    }));
  });

  it("opens the coordinator's Chat from the row's name, whose hint opens beside it", async () => {
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [permission('perm', 'touch probe.txt', { opened_seq: 40 })] });
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} />);
    await openStream();
    const name = within(await findRequestRow(/touch probe\.txt/)).getByRole('button', { name: 'Coordinator · Engineering' });
    /* The app's own hint, anchored to the name, and no native title, which the window draws where it likes. */
    expect(name).not.toHaveAttribute('title');
    await userEvent.hover(name);
    await waitFor(() => expect(screen.getAllByText('Coordinator · Engineering')).toHaveLength(2));
    await userEvent.click(name);
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator', notification: {
      kind: 'coordinator', projectId: 'p1', section: 'chat', askId: 'perm', storeEpoch: 1, openedSeq: 40,
    } });
  });

  it('keeps two permissions of a coordinator that asks repeatedly as two rows, each with its own Allow once, as the count holds both', async () => {
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [
      permission('perm-a', 'touch a.txt', { opened_seq: 40, repeatedly_asking: true, repeatedly_asking_until: minutesAgo(-5) }),
      permission('perm-b', 'touch b.txt', { opened_seq: 41, repeatedly_asking: true, repeatedly_asking_until: minutesAgo(-5) }),
    ] });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <main><FactoryInboxMain inbox={inbox} storeKey="account-1" projectName={() => 'Engineering'} /></main>;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(listed()).toEqual(['perm-a', 'perm-b']));
    expect(openAskCount).toBe(2);
    for (const command of [/touch a\.txt/, /touch b\.txt/]) {
      expect(within(requestRow(command)).getByRole('button', { name: 'Allow once' })).toBeEnabled();
    }
  });

  const question = { kind: 'question' as const, questions: [{ text: 'Which milestone comes first?', options: [], multi_select: false, is_other: true }] };
  it.each<[string, Partial<FactoryAsk>, InboxAgent[]?]>([
    ['a permission', { kind: 'permission', harness: 'claude_code', grant: { type: 'command', command: 'touch probe.txt', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } }],
    ['an MCP question', { ...question, source: 'mcp', harness: 'codex_engine', expiry_effect: 'no_answer', summary: 'Which milestone comes first?' }],
    ['an Anton question', { ...question, harness: 'anton', source: 'anton_stream', conversation_id: 'coord-1', question_id: 'ask:1',
      expiry_effect: 'model_told', expires_at: minutesAgo(-10), summary: 'Which milestone comes first?' }],
    ['an engine question', { ...question, harness: 'codex_engine', source: 'engine', expiry_effect: 'no_answer', summary: 'Which milestone comes first?' }],
    ["a Claude Code coordinator's own question", { ...question, source: 'hook', harness: 'claude_code', summary: 'AskUserQuestion' }],
    ["a Claude Code coordinator's own plan", { kind: 'plan_review', source: 'hook', harness: 'claude_code', summary: 'ExitPlanMode', handoff: null, plan: '## Split' }],
    ['a page question', { ...question, page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan', answerable_in: ['inbox'] }],
    ["the question of an agent the Agents list holds, with no work item", { ...question, session_id: 'free-1', source: 'mcp', expiry_effect: 'no_answer',
      summary: 'Which branch?' }, [agent('free-1', null, { name: 'free-1' })]],
    ['a proposed start with no work item', { kind: 'next_agent', summary: 'Start Build', proposal: { ...REPLACE, flow_agent: 'build', replaces: null,
      start_line: 'Build it.' } }],
    ['a sign-off', { kind: 'sign_off', summary: 'Sign off the release?' }],
    ['a request to reach people', { kind: 'reaches_people', summary: 'Post in #eng?' }],
    ['a change card', { kind: 'work_item_change', summary: 'Plan', answerable_in: ['inbox'], changes: [] }],
    ['a request to end', { kind: 'session_close', agent_name: 'coord-1', summary: 'End coord-1?', answerable_in: ['inbox'] }],
    ['a Replace', { kind: 'coordinator_replace', proposal: REPLACE }],
    ['a Restart', { kind: 'coordinator_restart' }],
  ])('lists %s once, as the count holds it', async (_name, fields, sessions = []) => {
    state = snapshot({ sessions: [coordinator('coord-1'), ...sessions], open_asks: [ask('request', { session_id: 'coord-1', opened_seq: 40, ...fields })] });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <main><FactoryInboxMain inbox={inbox} storeKey="account-1" projectName={() => 'Engineering'} /></main>;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(openAskCount).toBe(1));
    await waitFor(() => expect(listed()).toEqual(['request']));
    expect(needsYou().getByRole('button', { name: /^Needs you\s*1$/ })).toBeVisible();
  });

  it("leaves out a Replace whose note is being written, as the count does, and the ask of an agent that works on a work item, which that item's row holds", async () => {
    state = snapshot({ work_items: [workItem(1)], sessions: [coordinator('coord-1'), agent('build-1', workItemUuid(1))], open_asks: [
      ask('writing', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, coordinator_writing: true, proposal: REPLACE }),
      ask('item-agent', { session_id: 'build-1', opened_seq: 41, work_item_id: null }),
      ask('counted', { session_id: 'coord-1', opened_seq: 42, kind: 'sign_off', summary: 'Sign off the release?' }),
    ] });
    let openAskCount: number | undefined;
    function Counted() {
      const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
      useEffect(() => { openAskCount = inbox.openAskCount; });
      return <main><FactoryInboxMain inbox={inbox} storeKey="account-1" projectName={() => 'Engineering'} /></main>;
    }
    render(<Counted />);
    await openStream();
    await waitFor(() => expect(listed()).toEqual(['counted']));
    /* The count holds the work item agent's permission for its work item. */
    expect(openAskCount).toBe(2);
  });

  it("says why Replace is offered, with Keep this one and Replace, and once the old coordinator wrote its note, opens the Chat to review it", async () => {
    const offer = ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, proposal: { ...REPLACE, replace_reason: 'second_start' } });
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [offer] });
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} />);
    await openStream();
    const row = within(await findRequestRow(/^Replace the coordinator\?/));
    expect(row.getByText('A second start found this project’s coordinator already running.')).toBeVisible();
    /* The row's group says what it asks once: its kind adds no second "Replace". */
    expect(row.getByRole('group', { name: 'Replace the coordinator? A second start found this project’s coordinator already running.' })).toBeVisible();
    await userEvent.click(row.getByRole('button', { name: 'Replace' }));
    await waitFor(() => expect(lifecycle).toHaveBeenCalledExactlyOnceWith({ project_id: 'p1', session_id: 'coord-1', ask_id: 'replace', action: 'replace' }));
    await waitFor(() => expect(row.getByRole('button', { name: 'Replace' })).toBeEnabled());
    /* The focus leaves the list for the side bar. */
    fireEvent.pointerLeave(screen.getByTestId('factory-work-items'));
    act(() => { screen.getByRole('button', { name: 'Inbox' }).focus(); });
    /* The old coordinator wrote its note: the row's one button opens the Chat, whose card holds the note and its Start. */
    await frame({ ...state, as_of_seq: 41, open_asks: [{ ...offer, sent_at: minutesAgo(0) }] });
    const review = await within(requestRow(/^Replace the coordinator\?/)).findByRole('button', { name: 'Review its note' });
    expect(within(requestRow(/^Replace the coordinator\?/)).queryByRole('button', { name: 'Replace' })).toBeNull();
    await userEvent.click(review);
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator', notification: {
      kind: 'coordinator', projectId: 'p1', section: 'chat', askId: 'replace', storeEpoch: 1, openedSeq: 40,
    } });
    expect(lifecycle).toHaveBeenCalledTimes(1);
  });

  it('closes a Replace offer with Keep this one, and a Restart offer with Leave it stopped', async () => {
    state = snapshot({ sessions: [coordinator('coord-1'), coordinator('coord-2', 'p2', { state: 'stopped' })], open_asks: [
      ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, proposal: REPLACE }),
      ask('restart', { kind: 'coordinator_restart', project_id: 'p2', session_id: 'coord-2', opened_seq: 41 })] });
    answering({ '/factory/coordinator?project_id=p2': () => json(coordinatorRead({ ask_id: 'restart', session_id: 'coord-2',
      kind: 'coordinator_restart', stage: 'offer', stopped_at: minutesAgo(30), note: NOTE }, 'p2', 'coord-2')) });
    render(<Window />);
    await openStream();
    await userEvent.click(within(await findRequestRow(/^Replace the coordinator\?/)).getByRole('button', { name: 'Keep this one' }));
    await waitFor(() => expect(lifecycle).toHaveBeenLastCalledWith({ project_id: 'p1', session_id: 'coord-1', ask_id: 'replace', action: 'cancel' }));
    const leave = within(requestRow(/^Restart the coordinator from its note\?/)).getByRole('button', { name: 'Leave it stopped' });
    await waitFor(() => expect(leave).toBeEnabled());
    await userEvent.click(leave);
    await waitFor(() => expect(lifecycle).toHaveBeenLastCalledWith({ project_id: 'p2', session_id: 'coord-2', ask_id: 'restart', action: 'cancel' }));
    expect(lifecycle).toHaveBeenCalledTimes(2);
  });

  it("says when the coordinator stopped and who wrote its note when, opens the note, and restarts from it", async () => {
    state = snapshot({ sessions: [coordinator('coord-1', 'p1', { state: 'stopped' })], open_asks: [
      ask('restart', { kind: 'coordinator_restart', session_id: 'coord-1', opened_seq: 40 })] });
    answering({ '/factory/coordinator?project_id=p1': () => json(restartRead()) });
    const preview = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue(stoppedAgent(NOTE) as never);
    const restart = vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: true });
    const onOpenPage = vi.fn();
    render(<Window onOpenPage={onOpenPage} />);
    await openStream();
    const row = within(await findRequestRow(/^Restart the coordinator from its note\?/));
    const stopped = await row.findByText(`Stopped ${dayLabel(minutesAgo(30), Date.now(), 'en')}`);
    /* The full date and time on the stop's hover, as the card has it, in the app's own hint beside it. */
    await userEvent.hover(stopped);
    await waitFor(() => expect(hints()).toContainEqual(expect.stringContaining(String(new Date(minutesAgo(30)).getFullYear()))));
    await userEvent.unhover(stopped);
    expect(row.getByText(/^Written by /)).toHaveTextContent(dayLabel(NOTE.written_at, Date.now(), 'en'));
    expect(preview).not.toHaveBeenCalled();
    await userEvent.click(row.getByRole('button', { name: /^More actions / }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Open its note' }));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'note-1', projectId: 'p1', title: 'Note' });
    await userEvent.click(row.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(restart).toHaveBeenCalledExactlyOnceWith('coord-1', 'reviewed', []));
    expect(preview).toHaveBeenCalledExactlyOnceWith('coord-1');
  });

  it('reads the coordinator again when a Restart is refused for a note changed since the row read it, says so, and shows the new note', async () => {
    const changed = { ...NOTE, version: 3, written_at: minutesAgo(5), changed_since_stop: true };
    let note = NOTE;
    state = snapshot({ sessions: [coordinator('coord-1', 'p1', { state: 'stopped' })], open_asks: [
      ask('restart', { kind: 'coordinator_restart', session_id: 'coord-1', opened_seq: 40 })] });
    answering({ '/factory/coordinator?project_id=p1': () => json(restartRead(note)) });
    /* Someone edits the note after the row read it. */
    vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockImplementation(async () => { note = changed; return stoppedAgent(changed) as never; });
    const restart = vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: true });
    render(<Window />);
    await openStream();
    const row = within(await findRequestRow(/^Restart the coordinator from its note\?/));
    expect(await row.findByText(/^Written by /)).toHaveTextContent(dayLabel(NOTE.written_at, Date.now(), 'en'));
    await userEvent.click(row.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(row.getByRole('alert')).toHaveTextContent('The note changed. Check it and try again.'));
    expect(restart).not.toHaveBeenCalled();
    expect(row.getByText(/^Written by /)).toHaveTextContent(dayLabel(changed.written_at, Date.now(), 'en'));
    expect(row.getByText('Changed since then')).toBeVisible();
    /* Restart now restarts from the note the row shows. */
    await userEvent.click(row.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(restart).toHaveBeenCalledExactlyOnceWith('coord-1', 'reviewed', []));
  });

  it("says why a row's Restart typed nothing into the coordinator's Terminal", async () => {
    state = snapshot({ sessions: [coordinator('coord-1', 'p1', { state: 'stopped' })], open_asks: [
      ask('restart', { kind: 'coordinator_restart', session_id: 'coord-1', opened_seq: 40 })] });
    answering({ '/factory/coordinator?project_id=p1': () => json(restartRead(NOTE)) });
    vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockImplementation(async () => stoppedAgent(NOTE) as never);
    vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: false, reason: 'unsent_text', session_id: 'coord-1' });
    render(<Window />);
    await openStream();
    const row = within(await findRequestRow(/^Restart the coordinator from its note\?/));
    await row.findByText(/^Written by /);
    await userEvent.click(row.getByRole('button', { name: 'Restart' }));
    expect(await row.findByRole('alert')).toHaveTextContent('Its Terminal holds text that wasn’t sent.');
    expect(row.getByRole('button', { name: 'Open Terminal' })).toBeEnabled();
    /* The row keeps two buttons, so Leave it stopped waits in its ⋯ menu. */
    expect(row.queryByRole('button', { name: 'Leave it stopped' })).toBeNull();
    await pickMore('Leave it stopped', requestRow(/^Restart the coordinator from its note\?/));
    await waitFor(() => expect(lifecycle).toHaveBeenLastCalledWith({ project_id: 'p1', session_id: 'coord-1', ask_id: 'restart', action: 'cancel' }));
  });

  it('says in the ⋯ menu that Leave it stopped waits for the stream to reconnect', async () => {
    state = snapshot({ sessions: [coordinator('coord-1', 'p1', { state: 'stopped' })], open_asks: [
      ask('restart', { kind: 'coordinator_restart', session_id: 'coord-1', opened_seq: 40 })] });
    answering({ '/factory/coordinator?project_id=p1': () => json(restartRead(NOTE)) });
    vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockImplementation(async () => stoppedAgent(NOTE) as never);
    vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: false, reason: 'unsent_text', session_id: 'coord-1' });
    render(<Window />);
    await openStream();
    const row = within(await findRequestRow(/^Restart the coordinator from its note\?/));
    await row.findByText(/^Written by /);
    await userEvent.click(row.getByRole('button', { name: 'Restart' }));
    await row.findByRole('button', { name: 'Open Terminal' });
    await act(async () => { Stream.instances[0].onerror?.(); });
    await waitFor(() => expect(row.getByRole('button', { name: 'Restart' })).toBeDisabled());
    const menu = await openMore(requestRow(/^Restart the coordinator from its note\?/));
    /* This window opens no pages, so the menu offers no Open its note. */
    expect(menu.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Leave it stoppedReconnecting to Cowork…']);
  });

  it('says that an action of the row failed, without a card to check', async () => {
    lifecycle.mockResolvedValue(false);
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [
      ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, proposal: REPLACE })] });
    render(<Window />);
    await openStream();
    const row = within(await findRequestRow(/^Replace the coordinator\?/));
    await userEvent.click(row.getByRole('button', { name: 'Replace' }));
    expect(await row.findByRole('alert')).toHaveTextContent('Couldn’t complete this action. Try again.');
  });

  it("turns the Replace and Restart rows' buttons off while the stream reconnects, as a permission's", async () => {
    state = snapshot({ sessions: [coordinator('coord-1'), coordinator('coord-2', 'p2', { state: 'stopped' })], open_asks: [
      ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, proposal: REPLACE }),
      ask('restart', { kind: 'coordinator_restart', project_id: 'p2', session_id: 'coord-2', opened_seq: 41 }),
      permission('perm', 'touch probe.txt', { opened_seq: 42 })] });
    answering({ '/factory/coordinator?project_id=p2': () => json(coordinatorRead({ ask_id: 'restart', session_id: 'coord-2',
      kind: 'coordinator_restart', stage: 'offer', stopped_at: minutesAgo(30), note: NOTE }, 'p2', 'coord-2')) });
    render(<Window />);
    await openStream();
    const replace = within(await findRequestRow(/^Replace the coordinator\?/));
    const restart = within(requestRow(/^Restart the coordinator from its note\?/));
    await waitFor(() => expect(restart.getByRole('button', { name: 'Restart' })).toBeEnabled());
    expect(replace.getByRole('button', { name: 'Replace' })).toBeEnabled();
    await act(async () => { Stream.instances[0].onerror?.(); });
    await waitFor(() => expect(within(requestRow(/touch probe\.txt/)).getByRole('button', { name: 'Allow once' })).toBeDisabled());
    for (const [row, name] of [[replace, 'Replace'], [replace, 'Keep this one'], [restart, 'Restart'], [restart, 'Leave it stopped']] as const) {
      expect(row.getByRole('button', { name })).toBeDisabled();
    }
    await userEvent.click(replace.getByRole('button', { name: 'Replace' }));
    expect(lifecycle).not.toHaveBeenCalled();
  });

  /* WorkItemsList.css gives the AskRow's supplement a cell of the request's
     row by this nesting (inboxLayout.test.ts). Each request draws in a list
     of its own, so its line links to no other row. */
  it("draws a held permission's line in its row's supplement, a part of the request's AskRow", async () => {
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [
      permission('perm-a', 'touch a.txt', { opened_seq: 40, opened_at: minutesAgo(5) }),
      permission('perm-b', 'touch b.txt', { opened_seq: 41, opened_at: minutesAgo(3), queue_blocked: true, queue_blocked_by: 'perm-a' })] });
    render(<Window />);
    await openStream();
    const held = await findRequestRow(/touch b\.txt/);
    const line = held.querySelector<HTMLElement>('.factory-ask-row > .factory-ask-row__supplement > .factory-ask-row__held')!;
    expect(line).toHaveTextContent(/earlier ask first\.$/);
    expect(within(line).queryByRole('button')).toBeNull();
    expect(within(held).getByRole('button', { name: 'Allow once' })).toBeDisabled();
    expect(requestRow(/touch a\.txt/).querySelector('.factory-ask-row__supplement')).toBeNull();
  });

  /* The request's line wraps, and Chromium still names an element from a
     path drawn in parts with a space before the words after it,
     "…/alpha/SKILL.md ?" (measured in headless Chromium). So the request's
     row and its Details take their names from the line's words in one run,
     as a row of open asks does (askRows.test.tsx). */
  it("names a request about one path, and its Details, by the line's words in one run", async () => {
    const path = '/Users/x/.claude/skills/alpha/SKILL.md';
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [permission('perm-read', '', { source: 'hook', summary: 'Read',
      grant: { type: 'other', tool_name: 'Read', command: null, paths: [path], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } })] });
    render(<Window />);
    await openStream();
    const row = (await findRequestRow(`Use Read on ${path}?`)).querySelector<HTMLElement>('.factory-ask-row')!;
    const line = row.querySelector<HTMLElement>('.factory-ask-row__text')!;
    expect(line.querySelector('.factory-ask-path__tail')).toHaveTextContent('SKILL.md');
    /* Details is in the row's ⋯, which the same words name. */
    const more = within(row).getByRole('button', { name: /^More actions / });
    expect(namedBy(more)[0]).toBe(more);
    for (const parts of [namedBy(row), namedBy(more).slice(1)]) {
      expect(parts.map(part => part.textContent).join(' ')).toBe(`Permission Use Read on ${path}?`);
      expect(parts.filter(part => part.querySelector('.factory-ask-path') || part.contains(line))).toEqual([]);
    }
    expect(namedBy(row).at(-1)!.hidden).toBe(true);
  });

  it("holds the coordinators' requests while the pointer is over the list: an arrival waits, one that closed keeps its place with its buttons off, and the other row's Allow once stays put", async () => {
    const older = permission('perm-a', 'touch a.txt', { opened_seq: 40, opened_at: minutesAgo(5) });
    const newer = permission('perm-b', 'touch b.txt', { opened_seq: 41, opened_at: minutesAgo(3) });
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [older, newer] });
    answering({ '/asks/perm-a/answer': () => json({ ask_id: 'perm-a', state: 'open', sent_at: minutesAgo(0) }) });
    render(<Window />);
    await openStream();
    const rowB = await findRequestRow(/touch b\.txt/);
    const allowA = within(requestRow(/touch a\.txt/)).getByRole('button', { name: 'Allow once' });
    expect(listed()).toEqual(['perm-a', 'perm-b']);
    const list = screen.getByTestId('factory-work-items');
    fireEvent.pointerEnter(list);
    const arriving = permission('perm-c', 'touch c.txt', { opened_seq: 42, opened_at: minutesAgo(0) });
    await frame({ ...state, as_of_seq: 42, open_asks: [older, newer, arriving] });
    expect(await screen.findByRole('button', { name: '1 update · show it' })).toBeVisible();
    expect(listed()).toEqual(['perm-a', 'perm-b']);
    /* perm-b closes in its terminal while the list holds. */
    await frame({ ...state, as_of_seq: 43, open_asks: [older, arriving] }, 'ask.answered', {
      ask_id: 'perm-b', opened_seq: 41, answered_in: 'tab', decision: 'allow_once' });
    expect(await screen.findByRole('button', { name: '2 updates · show them' })).toBeVisible();
    expect(listed()).toEqual(['perm-a', 'perm-b']);
    expect(requestRow(/touch b\.txt/)).toBe(rowB);
    expect(within(rowB).getByRole('button', { name: 'Allow once' })).toBeDisabled();
    expect(within(rowB).getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(within(requestRow(/touch a\.txt/)).getByRole('button', { name: 'Allow once' })).toBe(allowA);
    await userEvent.click(allowA);
    expect(fetchMock()).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/perm-a/answer', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ decision: 'allow_once' }),
    }));
    expect(answers()).toEqual(['perm-a/answer']);
    leaveList();
    await waitFor(() => expect(listed()).toEqual(['perm-a', 'perm-c']));
  });

  it('gives every row of Needs you its own button, and turns off a question’s Answer once its row is out of date', async () => {
    state = fourGroups();
    state.sessions.push(coordinator('coord-1'),
      agent('reply-1', workItemUuid(5), { state: 'idle', group: 'idle', line_code: null, reply_wait: { question: 'Here too?', cut: false, turn_index: 1, since: minutesAgo(2) } }),
      agent('trust-1', workItemUuid(6), { state: 'waiting_on_trust', group: 'needs_you', line_code: 'waiting_on_trust' }));
    state.work_items.push(workItem(5, { title: 'E waits', session_ids: ['reply-1'] }), workItem(6, { title: 'F trusts', session_ids: ['trust-1'] }));
    const question = ask('q', { kind: 'question', session_id: 'coord-1', summary: 'Which milestone comes first?', opened_seq: 41, grant: null });
    state.open_asks.push(question);
    render(<Window />);
    await openStream();
    await findRequestRow('Which milestone comes first?');
    const rows = needsYou().getAllByRole('listitem');
    const ends = rows.map(row => [row.querySelector('.factory-work-title')?.textContent, within(row).getAllByRole('button').at(-1)?.textContent]);
    expect(Object.fromEntries(ends)).toEqual({ 'A asks': 'Answer', 'E waits': 'Reply', 'F trusts': 'Open Terminal', 'Coordinator · Engineering': 'Answer' });
    expect(countOpenFactoryAsks(state.open_asks, state.sessions)).toBe(2);
    const answer = within(requestRow('Which milestone comes first?')).getByRole('button', { name: 'Answer' });
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    await frame({ ...state, as_of_seq: 43, open_asks: state.open_asks.slice(0, 1) }, 'ask.withdrawn', { ask_id: 'q', opened_seq: 41 });
    await waitFor(() => expect(answer).toBeDisabled());
  });

  it('turns off the buttons of a held request that changed while the list holds, until the hold ends', async () => {
    const offer = ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 40, opened_at: minutesAgo(5), proposal: REPLACE });
    const prompt = permission('perm', 'touch a.txt', { opened_seq: 41, opened_at: minutesAgo(3), expires_at: minutesAgo(-10) });
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [offer, prompt] });
    render(<Window />);
    await openStream();
    await findRequestRow(/touch a\.txt/);
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    /* The Replace was sent from its Chat, and the prompt's deadline moved: both still wait, changed. */
    await frame({ ...state, as_of_seq: 42, open_asks: [{ ...offer, sent_at: minutesAgo(0) }, { ...prompt, expires_at: minutesAgo(-20) }] }, 'ask.updated');
    expect(await screen.findByRole('button', { name: '2 updates · show them' })).toBeVisible();
    expect(listed()).toEqual(['replace', 'perm']);
    expect(within(requestRow(/^Replace the coordinator\?/)).getByRole('button', { name: 'Review its note' })).toBeDisabled();
    expect(within(requestRow(/touch a\.txt/)).getByRole('button', { name: 'Allow once' })).toBeDisabled();
    leaveList();
    await waitFor(() => expect(within(requestRow(/touch a\.txt/)).getByRole('button', { name: 'Allow once' })).toBeEnabled());
    expect(within(requestRow(/^Replace the coordinator\?/)).getByRole('button', { name: 'Review its note' })).toBeEnabled();
  });

  it("keeps a row whose answer failed in its place, so the next request's Allow once never moves under the pointer", async () => {
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [
      permission('perm-a', 'touch a.txt', { opened_seq: 40, opened_at: minutesAgo(5) }),
      permission('perm-b', 'touch b.txt', { opened_seq: 41, opened_at: minutesAgo(3) })] });
    answering({ '/asks/perm-b/answer': () => json({ detail: 'down' }, 500) });
    render(<Window />);
    await openStream();
    await findRequestRow(/touch b\.txt/);
    const [first, second] = requestRows();
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    await userEvent.click(within(second).getByRole('button', { name: 'Allow once' }));
    await waitFor(() => expect(answers()).toEqual(['perm-b/answer']));
    /* The failed row says so and offers Retry, in its place: the second row is still perm-b's, and perm-a's Allow once stays in the first. */
    const retry = await within(second).findByRole('button', { name: 'Retry' });
    expect(requestRows()).toEqual([first, second]);
    expect(listed()).toEqual(['perm-a', 'perm-b']);
    expect(within(first).getByRole('button', { name: 'Allow once' })).toBeEnabled();
    /* A second click on the same row sends perm-b's answer again, never perm-a's. */
    await userEvent.click(retry);
    await waitFor(() => expect(answers()).toEqual(['perm-b/answer', 'perm-b/answer']));
  });

  it("turns off the buttons of a restored store's requests that the hold took in place of the ones the user read, until the hold ends", async () => {
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [permission('perm-a', 'touch a.txt', { opened_seq: 40 })] });
    render(<Window />);
    await openStream();
    await findRequestRow(/touch a\.txt/);
    fireEvent.pointerEnter(screen.getByTestId('factory-work-items'));
    const restored = snapshot({ epoch: 2, as_of_seq: 5, sessions: [coordinator('coord-1')], open_asks: [
      ask('replace-2', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 5, proposal: REPLACE })] });
    state = restored;
    /* A restore reaches the stream as a state change, not as an event. */
    await act(async () => { Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })); });
    await waitFor(() => expect(Stream.instances[1]).toBeDefined());
    await act(async () => { Stream.instances[1].onopen?.(); });
    const row = within(await findRequestRow(/^Replace the coordinator\?/));
    expect(listed()).toEqual(['replace-2']);
    expect(row.getByRole('button', { name: 'Replace' })).toBeDisabled();
    expect(row.getByRole('button', { name: 'Keep this one' })).toBeDisabled();
    leaveList();
    await waitFor(() => expect(within(requestRow(/^Replace the coordinator\?/)).getByRole('button', { name: 'Replace' })).toBeEnabled());
  });

  it('keeps the focus in a row whose focused button turns off, so the list goes on holding', async () => {
    const older = permission('perm-a', 'touch a.txt', { opened_seq: 40, opened_at: minutesAgo(5) });
    const newer = permission('perm-b', 'touch b.txt', { opened_seq: 41, opened_at: minutesAgo(3) });
    state = snapshot({ sessions: [coordinator('coord-1')], open_asks: [older, newer] });
    render(<Window />);
    await openStream();
    const rowB = await findRequestRow(/touch b\.txt/);
    const allowB = within(rowB).getByRole('button', { name: 'Allow once' });
    /* Keyboard focus on perm-b's Allow once holds the list. */
    await act(async () => { allowB.focus(); });
    fireEvent.focus(allowB);
    await frame({ ...state, as_of_seq: 42, open_asks: [older] }, 'ask.answered', {
      ask_id: 'perm-b', opened_seq: 41, answered_in: 'tab', decision: 'allow_once' });
    await waitFor(() => expect(allowB).toBeDisabled());
    /* Chromium then drops the focus to the page, with the button off when its focusout fires; happy-dom keeps it, so the test drops it so. */
    act(() => {
      (allowB as HTMLButtonElement).disabled = false;
      window.addEventListener('focusout', () => { (allowB as HTMLButtonElement).disabled = true; }, { capture: true, once: true });
      allowB.blur();
    });
    expect(allowB).toBeDisabled();
    await waitFor(() => expect(rowB.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    expect(listed()).toEqual(['perm-a', 'perm-b']);
    expect(screen.getByRole('button', { name: '1 update · show it' })).toBeVisible();
  });

  it('moves J and K through the work items and on to the requests of the Needs you group', async () => {
    state = fourGroups();
    state.sessions.push(coordinator('coord-1'));
    state.open_asks.push(permission('perm', 'touch probe.txt', { opened_seq: 40 }));
    render(<Window />);
    await openStream();
    const request = await findRequestRow(/touch probe\.txt/);
    const first = within(screen.getByTestId('factory-work-items')).getByRole('button', { name: 'A asks' }).closest<HTMLElement>('[data-work-item-id]')!;
    await act(async () => { first.focus(); });
    await userEvent.keyboard('j');
    expect(document.activeElement).toBe(request);
    await userEvent.keyboard('k');
    expect(document.activeElement).toBe(first);
  });

  it('lists the requests of two projects, each named for its own, and answers each one on its own ask', async () => {
    state = snapshot({ sessions: [coordinator('coord-1'), coordinator('coord-2', 'p2')], open_asks: [
      permission('perm-1', 'touch one.txt', { opened_seq: 40 }),
      permission('perm-2', 'touch two.txt', { opened_seq: 41, project_id: 'p2', session_id: 'coord-2' }),
      ask('question-2', { ...question, project_id: 'p2', session_id: 'coord-2', source: 'mcp', harness: 'codex_engine', expiry_effect: 'no_answer',
        opened_seq: 42, summary: 'Which milestone comes first?' }),
    ] });
    answering({ '/asks/perm-2/answer': () => json({ ask_id: 'perm-2', state: 'open', sent_at: minutesAgo(0) }) });
    const onOpen = vi.fn();
    render(<Window onOpen={onOpen} projectName={id => ({ p1: 'Engineering', p2: 'Billing' } as Record<string, string>)[id]} />);
    await openStream();
    expect(within(await findRequestRow(/touch one\.txt/)).getByRole('button', { name: 'Coordinator · Engineering' })).toBeVisible();
    /* Open and All count the requests they list. */
    expect(screen.getByRole('tab', { name: /^Open\s*3$/ })).toBeVisible();
    expect(screen.getByRole('tab', { name: /^All\s*3$/ })).toBeVisible();
    const billing = within(requestRow(/touch two\.txt/));
    expect(billing.getByRole('button', { name: 'Coordinator · Billing' })).toBeVisible();
    await userEvent.click(billing.getByRole('button', { name: 'Deny' }));
    expect(fetchMock()).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/perm-2/answer', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ decision: 'deny' }),
    }));
    await userEvent.click(within(requestRow('Which milestone comes first?')).getByRole('button', { name: 'Coordinator · Billing' }));
    expect(onOpen).toHaveBeenLastCalledWith({ kind: 'coordinator', notification: expect.objectContaining({ projectId: 'p2', askId: 'question-2' }) });
  });

  /* macOS draws a native title where it likes, as at the window's top left,
     so every hover hint of a request's row is the app's own. */
  it("keeps no native title in a permission's, a Replace's, a Restart's or a question's row", async () => {
    state = snapshot({ sessions: [coordinator('coord-1'), coordinator('coord-2', 'p2', { state: 'stopped' })], open_asks: [
      permission('perm', 'touch probe.txt', { opened_seq: 40, opened_at: minutesAgo(7) }),
      ask('replace', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 41, proposal: { ...REPLACE, replace_reason: 'compacted' } }),
      ask('restart', { kind: 'coordinator_restart', project_id: 'p2', session_id: 'coord-2', opened_seq: 42 }),
      ask('question', { ...question, session_id: 'coord-1', source: 'mcp', harness: 'codex_engine', expiry_effect: 'no_answer', opened_seq: 43,
        summary: 'Which milestone comes first?' }),
    ] });
    answering({ '/factory/coordinator?project_id=p2': () => json(coordinatorRead({ ask_id: 'restart', session_id: 'coord-2',
      kind: 'coordinator_restart', stage: 'offer', stopped_at: minutesAgo(30), note: NOTE }, 'p2', 'coord-2')) });
    render(<Window />);
    await openStream();
    expect(await within(await findRequestRow(/^Restart the coordinator from its note\?/)).findByText(/^Written by /)).toBeVisible();
    expect(requestRows()).toHaveLength(4);
    expect(requestRows().flatMap(row => Array.from(row.querySelectorAll('[title]'), element => `${element.className}: ${element.getAttribute('title')}`)))
      .toEqual([]);
    /* The time a request has waited still gives its full date and time on hover, in the app's hint. */
    const waited = requestRow(/touch probe\.txt/).querySelector<HTMLElement>('.factory-request-row__time')!;
    await userEvent.hover(waited);
    await waitFor(() => expect(hints()).toContain(dateTitle(minutesAgo(7), 'en')));
    await userEvent.unhover(waited);
  });
});

/* Desktop main says whether Factory has an account (useFactoryAccount). The
   side bar asks the user to sign in only while main says signed out and
   Cowork's service answers, and a dropped stream says no Reconnecting. */
describe('the side bar while Factory is signed out', () => {
  const realRead = host.getFactoryAccountState;
  const realFollow = host.onFactoryAccountChanged;
  afterEach(() => {
    Object.assign(host, { getFactoryAccountState: realRead, onFactoryAccountChanged: realFollow });
    act(() => setFactoryServiceAnswering(true));
  });
  const sidebar = () => within(screen.getByRole('navigation', { name: 'Test sidebar' }));
  const SIGNED_OUT = 'Signed out of Cowork. Sign in to see your work items.';

  /* The snapshot and the stream answer with no owner, so a dropped stream
     tries again each second while signed out too, with no Reconnecting. */
  it('asks the user to sign in in place of the lists and the Reconnecting line, and reads again at once on the sign-in', async () => {
    const account = fakeFactoryAccount('signed_out');
    Object.assign(host, account.host);
    const signIn = vi.fn();
    render(<FactorySignInProvider signIn={signIn}><Window /></FactorySignInProvider>);
    await openStream();
    expect(await sidebar().findByText(SIGNED_OUT)).toBeVisible();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(sidebar().queryByText('Reconnecting to Cowork…')).toBeNull();
    expect(sidebar().queryByText(/^Reconnecting…/)).toBeNull();
    expect(sidebar().queryByRole('list', { name: 'Needs you' })).toBeNull();
    expect(sidebar().queryByText('No work items yet.')).toBeNull();
    await userEvent.click(sidebar().getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledOnce();

    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
    await act(async () => { Stream.instances[1].onopen?.(); });
    expect(sidebar().queryByText(/^Reconnecting/)).toBeNull();
    expect(sidebar().getByText(SIGNED_OUT)).toBeVisible();

    const reads = () => vi.mocked(authFetch).mock.calls.filter(([url]) => String(url).split('?')[0].endsWith('/factory/state')).length;
    const readsBefore = reads();
    await act(async () => { account.push('signed_in'); });
    await waitFor(() => expect(reads()).toBeGreaterThan(readsBefore));
    expect(await sidebar().findByRole('list', { name: 'Needs you' })).toBeVisible();
    expect(sidebar().queryByText(SIGNED_OUT)).toBeNull();
  });

  it("shows its Reconnecting state, and no Sign in, while Cowork's service doesn't answer, and reconnects as signed in", async () => {
    Object.assign(host, fakeFactoryAccount('signed_out').host);
    render(<FactorySignInProvider signIn={vi.fn()}><Window /></FactorySignInProvider>);
    await openStream();
    expect(await sidebar().findByText(SIGNED_OUT)).toBeVisible();

    act(() => setFactoryServiceAnswering(false));
    expect(sidebar().queryByText(SIGNED_OUT)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await sidebar().findByText('Reconnecting to Cowork…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    /* The stream tries again within its second, as it does signed in. */
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });

    act(() => setFactoryServiceAnswering(true));
    expect(await sidebar().findByText(SIGNED_OUT)).toBeVisible();
    expect(sidebar().getByRole('button', { name: 'Sign in' })).toBeVisible();
    expect(sidebar().queryByText('Reconnecting to Cowork…')).toBeNull();
  });

  it('shows Reconnecting, and no Sign in, while a signed-in stream is down', async () => {
    Object.assign(host, fakeFactoryAccount('signed_in').host);
    render(<FactorySignInProvider signIn={vi.fn()}><Window /></FactorySignInProvider>);
    await openStream();
    await waitFor(() => expect(rowTitles('Needs you')).toHaveLength(1));
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(await sidebar().findByText('Reconnecting to Cowork…')).toBeVisible();
    expect(sidebar().queryByText(SIGNED_OUT)).toBeNull();
    expect(sidebar().queryByRole('button', { name: 'Sign in' })).toBeNull();
    /* The stream tries again within its second. */
    await waitFor(() => expect(Stream.instances[1]).toBeDefined(), { timeout: 2_000 });
  });

  /* The sidecar answers factory_assertion_required while it has an owner and
     the request lacks main's signed-in header, and signed_in_account_required
     while it has none. Neither says Factory is signed out: main does. */
  it.each([
    ['signed in', 'signed_in', 'factory_assertion_required'],
    ['signed in', 'signed_in', 'signed_in_account_required'],
    ['not known yet', null, 'factory_assertion_required'],
  ] as const)('shows a refused read while the account is %s, for %s, as a failed read with Retry, and no Sign in', async (_case, state, detail) => {
    Object.assign(host, fakeFactoryAccount(state).host);
    const prior = vi.mocked(authFetch).getMockImplementation()!;
    vi.mocked(authFetch).mockImplementation(async (url, init) =>
      String(url).split('?')[0].endsWith('/factory/state') ? json({ detail }, 401) : prior(url, init));
    render(<FactorySignInProvider signIn={vi.fn()}><Window /></FactorySignInProvider>);
    await waitFor(() => expect(host.getFactoryAccountState).toHaveBeenCalled());
    const alert = await sidebar().findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t load the Inbox.');
    expect(within(alert).getByRole('button', { name: 'Retry' })).toBeVisible();
    expect(sidebar().queryByText(SIGNED_OUT)).toBeNull();
    expect(sidebar().queryByText('No work items yet.')).toBeNull();
    expect(sidebar().queryByRole('button', { name: 'Sign in' })).toBeNull();
  });
});
