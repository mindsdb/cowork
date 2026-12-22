import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { CoordinatorLifecycle, FactoryCoordinator, FactoryCoordinatorSession } from '../../../../shared/factory-contract';

const host = vi.hoisted(() => ({
  launch: vi.fn(), resumeStopped: vi.fn(), supportsHostedClaude: vi.fn(), agents: vi.fn(), logCoordinatorBring: vi.fn(),
}));
const account = vi.hoisted(() => ({ signedOut: false }));
/* Desktop main's saved workspace, which the restore reads at launch. */
const workspaceHost = vi.hoisted(() => ({ read: vi.fn(), save: vi.fn(), captureClose: vi.fn(), onCloseTab: vi.fn() }));
vi.mock('../../../platform/host', async importOriginal => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: host, factoryWorkspace: workspaceHost,
}));
vi.mock('../account/useFactoryAccount', async importOriginal => ({
  ...await importOriginal<typeof import('../account/useFactoryAccount')>(), useFactorySignedOut: () => account.signedOut,
}));
vi.mock('./coordinatorApi', () => ({ readCoordinator: vi.fn(), startCoordinator: vi.fn() }));
vi.mock('../start/startRequest', () => ({ readStartPrefill: vi.fn() }));

import { pickFactoryProject } from '../factoryProject';
import { DEFAULT_START_PICK } from '../start/StartPicks';
import { readStartPrefill } from '../start/startRequest';
import { storeComposerPick } from './composerPick';
import { readCoordinator, startCoordinator } from './coordinatorApi';
import { heldCoordinatorStart, releaseCoordinatorStart } from './heldStart';
import { useCoordinatorOnEntry, type CoordinatorOnEntryOptions } from './useCoordinatorOnEntry';
import { savedWorkspace, type SavedWorkspace } from '../../../../shared/factory-workspace';
import { useWorkspaceTabs } from '../workspace/useWorkspaceTabs';
import { initialWorkspace } from '../workspace/workspaceModel';
import { useWorkspaceRestore } from '../workspace/useWorkspaceRestore';

const STORE = 'alice-store';
const ALPHA = 'a0000000-0000-4000-8000-000000000001';
const BETA = 'b0000000-0000-4000-8000-000000000002';
const started = { kind: 'started' as const, receipt: { proposal_ask_id: 'coordinator-ask', name: 'coord-alpha' } };
let sessions = 0;
/* A coordinator of its own for each test, since a failed one resumes once per app run. */
function coordinator(state: FactoryCoordinatorSession['state'], more: Partial<FactoryCoordinatorSession> = {}): FactoryCoordinatorSession {
  sessions += 1;
  return {
    session_id: `5d1c2b3a-4e5f-4a6b-8c7d-${String(sessions).padStart(12, '0')}`, name: 'coord-alpha', state,
    launched_at: '2026-12-13T01:00:00Z', launch_seq: 7, harness: 'claude_code', left_stopped: false, ...more,
  };
}
/* The sidecar's read of each project: no coordinator unless a test says so. */
let reads: Record<string, { coordinator: FactoryCoordinatorSession | null; lifecycle?: CoordinatorLifecycle | null }>;

