import { describe, expect, it, vi } from 'vitest';
import type { IpcRendererEvent } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import { KEEP_PLANNING_LINE, readSendTypeRequest, SIGN_OFF_LINE } from '../../shared/factory-send-queue';
import { factoryHealthBridge, factoryLaunchBridge, factoryRecordsBridge, factorySendQueueBridge, factoryStartBridge } from './preload-bridge';

type Listener = (event: IpcRendererEvent, ...args: unknown[]) => void;

function fakeIpc() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    listeners,
    invoke: vi.fn<(channel: string, ...args: unknown[]) => Promise<string>>(async (channel) => `answer from ${channel}`),
    on: vi.fn((channel: string, listener: Listener) => {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)?.add(listener);
    }),
    removeListener: vi.fn((channel: string, listener: Listener) => {
      listeners.get(channel)?.delete(listener);
    }),
  };
}

describe('factoryStartBridge', () => {
  it('invokes one channel per action', async () => {
    const ipc = fakeIpc();
    const bridge = factoryStartBridge(ipc as never);

    await bridge.getState();
    await bridge.showServerLog();
    await bridge.quit();

    expect(ipc.invoke.mock.calls.map(([channel]) => channel)).toEqual([
      IPC.FACTORY_START_STATE_GET,
      IPC.FACTORY_SHOW_SERVER_LOG,
      IPC.FACTORY_QUIT,
    ]);
  });

  it('hands each pushed state to the callback until it unsubscribes', () => {
    const ipc = fakeIpc();
    const callback = vi.fn();
    const unsubscribe = factoryStartBridge(ipc as never).onStateChange(callback);
    const send = (state: unknown) => {
      for (const listener of ipc.listeners.get(IPC.FACTORY_START_STATE) ?? []) listener({} as IpcRendererEvent, state);
    };

    send({ kind: 'newer-commit' });
    unsubscribe();
    send(null);

    expect(callback.mock.calls).toEqual([[{ kind: 'newer-commit' }]]);
    expect(ipc.listeners.get(IPC.FACTORY_START_STATE)?.size).toBe(0);
  });
});

describe('factoryHealthBridge', () => {
  it('invokes the CLI versions channel on each read and hands back its answer', async () => {
    const ipc = fakeIpc();
    const bridge = factoryHealthBridge(ipc as never);

    await expect(bridge.cliVersions()).resolves.toBe(`answer from ${IPC.FACTORY_CLI_VERSIONS}`);
    await bridge.cliVersions();

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_CLI_VERSIONS], [IPC.FACTORY_CLI_VERSIONS]]);
  });

  it('keeps a status read separate from an explicit sign-in', async () => {
    const ipc = fakeIpc();
    const bridge = factoryHealthBridge(ipc as never);
    await bridge.personalSignInStatus?.('claudeOwn');
    await bridge.openPersonalSignIn?.('codexOwn');
    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.FACTORY_PERSONAL_SIGN_IN_STATUS, 'claudeOwn'],
      [IPC.FACTORY_PERSONAL_SIGN_IN_OPEN, 'codexOwn'],
    ]);
  });

  it('invokes the Codex models channel on each read, with no arguments, and hands back its answer', async () => {
    const ipc = fakeIpc();
    const bridge = factoryHealthBridge(ipc as never);

    await expect(bridge.codexModels?.()).resolves.toBe(`answer from ${IPC.FACTORY_CODEX_MODELS}`);
    await bridge.codexModels?.();

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_CODEX_MODELS], [IPC.FACTORY_CODEX_MODELS]]);
  });
});

describe('factoryRecordsBridge', () => {
  it('invokes Delete all and the pending read on their own channels, with no arguments', async () => {
    const ipc = fakeIpc();
    const bridge = factoryRecordsBridge(ipc as never);

    await expect(bridge.deleteAll()).resolves.toBe(`answer from ${IPC.FACTORY_RECORDS_DELETE_ALL}`);
    await expect(bridge.pending()).resolves.toBe(`answer from ${IPC.FACTORY_RECORDS_PENDING}`);

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_RECORDS_DELETE_ALL], [IPC.FACTORY_RECORDS_PENDING]]);
  });
});

