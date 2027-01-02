import { readFileSync } from 'fs';
import { resolve } from 'path';
import { describe, expect, it, vi } from 'vitest';

import { ipcRenderer } from 'electron';
import type { FactoryChatDraftsBridge } from '../../shared/factory-chat-drafts';
import type { FactoryHealthBridge } from '../../shared/factory-cli';
import type { FactoryLaunchBridge } from '../../shared/factory-launch';
import type { FactoryRecordsBridge } from '../../shared/factory-records';
import type { FactoryStartBridge } from '../../shared/factory-start';
import type { FactorySendQueueBridge } from '../../shared/factory-send-queue';
import type { FactoryTrayBridge } from '../../shared/factory-tray';
import { IPC } from '../../shared/ipc-channels';
import type { UserTerminalBridge } from '../../shared/user-terminal';

/*
 * The factory's one-line hooks in shared desktop main files. A merge from
 * staging that takes staging's side drops a hook while
 * every other test stays green, so each one is pinned here, the way
 * src/main/document-preview-wiring.test.ts pins its own. server-process.test.ts
 * pins the start's calls into the guard.
 */

const exposed = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, api: Record<string, unknown>) => { exposed.current = api; },
  },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn(), sendSync: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));
/* The terminal bridge exists only on Apple silicon, so the preload builds it
   here as it does there, on any host. */
vi.mock('./user-terminal-bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./user-terminal-bridge')>();
  return {
    userTerminalBridge: (ipc: Parameters<typeof actual.userTerminalBridge>[0]) => actual.userTerminalBridge(ipc, { platform: 'darwin', arch: 'arm64' }),
  };
});