function render(initial: Partial<CoordinatorOnEntryOptions> = {}) {
  const open = vi.fn();
  const base: CoordinatorOnEntryOptions = {
    storeKey: STORE, ready: false, projectId: ALPHA, catalog: {}, route: { kind: 'welcome' }, open, restoredPlace: false,
  };
  const hook = renderHook((options: CoordinatorOnEntryOptions) => useCoordinatorOnEntry(options), { initialProps: { ...base, ...initial } });
  let current = { ...base, ...initial };
  const update = (next: Partial<CoordinatorOnEntryOptions>) => {
    current = { ...current, ...next };
    hook.rerender(current);
  };
  return { open, update, hook };
}
/* Lets the reads and the bring run to their end. */
const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));
/* The page's start card for `projectId` goes on the user's own sign-in, or on MindsHub. */
function cardGoesOn(projectId: string, launchMode: 'own_login' | 'mindshub') {
  storeComposerPick(STORE, projectId, { pick: { ...DEFAULT_START_PICK, launch_mode: launchMode }, own: false });
}
/* Rejections nothing handled while a test ran. */
function unhandledRejections() {
  const heard = vi.fn();
  process.on('unhandledRejection', heard);
  onTestFinished(() => { process.off('unhandledRejection', heard); });
  return heard;
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  /* A go an earlier test held waits for no page here. */
  for (const project of [ALPHA, BETA]) {
    const go = heldCoordinatorStart(project);
    if (go) releaseCoordinatorStart(project, go.askId);
  }
  /* A start with no click runs on a MindsHub pick alone. */
  cardGoesOn(ALPHA, 'mindshub');
  cardGoesOn(BETA, 'mindshub');
  account.signedOut = false;
  host.supportsHostedClaude.mockReturnValue(true);
  host.agents.mockResolvedValue([]);
  host.launch.mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: null } });
  host.resumeStopped.mockResolvedValue({ ok: true });
  workspaceHost.save.mockResolvedValue(undefined);
  vi.mocked(readStartPrefill).mockRejectedValue(new TypeError('Failed to fetch'));
  vi.mocked(startCoordinator).mockResolvedValue(started);
  reads = {};
  vi.mocked(readCoordinator).mockImplementation(async (projectId: string): Promise<FactoryCoordinator> => ({
    project_id: projectId, name: 'coord', coordinator: reads[projectId]?.coordinator ?? null, lifecycle: reads[projectId]?.lifecycle ?? null,
    replies: [], started: [],
  }));
});