describe('factoryLaunchBridge', () => {
  it.each([
    ['darwin', 'arm64', true],
    ['darwin', 'x64', false],
    ['win32', 'arm64', false],
    ['win32', 'x64', false],
  ] as const)('reports terminal tab support on %s/%s', (platform, arch, expected) => {
    const bridge = factoryLaunchBridge(fakeIpc() as never);
    const platformProcess = Object.create(process, { platform: { value: platform }, arch: { value: arch } });
    vi.stubGlobal('process', platformProcess);
    try {
      expect(bridge.supportsHostedClaude()).toBe(expected);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('invokes one channel per call, with its arguments', async () => {
    const ipc = fakeIpc();
    const bridge = factoryLaunchBridge(ipc as never);

    await bridge.preflight();
    await bridge.preflight('codex_tab');
    await bridge.preflight('codex_tab', [{ path: '/w/repo', baseRef: 'main', includeCopy: true }]);
    await bridge.projectChecks?.({ projectId: 'proj_alpha', flowAgent: 'start_work' });
    await bridge.readMemory();
    await bridge.readPermission({ harness: 'codex_tab', workingFolder: '/w/repo' });
    await bridge.checkLibraryFolder?.('/Users/me/notes');
    await bridge.checkExtraFolders?.(['/Users/me/notes', '/Users/me/prompts']);
    await bridge.launch('ask_1');
    await bridge.launch('ask_1', 'retry');
    const options = { expectedOpenedSeq: 8 };
    await bridge.launch('ask_1', undefined, options);
    await bridge.heldSetup('ask_1');
    await bridge.runningStarts?.();
    await bridge.cancelQueuedStart?.('ask_1', '2026-12-30T15:04:05Z');
    const target = { workItemId: '00000012-0000-4000-8000-000000000012', flowAgent: 'build' as const, name: 'jdoe/wi-12-fix' };
    await bridge.checkBranch(target);
    await bridge.setVisible('s1', false);
    await bridge.endAgent('s1', ['ask_1', 'ask_2']);
    await bridge.endAgent('s1', null);
    await bridge.agents();
    await bridge.agentStatus?.('s1', 42);
    await bridge.stopNow('s1');
    await bridge.stopNow('s1', true);
    await bridge.stopNow('s1', false, true, 42);
    await bridge.stopNow('s1', false, true, 42, 'item');
    await bridge.stopAllNow();
    await bridge.stop('s1');
    await bridge.stop('s1', 41);
    await bridge.stop('s1', 41, 'item');
    await bridge.stopAll();
    await bridge.page('s1', 7);
    bridge.write('s1', 'y\r');
    bridge.resize('s1', 120, 40);

    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.FACTORY_LAUNCH_PREFLIGHT],
      [IPC.FACTORY_LAUNCH_PREFLIGHT, 'codex_tab'],
      [IPC.FACTORY_LAUNCH_PREFLIGHT, 'codex_tab', [{ path: '/w/repo', baseRef: 'main', includeCopy: true }]],
      [IPC.FACTORY_LAUNCH_PROJECT_CHECKS, { projectId: 'proj_alpha', flowAgent: 'start_work' }],
      [IPC.FACTORY_MEMORY_READ],
      [IPC.FACTORY_PERMISSION_READ, { harness: 'codex_tab', workingFolder: '/w/repo' }],
      [IPC.FACTORY_LIBRARY_FOLDER_CHECK, '/Users/me/notes'],
      [IPC.FACTORY_EXTRA_FOLDERS_CHECK, ['/Users/me/notes', '/Users/me/prompts']],
      [IPC.FACTORY_LAUNCH, 'ask_1'],
      [IPC.FACTORY_LAUNCH, 'ask_1', 'retry'],
      [IPC.FACTORY_LAUNCH, 'ask_1', undefined, options],
      [IPC.FACTORY_HELD_SETUP, 'ask_1'],
      [IPC.FACTORY_RUNNING_STARTS],
      [IPC.FACTORY_QUEUED_START_CANCEL, 'ask_1', '2026-12-30T15:04:05Z'],
      [IPC.FACTORY_BRANCH_CHECK, target],
      [IPC.FACTORY_TERMINAL_VISIBILITY, 's1', false],
      [IPC.FACTORY_END_AGENT, 's1', ['ask_1', 'ask_2']],
      [IPC.FACTORY_END_AGENT, 's1', null],
      [IPC.FACTORY_AGENTS],
      [IPC.FACTORY_AGENT_STATUS, 's1', 42],
      [IPC.FACTORY_STOP_NOW, 's1', false, false],
      [IPC.FACTORY_STOP_NOW, 's1', true, false],
      [IPC.FACTORY_STOP_NOW, 's1', false, true, 42],
      [IPC.FACTORY_STOP_NOW, 's1', false, true, 42, 'item'],
      [IPC.FACTORY_STOP_ALL_NOW],
      [IPC.FACTORY_STOP, 's1'],
      [IPC.FACTORY_STOP, 's1', 41],
      [IPC.FACTORY_STOP, 's1', 41, 'item'],
      [IPC.FACTORY_STOP_ALL],
      [IPC.FACTORY_TERMINAL_PAGE, 's1', 7],
      [IPC.FACTORY_TERMINAL_INPUT, 's1', 'y\r'],
      [IPC.FACTORY_TERMINAL_RESIZE, 's1', 120, 40],
    ]);
  });

  it('hands each pushed event to its callback until it unsubscribes', () => {
    const ipc = fakeIpc();
    const bridge = factoryLaunchBridge(ipc as never);
    const onData = vi.fn();
    const onExit = vi.fn();
    const onOpened = vi.fn();
    const onQueuedStart = vi.fn();
    const unsubscribe = [bridge.onData(onData), bridge.onExit(onExit), bridge.onOpened(onOpened), bridge.onQueuedStart?.(onQueuedStart)];
    const push = (channel: string, ...args: unknown[]) => {
      for (const listener of ipc.listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
    };

    push(IPC.FACTORY_TERMINAL_DATA, 's1', { seq: 1, data: 'hi' });
    push(IPC.FACTORY_TERMINAL_EXIT, 's1', 0);
    push(IPC.FACTORY_TERMINAL_EXIT, 's2', 137, true);
    push(IPC.FACTORY_AGENT_OPENED, { sessionId: 's1' });
    push(IPC.FACTORY_QUEUED_START_CHANGED, { askId: 'ask_1', phase: 'began', refusal: null });
    for (const stop of unsubscribe) stop?.();
    push(IPC.FACTORY_TERMINAL_DATA, 's1', { seq: 2, data: 'gone' });
    push(IPC.FACTORY_QUEUED_START_CHANGED, { askId: 'ask_1', phase: 'ended', refusal: null });

    expect(onData.mock.calls).toEqual([['s1', { seq: 1, data: 'hi' }]]);
    expect(onExit.mock.calls).toEqual([['s1', 0], ['s2', 137, true]]);
    expect(onOpened.mock.calls).toEqual([[{ sessionId: 's1' }]]);
    expect(onQueuedStart.mock.calls).toEqual([[{ askId: 'ask_1', phase: 'began', refusal: null }]]);
    expect(ipc.listeners.get(IPC.FACTORY_TERMINAL_DATA)?.size).toBe(0);
  });

  it('invokes the resume, Start again, stopped resume, bring log, restore card, quit shown and quit answer channels with their arguments', async () => {
    const ipc = fakeIpc();
    const bridge = factoryLaunchBridge(ipc as never);

    await bridge.previewStoppedAgent?.('s1');
    await bridge.continueStoppedAgent?.('s1', 'rev', [{ session_id: 's1', markdown: 'next' }], true);
    await expect(bridge.resumeAgent?.('s1')).resolves.toBe(`answer from ${IPC.FACTORY_RESUME_AGENT}`);
    await bridge.startAgain?.('s1');
    await bridge.startAgain?.('s1', { launchSeq: 43, intent: 'resume' });
    await bridge.resumeStopped?.('s1', { launchSeq: 43, harness: 'codex_tab' });
    bridge.logCoordinatorBring?.({ trigger: 'pick', projectId: 'p1', bring: 'start' });
    await bridge.restoreCard?.();
    await bridge.dismissRestoreCard?.();
    await bridge.quitAskShown?.('quit-1');
    await bridge.answerQuit?.('quit-1', true);
    await bridge.answerQuit?.('quit-2', false);

    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.FACTORY_RESUME_PREVIEW, 's1'],
      [IPC.FACTORY_RESUME_CONTINUE, 's1', 'rev', [{ session_id: 's1', markdown: 'next' }], true],
      [IPC.FACTORY_RESUME_AGENT, 's1'],
      [IPC.FACTORY_START_AGAIN, 's1'],
      [IPC.FACTORY_START_AGAIN, 's1', { launchSeq: 43, intent: 'resume' }],
      [IPC.FACTORY_RESUME_STOPPED, 's1', { launchSeq: 43, harness: 'codex_tab' }],
      [IPC.FACTORY_COORDINATOR_BRING_LOG, { trigger: 'pick', projectId: 'p1', bring: 'start' }],
      [IPC.FACTORY_RESTORE_CARD],
      [IPC.FACTORY_RESTORE_CARD_DISMISS],
      [IPC.FACTORY_QUIT_ASK_SHOWN, 'quit-1'],
      [IPC.FACTORY_QUIT_ANSWER, 'quit-1', true],
      [IPC.FACTORY_QUIT_ANSWER, 'quit-2', false],
    ]);
  });

  it('hands each restore card, quit ask, withdrawn ask and relaunch to its callback until it unsubscribes', () => {
    const ipc = fakeIpc();
    const bridge = factoryLaunchBridge(ipc as never);
    const onRestoreCard = vi.fn();
    const onQuitAsk = vi.fn();
    const onQuitAskClosed = vi.fn();
    const onRelaunched = vi.fn();
    const onStatus = vi.fn();
    const unsubscribe = [
      bridge.onRestoreCard?.(onRestoreCard), bridge.onQuitAsk?.(onQuitAsk), bridge.onQuitAskClosed?.(onQuitAskClosed),
      bridge.onRelaunched?.(onRelaunched),
      bridge.onAgentStatusChanged?.(onStatus),
    ];
    const push = (channel: string, ...args: unknown[]) => {
      for (const listener of ipc.listeners.get(channel) ?? []) listener({} as IpcRendererEvent, ...args);
    };
    const card = { closedAt: '2026-12-06T21:41:00.000Z', agentCount: 1, agents: [] };
    const ask = { id: 'quit-1', agents: [{ flowAgent: 'build', name: 'Build', workItemTitle: 'Fix rounding', projectLabel: null }], stoppedCount: 1 };

    push(IPC.FACTORY_RESTORE_CARD_CHANGED, card);
    push(IPC.FACTORY_RESTORE_CARD_CHANGED, null);
    push(IPC.FACTORY_QUIT_ASK, ask);
    push(IPC.FACTORY_QUIT_ASK_CLOSED, 'quit-1');
    push(IPC.FACTORY_AGENT_RELAUNCHED, 's1');
    push(IPC.FACTORY_AGENT_STATUS_CHANGED, 's1');
    for (const stop of unsubscribe) stop?.();
    push(IPC.FACTORY_RESTORE_CARD_CHANGED, card);
    push(IPC.FACTORY_QUIT_ASK, ask);
    push(IPC.FACTORY_QUIT_ASK_CLOSED, 'quit-2');
    push(IPC.FACTORY_AGENT_RELAUNCHED, 's2');
    push(IPC.FACTORY_AGENT_STATUS_CHANGED, 's2');

    expect(onRestoreCard.mock.calls).toEqual([[card], [null]]);
    expect(onQuitAsk.mock.calls).toEqual([[ask]]);
    expect(onQuitAskClosed.mock.calls).toEqual([['quit-1']]);
    expect(onRelaunched.mock.calls).toEqual([['s1']]);
    expect(onStatus.mock.calls).toEqual([['s1']]);
    expect(ipc.listeners.get(IPC.FACTORY_RESTORE_CARD_CHANGED)?.size).toBe(0);
    expect(ipc.listeners.get(IPC.FACTORY_QUIT_ASK)?.size).toBe(0);
    expect(ipc.listeners.get(IPC.FACTORY_QUIT_ASK_CLOSED)?.size).toBe(0);
    expect(ipc.listeners.get(IPC.FACTORY_AGENT_RELAUNCHED)?.size).toBe(0);
    expect(ipc.listeners.get(IPC.FACTORY_AGENT_STATUS_CHANGED)?.size).toBe(0);
  });

  it('reads and dismisses the relaunches an extra folder stopped, and hands each new one to its callback until it unsubscribes', async () => {
    const ipc = fakeIpc();
    const bridge = factoryLaunchBridge(ipc as never);
    await bridge.extraFoldersUnavailable?.();
    await bridge.dismissExtraFolderUnavailable?.('s1');
    await bridge.retryExtraFolders?.();
    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE], [IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, 's1'], [IPC.FACTORY_EXTRA_FOLDERS_RETRY],
    ]);
    const onNotice = vi.fn();
    const stop = bridge.onExtraFolderUnavailable?.(onNotice);
    const push = (notice: unknown) => {
      for (const listener of ipc.listeners.get(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE) ?? []) listener({} as IpcRendererEvent, notice);
    };
    push({ sessionId: 's1', folder: '/Users/me/notes' });
    stop?.();
    push({ sessionId: 's2', folder: '/Users/me/prompts' });
    expect(onNotice.mock.calls).toEqual([[{ sessionId: 's1', folder: '/Users/me/notes' }]]);
    expect(ipc.listeners.get(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE)?.size).toBe(0);
  });
});