describe('the factory start bridge in the preload', () => {
  it('exposes factoryStart, wired to its IPC channel', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryStart as FactoryStartBridge | undefined;

    expect(bridge).toMatchObject({
      getState: expect.any(Function),
      onStateChange: expect.any(Function),
      showServerLog: expect.any(Function),
      quit: expect.any(Function),
    });
    await bridge?.getState();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_START_STATE_GET);
  });

  it('exposes factoryHealth, wired to its IPC channel', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryHealth as FactoryHealthBridge | undefined;

    expect(bridge).toMatchObject({ cliVersions: expect.any(Function), codexModels: expect.any(Function) });
    await bridge?.cliVersions();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_CLI_VERSIONS);
    await bridge?.codexModels?.();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_CODEX_MODELS);
  });

  /* Without them, host.ts's account state stays unknown, and no Factory
     surface shows its signed-out state. */
  it("exposes Factory's account state read and push on the window bridge, wired to their IPC channels", async () => {
    await import('../preload');
    const read = exposed.current?.getFactoryAccountState as (() => Promise<unknown>) | undefined;
    const follow = exposed.current?.onFactoryAccountChanged as ((cb: (state: unknown) => void) => () => void) | undefined;

    await read?.();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_ACCOUNT_STATE_GET);
    const listener = vi.fn();
    const stop = follow?.(listener);
    const [channel, forward] = vi.mocked(ipcRenderer.on).mock.calls.find(([name]) => name === IPC.FACTORY_ACCOUNT_CHANGED) ?? [];
    expect(channel).toBe(IPC.FACTORY_ACCOUNT_CHANGED);
    (forward as (event: unknown, state: unknown) => void)({}, 'signed_out');
    expect(listener).toHaveBeenCalledWith('signed_out');
    stop?.();
    expect(ipcRenderer.removeListener).toHaveBeenCalledWith(IPC.FACTORY_ACCOUNT_CHANGED, forward);
  });

  /* Without it, host.ts's flushLibraryDrafts does nothing, and a Library draft
     waits on Chromium's own delayed write, which a force-quit can beat. */
  it('exposes flushLibraryDrafts on the window bridge, wired to its IPC channel', async () => {
    await import('../preload');
    const flush = exposed.current?.flushLibraryDrafts as (() => Promise<void>) | undefined;

    expect(flush).toEqual(expect.any(Function));
    await flush?.();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_LIBRARY_DRAFTS_FLUSH);
  });

  it('exposes factoryRecords, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryRecords as FactoryRecordsBridge | undefined;

    expect(bridge).toMatchObject({ deleteAll: expect.any(Function), pending: expect.any(Function) });
    await bridge?.deleteAll();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_RECORDS_DELETE_ALL);
    await bridge?.pending();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_RECORDS_PENDING);
  });

  it('exposes factoryLaunch, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryLaunch as FactoryLaunchBridge | undefined;

    expect(bridge).toMatchObject({
      preflight: expect.any(Function),
      launch: expect.any(Function),
      agents: expect.any(Function),
      page: expect.any(Function),
      write: expect.any(Function),
      resize: expect.any(Function),
      onData: expect.any(Function),
      onExit: expect.any(Function),
      onOpened: expect.any(Function),
    });
    await bridge?.launch('ask_1');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_LAUNCH, 'ask_1');
  });

  /* Each member on its own channel, so two swapped channel names, as
     Reopen's and the composer's reopen send, fail here. */
  it('exposes factoryTray, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryTray as FactoryTrayBridge | undefined;
    const sessionId = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
    const request = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };
    const retry = { sendId: 'ts_1', sessionId, pageId: 'pg_1', noteCount: 1, notes: [] };
    const transfer = { sendId: 'ts_1', pageId: 'pg_1', noteCount: 1, notes: [] };
    const receipt = { attemptId: 'at_1', sendId: 'ts_1', sessionId, result: 'written' } as const;
    const check = { harness: 'claude_code', sessionId, launchSeq: 41 } as const;
    const reopen = { ...check, sendId: 'ts_1', pageId: 'pg_1', noteCount: 1, notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12 }] };
    const reopenSend = { ...retry, harness: 'codex_engine', notes: reopen.notes } as const;

    expect(bridge).toMatchObject({
      send: expect.any(Function), retry: expect.any(Function), transfer: expect.any(Function), antonReceipt: expect.any(Function),
      reopen: expect.any(Function), reopenSend: expect.any(Function), reopenCheck: expect.any(Function),
    });
    const calls: [() => Promise<unknown> | undefined, string, unknown][] = [
      [() => bridge?.send(request), IPC.FACTORY_TRAY_SEND, request],
      [() => bridge?.retry(retry), IPC.FACTORY_TRAY_RETRY, retry],
      [() => bridge?.transfer?.(transfer), IPC.FACTORY_TRAY_TRANSFER, transfer],
      [() => bridge?.antonReceipt?.(receipt), IPC.FACTORY_TRAY_ANTON_RECEIPT, receipt],
      [() => bridge?.reopen?.(reopen), IPC.FACTORY_TRAY_REOPEN, reopen],
      [() => bridge?.reopenSend?.(reopenSend), IPC.FACTORY_TRAY_REOPEN_SEND, reopenSend],
      [() => bridge?.reopenCheck?.(check), IPC.FACTORY_TRAY_REOPEN_CHECK, check],
    ];
    for (const [call, channel, body] of calls) {
      vi.mocked(ipcRenderer.invoke).mockClear();
      await call();
      expect(ipcRenderer.invoke).toHaveBeenCalledExactlyOnceWith(channel, body);
    }
  });

  it('exposes factorySendQueue, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.factorySendQueue as FactorySendQueueBridge | undefined;
    const request = { sessionId: '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23', box: 'dock' as const, text: 'Check the export.' };

    expect(bridge).toMatchObject({
      type: expect.any(Function), act: expect.any(Function), snapshot: expect.any(Function), onChanged: expect.any(Function),
    });
    await bridge?.type(request);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_SEND_TYPE, request);
    await bridge?.snapshot();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_SEND_QUEUE_SNAPSHOT);
  });

  it('exposes factoryChatDrafts, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.factoryChatDrafts as FactoryChatDraftsBridge | undefined;
    const sessionId = '9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23';

    expect(bridge).toMatchObject({ read: expect.any(Function), write: expect.any(Function) });
    await bridge?.read(sessionId);
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_CHAT_DRAFT_READ, sessionId);
    await bridge?.write(sessionId, 'Check the export.');
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.FACTORY_CHAT_DRAFT_WRITE, sessionId, 'Check the export.');
  });

  it('exposes userTerminal, wired to its IPC channels', async () => {
    await import('../preload');
    const bridge = exposed.current?.userTerminal as UserTerminalBridge | null | undefined;

    expect(readFileSync(resolve(__dirname, '../preload.ts'), 'utf-8')).toContain('  userTerminal: userTerminalBridge(ipcRenderer),\n');
    expect(bridge).toMatchObject({
      list: expect.any(Function),
      open: expect.any(Function),
      write: expect.any(Function),
      focusWindow: expect.any(Function),
      onData: expect.any(Function),
      onToggle: expect.any(Function),
      onNewTab: expect.any(Function),
    });
    await bridge?.list();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith(IPC.USER_TERMINAL_LIST);
  });
});