describe('entering Factory', () => {
  it('opens the project’s Coordinator page and starts its coordinator once', async () => {
    const { open, update } = render();
    await settle();
    expect(readCoordinator).not.toHaveBeenCalled();
    update({ ready: true });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ project_id: ALPHA }));
    /* A render again, the window's focus or a new project on screen with no pick brings nothing more. */
    update({ catalog: {} });
    window.dispatchEvent(new Event('focus'));
    update({ projectId: BETA });
    await settle();
    expect(readCoordinator).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
  });

  it('waits for a project, then brings that one', async () => {
    const { open, update } = render({ ready: true, projectId: null });
    await settle();
    expect(readCoordinator).not.toHaveBeenCalled();
    update({ projectId: BETA });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: BETA });
    expect(readCoordinator).toHaveBeenCalledExactlyOnceWith(BETA, expect.any(AbortSignal));
  });

  it('brings again on the next entry, after the user left Factory', async () => {
    const { update } = render({ ready: true });
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledOnce());
    update({ ready: false });
    await settle();
    update({ ready: true });
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledTimes(2));
  });

  it('leaves the page alone when the tab already shows it', async () => {
    const { open } = render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
  });

  it('brings the coordinator but leaves the place a notification opened', async () => {
    const { open, update, hook } = render();
    hook.result.current.arriveWithDestination();
    update({ ready: true, route: { kind: 'workItem', id: 'w1' } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    expect(open).not.toHaveBeenCalled();
    /* The next entry opens the page again. */
    update({ ready: false });
    update({ ready: true });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
  });

  /* The notification's own entry never came while Factory was signed out,
     so the entry after the sign-in opens the page. */
  it('opens the page on the entry after a notification clicked while signed out', async () => {
    account.signedOut = true;
    const { open, update, hook } = render();
    hook.result.current.arriveWithDestination();
    update({ ready: true, route: { kind: 'workItem', id: 'w1' } });
    await settle();
    expect(open).not.toHaveBeenCalled();
    account.signedOut = false;
    update({ ready: true });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
  });

  /* A sign-out before the entry came leaves the notification's place with
     no entry of its own, so the entry after the sign-in opens the page. */
  it('opens the page on the entry after a sign-out that came between a notification and its entry', async () => {
    const { open, update, hook } = render();
    hook.result.current.arriveWithDestination();
    account.signedOut = true;
    update({ route: { kind: 'workItem', id: 'w1' } });
    account.signedOut = false;
    update({ ready: true });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
  });

  /* An entry with no project to bring leaves the notification's place unused,
     so the entry after it opens the page. */
  it('opens the page on the entry after one that had no project', async () => {
    const { open, update, hook } = render({ projectId: null });
    hook.result.current.arriveWithDestination();
    update({ ready: true });
    await settle();
    update({ ready: false, projectId: ALPHA });
    update({ ready: true });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
  });

  /* A notification clicked while Factory is on screen makes no entry, so the next entry opens the page. */
  it('opens the page on the next entry after a notification clicked inside Factory', async () => {
    const { open, update, hook } = render({ ready: true });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    hook.result.current.arriveWithDestination();
    update({ ready: false });
    update({ ready: true });
    expect(open).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['while Factory is signed out', () => { account.signedOut = true; }],
    ['in a shell that runs no Claude Code tab', () => { host.supportsHostedClaude.mockReturnValue(false); }],
  ])('does nothing %s', async (_label, arrange) => {
    arrange();
    const { open } = render({ ready: true });
    pickFactoryProject(STORE, BETA);
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(readCoordinator).not.toHaveBeenCalled();
  });

  it('resumes a Stopped coordinator on its own conversation', async () => {
    const stopped = coordinator('stopped', { launch_mode: 'mindshub' });
    reads[ALPHA] = { coordinator: stopped };
    render({ ready: true });
    await waitFor(() => expect(host.resumeStopped).toHaveBeenCalledExactlyOnceWith(stopped.session_id, {
      launchSeq: 7, harness: 'claude_code', hostedProjectId: ALPHA,
    }));
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  /* Each reads a coordinator the entry brings no step for: it starts
     nothing, resumes nothing and leaves no rejection unhandled. */
  it.each([
    ['a coordinator the user left stopped', 'left_stopped', () => { reads[ALPHA] = { coordinator: coordinator('stopped', { left_stopped: true }) }; }],
    ['an open Replace card', 'replace_open', () => {
      const stopped = coordinator('stopped');
      reads[ALPHA] = { coordinator: stopped, lifecycle: { session_id: stopped.session_id, ask_id: 'replace-ask', kind: 'coordinator_replace' as const,
        stage: 'review' as const, stopped_at: null, note: null } };
    }],
    ['a read that failed', 'read_failed', () => { vi.mocked(readCoordinator).mockRejectedValue(new Error('offline')); }],
  ])('opens the page and brings nothing for %s', async (_label, bring, arrange) => {
    arrange();
    const unhandled = unhandledRejections();
    const { open } = render({ ready: true });
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledExactlyOnceWith({ trigger: 'entry', projectId: ALPHA, bring }));
    await settle();
    expect(readCoordinator).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    expect(host.resumeStopped).not.toHaveBeenCalled();
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('resumes a failed coordinator once per launch in an app run', async () => {
    const failed = coordinator('failed');
    reads[ALPHA] = { coordinator: failed };
    host.resumeStopped.mockResolvedValue({ ok: false, reason: 'not_found' });
    const { update } = render({ ready: true });
    await waitFor(() => expect(host.resumeStopped).toHaveBeenCalledOnce());
    update({ ready: false });
    update({ ready: true });
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledTimes(2));
    await settle();
    expect(host.resumeStopped).toHaveBeenCalledOnce();
    /* Its next launch fails anew, and resumes once more. */
    reads[ALPHA] = { coordinator: { ...failed, launch_seq: 8 } };
    update({ ready: false });
    update({ ready: true });
    await waitFor(() => expect(host.resumeStopped).toHaveBeenCalledTimes(2));
  });
});

/* Exercise the entry's one-time restore destination through the real tab and
   restore hooks, independently of any live destination App asks to keep. */
function mountWindow(layout: SavedWorkspace | null) {
  workspaceHost.read.mockResolvedValue({ scope: STORE, layout });
  return renderHook(({ inFactory }: { inFactory: boolean }) => {
    const tabs = useWorkspaceTabs(STORE);
    const restore = useWorkspaceRestore({ enabled: true, scopeKey: STORE, layout: tabs.layout, restoreLayout: tabs.restoreLayout });
    useCoordinatorOnEntry({
      storeKey: STORE, ready: inFactory && restore.ready, projectId: ALPHA, catalog: {}, route: tabs.route, open: tabs.open,
      restoredPlace: restore.restoredPlace,
    });
    return { tabs, restore };
  }, { initialProps: { inFactory: true } });
}

const ownedPage = { kind: 'page', id: 'page-1', workItemId: 'w1' } as const;
const savedPage = savedWorkspace({
  tabs: [
    { key: 'home', history: [{ kind: 'library' }], index: 0 },
    { key: 'workItem:w1', history: [{ kind: 'workItem', id: 'w1' }, ownedPage], index: 1 },
  ],
  activeTab: 'workItem:w1',
});

describe('entering Factory after a relaunch', () => {
  it('brings the coordinator and preserves the active work item tab and its restored page', async () => {
    const { result } = mountWindow(savedPage);
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ project_id: ALPHA })));
    expect(result.current.tabs.route).toEqual(ownedPage);
    expect(savedWorkspace(result.current.tabs.layout)).toEqual(savedPage);
  });

  it('opens the Coordinator page on the next entry, after the user left Factory', async () => {
    const { result, rerender } = mountWindow(savedPage);
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    rerender({ inFactory: false });
    rerender({ inFactory: true });
    expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: ALPHA });
    expect(result.current.tabs.layout.activeTab).toBe('home');
    expect(result.current.tabs.layout.tabs[1].history).toEqual(savedPage.tabs[1].history);
  });

  it('opens the Coordinator page on a fresh start, with no saved layout', async () => {
    const { result } = mountWindow(null);
    await waitFor(() => expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: ALPHA }));
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
  });

  it('opens the Coordinator page over a saved layout that shows only the welcome', async () => {
    const { result } = mountWindow(savedWorkspace(initialWorkspace()));
    await waitFor(() => expect(result.current.restore.restoredTabs).toEqual([]));
    await waitFor(() => expect(result.current.tabs.route).toEqual({ kind: 'coordinator', projectId: ALPHA }));
  });
});