describe('factorySendQueueBridge', () => {
  const SESSION = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';

  /* The window's Sign off reaches desktop main's queue only through this
     member, and desktop main's reader turns its payload into the fixed line. */
  it('carries a Sign off as the sign-off it names, which desktop main reads as the fixed line', async () => {
    const ipc = fakeIpc();
    const bridge = factorySendQueueBridge(ipc as never);

    await expect(bridge.deliverSignOff!(SESSION, 'ask-1')).resolves.toBe(`answer from ${IPC.FACTORY_SEND_TYPE}`);

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_SEND_TYPE, { sessionId: SESSION, askId: 'ask-1', box: 'sign_off_delivery' }]]);
    expect(readSendTypeRequest(ipc.invoke.mock.calls[0][1]))
      .toEqual({ sessionId: SESSION, box: 'sign_off_delivery', text: SIGN_OFF_LINE, askId: 'ask-1' });
  });

  it('carries the answer to a plan as the plan and its line, which desktop main reads as the fixed line', async () => {
    const ipc = fakeIpc();
    const bridge = factorySendQueueBridge(ipc as never);

    await expect(bridge.deliverPlanLine!(SESSION, 'plan-1', 'keep_planning')).resolves.toBe(`answer from ${IPC.FACTORY_SEND_TYPE}`);

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_SEND_TYPE, { sessionId: SESSION, askId: 'plan-1', line: 'keep_planning', box: 'plan_delivery' }]]);
    expect(readSendTypeRequest(ipc.invoke.mock.calls[0][1]))
      .toEqual({ sessionId: SESSION, box: 'plan_delivery', text: KEEP_PLANNING_LINE, askId: 'plan-1', line: 'keep_planning' });
  });

  /* The window names the box and the work item alone; desktop main's reader
     builds the line from the id, so no title or note can ride along. */
  it.each([
    ['coordinator_prepare', '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c', 'Prepare work item 3f9a1c2e for Plan'],
    ['coordinator_suggest', '8c41d0b7-2e5a-4f93-b1c6-0d7e9a2f4b58', 'Suggest a kind of work, a model and a depth for to-do 8c41d0b7'],
  ] as const)('carries a %s ask as its box and work item, which desktop main reads as the fixed line', async (box, workItemId, line) => {
    const ipc = fakeIpc();
    const bridge = factorySendQueueBridge(ipc as never);

    await expect(bridge.askCoordinator!(SESSION, box, workItemId)).resolves.toBe(`answer from ${IPC.FACTORY_SEND_TYPE}`);

    expect(ipc.invoke.mock.calls).toEqual([[IPC.FACTORY_SEND_TYPE, { sessionId: SESSION, workItemId, box }]]);
    expect(readSendTypeRequest(ipc.invoke.mock.calls[0][1])).toEqual({ sessionId: SESSION, box, text: line, workItemId });
  });

  it('invokes one channel per call, with its argument', async () => {
    const ipc = fakeIpc();
    const bridge = factorySendQueueBridge(ipc as never);
    const request = { sessionId: SESSION, box: 'dock' as const, text: 'Check the export.' };
    const action = { action: 'remove' as const, id: 'ts_1' };

    await expect(bridge.type(request)).resolves.toBe(`answer from ${IPC.FACTORY_SEND_TYPE}`);
    await expect(bridge.act(action)).resolves.toBe(`answer from ${IPC.FACTORY_SEND_QUEUE_ACT}`);
    await expect(bridge.snapshot()).resolves.toBe(`answer from ${IPC.FACTORY_SEND_QUEUE_SNAPSHOT}`);

    expect(ipc.invoke.mock.calls).toEqual([
      [IPC.FACTORY_SEND_TYPE, request],
      [IPC.FACTORY_SEND_QUEUE_ACT, action],
      [IPC.FACTORY_SEND_QUEUE_SNAPSHOT],
    ]);
  });

  it('hands each pushed snapshot to the listener until it unsubscribes', () => {
    const ipc = fakeIpc();
    const listener = vi.fn();
    const unsubscribe = factorySendQueueBridge(ipc as never).onChanged(listener);
    const push = (snapshot: unknown) => {
      for (const each of ipc.listeners.get(IPC.FACTORY_SEND_QUEUE_CHANGED) ?? []) each({} as IpcRendererEvent, snapshot);
    };
    const first = { queues: [], returned: [] };

    push(first);
    unsubscribe();
    push({ queues: [], returned: [] });

    expect(listener.mock.calls).toEqual([[first]]);
    expect(ipc.listeners.get(IPC.FACTORY_SEND_QUEUE_CHANGED)?.size).toBe(0);
  });
});