describe('the factory hooks in app.ts', () => {
  /*
   * Read from source rather than run: app.ts registers the whole app at import.
   * A slice whose anchors go missing is empty, so the checks on it fail
   * instead of reading a wider text.
   */
  const source = readFileSync(resolve(__dirname, '../app.ts'), 'utf-8');
  function functionBody(declaration: string): string {
    const start = source.indexOf(declaration);
    const end = start < 0 ? -1 : source.indexOf('\n}\n', start);
    return end > start ? source.slice(start, end) : '';
  }
  const setupIpc = functionBody('function setupIPC()');
  const drainForQuit = functionBody('async function drainServerForQuit()');

  it('locates setupIPC and drainServerForQuit, so the checks below are not vacuous', () => {
    expect(setupIpc).not.toBe('');
    expect(drainForQuit).not.toBe('');
  });

  it('registers the factory start IPC with the main window', () => {
    expect(setupIpc).toContain('registerFactoryStartIpc(() => mainWindow);');
  });

  it('registers the factory health IPC with the main window', () => {
    expect(setupIpc).toContain('registerFactoryHealthIpc(() => mainWindow);');
  });

  it("registers the read of Factory's account state", () => {
    expect(setupIpc).toContain('registerFactoryAccountIpc();');
  });

  /* The window's Factory account state follows each MindsHub auth transition
     and each sidecar state change, which is when the account main names can
     move. */
  it("pushes Factory's account state after each auth transition and sidecar state change", () => {
    expect(source).toContain('\nsetAuthChangedListener(pushFactoryAccountState);\n');
    const start = source.indexOf('\nsetServerStateListener((state) => {');
    const end = start < 0 ? -1 : source.indexOf('\n});\n', start);
    const listener = end > start ? source.slice(start, end) : '';
    expect(listener).toContain('\n  pushFactoryAccountState();');
  });

  it('registers the Library draft flush with the main window', () => {
    expect(setupIpc).toContain('registerFactoryDraftIpc(() => mainWindow);');
  });

  it('registers the factory records IPC with the main window', () => {
    expect(setupIpc).toContain('registerFactoryRecordsIpc(() => mainWindow);');
  });

  it('registers the launch IPC with the main window', () => {
    expect(setupIpc).toContain('registerFactoryLaunchIpc(() => mainWindow);');
  });

  /* The window holds the user's Enter in a tab while it attests the
     submitted line, and a tray send waits for that Enter to reach the pty
     before it types (redirects.ts's submitHeld). The token listener hears of
     the attest, and its dep is optional, so the typecheck passes without
     this line. */
  it("hands the token listener the counter's submitAttesting, so a tray send waits for the user's held Enter", () => {
    const start = source.indexOf('serverTokenListener({');
    const end = start < 0 ? -1 : source.indexOf('\n    }),\n', start);
    const listener = end > start ? source.slice(start, end) : '';
    expect(listener).toContain('\n      submitAttesting: (sessionId) => terminalInputCounter().submitAttesting(sessionId),\n');
  });

  /* A row's Delete records… that the sidecar answers 204, or 500 with its
     cleanup failure, drops the agent's kept Terminal output and its unsent
     Chat text from the main window's completed requests. */
  it("drops a deleted agent's kept Terminal output and unsent Chat text from the main window's completed requests", () => {
    const start = source.indexOf('mainWindow.webContents.session.webRequest.onCompleted(');
    const listener = start < 0 ? '' : source.slice(start, source.indexOf('\n  );\n', start));
    expect(listener).toContain('sessionRecordsDeleted(details, { serverPort: getServerPort, viteDevPort, viteProxyPort })');
    expect(listener).toContain([
      '      if (sessionId === null) return;',
      '      forgetExitedFactoryTerminals(sessionId);',
      '      dropFactoryChatDraft(sessionId);',
    ].join('\n'));
  });

  /* The sidecar keeps its token registry in memory, so each start needs the
     running agents' tokens again, and the agents' hooks answer 401 until it
     has them. The step runs first, ahead of the credential hand-off, which can
     wait on a Keycloak refresh and two loopback pushes. The restore and the
     stop-command pass come after the hand-off, which boot waits on. */
  it("registers the hosted agents' tokens again as the server-started hook's first step, and restores the agents after the credential", () => {
    const start = source.indexOf('setServerStartedHook(composeStartedHook(');
    const hook = start < 0 ? '' : source.slice(start, source.indexOf('\n));\n', start));
    expect(hook.startsWith(
      'setServerStartedHook(composeStartedHook(\n  reregisterFactoryAgentTokens,\n  handOffMindsCredentialToStartedSidecar,\n  reregisterFactoryInference,\n  restoreFactoryAgents,\n',
    )).toBe(true);
  });

  /* server-process.test.ts runs the hook in the move; minds-auth.orgs.test.ts
     runs the switch's steps. */
  it('ends the hosted agents, keeping their rows, before a move onto other stores and in an organization switch', () => {
    expect(source).toContain('\nsetServerStoreMoveHook(stopFactoryAgentsKeepingRows);\n');
    expect(source).toContain(
      '\nsetOrgSwitchAgentSteps({ stopKeepingRows: stopFactoryAgentsKeepingRows, restoreAgain: restoreFactoryAgentsAgain });\n',
    );
  });

  /* Off macOS, closing the main window stops the agents and quits. */
  it('asks the quit question before the main window closes where that quits the app', () => {
    expect(source).toContain("  mainWindow.on('close', (event) => {\n    if (shouldQuitWhenAllWindowsClosed(process.platform)) quitConfirm.intercept(event);\n  });\n");
  });

  /* quit-confirm.test.ts runs the question itself. */
  it('asks before a quit as the first step of before-quit, ahead of the quitting flag and the drain', () => {
    const start = source.indexOf("app.on('before-quit', (event) => {");
    const handler = start < 0 ? '' : source.slice(start, source.indexOf('\n});\n', start));
    expect(handler.startsWith("app.on('before-quit', (event) => {\n  if (quitConfirm.intercept(event)) return;\n  appQuitting = true;\n")).toBe(true);
  });

  it('lets the quit through without asking for a drain, a signal, an install, or no running agent', () => {
    const start = source.indexOf('const quitConfirm = createQuitConfirm({');
    const confirm = start < 0 ? '' : source.slice(start, source.indexOf('\n});\n', start));
    expect(confirm).toContain('\n  ipc: ipcMain,');
    expect(confirm).toContain('\n  window: () => mainWindow,');
    expect(confirm).toContain('\n  quitting: () => appQuitting || quitDrain !== null,');
    expect(confirm).toContain('\n  signalled: quitSignalled,');
    expect(confirm).toContain("\n  installing: () => getShellAutoUpdateSnapshot().phase === 'installing',");
    expect(confirm).toContain('\n  agentsRunning: factoryAgentsRunning,');
    expect(confirm).toContain('\n  askAgents: factoryQuitAskAgents,');
    expect(confirm).toContain('\n  show: focusMainWindow,');
    expect(confirm).toContain('\n  quit: () => app.quit(),');
    expect(source.indexOf('const quitConfirm = createQuitConfirm({')).toBeLessThan(source.indexOf("app.on('before-quit', (event) => {"));
  });

  /* A restart, shutdown or logout quits without the question, for the
     window quit-confirm.test.ts runs. powerMonitor is usable only once the
     app is ready, and nothing else marks the system's quit. */
  it("marks a system restart, shutdown or logout from powerMonitor's 'shutdown' at app ready", () => {
    const start = source.indexOf('app.whenReady().then(async () => {');
    const end = start < 0 ? -1 : source.indexOf('\n});\n', start);
    const whenReady = end > start ? source.slice(start, end) : '';
    expect(whenReady).toContain("\n  powerMonitor.on('shutdown', () => { quitConfirm.systemShuttingDown(); });\n");
    expect(source.match(/systemShuttingDown\(\)/g)).toHaveLength(1);
  });

  /* The account state's lapse timer stops while the machine sleeps
     (factory/account-state.test.ts), so a wake pushes the state again. */
  it("pushes the window's Factory account state again on powerMonitor's 'resume'", () => {
    const start = source.indexOf("powerMonitor.on('resume', () => {");
    const end = start < 0 ? -1 : source.indexOf('\n  });\n', start);
    expect(end > start ? source.slice(start, end) : '').toContain('\n    pushFactoryAccountState();');
  });

  /* A sign-out ends the hosted agents as a quit does; sign-out.test.ts runs
     the order. */
  it('hands sign-out the stop that keeps the hosted agents\' rows', () => {
    const signOutDeps = functionBody('function mindsSignOutDeps(): SignOutDeps');
    expect(signOutDeps).toContain('\n    stopHostedAgentsKeepingRows: stopFactoryAgentsKeepingRows,');
  });

  /* close-marker.test.ts runs the marker. */
  it('starts the run marker at app ready, before setupIPC, so the first restore can read the last close, in factory runs alone', () => {
    const start = source.indexOf('app.whenReady().then(async () => {');
    const end = start < 0 ? -1 : source.indexOf('\n});\n', start);
    const whenReady = end > start ? source.slice(start, end) : '';
    const marker = whenReady.indexOf("\n  if (factoryRunEnabled()) startCloseMarker(app.getPath('userData'), factoryScopeKey);");
    expect(source.match(/startCloseMarker\(/g)).toHaveLength(1);
    expect(marker).toBeGreaterThan(-1);
    expect(whenReady.indexOf('\n  setupIPC();')).toBeGreaterThan(marker);
  });

  it('clears the run marker at the end of the quit drain, after the flushes', () => {
    const flushes = drainForQuit.indexOf('await runQuitFlushes()');
    expect(flushes).toBeGreaterThan(-1);
    expect(drainForQuit.indexOf('clearCloseMarker();', flushes)).toBeGreaterThan(flushes);
  });

  /* updater.quit.test.ts and shell-auto-update-runtime.quit.test.ts run the
     stop, and show neither poll listens to before-quit any more. */
  it('stops the update polls in the drain, before the sidecar stops', () => {
    const polls = drainForQuit.indexOf('stopUpdatePolling();');
    expect(polls).toBeGreaterThan(-1);
    expect(drainForQuit.indexOf('stopServer().then')).toBeGreaterThan(polls);
  });

  it('stops the hosted agents when the main window closes', () => {
    const start = source.indexOf("mainWindow.on('closed', () => {");
    const closed = start < 0 ? '' : source.slice(start, source.indexOf('\n  });\n', start));
    expect(closed).toContain('stopFactoryAgents();');
  });

  it('drains hosted agents before stopping the sidecar', () => {
    expect(drainForQuit.indexOf('await stopFactoryAgents();')).toBeGreaterThan(-1);
    expect(drainForQuit.indexOf('stopServer().then')).toBeGreaterThan(drainForQuit.indexOf('await stopFactoryAgents();'));
  });

  it('registers the terminal IPC with the main window', () => {
    expect(setupIpc).toContain('registerUserTerminalIpc(() => mainWindow);');
  });

  it('puts View › Terminal in the View menu', () => {
    const start = source.indexOf("label: 'View',");
    const view = start < 0 ? '' : source.slice(start, source.indexOf('\n      ],\n', start));
    expect(view).toContain('\n        userTerminalMenuItem(() => mainWindow),\n');
  });

  /* A close that quits the app ends the shells for good, so no later call
     starts a saved tab's shell again. */
  it('ends the terminal shells when the main window closes', () => {
    const start = source.indexOf("mainWindow.on('closed', () => {");
    const closed = start < 0 ? '' : source.slice(start, source.indexOf('\n  });\n', start));
    expect(closed).toContain('stopUserTerminals({ quitting: appQuitting });');
  });

  /* With `quitting: false`, a window call during the drain would start the
     saved tabs' shells again. */
  it('ends every terminal shell for good before stopping the sidecar', () => {
    const terminals = drainForQuit.indexOf('stopUserTerminals({ quitting: true });');
    expect(terminals).toBeGreaterThan(-1);
    expect(drainForQuit.indexOf('stopServer().then')).toBeGreaterThan(terminals);
  });

  it("ends another account's shells and takes the chords back each time the main window loads a document", () => {
    expect(source).toContain(`
  mainWindow.webContents.on('did-navigate', () => {
    endOtherAccountUserTerminals();
    resetUserTerminalAvailable();
  });
`);
  });

  /* A sign-out keeps the account's data folder, so the did-navigate check
     keeps its shells; the next sign-in's account switch ends them. */
  it('reloads the window at a sign-out without ending the terminal shells', () => {
    expect(source).toContain(`
    reloadRenderer: () => {
      setImmediate(() => {
        if (mainWindow) loadMainRenderer(mainWindow);
      });
    },
`);
  });

  it('reads DEV_MODE through readDevMode, which reads DEV_MODE=live as unset in the factory dev run', () => {
    expect(source).toContain("import { readDevMode } from './factory/dev-mode';");
    expect(functionBody('function getDevMode()')).toContain(
      'readDevMode(readEnvFile().DEV_MODE, { packaged: packagedRun, devHome: process.env.COWORK_DEV_HOME })',
    );
  });

  /* quit-wait.test.ts runs the wait itself. */
  it('waits after a forced reap for the reaped start to settle, so its restore finishes before the quit', () => {
    const reap = drainForQuit.indexOf('forceReapServer(),');
    expect(reap).toBeGreaterThan(-1);
    expect(drainForQuit.indexOf('await waitForReapedStartToSettle();', reap)).toBeGreaterThan(reap);
  });

  /* worktrees.test.ts runs the hook itself: the quit flag it reads and the
     shell read it starts. */
  it("hands the worktree calls app.ts's quit flag at app ready, after the PATH read, without waiting", () => {
    const start = source.indexOf('app.whenReady().then(async () => {');
    const end = start < 0 ? -1 : source.indexOf('\n});\n', start);
    const whenReady = end > start ? source.slice(start, end) : '';
    const pathRead = whenReady.indexOf('await primeLoginShellPath();');
    expect(pathRead).toBeGreaterThan(-1);
    expect(whenReady.indexOf('void initFactoryWorktrees(() => appQuitting);', pathRead)).toBeGreaterThan(pathRead);
    expect(source).toContain("import { factoryRunEnabled, initFactoryWorktrees } from './factory/worktrees';");
  });
});

/*
 * The hosted agents end as a quit ends them, rows kept, before an account or
 * organization change moves the store they belong to. Each hook runs while the
 * agents' store and sidecar are still current. A slice whose anchors go
 * missing is empty, so the checks on it fail instead of reading a wider text.
 */
describe('the hosted agent stops before an account or organization change', () => {
  const source = readFileSync(resolve(__dirname, '../minds-auth.ts'), 'utf-8');
  function functionBody(declaration: string): string {
    const start = source.indexOf(declaration);
    const end = start < 0 ? -1 : source.indexOf('\n}\n', start);
    return end > start ? source.slice(start, end) : '';
  }

  it("stops them in an organization switch once Keycloak switched, before the refresh rewrites the organization record", () => {
    const doSwitch = functionBody('async function doSwitchMindsOrg(');
    const sameOrg = doSwitch.indexOf('if (target.id === sourceOrgId) {');
    const keycloak = doSwitch.indexOf('if (!await switchActiveOrg(token, target.id)) {');
    const stop = doSwitch.indexOf('\n  await orgSwitchAgentSteps?.stopKeepingRows();\n');
    const refresh = doSwitch.indexOf('const switched = await refreshAfterOrgSwitch();');
    expect(sameOrg).toBeGreaterThan(-1);
    expect(keycloak).toBeGreaterThan(sameOrg);
    expect(stop).toBeGreaterThan(keycloak);
    expect(refresh).toBeGreaterThan(stop);
    /* Only when the organization changes: re-picking the current one stops
       the agents only through the move's own hook (server-process.ts). */
    expect(doSwitch.split('stopKeepingRows').length - 1).toBe(1);
  });

  it('stops them in a sign-in that moves the sidecar to another account root, before the sidecar stops', () => {
    const commit = functionBody('export async function commitMindsSignIn(');
    const moved = commit.indexOf('dataRootChanged = true;');
    const stop = commit.indexOf('await runServerStoreMoveHook();');
    expect(moved).toBeGreaterThan(-1);
    expect(stop).toBeGreaterThan(moved);
    expect(commit.indexOf('await stopServer();')).toBeGreaterThan(stop);
  });

  it('takes the stop and the restore from app.ts rather than importing the launch wiring', () => {
    expect(source).not.toContain("from './factory/launch-wiring'");
  });
});

/* A shell install quits the app as a clean quit does, and macOS can end the
   process inside quitAndInstall before the drain clears the marker. */
describe('the run marker on a shell update install', () => {
  const source = readFileSync(resolve(__dirname, '../shell-auto-update-runtime.ts'), 'utf-8');
  const start = source.indexOf('async function queueShellInstall(');
  const end = start < 0 ? -1 : source.indexOf('\n}\n', start);
  const install = end > start ? source.slice(start, end) : '';

  it('clears the marker after the flushes and before the installer quits the app', () => {
    const flushes = install.indexOf('await runQuitFlushes()');
    const clear = install.indexOf('resumeCloseMarker = suspendCloseMarker();');
    expect(flushes).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(flushes);
    expect(install.indexOf('launched = await active.launchInstall();')).toBeGreaterThan(clear);
  });

  /* A run that goes on after an install that did not go ahead, or that failed
     after its quit began, needs its marker, or a later crash shows no restore
     card. */
  it('puts the marker back when the install does not go ahead', () => {
    const undo = install.indexOf('const undoHandOff = async () => {');
    const resume = install.indexOf('resumeCloseMarker?.();');
    expect(undo).toBeGreaterThan(-1);
    expect(resume).toBeGreaterThan(undo);
    expect(install.indexOf('await restoreServerAfterAbortedInstall();')).toBeGreaterThan(resume);
    const launched = install.indexOf('if (launched) {');
    expect(install.indexOf('undoIfInstallFailsAfterQuitBegan(active, () => { void undoHandOff(); });')).toBeGreaterThan(launched);
    expect(install.indexOf('await undoHandOff();')).toBeGreaterThan(launched);
  });
});

describe("server-process.ts's test for a factory run", () => {
  const source = readFileSync(resolve(__dirname, '../server-process.ts'), 'utf-8');

  it('uses the Factory run mode to install both the standalone hook and the native relay', () => {
    expect(source).toContain('const installHooks = factoryRunEnabled();');
    expect(source).toContain('if (installHooks) {\n      try {\n        installHookShim(accountDataRootAtSpawn, process.execPath, hookEntry)');
    expect(source).toContain("app.isPackaged ? packagedRelayClient(process.execPath) : undefined");
    expect(source).toContain("if (installHooks) {\n      try {\n        /* The relay tells");
  });
});

describe('the hooks ENG-6082 adds for Linux', () => {
  it('keeps the app through a session end until its agents are down', () => {
    const app = readFileSync(resolve(__dirname, '../app.ts'), 'utf-8');
    expect(app).toContain('\nkeepAppThroughSessionEnd(app);\n');
  });

  it('draws the window without a title bar of its own, and fits the system’s buttons to the page’s top row', () => {
    const app = readFileSync(resolve(__dirname, '../app.ts'), 'utf-8');
    expect(app).toContain('\n    ...windowFrame(),\n');
    expect(app).toContain(`
  ipcMain.on(IPC.APP_TITLE_ROW, (event, row: unknown) => {
    if (mainWindow && isTerminalWindow(event)) fitWindowButtons(mainWindow, row);
  });
`);
  });

  it('gives a focused terminal its keys in every view', () => {
    const app = readFileSync(resolve(__dirname, '../../renderer/cowork/App.jsx'), 'utf-8');
    expect(app).toContain("import { useTerminalKeys } from './terminal/useTerminalKeys';");
    expect(app).toContain('\n  useTerminalKeys();\n');
  });
});

describe('the hosted agent page in the renderer', () => {
  const app = readFileSync(resolve(__dirname, '../../renderer/cowork/App.jsx'), 'utf-8');
  const content = readFileSync(resolve(__dirname, '../../renderer/cowork/factory/workspace/FactoryViewContent.tsx'), 'utf-8');

  it('opens Factory agents in the view content mounted by the workspace', () => {
    expect(app).toContain('<FactoryWorkspace tabs={workspaceTabs}');
    expect(app).toContain('<FactoryViewContent route={location}');
    expect(content).toContain('<FactoryAgentTab sessionId={route.id}');
  });

  it("opens New work item from a Library page's Update it with an agent, with the opening on that view alone", () => {
    expect(app).toContain("import { usePageUpdateStart } from './factory/start/pageUpdateStart';");
    expect(app).toContain(`
  const openStartTab = (projectId, opening) => {
    setStartUpdate({ store: codeSkillScopeKey, opening });
    workspaceTabs.open({ kind: 'start', projectId });
  };
  usePageUpdateStart(codeSkillScopeKey, openStartTab);
`);
    expect(app).toContain('const startViewUpdate = startUpdate?.store === codeSkillScopeKey ? startUpdate.opening : null;');
    expect(app).toContain("startProps={startProps(location.projectId ?? (location.kind === 'start' ? factorySourceProjectId() : undefined), location.kind === 'start' ? startViewUpdate : null,\n"
      + "                  location.kind === 'start' ? startFocus : null)}");
    // New and ⌘N give the page's box a new focus request.
    expect(app).toContain("    setStartFocus({});\n    workspaceTabs.open({ kind: 'start', projectId: factorySourceProjectId() ?? undefined });");
    // The box reads the coordinator's watch level from the snapshot around every view.
    expect(content).toContain("case 'start':\n      return <FactoryStartColumn title={t('startBox.title')}><FactoryStartBox key={route.projectId} {...startProps} /></FactoryStartColumn>;");
  });

  it("gives every view the Inbox snapshot, so each names an agent by its kind and the tray's Send menu reads its writer's state, and the Library list its entries, so a group bar shows its work item's standing", () => {
    expect(content).toMatch(/^import \{[^}]*\bInboxSnapshotProvider\b[^}]*\} from '\.\.\/inbox\/FactoryInbox';$/m);
    expect(content).toMatch(/^import \{[^}]*\bInboxEntriesProvider\b[^}]*\} from '\.\.\/inbox\/FactoryInbox';$/m);
    expect(content).toMatch(
      /return <InboxSnapshotProvider value=\{props\.inbox\.load\.snapshot\}>\s*<NewSessionProvider\b[^>]*onStarted=\{onSession\}><RouteView \{\.\.\.props\} \/><\/NewSessionProvider>\s*<\/InboxSnapshotProvider>;/);
    expect(content).toMatch(
      /<InboxEntriesProvider value=\{inbox\.latest\}><StartCatalogProvider value=\{catalog\}>\s*<FactoryLibraryWindow\b[^>]*\/>\s*<\/StartCatalogProvider><\/InboxEntriesProvider>/);
  });

  it("gives the Library list and a Library page the Start box's model menus, so a Send to a coordinator that isn't running starts it on them", () => {
    expect(content).toMatch(/^import \{ StartCatalogProvider \} from '\.\.\/start\/startCatalog';$/m);
    expect(content).toContain('const catalog = useMemo(() => ({ models, modelMeta }), [models, modelMeta]);');
    expect(content).toMatch(/<StartCatalogProvider value=\{catalog\}>\s*<FactoryLibraryTab\b[^>]*\/>\s*<\/StartCatalogProvider>/);
  });
});