describe('picking a project', () => {
  it('brings the picked project’s coordinator and opens its page', async () => {
    const { open } = render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    act(() => pickFactoryProject(STORE, BETA));
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: BETA });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledTimes(2));
    expect(startCoordinator).toHaveBeenLastCalledWith(expect.objectContaining({ project_id: BETA }));
  });

  it.each(['welcome', 'start'] as const)('brings the picked project’s coordinator but keeps the %s Start box on screen', async kind => {
    const { open } = render({ ready: true, route: { kind } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    open.mockClear();
    act(() => pickFactoryProject(STORE, BETA));
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledTimes(2));
    expect(open).not.toHaveBeenCalled();
  });

  it('brings nothing for a pick that followed the work on screen to its project', async () => {
    const { open } = render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    act(() => pickFactoryProject(STORE, BETA, { source: 'follow' }));
    await settle();
    expect(open).not.toHaveBeenCalled();
    expect(readCoordinator).toHaveBeenCalledOnce();
    expect(startCoordinator).toHaveBeenCalledOnce();
  });

  it('brings nothing for a pick in another store or while Factory isn’t ready', async () => {
    render({ ready: false });
    act(() => pickFactoryProject('other-store', BETA));
    act(() => pickFactoryProject(STORE, BETA));
    await settle();
    expect(readCoordinator).not.toHaveBeenCalled();
  });

  it('drops the bring of the project the user left before it sends anything', async () => {
    let answerAlpha!: () => void;
    vi.mocked(readCoordinator).mockImplementation(async (projectId: string): Promise<FactoryCoordinator> => {
      if (projectId === ALPHA) await new Promise<void>(resolve => { answerAlpha = resolve; });
      return { project_id: projectId, name: 'coord', coordinator: null, replies: [], started: [] };
    });
    render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(readCoordinator).toHaveBeenCalledOnce());
    act(() => pickFactoryProject(STORE, BETA));
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    answerAlpha();
    await settle();
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ project_id: BETA }));
    /* The left project's bring reads nothing more, such as its start card's opening. */
    expect(readStartPrefill).not.toHaveBeenCalledWith(ALPHA, null, expect.anything(), 'claude_code');
  });
});

describe('picking a project again', () => {
  it('brings the project the user picked back to while its first bring still read', async () => {
    const answers: Array<() => void> = [];
    vi.mocked(readCoordinator).mockImplementation(async (projectId: string): Promise<FactoryCoordinator> => {
      if (answers.length < 2) await new Promise<void>(resolve => { answers.push(resolve); });
      return { project_id: projectId, name: 'coord', coordinator: null, replies: [], started: [] };
    });
    render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(answers).toHaveLength(1));
    act(() => pickFactoryProject(STORE, BETA));
    await waitFor(() => expect(answers).toHaveLength(2));
    act(() => pickFactoryProject(STORE, ALPHA));
    for (const answer of answers) answer();
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ project_id: ALPHA })));
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenLastCalledWith({ trigger: 'pick', projectId: ALPHA, bring: 'start' }));
  });

  it('logs a start the user left after it was sent as held', async () => {
    let answerStart!: () => void;
    vi.mocked(startCoordinator).mockImplementation(async () => {
      await new Promise<void>(resolve => { answerStart = resolve; });
      return started;
    });
    render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(startCoordinator).toHaveBeenCalledOnce());
    vi.mocked(startCoordinator).mockResolvedValue(started);
    reads[BETA] = { coordinator: coordinator('working') };
    act(() => pickFactoryProject(STORE, BETA));
    answerStart();
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledWith({ trigger: 'entry', projectId: ALPHA, bring: 'held' }));
    expect(heldCoordinatorStart(ALPHA)?.askId).toBe('coordinator-ask');
    expect(host.launch).not.toHaveBeenCalled();
  });
});

describe('the payer of a start with no click', () => {
  it('starts nothing on the user’s own sign-in, and opens the page with its start card', async () => {
    cardGoesOn(ALPHA, 'own_login');
    const { open } = render({ ready: true });
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledExactlyOnceWith({ trigger: 'entry', projectId: ALPHA, bring: 'own_sign_in' }));
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    expect(startCoordinator).not.toHaveBeenCalled();
    expect(host.launch).not.toHaveBeenCalled();
  });

  it('starts nothing on a card that kept no payer, which is the user’s own sign-in', async () => {
    sessionStorage.clear();
    render({ ready: true });
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledExactlyOnceWith({ trigger: 'entry', projectId: ALPHA, bring: 'own_sign_in' }));
    expect(startCoordinator).not.toHaveBeenCalled();
  });

  it('starts the coordinator on a MindsHub pick', async () => {
    render({ ready: true });
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledExactlyOnceWith({ trigger: 'entry', projectId: ALPHA, bring: 'start' }));
    expect(startCoordinator).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      project_id: ALPHA, pick: expect.objectContaining({ launch_mode: 'mindshub' }),
    }));
    expect(host.launch).toHaveBeenCalledOnce();
  });

  it('resumes a Stopped coordinator on the user’s own sign-in', async () => {
    cardGoesOn(ALPHA, 'own_login');
    const stopped = coordinator('stopped', { launch_mode: 'own_login' });
    reads[ALPHA] = { coordinator: stopped };
    render({ ready: true });
    await waitFor(() => expect(host.resumeStopped).toHaveBeenCalledExactlyOnceWith(stopped.session_id, { launchSeq: 7, harness: 'claude_code' }));
    expect(startCoordinator).not.toHaveBeenCalled();
  });
});

describe('a launch warning', () => {
  /* The entry acknowledges no warning: the go waits held for the page's
     Start anyway, which the open page shows. */
  it('holds the go for the page’s Start anyway', async () => {
    const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.283' } } as const;
    host.launch.mockResolvedValue({ ok: false, refusal: { code: 'checks', checks: [warning] } });
    const { open } = render({ ready: true });
    await waitFor(() => expect(host.launch).toHaveBeenCalledOnce());
    expect(host.launch).toHaveBeenCalledExactlyOnceWith('coordinator-ask', undefined, { checkContext: { projectId: ALPHA, flowAgent: 'coordinator' } });
    expect(open).toHaveBeenCalledExactlyOnceWith({ kind: 'coordinator', projectId: ALPHA });
    expect(heldCoordinatorStart(ALPHA)).toEqual({ askId: 'coordinator-ask', pick: expect.objectContaining({ launch_mode: 'mindshub' }) });
  });
});

describe('the bring’s desktop.log line', () => {
  it('names the entry or the pick that made it', async () => {
    const { update } = render({ ready: true, route: { kind: 'coordinator', projectId: ALPHA } });
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenCalledExactlyOnceWith({ trigger: 'entry', projectId: ALPHA, bring: 'start' }));
    reads[BETA] = { coordinator: coordinator('working') };
    act(() => pickFactoryProject(STORE, BETA));
    await waitFor(() => expect(host.logCoordinatorBring).toHaveBeenLastCalledWith({ trigger: 'pick', projectId: BETA, bring: 'running' }));
    update({ ready: false });
    act(() => pickFactoryProject(STORE, ALPHA));
    expect(host.logCoordinatorBring).toHaveBeenLastCalledWith({ trigger: 'pick', projectId: ALPHA, bring: 'not_ready' });
    expect(host.logCoordinatorBring).toHaveBeenCalledTimes(3);
  });
});