describe("the tray send's lines in the package manifest", () => {
  interface PackageManifest {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly optionalDependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  }
  const manifest = JSON.parse(readFileSync(resolve(__dirname, '../../../package.json'), 'utf-8')) as PackageManifest;
  const major = (range: string | undefined): string | null => /^[\^~]?(\d+)\./.exec(range ?? '')?.[1] ?? null;

  /* The pty host's screen mirror (pty-host-screen.ts) loads @xterm/headless
     in the packaged app, so it must ship as a dependency. A mirror that
     can't load holds every tray send. It parses as the window's terminal
     does only at the same major version. */
  it("keeps @xterm/headless in dependencies, at the major version of the window's @xterm/xterm", () => {
    const headless = manifest.dependencies?.['@xterm/headless'];
    const windowTerminal = manifest.dependencies?.['@xterm/xterm']
      ?? manifest.optionalDependencies?.['@xterm/xterm'] ?? manifest.devDependencies?.['@xterm/xterm'];
    expect(major(headless)).not.toBeNull();
    expect(major(headless)).toBe(major(windowTerminal));
  });
});

describe("the Makefile's test target", () => {
  const makefile = readFileSync(resolve(__dirname, '../../../Makefile'), 'utf-8');

  it("runs every tray suite of the sidecar checkout by its glob, so a new suite runs without a Makefile change", () => {
    expect(makefile).toContain(' tests/factory/test_tray_*.py');
    expect(makefile).not.toMatch(/tests\/factory\/test_tray_\w+\.py/);
  });
});
