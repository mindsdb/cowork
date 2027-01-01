import { EventEmitter } from 'node:events';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { app, utilityProcess, type BrowserWindow } from 'electron';

const electron = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
const server = vi.hoisted(() => ({
  owner: 'a1', orgId: 'org1', storeRoot: '/org1', running: true, trust: 'protected', generation: 'secret-1' as string | null,
  /* The owner and store the running sidecar serves. */
  runningOwner: 'a1', runningStoreRoot: '/org1',
  /* The signed-in account's Cowork data folder. */
  accountRoot: '/Users/me/accounts/a1',
}));

vi.mock('electron', () => ({
  app: { isPackaged: false, on: vi.fn(), getPath: vi.fn(() => '/tmp') },
  autoUpdater: { on: vi.fn() },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { electron.handlers.set(channel, handler); } },
  utilityProcess: { fork: vi.fn() },
}));
vi.mock('../server-process', () => ({
  factoryEditScope: () => server.owner ? { owner: server.owner, orgId: server.orgId, storeRoot: server.storeRoot } : null,
  canEditFactoryStore: () => server.running,
  isServerRunning: () => server.running,
  runningFactoryStore: () => (server.running ? { owner: server.runningOwner, storeRoot: server.runningStoreRoot } : null),
  getServerOrigin: () => 'http://127.0.0.1:47311',
  activeAccountDataRoot: () => server.running ? server.accountRoot : null,
  runningServerPort: () => 47311,
}));
vi.mock('../app-secret', () => ({
  serverTrust: () => server.trust,
  appSecretGeneration: () => server.generation,
  appSecretHeader: () => ({ 'X-Cowork-App-Secret': 'secret-1' }),
}));
vi.mock('../server-auth', () => ({ authHeader: () => ({ Authorization: 'Bearer bearer-1' }) }));
vi.mock('./memory-reading', () => ({ readFactoryMemory: vi.fn(async () => ({ level: 'warning', swap: '32.00M' })) }));
/* The deps the app's launcher is built with, and the managed settings folder
   its readers see. */
const wiring = vi.hoisted(() => ({
  deps: null as FactoryLauncherDeps | null, launcher: null as FactoryLauncher | null, managedDir: '/nonexistent/ClaudeCode',
}));
vi.mock('./launcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./launcher')>();
  return {
    ...actual,
    createFactoryLauncher: (deps: FactoryLauncherDeps) => {
      wiring.deps = deps;
      wiring.launcher = actual.createFactoryLauncher(deps);
      return wiring.launcher;
    },
  };
});
vi.mock('../coding-resume', async (importOriginal) => ({
  ...await importOriginal<typeof import('../coding-resume')>(),
  managedSettingsDir: () => wiring.managedDir,
}));
/* The login shell read, which a test that asks how it reads answers. */
vi.mock('./login-shell-env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./login-shell-env')>();
  return { ...actual, readLoginShellEnv: vi.fn(actual.readLoginShellEnv) };
});
/* Whether Factory runs in this build, which a test of a packaged app answers. */
vi.mock('./run-mode', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./run-mode')>();
  return { ...actual, factoryRunEnabled: vi.fn(actual.factoryRunEnabled) };
});

import * as home from '../cowork-home';
import { factoryRunEnabled } from './run-mode';
import { WorkspaceStore } from './workspace';
import type { AgentStops } from './agent-stop';
import { ENTER_WRITE_WINDOW_MS } from './hook-relay';
import { IPC } from '../../shared/ipc-channels';
import { setDiagnosticSink } from '../../shared/diagnostics';
import { QUEUED_START_MARKER, QUEUED_STARTS_PATH, type ReadyQueuedStart } from '../../shared/factory-queued-start';
import { WORKTREE_INVALID_REQUEST, WORKTREE_UNREACHABLE } from '../../shared/factory-worktree';
import type { FactoryLauncher, FactoryLauncherDeps, LaunchRecovery } from './launcher';
import type { TrayReopenCheckOutcome, TraySendOutcome } from '../../shared/factory-tray';
import {
  CLAUDE_TRUST_ANSWERS_MAX, CLAUDE_TRUST_TARGET_MAX_CHARS, CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS, CODEX_HOME_MAX_CHARS, type HostedTabSpawned, type RestorableTab,
} from '../../shared/factory-contract';
import type { HostedAgentInfo, LaunchResult, QuitAskAgents, RestoreCard } from '../../shared/factory-launch';
import { ChatDraftStore } from './chat-drafts';
import { readLoginShellEnv } from './login-shell-env';
import {
  dropDoneFactoryChatDrafts, dropFactoryChatDraft, registerFactoryChatDraftHandlers,
  bindFactoryLaunchDocument, captureFactoryLaunchDocument, emitTo, factoryLauncherScope, factoryScopeKey, factoryWorkspaceAccount,
  folderExists, forkFactoryPtyHost, forkPtyChild, gitReadEnv, gitRoots, inCoworkClaudeConfig, isOwnersLauncherScope, launchRecoveryStore, launchSidecarTarget,
  mainCheckoutRoot, QUIT_LIST_WAIT_MS,
  storeSidecarTarget,
  quitAskAgents, sumKeptOnQuit, readPtyHostMessage, parsePlanRestartRequest, pushQueuedStart, pushSendQueue, readQueuedStartOptions, registerFactoryLaunchHandlers, registerFactoryLaunchIpc,
  registerFactoryQueuedStartHandler,
  parsePicksRestartRequest, registerFactoryPicksRestartHandler, registerFactoryPlanRestartHandler, registerFactorySendQueueHandlers, registerFactoryResumeHandlers, registerFactoryTrayHandler, registerFactoryTrayReopenHandlers,
  registerFactoryTrayRetryHandler,
  spelledRealpath, stopsEndingResumes,
  type RestoreCards,
} from './launch-wiring';
import { findTrustRoots, trustedRoots, trustRoot, type TrustRootDeps } from './claude-trust';
import type { PlanRestartService } from './plan-restart';
import { FACTORY_API_VERSION_PATH, type RestorableTabsResult } from './launch-client';
import type { TrayRetrier, TraySender, TrayTyping } from './tray-send';
import type { TrayReopenChecker, TrayReopener } from './tray-reopen';
import { createSendQueue, type SendQueue } from './send-queue';
import type { TypingTerminal } from './launcher';
import type { SendQueueSnapshot, SendTypeOutcome, SendTypeRequest } from '../../shared/factory-send-queue';
import { settingsPredateStart } from './session-files';
import { readFactoryMemory } from './memory-reading';
import type { ConfigFiles } from './permission-keys';
import { readPermissionReading } from './permission-reading';
import type { PermissionReadRequest } from '../../shared/factory-permission';

/* The real permission reader over injected files, so no test reads the real home. */
function permissionReaderOver(files: Readonly<Record<string, string>>) {
  const config: ConfigFiles = {
    async readText(file) {
      if (Object.hasOwn(files, file)) return files[file];
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
  };
  return vi.fn((request: PermissionReadRequest) => readPermissionReading(request, {
    env: { HOME: '/Users/tester', PATH: '/usr/bin' }, homeDir: '/nonexistent-home', managedDir: '/managed',
    mainCheckoutRoot: async () => null, files: config,
    readGitBlob: async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
  }));
}

const PERMISSION_SENTINEL = 'Bash(echo cowork-sentinel-4417)';

beforeEach(() => {
  electron.handlers.clear();
  vi.mocked(readFactoryMemory).mockClear();
  Object.assign(server, {
    owner: 'a1', orgId: 'org1', storeRoot: '/org1', running: true, trust: 'protected', generation: 'secret-1', runningOwner: 'a1', runningStoreRoot: '/org1',
  });
});

describe('Factory terminal write receipts', () => {
  it('waits for its own PTY receipt and releases listeners on acknowledgement, timeout, exit or refusal', async () => {
    vi.useFakeTimers();
    try {
      const child = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
      vi.mocked(utilityProcess.fork).mockReturnValue(child as unknown as Electron.UtilityProcess);
      const host = forkFactoryPtyHost();
      const acknowledged = host.writeWithReceipt('fix the \x1b[200~intro');
      const request = child.postMessage.mock.calls[0][0];
      expect(request).toMatchObject({ type: 'write', data: 'fix the \x1b[200~intro' });
      expect(request.expiresAt).toBe(Date.now() + 10_000);
      child.emit('message', { type: 'write-receipt', receiptId: 'other', writtenAt: false });
      expect(child.listenerCount('message')).toBe(1);
      const writtenAt = new Date().toISOString();
      child.emit('message', { type: 'write-receipt', receiptId: request.receiptId, writtenAt });
      await expect(acknowledged).resolves.toEqual({ writtenAt });
      const unanswered = host.writeWithReceipt('\x03');
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(unanswered).resolves.toBe('unknown');
      const lost = host.writeWithReceipt('\r');
      child.emit('exit', 1);
      await expect(lost).resolves.toBe('unknown');
      child.postMessage.mockImplementationOnce(() => { throw new Error('host closed'); });
      await expect(host.writeWithReceipt('\x1b')).resolves.toBe(false);
      expect(child.listenerCount('message')).toBe(0);
      expect(child.listenerCount('exit')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Factory terminal screen reads', () => {
  it('asks the host to mirror the screen, waits for its own answer, reads only a well-formed screen, and names why none came', async () => {
    vi.useFakeTimers();
    try {
      const child = Object.assign(new EventEmitter(), { postMessage: vi.fn() });
      vi.mocked(utilityProcess.fork).mockReturnValue(child as unknown as Electron.UtilityProcess);
      const host = forkFactoryPtyHost();
      host.start({ harness: 'claude_code', cliPath: '/bin/claude', args: ['--x'], cwd: '/w', env: {}, cols: 100, rows: 30 });
      expect(child.postMessage.mock.calls[0][0]).toMatchObject({ type: 'start', screen: 'claude_code' });
      const screen = { cols: 2, rows: [[{ text: '❯ ', dim: false }]] };
      const answered = host.readScreen();
      const request = child.postMessage.mock.calls[1][0];
      expect(request).toEqual({ type: 'screen', requestId: expect.any(String) });
      child.emit('message', { type: 'screen', requestId: 'other', screen });
      child.emit('message', { type: 'write-receipt', requestId: request.requestId, writtenAt: false });
      expect(child.listenerCount('message')).toBe(1);
      child.emit('message', { type: 'screen', requestId: request.requestId, screen });
      await expect(answered).resolves.toEqual({ kind: 'read', screen });
      const malformed = host.readScreen();
      child.emit('message', { type: 'screen', requestId: child.postMessage.mock.calls[2][0].requestId, screen: { cols: 2, rows: [[{ text: 1 }]] } });
      await expect(malformed).resolves.toEqual({ kind: 'unread', reason: 'no_mirror' });
      const dropped = host.readScreen();
      child.emit('message', { type: 'screen', requestId: child.postMessage.mock.calls[3][0].requestId, screen: null, unread: 'mirror_dropped' });
      await expect(dropped).resolves.toEqual({ kind: 'unread', reason: 'mirror_dropped' });
      const unanswered = host.readScreen();
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(unanswered).resolves.toEqual({ kind: 'unread', reason: 'timeout' });
      const lost = host.readScreen();
      child.emit('exit', 1);
      await expect(lost).resolves.toEqual({ kind: 'unread', reason: 'host_gone' });
      child.postMessage.mockImplementationOnce(() => { throw new Error('host closed'); });
      await expect(host.readScreen()).resolves.toEqual({ kind: 'unread', reason: 'host_gone' });
      expect(child.listenerCount('message')).toBe(0);
      expect(child.listenerCount('exit')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('launchSidecarTarget', () => {
  it('names the protected sidecar with the bearer and the app secret', () => {
    expect(launchSidecarTarget()).toEqual({
      origin: 'http://127.0.0.1:47311',
      headers: { Authorization: 'Bearer bearer-1', 'X-Cowork-App-Secret': 'secret-1' },
      generation: 'secret-1',
    });
  });

  it.each([
    ['not protected', { trust: 'unverified' }],
    ['not running', { running: false }],
    ['without a secret', { generation: null }],
  ])('is null for a sidecar %s', (_case, state) => {
    Object.assign(server, state);
    expect(launchSidecarTarget()).toBeNull();
  });
});

/* A drain at a sign-in after a lapsed session runs once the account record
   names the next account: it reaches the store its items belong to through
   the sidecar that still serves it. */
describe('storeSidecarTarget', () => {
  const STORE_A = JSON.stringify(['a1', 'org1', '/org1']);

  it('names the running sidecar for the store it serves, though the account record names another', () => {
    Object.assign(server, { owner: 'b1', orgId: 'org2', storeRoot: '/org2' });
    expect(storeSidecarTarget(STORE_A)).toEqual({
      origin: 'http://127.0.0.1:47311',
      headers: { Authorization: 'Bearer bearer-1', 'X-Cowork-App-Secret': 'secret-1' },
      generation: 'secret-1',
    });
    expect(storeSidecarTarget(JSON.stringify(['b1', 'org2', '/org2']))).toBeNull();
  });

  it.each<[string, string | null, Partial<typeof server>]>([
    ['another owner', JSON.stringify(['b1', 'org1', '/org1']), {}],
    ['another store', JSON.stringify(['a1', 'org2', '/org2']), {}],
    ['no store', null, {}],
    ['a key that does not read', 'a1:/org1', {}],
    ['a sidecar that is not protected', STORE_A, { trust: 'unverified' }],
    ['no running sidecar', STORE_A, { running: false }],
    ['a sidecar without a secret', STORE_A, { generation: null }],
  ])('is null for %s', (_case, scope, state) => {
    Object.assign(server, state);
    expect(storeSidecarTarget(scope)).toBeNull();
  });
});

describe('the stopped agent resume IPC', () => {
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;

  it('accepts a preview and confirmation from the current top frame alone', async () => {
    let current = true;
    const resume = { replaceCoordinator: vi.fn(async () => ({ ok: true as const })), previewStoppedAgent: vi.fn(async () => null), continueStoppedAgent: vi.fn(async () => ({ ok: true as const })), typeWhenReady: vi.fn(async () => false), reopenTarget: vi.fn(async () => ({ kind: 'failed' as const })), cancelForStopAll: vi.fn() };
    registerFactoryResumeHandlers(resume, () => window, () => current);
    const preview = electron.handlers.get(IPC.FACTORY_RESUME_PREVIEW)!;
    const confirm = electron.handlers.get(IPC.FACTORY_RESUME_CONTINUE)!;
    const prompt = electron.handlers.get(IPC.FACTORY_COORDINATOR_PROMPT)!;
    const replacement = electron.handlers.get(IPC.FACTORY_COORDINATOR_REPLACE)!;
    const choice = { ask_id: 'a', project_id: 'p', start_line: 'Next step' };
    for (const senderFrame of [{ name: 'child' }, { name: 'preview' }, null]) {
      expect(await preview({ senderFrame }, 's')).toBeNull();
      expect(await prompt({ senderFrame }, 's', 'rev', 'Hello')).toEqual({ ok: false, reason: 'not_main_frame' });
      expect(await replacement({ senderFrame }, 's', 'rev', [], choice)).toEqual({ ok: false, reason: 'not_main_frame' });
      expect(await confirm({ senderFrame }, 's', 'rev', [])).toEqual({ ok: false, reason: 'not_main_frame' });
    }
    expect(await replacement({ senderFrame: top }, 's', 'rev', [], { ...choice, ask_id: '' })).toEqual({ ok: false, reason: 'stale' });
    const replace = (launch: unknown) => replacement({ senderFrame: top }, 's', 'rev', [], { ...choice, launch });
    expect(await replace({ harness: 'codex_tab', acknowledgedWarnings: ['unseen'] })).toEqual({ ok: false, reason: 'stale' });
    expect(await replace({ harness: 'claude_code', codexCheckouts: [] })).toEqual({ ok: false, reason: 'stale' });
    expect(resume.replaceCoordinator).not.toHaveBeenCalled();
    const checkout = { path: '~/repo', baseRef: null, includeCopy: false };
    expect(await replace({ harness: 'codex_tab', codexCheckouts: [checkout] })).toEqual({ ok: true });
    expect(resume.replaceCoordinator).toHaveBeenCalledWith('s', 'rev', [], { ...choice,
      launch: { harness: 'codex_tab', codexCheckouts: [{ ...checkout, path: path.join(os.homedir(), 'repo') }] },
    });
    expect(await prompt({ senderFrame: top }, 's', 'rev', {})).toEqual({ ok: false, reason: 'stale' });
    current = false;
    expect(await confirm({ senderFrame: top }, 's', 'rev', [])).toEqual({ ok: false, reason: 'not_main_frame' });
    current = true;
    expect(await confirm({ senderFrame: top }, 's', 'rev', [{ session_id: 's', markdown: 42 }])).toMatchObject({ reason: 'stale' });
    expect(resume.continueStoppedAgent).not.toHaveBeenCalled();
    expect(resume.previewStoppedAgent).not.toHaveBeenCalled();
    await preview({ senderFrame: top }, 's');
    expect(resume.previewStoppedAgent).toHaveBeenCalledExactlyOnceWith('s');
    expect(await confirm({ senderFrame: top }, 's', 'rev', [])).toEqual({ ok: true });
    expect(resume.continueStoppedAgent).toHaveBeenCalledExactlyOnceWith('s', 'rev', [], undefined, false);
    expect(await confirm({ senderFrame: top }, 's', 'rev', [], 'true')).toMatchObject({ reason: 'stale' });
    expect(await confirm({ senderFrame: top }, 's', 'rev', [], true)).toEqual({ ok: true });
    expect(resume.continueStoppedAgent).toHaveBeenLastCalledWith('s', 'rev', [], undefined, true);
  });
});

describe("the plan restart IPC", () => {
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const SESSION_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
  const request = { sessionId: SESSION_ID, launchSeq: 41, effort: 'high', ultracode: false };

  function call(event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(IPC.FACTORY_PLAN_RESTART);
    if (!handler) throw new Error('no plan restart handler');
    return handler(event, ...args);
  }

  it("is registered with the launch IPC, at setupIPC's hook", () => {
    registerFactoryLaunchIpc(() => null);
    expect(electron.handlers.has(IPC.FACTORY_PLAN_RESTART)).toBe(true);
  });

  it("hands a well-formed request from the main window's top frame on, and refuses any other", async () => {
    const restart: PlanRestartService = { request: vi.fn(async () => ({ kind: 'restarted' as const })), heldGoStarted: vi.fn() };
    let current = true;
    registerFactoryPlanRestartHandler(restart, () => window, () => current);
    expect(await call({ senderFrame: top }, request)).toEqual({ kind: 'restarted' });
    /* Only the agent, its launch and the restart's picks reach the restart, whatever else the window sends. */
    expect(await call({ senderFrame: top }, { ...request, launchSeq: 44, note: 'Run the migration first.' })).toEqual({ kind: 'restarted' });
    expect(restart.request).toHaveBeenNthCalledWith(1, request);
    expect(restart.request).toHaveBeenNthCalledWith(2, { sessionId: SESSION_ID, launchSeq: 44, effort: 'high', ultracode: false });
    for (const bad of [null, 'restart', { ...request, sessionId: 'build-12' }, { launchSeq: 41 }, { sessionId: SESSION_ID }, { ...request, launchSeq: 0 },
      { ...request, launchSeq: '41' }, { ...request, launchSeq: 41.5 }, { ...request, launchSeq: null },
      { sessionId: SESSION_ID, launchSeq: 41 }, { ...request, effort: 'ultra' }, { ...request, ultracode: 'off' }]) {
      expect(parsePlanRestartRequest(bad)).toBeNull();
      expect(await call({ senderFrame: top }, bad)).toEqual({ kind: 'refused' });
    }
    expect(await call({ senderFrame: { name: 'frame' } }, request)).toEqual({ kind: 'refused' });
    current = false;
    expect(await call({ senderFrame: top }, request)).toEqual({ kind: 'refused' });
    expect(restart.request).toHaveBeenCalledTimes(2);
  });
});

describe('the queued Starts', () => {
  const top = { name: 'top' };
  const QUEUED_AT = '2026-12-30T15:04:05.123456+00:00';
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const call = (event: object, ...args: unknown[]) => electron.handlers.get(IPC.FACTORY_QUEUED_START_CANCEL)!(event, ...args);
  const row: ReadyQueuedStart = {
    ask_id: 'ask_1', queued_at: QUEUED_AT, project_id: 'proj_alpha', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f', work_kind: 'feature',
    flow_agent: 'review', part_label: null,
    answer: { decision: 'start', opened_seq: 7, pick: { harness: 'codex_tab', model: null, effort: null, ultracode: false }, memory_level: null },
    accepted: {
      acknowledged_warnings: [], skill_warning_revision: null, check_context: null,
      codex_checkouts: [{ path: '~/src/repo', baseRef: 'main', includeCopy: true }],
    },
    branch_name: null, ui_locale: 'en', expected_holder: '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
  };

  it("hands a Cancel from the main window's top frame on, and refuses any other caller or argument", async () => {
    const starter = { cancel: vi.fn(async () => ({ ok: false as const, reason: 'began' as const })) };
    let current = true;
    registerFactoryQueuedStartHandler(starter, () => window, () => current);
    expect(await call({ senderFrame: top }, 'ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'began' });
    expect(starter.cancel).toHaveBeenCalledExactlyOnceWith('ask_1', QUEUED_AT);
    for (const args of [[], ['ask_1'], ['', QUEUED_AT], [7, QUEUED_AT], ['ask_1', null], ['ask_1', 'yesterday'], ['ask_1', QUEUED_AT + ' '.repeat(64)]]) {
      expect(await call({ senderFrame: top }, ...args)).toEqual({ ok: false, reason: 'failed' });
    }
    expect(await call({ senderFrame: { name: 'frame' } }, 'ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'failed' });
    current = false;
    expect(await call({ senderFrame: top }, 'ask_1', QUEUED_AT)).toEqual({ ok: false, reason: 'failed' });
    expect(starter.cancel).toHaveBeenCalledOnce();
  });

  it('pushes a change to the main window while its document belongs to the current store', () => {
    const sent: unknown[][] = [];
    const bound = { isDestroyed: () => false, webContents: { send: (...args: unknown[]) => { sent.push(args); } } } as unknown as BrowserWindow;
    const change = { askId: 'ask_1', phase: 'began', refusal: null } as const;
    let access = true;
    const push = pushQueuedStart(() => bound, () => access);
    push(change);
    access = false;
    push(change);
    pushQueuedStart(() => null, () => true)(change);
    expect(sent).toEqual([[IPC.FACTORY_QUEUED_START_CHANGED, change]]);
  });

  it("reads a listed click's options as the window's own, with its checkouts expanded, and none that don't pass the same check", () => {
    expect(readQueuedStartOptions(row)).toMatchObject({
      expectedOpenedSeq: 7, harness: 'codex_tab', uiLocale: 'en', codexCheckouts: [{ path: path.join(os.homedir(), 'src/repo'), baseRef: 'main', includeCopy: true }],
    });
    for (const bad of [{ ...row, work_item_id: 'wi_3' }, { ...row, expected_holder: '..' },
      { ...row, accepted: { ...row.accepted, codex_checkouts: [{ path: '../repo', baseRef: null, includeCopy: false }] } },
      { ...row, accepted: { ...row.accepted, skill_warning_revision: 'newer' } }]) {
      expect(readQueuedStartOptions(bad)).toBeNull();
    }
  });

  it('starts one agent for a queued Start whose page loads again during the launch, and aborts nothing', async () => {
    /* A generation of its own, since the markers are read once for each. */
    server.generation = 'queued-starts';
    let navigate!: () => void;
    const bound = { ...window, webContents: { mainFrame: top, send: vi.fn(), on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    let ready: readonly ReadyQueuedStart[] = [row];
    let reads = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === FACTORY_API_VERSION_PATH) return Response.json({ factory_api_markers: [QUEUED_START_MARKER] });
      if (pathname !== QUEUED_STARTS_PATH) return new Response(null, { status: 404 });
      reads += 1;
      return Response.json({ ready, waiting: 0 });
    }));
    try {
      registerFactoryLaunchIpc(() => bound);
      if (!wiring.launcher) throw new Error('the app launcher was not built');
      let finish!: (result: LaunchResult) => void;
      const launchQueued = vi.spyOn(wiring.launcher, 'launchQueued').mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      bindFactoryLaunchDocument(bound);
      await vi.waitFor(() => expect(launchQueued).toHaveBeenCalledOnce());
      const before = reads;
      navigate();
      await vi.waitFor(() => expect(reads).toBeGreaterThan(before));
      await new Promise((resolve) => { setTimeout(resolve, 10); });
      expect(launchQueued).toHaveBeenCalledOnce();
      expect(launchQueued.mock.calls[0][2].signal.aborted).toBe(false);
      ready = [];
      finish({ ok: true, agent: { sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000002' } } as LaunchResult);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
});

describe('the restart for saved picks IPC', () => {
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const request = { sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001', launchSeq: 41, now: false };
  const call = (event: object, value: unknown) => electron.handlers.get(IPC.FACTORY_PICKS_RESTART)!(event, value);

  it("is registered with the launch IPC, at setupIPC's hook", () => {
    registerFactoryLaunchIpc(() => null);
    expect(electron.handlers.has(IPC.FACTORY_PICKS_RESTART)).toBe(true);
  });

  it("hands a well-formed request from the main window's top frame on, and refuses any other", async () => {
    const restart = { request: vi.fn(async () => ({ kind: 'held' as const, reason: 'unsent_text' as const })) };
    let current = true;
    registerFactoryPicksRestartHandler(restart, () => window, () => current);
    expect(await call({ senderFrame: top }, { ...request, model: 'claude-opus-5-5' })).toEqual({ kind: 'held', reason: 'unsent_text' });
    expect(restart.request).toHaveBeenCalledExactlyOnceWith(request);
    for (const bad of [null, 'restart', { ...request, sessionId: 'build-12' }, { ...request, launchSeq: 0 }, { ...request, launchSeq: '41' }, { ...request, now: 'yes' }, { sessionId: request.sessionId, launchSeq: 41 }]) {
      expect(parsePicksRestartRequest(bad)).toBeNull();
      expect(await call({ senderFrame: top }, bad)).toEqual({ kind: 'refused' });
    }
    expect(await call({ senderFrame: { name: 'frame' } }, request)).toEqual({ kind: 'refused' });
    current = false;
    expect(await call({ senderFrame: top }, request)).toEqual({ kind: 'refused' });
    expect(restart.request).toHaveBeenCalledOnce();
  });
});

describe('the tray send IPC', () => {
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const fromTop = { senderFrame: top };
  const request = { pageId: 'pg_1', notes: [{ note_id: 'tn_1', resolved_version: 3, line: 12, number: 1 }], sendAnyway: false };
  const typed: TraySendOutcome = { kind: 'typed', sendId: 'ts_1', agentName: 'start-work-12', state: 'typed' };

  function call(event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(IPC.FACTORY_TRAY_SEND);
    if (!handler) throw new Error('no tray send handler');
    return handler(event, ...args);
  }

  it("is registered with the launch IPC, at setupIPC's hook", () => {
    registerFactoryLaunchIpc(() => null);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_SEND)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_RETRY)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_TRANSFER)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_ANTON_RECEIPT)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_REOPEN)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_TRAY_REOPEN_SEND)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_LAUNCH)).toBe(true);
  });

  it("sends a well-formed request from the main window's top frame", async () => {
    const send = vi.fn<TraySender>(async () => typed);
    registerFactoryTrayHandler(send, () => window, () => true);
    expect(await call(fromTop, request)).toEqual(typed);
    expect(send).toHaveBeenCalledWith(request);
  });

  it('answers not_main_frame for a subframe, the preview, a gone frame, no window or an expired store', async () => {
    const send = vi.fn<TraySender>(async () => typed);
    let access = true;
    let current: BrowserWindow | null = window;
    registerFactoryTrayHandler(send, () => current, () => access);
    for (const frame of [{ senderFrame: { name: 'child' } }, { senderFrame: { name: 'preview' } }, { senderFrame: null }]) {
      expect(await call(frame, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    }
    access = false;
    expect(await call(fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    access = true;
    current = null;
    expect(await call(fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    expect(send).not.toHaveBeenCalled();
  });

  it('answers unavailable for a malformed request and sends nothing', async () => {
    const send = vi.fn<TraySender>(async () => typed);
    registerFactoryTrayHandler(send, () => window, () => true);
    for (const args of [[], [null], [{ ...request, notes: [] }], [{ ...request, sendAnyway: 1 }], [{ ...request, pageId: 7 }]]) {
      expect(await call(fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
    }
    expect(send).not.toHaveBeenCalled();
  });

  it('gives a document that navigated while the send ran no outcome', async () => {
    let navigate!: () => void;
    let finish!: (outcome: TraySendOutcome) => void;
    const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    registerFactoryTrayHandler(() => new Promise((resolve) => { finish = resolve; }), () => bound);
    const outcome = call(fromTop, request);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    navigate();
    finish(typed);
    expect(await outcome).toEqual({ kind: 'failed', failure: 'not_main_frame' });
  });

  describe("a Sent row's Retry", () => {
    const retryRequest = { sendId: 'ts_1', sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001', pageId: 'pg_1', noteCount: 1, notes: [] };
    const retryCall = (event: object, ...args: unknown[]) => {
      const handler = electron.handlers.get(IPC.FACTORY_TRAY_RETRY);
      if (!handler) throw new Error('no tray retry handler');
      return handler(event, ...args);
    };

    it("retries a well-formed request from the main window's top frame, and answers not_retryable through", async () => {
      const retry = vi.fn<TrayRetrier>(async () => typed);
      registerFactoryTrayRetryHandler(retry, () => window, () => true);
      expect(await retryCall(fromTop, retryRequest)).toEqual(typed);
      expect(retry).toHaveBeenCalledWith(retryRequest);
      retry.mockResolvedValueOnce({ kind: 'not_retryable' });
      expect(await retryCall(fromTop, retryRequest)).toEqual({ kind: 'not_retryable' });
    });

    it('answers not_main_frame for a subframe and unavailable for a malformed request, and retries nothing', async () => {
      const retry = vi.fn<TrayRetrier>(async () => typed);
      registerFactoryTrayRetryHandler(retry, () => window, () => true);
      expect(await retryCall({ senderFrame: { name: 'child' } }, retryRequest)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
      for (const args of [[], [{ ...retryRequest, sendId: '' }], [{ ...retryRequest, sessionId: 'x' }], [{ ...retryRequest, noteCount: 0 }]]) {
        expect(await retryCall(fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
      }
      expect(retry).not.toHaveBeenCalled();
    });

    it('answers not_main_frame for an expired store or no window, and retries nothing', async () => {
      const retry = vi.fn<TrayRetrier>(async () => typed);
      let access = false;
      let current: BrowserWindow | null = window;
      registerFactoryTrayRetryHandler(retry, () => current, () => access);
      expect(await retryCall(fromTop, retryRequest)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
      access = true;
      current = null;
      expect(await retryCall(fromTop, retryRequest)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
      expect(retry).not.toHaveBeenCalled();
    });

    it('gives a document that navigated while the retry ran no outcome', async () => {
      let navigate!: () => void;
      let finish!: (outcome: TraySendOutcome) => void;
      const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
      bindFactoryLaunchDocument(bound);
      registerFactoryTrayRetryHandler(() => new Promise((resolve) => { finish = resolve; }), () => bound);
      const outcome = retryCall(fromTop, retryRequest);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      navigate();
      finish(typed);
      expect(await outcome).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    });
  });

  describe("a Proposed send's Reopen", () => {
    const SESSION_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
    /* The note the reader found again at the Reopen, which both requests carry. */
    const notes = [{ note_id: 'tn_1', resolved_version: 3, line: 12 }];
    const reopenRequest = { harness: 'claude_code', sendId: 'ts_1', sessionId: SESSION_ID, pageId: 'pg_1', noteCount: 1, notes, launchSeq: 41 } as const;
    const sendRequest = { harness: 'anton', sendId: 'ts_1', sessionId: SESSION_ID, pageId: 'pg_1', noteCount: 1, notes } as const;
    const invoke = (channel: string) => (event: object, ...args: unknown[]) => {
      const handler = electron.handlers.get(channel);
      if (!handler) throw new Error(`no ${channel} handler`);
      return handler(event, ...args);
    };
    const checkRequest = { harness: 'codex_tab', sessionId: SESSION_ID, launchSeq: 41 } as const;
    const unchecked = { kind: 'not_reopened', reason: 'unavailable' };
    function registered(current: () => BrowserWindow | null = () => window, access: (window: BrowserWindow) => boolean = () => true) {
      const reopen = vi.fn<TrayReopener>(async () => ({ kind: 'reopened' }));
      const check = vi.fn<TrayReopenChecker>(async () => ({ kind: 'checked' }));
      const reopenSend = vi.fn<TrayTyping['reopenSend']>(async () => typed);
      registerFactoryTrayReopenHandlers({ check, reopen }, reopenSend, current, access);
      return { reopen, check, reopenSend };
    }
    const channels = [[IPC.FACTORY_TRAY_REOPEN, reopenRequest], [IPC.FACTORY_TRAY_REOPEN_SEND, sendRequest]] as const;

    it("reopens and sends a well-formed request from the main window's top frame, and answers a reopen refusal through", async () => {
      const { reopen, reopenSend } = registered();
      expect(await invoke(IPC.FACTORY_TRAY_REOPEN)(fromTop, reopenRequest)).toEqual({ kind: 'reopened' });
      expect(reopen).toHaveBeenCalledWith(reopenRequest);
      expect(await invoke(IPC.FACTORY_TRAY_REOPEN_SEND)(fromTop, { ...sendRequest, extra: 1 })).toEqual(typed);
      expect(reopenSend).toHaveBeenCalledWith(sendRequest);
      reopenSend.mockResolvedValueOnce({ kind: 'reopen_refused', reason: 'go_used' });
      expect(await invoke(IPC.FACTORY_TRAY_REOPEN_SEND)(fromTop, sendRequest)).toEqual({ kind: 'reopen_refused', reason: 'go_used' });
    });

    it('answers not_main_frame for a subframe and unavailable for a malformed request, and reopens and sends nothing', async () => {
      const { reopen, reopenSend } = registered();
      for (const channel of [IPC.FACTORY_TRAY_REOPEN, IPC.FACTORY_TRAY_REOPEN_SEND]) {
        expect(await invoke(channel)({ senderFrame: { name: 'child' } }, reopenRequest)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
        expect(await invoke(channel)({ senderFrame: null }, reopenRequest)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
      }
      for (const args of [[], [{ ...reopenRequest, harness: 'anton' }], [{ ...reopenRequest, launchSeq: 0 }], [{ ...reopenRequest, sessionId: 'x' }],
        [{ ...reopenRequest, notes: undefined }]]) {
        expect(await invoke(IPC.FACTORY_TRAY_REOPEN)(fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
      }
      for (const args of [[], [{ ...sendRequest, harness: 'terminal' }], [{ ...sendRequest, noteCount: 0 }], [{ ...sendRequest, notes: [{ note_id: 'tn_1' }] }]]) {
        expect(await invoke(IPC.FACTORY_TRAY_REOPEN_SEND)(fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
      }
      expect(reopen).not.toHaveBeenCalled();
      expect(reopenSend).not.toHaveBeenCalled();
    });

    it('answers not_main_frame for an expired store or no window, and reopens and sends nothing', async () => {
      let access = false;
      let current: BrowserWindow | null = window;
      const { reopen, reopenSend } = registered(() => current, () => access);
      for (const [channel, request] of channels) {
        access = false;
        current = window;
        expect(await invoke(channel)(fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
        access = true;
        current = null;
        expect(await invoke(channel)(fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
      }
      expect(reopen).not.toHaveBeenCalled();
      expect(reopenSend).not.toHaveBeenCalled();
    });

    it.each(channels)('gives a document that navigated while %s ran no outcome', async (channel, request) => {
      let navigate!: () => void;
      let finish!: (outcome: TraySendOutcome) => void;
      const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
      bindFactoryLaunchDocument(bound);
      const pending = () => new Promise<TraySendOutcome>((resolve) => { finish = resolve; });
      registerFactoryTrayReopenHandlers({ check: async () => ({ kind: 'checked' }), reopen: pending }, pending, () => bound);
      const outcome = invoke(channel)(fromTop, request);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      navigate();
      finish(typed);
      expect(await outcome).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    });

    it("checks a well-formed request from the main window's top frame, with no send, page or notes, and answers what the check found", async () => {
      const { check, reopen, reopenSend } = registered();
      expect(await invoke(IPC.FACTORY_TRAY_REOPEN_CHECK)(fromTop, { ...checkRequest, sendId: 'ts_1', notes: [] })).toEqual({ kind: 'checked' });
      expect(check).toHaveBeenCalledExactlyOnceWith(checkRequest);
      check.mockResolvedValueOnce({ kind: 'transcript_missing' });
      expect(await invoke(IPC.FACTORY_TRAY_REOPEN_CHECK)(fromTop, checkRequest)).toEqual({ kind: 'transcript_missing' });
      expect(reopen).not.toHaveBeenCalled();
      expect(reopenSend).not.toHaveBeenCalled();
    });

    it('answers a check from a subframe, an expired store, no window or a malformed request as unavailable, and checks nothing', async () => {
      let access = true;
      let current: BrowserWindow | null = window;
      const { check } = registered(() => current, () => access);
      const call = invoke(IPC.FACTORY_TRAY_REOPEN_CHECK);
      expect(await call({ senderFrame: { name: 'child' } }, checkRequest)).toEqual(unchecked);
      expect(await call({ senderFrame: null }, checkRequest)).toEqual(unchecked);
      for (const args of [[], [{ ...checkRequest, harness: 'anton' }], [{ ...checkRequest, launchSeq: 0 }], [{ ...checkRequest, sessionId: 'x' }]]) {
        expect(await call(fromTop, ...args)).toEqual(unchecked);
      }
      access = false;
      expect(await call(fromTop, checkRequest)).toEqual(unchecked);
      access = true;
      current = null;
      expect(await call(fromTop, checkRequest)).toEqual(unchecked);
      expect(check).not.toHaveBeenCalled();
    });

    it('gives a document that navigated while the check ran no outcome, so the window records no go', async () => {
      let navigate!: () => void;
      let finish!: (outcome: TrayReopenCheckOutcome) => void;
      const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
      bindFactoryLaunchDocument(bound);
      const check = () => new Promise<TrayReopenCheckOutcome>((resolve) => { finish = resolve; });
      registerFactoryTrayReopenHandlers({ check, reopen: vi.fn<TrayReopener>() }, vi.fn<TrayTyping['reopenSend']>(), () => bound);
      const outcome = invoke(IPC.FACTORY_TRAY_REOPEN_CHECK)(fromTop, checkRequest);
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
      navigate();
      finish({ kind: 'checked' });
      expect(await outcome).toEqual(unchecked);
    });
  });
});

describe('the send queue IPC', () => {
  const top = { name: 'top' };
  const sent: Array<[string, unknown]> = [];
  const window = {
    isDestroyed: () => false, webContents: { mainFrame: top, send: (channel: string, payload: unknown) => { sent.push([channel, payload]); } },
  } as unknown as BrowserWindow;
  const fromTop = { senderFrame: top };
  const SESSION_ID = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
  const RECORD = `rec_${'a'.repeat(32)}`;
  const request: SendTypeRequest = { sessionId: SESSION_ID, box: 'chat_view', text: 'run the tests again' };
  const snapshot: SendQueueSnapshot = {
    queues: [{ sessionId: SESSION_ID, agentName: 'build-7', items: [{
      kind: 'text', id: RECORD, sessionId: SESSION_ID, agentName: 'build-7', box: 'chat_view', text: 'hi', reason: 'needs_you', queuedAt: '2026-12-09T15:00:00.000Z',
    }] }],
    returned: [],
  };

  function fakeQueue() {
    return {
      type: vi.fn<SendQueue['type']>(async () => ({ kind: 'typed', id: RECORD, agentName: 'build-7', state: 'typed' })),
      act: vi.fn<SendQueue['act']>(async () => ({ kind: 'removed', text: 'hi' })),
      snapshot: vi.fn<SendQueue['snapshot']>(() => snapshot),
    };
  }

  function call(channel: string, event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(event, ...args);
  }

  it("is registered with the launch IPC, at setupIPC's hook", () => {
    registerFactoryLaunchIpc(() => null);
    for (const channel of [IPC.FACTORY_SEND_TYPE, IPC.FACTORY_SEND_QUEUE_ACT, IPC.FACTORY_SEND_QUEUE_SNAPSHOT]) {
      expect(electron.handlers.has(channel)).toBe(true);
    }
  });

  it("types, acts and reads for the main window's top frame", async () => {
    const queue = fakeQueue();
    registerFactorySendQueueHandlers(queue, () => window, () => true);
    expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, { ...request, extra: 1 })).toEqual({ kind: 'typed', id: RECORD, agentName: 'build-7', state: 'typed' });
    expect(queue.type).toHaveBeenCalledExactlyOnceWith(request);
    expect(await call(IPC.FACTORY_SEND_QUEUE_ACT, fromTop, { action: 'remove', id: RECORD })).toEqual({ kind: 'removed', text: 'hi' });
    expect(queue.act).toHaveBeenCalledExactlyOnceWith({ action: 'remove', id: RECORD });
    expect(await call(IPC.FACTORY_SEND_QUEUE_SNAPSHOT, fromTop)).toEqual(snapshot);
  });

  it('answers not_main_frame for a subframe, the preview, a gone frame, no window or an expired store, and types nothing', async () => {
    const queue = fakeQueue();
    let access = true;
    let current: BrowserWindow | null = window;
    registerFactorySendQueueHandlers(queue, () => current, () => access);
    const untrusted = async () => {
      for (const frame of [{ senderFrame: { name: 'child' } }, { senderFrame: { name: 'preview' } }, { senderFrame: null }]) {
        expect(await call(IPC.FACTORY_SEND_TYPE, frame, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
        expect(await call(IPC.FACTORY_SEND_QUEUE_ACT, frame, { action: 'send_now', id: RECORD })).toEqual({ kind: 'failed', failure: 'not_main_frame' });
        expect(await call(IPC.FACTORY_SEND_QUEUE_SNAPSHOT, frame)).toEqual({ queues: [], returned: [] });
      }
    };
    await untrusted();
    access = false;
    expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    access = true;
    current = null;
    expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, request)).toEqual({ kind: 'failed', failure: 'not_main_frame' });
    expect(await call(IPC.FACTORY_SEND_QUEUE_SNAPSHOT, fromTop)).toEqual({ queues: [], returned: [] });
    expect(queue.type).not.toHaveBeenCalled();
    expect(queue.act).not.toHaveBeenCalled();
    expect(queue.snapshot).not.toHaveBeenCalled();
  });

  it('accepts a mail delivery click only from the main document and supplies its fixed words', async () => {
    const queue = fakeQueue();
    registerFactorySendQueueHandlers(queue, () => window, () => true);
    const click = { sessionId: SESSION_ID, box: 'mail_delivery', mailBatchId: 'a'.repeat(64) };
    await expect(call(IPC.FACTORY_SEND_TYPE, { senderFrame: {} }, click)).resolves.toMatchObject({ failure: 'not_main_frame' });
    await expect(call(IPC.FACTORY_SEND_TYPE, fromTop, { ...click, text: 'some mail body' })).resolves.toMatchObject({ failure: 'unavailable' });
    expect(queue.type).not.toHaveBeenCalled();
    await call(IPC.FACTORY_SEND_TYPE, fromTop, click);
    expect(queue.type).toHaveBeenCalledExactlyOnceWith({ ...click, text: 'Read your new messages with mail_read.' });
  });

  it('answers unavailable for a malformed request or action, and passes nothing on', async () => {
    const queue = fakeQueue();
    registerFactorySendQueueHandlers(queue, () => window, () => true);
    for (const args of [[], [null], [{ ...request, sessionId: 'nope' }], [{ ...request, box: 'terminal' }], [{ ...request, text: 7 }]]) {
      expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
    }
    for (const args of [[], [{ action: 'type', id: RECORD }], [{ action: 'remove' }], [{ action: 'take_returned', id: 'ts_1' }]]) {
      expect(await call(IPC.FACTORY_SEND_QUEUE_ACT, fromTop, ...args)).toEqual({ kind: 'failed', failure: 'unavailable' });
    }
    expect(queue.type).not.toHaveBeenCalled();
    expect(queue.act).not.toHaveBeenCalled();
  });

  /* The app's queue reads the launcher for a tab with no terminal to type
     into: a Codex trust step's dialog, and an agent that comes back. */
  it("holds a message to a running Codex trust step with the step's dialog, through the app's own queue", async () => {
    const bound = { ...window, webContents: { ...window.webContents, mainFrame: top, on: vi.fn() } } as unknown as BrowserWindow;
    registerFactoryLaunchIpc(() => bound);
    bindFactoryLaunchDocument(bound);
    if (!wiring.launcher) throw new Error('the app launcher was not built');
    const comesBack = vi.spyOn(wiring.launcher, 'comesBack').mockReturnValue(true);
    const runsTrustStep = vi.spyOn(wiring.launcher, 'runsTrustStep').mockReturnValue(true);
    const writes: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      writes.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({
        record: { state: 'queued', reason: 'needs_you', agent_name: 'build-7', text: null },
        delivered: 'queued', harness: 'codex_tab', writer_state: null, asked_since_prompt: false, recent_prompts: [],
      }), { status: 200 });
    }));
    try {
      const held = await call(IPC.FACTORY_SEND_TYPE, fromTop, request) as Extract<SendTypeOutcome, { kind: 'queued' }>;
      expect(held).toMatchObject({ kind: 'queued', reason: 'needs_you', screen: 'dialog' });
      expect(writes).toEqual([expect.objectContaining({ state: 'queued', session_id: SESSION_ID, text: request.text, screen: null })]);
      runsTrustStep.mockReturnValue(false);
      comesBack.mockReturnValue(false);
      expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, request)).toEqual({ kind: 'refused', refusal: 'no_agent' });
      await call(IPC.FACTORY_SEND_QUEUE_ACT, fromTop, { action: 'remove', id: held.id });
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  /* The queue's own refusal: the IPC passes a command on, and the queue
     answers it before it records anything. */
  it("refuses a command through the real queue, and records and types nothing", async () => {
    const sidecar = { release: vi.fn(), deliver: vi.fn(), editNotes: vi.fn(), writeRecord: vi.fn(), takeRecord: vi.fn(), resolveRecord: vi.fn(), queuedSends: vi.fn(), recordWords: vi.fn() };
    const typing = { screen: vi.fn(), typeTray: vi.fn(), typeText: vi.fn() };
    const queue = createSendQueue({
      sidecar, storeSidecar: () => sidecar, typing, terminal: () => ({ harness: 'claude_code' }) as TypingTerminal, typesFixedLine: () => {}, comesBack: () => false, trustStep: () => false,
      readAgent: async () => null, clock: { now: () => 0, after: () => () => {}, wall: () => new Date(0) }, scope: () => 'scope',
      newRecordId: () => RECORD, newAttemptId: () => `ra_${'0'.repeat(32)}`, push: () => {},
    });
    registerFactorySendQueueHandlers(queue, () => window, () => true);
    for (const text of ['/clear', '!rm -rf build', '  /compact']) {
      expect(await call(IPC.FACTORY_SEND_TYPE, fromTop, { ...request, text })).toEqual({ kind: 'refused', refusal: 'command' });
    }
    expect(sidecar.writeRecord).not.toHaveBeenCalled();
    expect(typing.typeText).not.toHaveBeenCalled();
  });

  it('gives a document that navigated while the type ran no outcome', async () => {
    let navigate!: () => void;
    let finish!: (outcome: SendTypeOutcome) => void;
    const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    const queue = { ...fakeQueue(), type: vi.fn(() => new Promise<SendTypeOutcome>((resolve) => { finish = resolve; })) };
    registerFactorySendQueueHandlers(queue, () => bound);
    const outcome = call(IPC.FACTORY_SEND_TYPE, fromTop, request);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    navigate();
    finish({ kind: 'typed', id: RECORD, agentName: 'build-7', state: 'typed' });
    expect(await outcome).toEqual({ kind: 'failed', failure: 'not_main_frame' });
  });

  it('pushes the whole snapshot to the main window while its document belongs to the current store', () => {
    let access = true;
    sent.length = 0;
    const push = pushSendQueue(() => window, () => access);
    push(snapshot);
    access = false;
    push(snapshot);
    expect(sent).toEqual([[IPC.FACTORY_SEND_QUEUE_CHANGED, snapshot]]);
    pushSendQueue(() => null, () => true)(snapshot);
    expect(sent).toHaveLength(1);
  });

  /* Only the window's type IPC starts a text send: no sidecar route,
     stream event or preview frame reaches the queue's type. */
  it('starts a text send only from the type IPC', () => {
    const main = path.join(__dirname, '..');
    const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
    });
    const naming = (pattern: RegExp) => sources(main).filter((file) => pattern.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(main, file)).sort();
    expect(naming(/FACTORY_SEND_TYPE\b/)).toEqual(['factory/launch-wiring.ts', 'factory/preload-bridge.ts']);
    expect(naming(/createSendQueue\(/)).toEqual(['factory/launch-wiring.ts', 'factory/send-queue.ts']);
    const wiring = fs.readFileSync(path.join(main, 'factory', 'launch-wiring.ts'), 'utf8');
    expect(wiring.match(/\.type\(/g)).toHaveLength(1);
    expect(wiring.split('\n').find((line) => line.includes('.type('))).toMatch(/^\s*handleFromMainFrame\(trusted, mainWindow, IPC\.FACTORY_SEND_TYPE, readSendTypeRequest, /);
  });

  /* The other ways into the queue's typing, each from the exact files that
     call it: Send now and the other actions through the window's act IPC,
     a tray send's join through the window's tray IPC, and the release's
     typing from the queue alone. A new caller in a stream, hook or sidecar
     route handler fails here. */
  it("reaches the queue's actions, joins and typing only from the window's IPC and the queue itself", () => {
    const main = path.join(__dirname, '..');
    const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return sources(full);
      return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : [];
    });
    const naming = (pattern: RegExp) => sources(main).filter((file) => pattern.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(main, file)).sort();
    /* Any queue handle's act or join call, the module's `sendQueue?.` one
       included. */
    const ACT = /queue\??\.act\(/gi;
    const JOIN = /queue\??\.join\(/gi;
    for (const call of ['queue.act(', 'sendQueue?.act(', 'sendQueue.act(']) expect(call).toMatch(new RegExp(ACT.source, 'i'));
    for (const call of ['queue.join(', 'deps.queue.join(', 'sendQueue?.join(']) expect(call).toMatch(new RegExp(JOIN.source, 'i'));
    expect(naming(/FACTORY_SEND_QUEUE_ACT\b/)).toEqual(['factory/launch-wiring.ts', 'factory/preload-bridge.ts']);
    expect(naming(/FACTORY_TRAY_SEND\b/)).toEqual(['factory/launch-wiring.ts', 'factory/preload-bridge.ts']);
    expect(naming(new RegExp(ACT.source, 'i'))).toEqual(['factory/launch-wiring.ts']);
    expect(naming(new RegExp(JOIN.source, 'i'))).toEqual(['factory/launch-wiring.ts', 'factory/tray-send.ts']);
    expect(naming(/typing\.(typeTray|typeText)\(/)).toEqual(['factory/send-queue.ts']);
    expect(naming(/createTrayTyping\(/)).toEqual(['factory/launch-wiring.ts', 'factory/tray-send.ts']);
    expect(naming(/\bsendQueue\b/)).toEqual(['factory/launch-wiring.ts']);
    const wiring = fs.readFileSync(path.join(main, 'factory', 'launch-wiring.ts'), 'utf8');
    /* The act call sits in the act IPC's handler, and the join only in the
       tray typing's queue the tray IPC's sender uses. */
    expect([...wiring.matchAll(ACT)].map((match) => match[0])).toEqual(['queue.act(']);
    expect(wiring.split('\n').find((line) => line.includes('queue.act('))).toMatch(/^\s*handleFromMainFrame\(trusted, mainWindow, IPC\.FACTORY_SEND_QUEUE_ACT, readSendQueueAction, /);
    expect([...wiring.matchAll(JOIN)].map((match) => match[0])).toEqual(['queue.join(']);
    expect(wiring.match(/registerFactoryTrayHandler\(typing\.send,/g)).toHaveLength(1);
    /* tray-send.ts joins only a send the window's tray IPC made. */
    const tray = fs.readFileSync(path.join(main, 'factory', 'tray-send.ts'), 'utf8');
    const joins = [...tray.matchAll(JOIN)].map((match) => match.index);
    expect(joins).toHaveLength(2);
    for (const at of joins) {
      expect(at).toBeGreaterThan(tray.indexOf('async function joinInTurn('));
      expect(at).toBeLessThan(tray.indexOf('const send: TraySender'));
    }
  });

  /* A switch that drained the queues and then didn't happen keeps the same
     sidecar, whose ready hook never runs again: its failure step runs the
     start read, so the drained words come back in this run. */
  it("runs the send queue's start read when a switch fails after its drain", () => {
    const wiring = fs.readFileSync(path.join(__dirname, 'launch-wiring.ts'), 'utf8');
    const from = wiring.indexOf('export function restoreFactoryAgentsAgain(');
    const step = wiring.slice(from, wiring.indexOf('\n}\n', from));
    expect(from).toBeGreaterThan(0);
    expect(step).toContain('sendQueue?.startRead()');
  });
});

describe("the Chat's unsent text IPC", () => {
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const fromTop = { senderFrame: top };
  const SESSION_ID = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
  let root: string;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-draft-ipc-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function call(channel: string, event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(event, ...args);
  }

  it("is registered with the launch IPC, at setupIPC's hook", () => {
    registerFactoryLaunchIpc(() => null);
    expect(electron.handlers.has(IPC.FACTORY_CHAT_DRAFT_READ)).toBe(true);
    expect(electron.handlers.has(IPC.FACTORY_CHAT_DRAFT_WRITE)).toBe(true);
  });

  it("reads and writes for the main window's top frame, in the store it names", async () => {
    const store = new ChatDraftStore(() => root);
    registerFactoryChatDraftHandlers(store, () => window, () => false, () => true);
    expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, SESSION_ID)).toEqual({ kind: 'read', text: '' });
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, 'Run it again.')).toBe(true);
    expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, SESSION_ID)).toEqual({ kind: 'read', text: 'Run it again.' });
    expect(new ChatDraftStore(() => root).read(SESSION_ID)).toBe('Run it again.');
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, '')).toBe(true);
    expect(store.read(SESSION_ID)).toBe('');
  });

  it('answers failed to a subframe, the preview, a gone frame, no window or an expired store, and reads or writes nothing', async () => {
    const store = { read: vi.fn(() => 'kept'), write: vi.fn() };
    let access = true;
    let current: BrowserWindow | null = window;
    registerFactoryChatDraftHandlers(store, () => current, () => false, () => access);
    for (const frame of [{ senderFrame: { name: 'child' } }, { senderFrame: { name: 'preview' } }, { senderFrame: null }]) {
      expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, frame, SESSION_ID)).toEqual({ kind: 'failed' });
      expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, frame, SESSION_ID, 'x')).toBe(false);
    }
    access = false;
    expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, SESSION_ID)).toEqual({ kind: 'failed' });
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, 'x')).toBe(false);
    access = true;
    current = null;
    expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, SESSION_ID)).toEqual({ kind: 'failed' });
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, 'x')).toBe(false);
    expect(store.read).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
  });

  it('answers failed to a malformed call, and passes nothing on', async () => {
    const store = { read: vi.fn(() => ''), write: vi.fn() };
    registerFactoryChatDraftHandlers(store, () => window, () => false, () => true);
    for (const id of [undefined, 7, 'not-a-session', '../' + SESSION_ID]) {
      expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, id)).toEqual({ kind: 'failed' });
      expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, id, 'x')).toBe(false);
    }
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, { text: 'x' })).toBe(false);
    expect(store.read).not.toHaveBeenCalled();
    expect(store.write).not.toHaveBeenCalled();
  });

  /* The window holds its writes after a read that failed, so main's file
     keeps the words it couldn't read. Root reads a mode-000 file anyway. */
  it.skipIf(process.getuid?.() === 0)('answers failed when the file is there but unreadable, and leaves it as it was', async () => {
    const store = new ChatDraftStore(() => root);
    store.write(SESSION_ID, 'the words main kept');
    const file = path.join(root, 'factory-chat-drafts', SESSION_ID + '.json');
    const before = fs.readFileSync(file, 'utf8');
    registerFactoryChatDraftHandlers(store, () => window, () => false, () => true);
    fs.chmodSync(file, 0o000);
    try {
      expect(await call(IPC.FACTORY_CHAT_DRAFT_READ, fromTop, SESSION_ID)).toEqual({ kind: 'failed' });
    } finally {
      fs.chmodSync(file, 0o600);
    }
    expect(fs.readFileSync(file, 'utf8')).toBe(before);
  });

  it('keeps nothing for an agent this run saw end for good, nor once a write fails', async () => {
    const store = new ChatDraftStore(() => root);
    const ended = new Set<string>();
    registerFactoryChatDraftHandlers(store, () => window, (sessionId) => ended.has(sessionId), () => true);
    ended.add(SESSION_ID);
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, 'late words')).toBe(false);
    expect(store.read(SESSION_ID)).toBe('');
    ended.clear();
    const failing = { read: () => '', write: () => { throw new Error('EACCES'); } };
    registerFactoryChatDraftHandlers(failing, () => window, () => false, () => true);
    expect(await call(IPC.FACTORY_CHAT_DRAFT_WRITE, fromTop, SESSION_ID, 'x')).toBe(false);
  });

  /* The app's launcher drops the text when the agent ends for good, and
     app.ts drops it once the sidecar deleted the agent's records. An exit
     that comes back keeps it: a Resume, and a Codex trust step's Start
     again, whose exit offers no Resume. */
  it("drops the agent's text in the current store when it ends for good, and at its records delete", () => {
    server.storeRoot = root;
    registerFactoryLaunchIpc(() => null);
    if (!wiring.deps) throw new Error('the app launcher was not built');
    const store = new ChatDraftStore(() => root);
    store.write(SESSION_ID, 'unsent');
    wiring.deps.agentEnded?.(SESSION_ID, true);
    expect(store.read(SESSION_ID)).toBe('unsent');
    wiring.deps.agentEnded?.(SESSION_ID, false);
    expect(store.read(SESSION_ID)).toBe('');
    store.write(SESSION_ID, 'typed again');
    dropFactoryChatDraft(SESSION_ID);
    expect(store.read(SESSION_ID)).toBe('');
    server.owner = '';
    dropFactoryChatDraft(SESSION_ID);
  });

  /* An agent can reach Done without this run seeing it end, as when a
     restore gives up, so the store's first snapshot drops its text. */
  it("drops the text of the store's Done agents at its first snapshot, once per store, and keeps the others'", () => {
    const running = '7c1d2e3f-4a5b-4c6d-8e7f-901a2b3c4d5e';
    const later = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-draft-other-'));
    try {
      const store = new ChatDraftStore(() => root);
      for (const [sessionId, text] of [[SESSION_ID, 'done'], [running, 'running'], [later, 'done later']]) store.write(sessionId, text);
      new ChatDraftStore(() => other).write(SESSION_ID, 'another store');
      dropDoneFactoryChatDrafts(root, [
        { session_id: SESSION_ID, name: 'build-1', state: 'done' },
        { session_id: running, name: 'build-2', state: 'working' },
        { session_id: later, name: 'build-3' },
      ]);
      expect([store.read(SESSION_ID), store.read(running), store.read(later)]).toEqual(['', 'running', 'done later']);
      expect(new ChatDraftStore(() => other).read(SESSION_ID)).toBe('another store');
      dropDoneFactoryChatDrafts(root, [{ session_id: later, name: 'build-3', state: 'done' }]);
      expect(store.read(later)).toBe('done later');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});

/* Delete all drops the kept Terminal output of the owner's exited tabs in
   every store of the account, so a scope matches its owner, whatever its
   organization or store, and no other owner's. */
describe('isOwnersLauncherScope', () => {
  it("matches each of the owner's stores and no other owner's", () => {
    const personal = factoryLauncherScope({ owner: 'a1', orgId: 'org-personal', storeRoot: '/accounts/a1' });
    const company = factoryLauncherScope({ owner: 'a1', orgId: 'org-acme', storeRoot: '/accounts/a1/orgs/org-acme' });
    const unclaimed = factoryLauncherScope({ owner: 'a1', orgId: null, storeRoot: '/accounts/a1/orgs/_unresolved-1' });
    const another = factoryLauncherScope({ owner: 'b2', orgId: 'org-acme', storeRoot: '/accounts/b2/orgs/org-acme' });

    expect([personal, company, unclaimed, another].map((scope) => isOwnersLauncherScope(scope, 'a1'))).toEqual([true, true, true, false]);
    expect(isOwnersLauncherScope(another, 'b2')).toBe(true);
    expect(isOwnersLauncherScope('not json', 'a1')).toBe(false);
    expect(isOwnersLauncherScope(JSON.stringify({ owner: 'a1' }), 'a1')).toBe(false);
  });
});

describe('the launch IPC', () => {
  const AGENT = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
  /* A work item's canonical ID, and spellings of an ID that every launch
     check refuses as malformed. */
  const WORK_ITEM_ID = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
  const REFUSED_WORK_ITEM_IDS = ['wi_3', '3', WORK_ITEM_ID.toUpperCase()];
  const top = { name: 'top' };
  const window = { isDestroyed: () => false, webContents: { mainFrame: top } } as unknown as BrowserWindow;
  const fromTop = { senderFrame: top };
  const fromSubframe = { senderFrame: { name: 'child' } };

  function launcher() {
    return {
      preflight: vi.fn(async () => [{ code: 'effort_env_exported', level: 'warning' }]),
      projectChecks: vi.fn(async () => [{ code: 'sideload_no_worktree', level: 'warning' }]),
      launch: vi.fn(async () => ({ ok: false, refusal: { code: 'go_unanswered' } })),
      agents: vi.fn(() => [{ sessionId: 's1' }]),
      agentStatus: vi.fn(async () => ({ hosted: null, starting: true, restarted: false })),
      end: vi.fn(async () => ({ ok: true })),
      heldSetup: vi.fn(() => ({ code: 'setup_failed', output: 'setup', timedOut: false })),
      runningStarts: vi.fn(() => ['ask_1']),
      checkBranch: vi.fn(async () => ({ ok: true, check: { name: 'jdoe/wi-12-fix', own: false, refusal: null, startable: true, repositories: [] } })),
      page: vi.fn(() => ({ items: [] })),
      write: vi.fn(),
      resize: vi.fn(),
      mindsHubNotices: vi.fn(() => [{ sessionId: AGENT, launchSeq: 7, reason: 'mindshub_cost_records_pending' }]),
      resumeMindsHub: vi.fn(async () => ({ ok: true })),
      reregisterTokens: vi.fn(),
      stopAll: vi.fn(),
    };
  }

  function call(channel: string, event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(event, ...args);
  }

  it('exposes the stored account’s restore failures and personal resume choice only to its current main frame', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    expect(await call(IPC.FACTORY_MINDSHUB_NOTICES, fromSubframe)).toEqual([]);
    expect(await call(IPC.FACTORY_MINDSHUB_NOTICES, fromTop)).toEqual([{ sessionId: AGENT, launchSeq: 7, reason: 'mindshub_cost_records_pending' }]);
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromSubframe, AGENT, 'own_login')).toEqual({ ok: false, reason: 'not_main_frame' });
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT, 'other')).toEqual({ ok: false, reason: 'not_resumable' });
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT, 'own_login')).toEqual({ ok: true });
    expect(fake.resumeMindsHub).toHaveBeenCalledExactlyOnceWith(AGENT, 'own_login');
  });

  it('answers the main window top frame', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop)).toEqual([{ code: 'effort_env_exported', level: 'warning' }]);
    /* The window's read names no harness, so the launcher reads Claude Code's. */
    expect(fake.preflight).toHaveBeenCalledExactlyOnceWith(undefined);
    const context = { projectId: 'proj_alpha', flowAgent: 'start_work' };
    expect(await call(IPC.FACTORY_LAUNCH_PROJECT_CHECKS, fromTop, context)).toEqual([{ code: 'sideload_no_worktree', level: 'warning' }]);
    expect(fake.projectChecks).toHaveBeenCalledExactlyOnceWith(context);
    /* A malformed context runs no checks. */
    for (const malformed of [undefined, { projectId: 7, flowAgent: 'start_work' }, { projectId: 'proj_alpha', flowAgent: 'chef' }]) {
      expect(await call(IPC.FACTORY_LAUNCH_PROJECT_CHECKS, fromTop, malformed)).toEqual([]);
    }
    expect(fake.projectChecks).toHaveBeenCalledTimes(1);
    expect(await call(IPC.FACTORY_MEMORY_READ, fromTop)).toEqual({ level: 'warning', swap: '32.00M' });
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1');
    expect(fake.launch).toHaveBeenCalledWith('ask_1', undefined, undefined);
    const options = {
      expectedOpenedSeq: 8, acknowledgedWarnings: [{ code: 'sideload_no_worktree', level: 'warning' }],
      checkContext: { projectId: 'proj_alpha', flowAgent: 'start_work' },
    };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options);
    expect(fake.launch).toHaveBeenCalledWith('ask_1', undefined, options);
    fake.launch.mockClear();
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { ...options, checkContext: { projectId: '' } });
    expect(fake.launch).not.toHaveBeenCalled();
    expect(await call(IPC.FACTORY_HELD_SETUP, fromTop, 'ask_1')).toMatchObject({ code: 'setup_failed' });
    expect(call(IPC.FACTORY_RUNNING_STARTS, fromTop)).toEqual(['ask_1']);
    expect(call(IPC.FACTORY_AGENTS, fromTop)).toEqual([{ sessionId: 's1' }]);
    call(IPC.FACTORY_TERMINAL_PAGE, fromTop, 's1', 4);
    expect(fake.page).toHaveBeenCalledWith('s1', 4);
    call(IPC.FACTORY_TERMINAL_INPUT, fromTop, 's1', 'y\r');
    expect(fake.write).toHaveBeenCalledWith('s1', 'y\r');
    call(IPC.FACTORY_TERMINAL_RESIZE, fromTop, 's1', 100, 30);
    expect(fake.resize).toHaveBeenCalledWith('s1', 100, 30);
    expect(await call(IPC.FACTORY_END_AGENT, fromTop, AGENT, ['ask_1', 'ask_2'])).toEqual({ ok: true });
    expect(await call(IPC.FACTORY_END_AGENT, fromTop, AGENT, [])).toEqual({ ok: true });
    expect(await call(IPC.FACTORY_END_AGENT, fromTop, AGENT, null)).toEqual({ ok: true });
    expect(fake.end.mock.calls).toEqual([[AGENT, ['ask_1', 'ask_2']], [AGENT, []], [AGENT, null]]);
  });

  it('passes a hosted harness to the preflight and the launch, and refuses any other', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, 'codex_tab');
    expect(fake.preflight).toHaveBeenLastCalledWith('codex_tab');
    for (const harness of ['codex_engine', 'codex', 7, null]) {
      expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, harness)).toEqual([]);
    }
    expect(fake.preflight).toHaveBeenCalledOnce();
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { harness: 'codex_tab' });
    expect(fake.launch).toHaveBeenCalledWith('ask_1', undefined, { harness: 'codex_tab' });
    for (const options of [{ harness: 'codex_engine' }, { harness: 'codex_tab', engineWorkItemId: WORK_ITEM_ID, expectedOpenedSeq: 3 }]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options)).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it("passes the window's language to the launch, and refuses one that isn't text", async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { uiLocale: 'pt-BR' });
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, { uiLocale: 'pt-BR' });
    for (const uiLocale of [7, null, ['pt-BR']]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { uiLocale })).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('accepts an Anton work item for its own opening and refuses crossed harnesses and work items', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const branch = { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/wi-12-fix' };
    const branchApproval = { decision: 'start', opened_seq: 8, pick: { harness: 'anton', model: null, effort: null, ultracode: false } };
    const options = { expectedOpenedSeq: 8, branch, branchApproval, antonWorkItemId: WORK_ITEM_ID };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options);
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, options);
    for (const bad of [{ ...options, antonWorkItemId: '00000013-0000-4000-8000-000000000013' }, { ...options, antonWorkItemId: null },
      { ...options, engineWorkItemId: WORK_ITEM_ID }, { ...options, harness: 'codex_tab' },
      { ...options, branchApproval: { ...branchApproval, pick: { ...branchApproval.pick, harness: 'codex_engine' } } }]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, bad)).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('passes a Codex tab’s checkouts to the preflight and the launch, with ~ expanded and their base refs, and refuses a malformed list', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const checkouts = [
      { path: '/w/repo', baseRef: 'refs/heads/wi-12', includeCopy: true }, { path: '~/src/app', baseRef: null, includeCopy: false },
      { path: '~', baseRef: 'main', includeCopy: false, extra: true },
    ];
    const expanded = [
      { path: '/w/repo', baseRef: 'refs/heads/wi-12', includeCopy: true }, { path: path.join(os.homedir(), 'src/app'), baseRef: null, includeCopy: false },
      { path: os.homedir(), baseRef: 'main', includeCopy: false },
    ];
    await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, 'codex_tab', checkouts);
    expect(fake.preflight).toHaveBeenLastCalledWith('codex_tab', expanded);
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { harness: 'codex_tab', codexCheckouts: checkouts });
    expect(fake.launch).toHaveBeenLastCalledWith('ask_1', undefined, { harness: 'codex_tab', codexCheckouts: expanded });
    /* A base ref Git wouldn't take passes here; the config read refuses it before it runs Git. */
    await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, 'codex_tab', [{ path: '/w/repo', baseRef: '--output=x', includeCopy: true }]);
    expect(fake.preflight).toHaveBeenLastCalledWith('codex_tab', [{ path: '/w/repo', baseRef: '--output=x', includeCopy: true }]);
    const at = (checkout: string) => ({ path: checkout, baseRef: null, includeCopy: false });
    const malformed: unknown[] = [
      'not-a-list', [7], ['/w/repo'], [null], [{ path: '/w/repo' }], [{ path: '/w/repo', baseRef: 7, includeCopy: false }], [{ baseRef: null, includeCopy: false }],
      [{ path: '/w/repo', baseRef: null }], [{ path: '/w/repo', baseRef: 'main', includeCopy: 'yes' }],
      [at('relative/repo')], [at('/w/../etc')], [at('~user/repo')], [at('/w/repo\0')], [at('/'.padEnd(4097, 'a'))],
      Array.from({ length: 65 }, (_, index) => at(`/w/repo-${index}`)),
    ];
    for (const list of malformed) {
      expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, 'codex_tab', list)).toEqual([]);
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { harness: 'codex_tab', codexCheckouts: list }))
        .toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    /* Only a Codex tab names its checkouts. */
    expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, 'claude_code', [at('/w/repo')])).toEqual([]);
    expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromTop, undefined, [at('/w/repo')])).toEqual([]);
    expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { codexCheckouts: [at('/w/repo')] }))
      .toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    expect(fake.preflight).toHaveBeenCalledTimes(2);
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('answers the permission read with the reading alone, never the user’s rules', async () => {
    const rules = { allow: [PERMISSION_SENTINEL], ask: [PERMISSION_SENTINEL], deny: [PERMISSION_SENTINEL] };
    const read = permissionReaderOver({
      '/Users/tester/.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'acceptEdits', ...rules } }),
      '/w/repo/.claude/settings.json': JSON.stringify({ permissions: { defaultMode: 'bypassPermissions', ...rules } }),
      '/w/repo/.claude/settings.local.json': JSON.stringify({ permissions: rules }),
      '/Users/tester/.codex/config.toml': 'approval_policy = "on-request"\n[mcp_servers.linear]\ncommand = "Bash(echo cowork-sentinel-4417)"\n',
    });
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, read);
    const claude = await call(IPC.FACTORY_PERMISSION_READ, fromTop, { harness: 'claude_code', workingFolder: '/w/repo' });
    expect(claude).toEqual({ harness: 'claude_code', unreadable: null, autoModeDisabled: false, configDirFromEnv: false });
    const codex = await call(IPC.FACTORY_PERMISSION_READ, fromTop, { harness: 'codex_tab', workingFolder: '/w/repo' });
    expect(codex).toMatchObject({ harness: 'codex_tab', approvalPolicy: 'on-request', unknown: null, adminFile: null, managed: null });
    for (const answer of [claude, codex]) expect(JSON.stringify(answer)).not.toContain('cowork-sentinel-4417');
    expect(read.mock.calls).toEqual([
      [{ harness: 'claude_code', workingFolder: '/w/repo', baseRef: null }],
      [{ harness: 'codex_tab', workingFolder: '/w/repo', baseRef: null }],
    ]);
  });

  it('reads the user’s files for a base ref git wouldn’t take, and stops nothing', async () => {
    const read = permissionReaderOver({ '/Users/tester/.claude/settings.json': '{' });
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, read);
    expect(await call(IPC.FACTORY_PERMISSION_READ, fromTop, { harness: 'claude_code', workingFolder: '/w/repo', baseRef: '--output=/tmp/x' }))
      .toEqual({ harness: 'claude_code', unreadable: { scope: 'user', problem: 'not_json' }, autoModeDisabled: false, configDirFromEnv: false });
  });

  /* The sidecar reads the agent config folders from its own environment,
     so the Library folder row asks desktop main, which reads the tab
     environment a launch gets, before its Save. */
  it("answers the Library folder Save's refusal for a folder over the tab environment's agent config folders", async () => {
    const tabEnv = vi.fn(async () => ({ HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/dotfiles/claude', CODEX_HOME: '/Users/me/codex-home' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/dotfiles')).toBe('library_folder_memory_folder');
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/dotfiles/claude/projects')).toBe('library_folder_memory_folder');
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/codex-home/prompts')).toBe('library_folder_agent_config');
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/.agents')).toBe('library_folder_agent_config');
    /* Beside them, and ~/.claude, which this shell moved. */
    for (const folder of ['/Users/me/notes', '/Users/me/dotfiles-notes', '/Users/me/.claude']) {
      expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, folder)).toBeNull();
    }
    expect(tabEnv).toHaveBeenCalledTimes(7);
  });

  /* A Save after a refusal follows the user moving a config folder out in
     the shell's startup file, which the cached read would miss. */
  it("reads the login shell fresh for the Library folder Save's check", async () => {
    const read = vi.mocked(readLoginShellEnv);
    read.mockClear();
    read.mockResolvedValue({ ok: true, shell: '/bin/zsh', env: { PATH: '/usr/bin', HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/notes/claude' } });
    try {
      registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true);
      expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/notes')).toBe('library_folder_memory_folder');
      expect(read).toHaveBeenCalledExactlyOnceWith({ fresh: true });
    } finally {
      read.mockReset();
      read.mockImplementation((await vi.importActual<typeof import('./login-shell-env')>('./login-shell-env')).readLoginShellEnv);
    }
  });

  it('checks no Library folder for a subframe, another window or a malformed folder', async () => {
    const tabEnv = vi.fn(async () => ({ HOME: '/Users/me' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromSubframe, '/Users/me/.claude')).toBeNull();
    for (const folder of [undefined, null, 7, 'Users/me/.claude', '~/.claude', '/Users/me/.cl\0aude']) {
      expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, folder)).toBeNull();
    }
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => false, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_LIBRARY_FOLDER_CHECK, fromTop, '/Users/me/.claude')).toBeNull();
    expect(tabEnv).not.toHaveBeenCalled();
  });

  /* The sidecar reads the agent config folders from its own environment,
     so the Extra folders row asks desktop main, which reads the tab
     environment a launch gets, before it adds a folder. */
  it("answers each extra folder's check against the tab environment's agent config folders, in order", async () => {
    const tabEnv = vi.fn(async () => ({ HOME: '/Users/me', CLAUDE_CONFIG_DIR: '/Users/me/dotfiles/claude', CODEX_HOME: '/Users/me/codex-home' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    const folders = ['/Users/me/dotfiles', '/Users/me/notes', '/Users/me/codex-home/prompts', '/Users/me/.claude'];
    expect(await call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromTop, folders)).toEqual([
      { kind: 'config_folder' }, { kind: 'clear' }, { kind: 'config_folder' }, { kind: 'clear' },
    ]);
    expect(tabEnv).toHaveBeenCalledOnce();
  });

  it('gives a document that navigated while the extra folders check ran no answer', async () => {
    let navigate!: () => void;
    let finish!: (env: Record<string, string>) => void;
    const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    const tabEnv = () => new Promise<Record<string, string>>((resolve) => { finish = resolve; });
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => bound, () => true, undefined, undefined, undefined, undefined, tabEnv);
    const answer = call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromTop, ['/Users/me/.claude']);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    navigate();
    finish({ HOME: '/Users/me' });
    expect(await answer).toBeNull();
  });

  it('checks no extra folders for a subframe, another window or a malformed list', async () => {
    const tabEnv = vi.fn(async () => ({ HOME: '/Users/me' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromSubframe, ['/Users/me/.claude'])).toBeNull();
    for (const folders of [
      undefined, null, '/Users/me/notes', [], [7], [['/Users/me/notes']], ['Users/me/notes'], ['~/notes'], ['/Users/me/no\0tes'], [`/${'n'.repeat(1024)}`],
      Array.from({ length: 17 }, (_, index) => `/Users/me/f${index}`),
    ]) {
      expect(await call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromTop, folders)).toBeNull();
    }
    expect(await call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromTop, Array.from({ length: 16 }, (_, index) => `/Users/me/f${index}`)))
      .toHaveLength(16);
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => false, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_EXTRA_FOLDERS_CHECK, fromTop, ['/Users/me/.claude'])).toBeNull();
    expect(tabEnv).toHaveBeenCalledOnce();
  });

  /* The Project's question reads which folders the tab environment's
     Claude Code already trusts, from the config file that environment names. */
  it("answers each folder's Claude Code trust from the tab environment's config file, in order", async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-read-')));
    try {
      const config = path.join(home, 'profile');
      const notes = path.join(home, 'notes');
      const prompts = path.join(home, 'prompts');
      fs.mkdirSync(config);
      fs.mkdirSync(notes);
      fs.mkdirSync(prompts);
      fs.writeFileSync(path.join(config, '.claude.json'), JSON.stringify({ projects: { [notes]: { hasTrustDialogAccepted: true } } }));
      fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [prompts]: { hasTrustDialogAccepted: true } } }));
      const tabEnv = vi.fn(async () => ({ PATH: process.env.PATH ?? '', HOME: home, CLAUDE_CONFIG_DIR: config, GIT_CEILING_DIRECTORIES: home }));
      registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
      expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, [notes, prompts, home])).toEqual([
        { kind: 'trusted' }, { kind: 'not_trusted' }, { kind: 'no_root', refused: 'not_allowed' },
      ]);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  /* A linked worktree's Trust records its main checkout, which the question
     names; a checkout's root spelled in another case on a case-insensitive
     disk reads as that root in the disk's spelling, as Claude Code keys it. */
  it('answers the root a linked worktree keys on, and reads a checkout spelled in another case as its root', async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-read-git-')));
    try {
      const gitEnv = { PATH: process.env.PATH ?? '', HOME: home, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: home };
      const checkout = path.join(home, 'CaseRepo');
      const worktree = path.join(home, 'feature');
      const git = (...args: string[]) => execFileSync('git', args, {
        cwd: checkout, stdio: 'ignore', env: { ...gitEnv, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e.t', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e.t' },
      });
      fs.mkdirSync(checkout);
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', 'first');
      git('worktree', 'add', '-q', '--detach', worktree);
      fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: { [checkout]: { hasTrustDialogAccepted: true } } }));
      const tabEnv = vi.fn(async () => gitEnv);
      registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
      expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, [worktree, checkout])).toEqual([{ kind: 'trusted', root: checkout }, { kind: 'trusted' }]);
      if (fs.existsSync(path.join(home, 'caserepo'))) {
        fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ projects: {} }));
        expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, [path.join(home, 'caserepo')])).toEqual([{ kind: 'not_trusted', root: checkout }]);
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  /* The read runs on every Project open and after every save, once per
     reader, so it takes the cached login shell read. */
  it('reads Claude Code trust with the cached login shell read, so two reads run the shell once', async () => {
    const read = vi.mocked(readLoginShellEnv);
    read.mockClear();
    let shellRuns = 0;
    let cached = false;
    read.mockImplementation(async (options = {}) => {
      if (options.fresh || !cached) shellRuns += 1;
      cached = true;
      return { ok: true, shell: '/bin/zsh', env: { PATH: process.env.PATH ?? '', HOME: '/nonexistent-home' } };
    });
    try {
      registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true);
      expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, ['/nonexistent-home/notes'])).toHaveLength(1);
      expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, ['/nonexistent-home/notes'])).toHaveLength(1);
      expect(read.mock.calls).toEqual([[{ fresh: false }], [{ fresh: false }]]);
      expect(shellRuns).toBe(1);
    } finally {
      read.mockReset();
      read.mockImplementation((await vi.importActual<typeof import('./login-shell-env')>('./login-shell-env')).readLoginShellEnv);
    }
  });

  /* A repository's folder, which the read takes beside each target, may be
     as long as a Project folder path, past a target's bound. */
  it("reads a folder longer than a target may be, up to a Project folder path's bound", async () => {
    const tabEnv = vi.fn(async () => ({ PATH: process.env.PATH ?? '', HOME: '/nonexistent-home' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    const long = `/nonexistent-home/${'n'.repeat(CLAUDE_TRUST_TARGET_MAX_CHARS + 1_000)}`;
    expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, [long])).toEqual([{ kind: 'no_root', refused: 'git_unknown' }]);
  });

  it('reads no Claude Code trust for a subframe, another window or a malformed list', async () => {
    const tabEnv = vi.fn(async () => ({ HOME: '/nonexistent-home' }));
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromSubframe, ['/Users/me/notes'])).toBeNull();
    for (const folders of [
      undefined, null, '/Users/me/notes', [], [7], ['Users/me/notes'], ['~/notes'], ['/Users/me/no\0tes'],
      [`/${'n'.repeat(CLAUDE_TRUST_WAIT_FOLDER_MAX_CHARS)}`],
      Array.from({ length: CLAUDE_TRUST_ANSWERS_MAX + 1 }, (_, index) => `/Users/me/f${index}`),
    ]) {
      expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, folders)).toBeNull();
    }
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => false, undefined, undefined, undefined, undefined, tabEnv);
    expect(await call(IPC.FACTORY_CLAUDE_TRUST_READ, fromTop, ['/Users/me/notes'])).toBeNull();
    expect(tabEnv).not.toHaveBeenCalled();
  });

  it('reads no permission for a subframe, another window or a malformed request', async () => {
    const read = permissionReaderOver({});
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, read);
    expect(await call(IPC.FACTORY_PERMISSION_READ, fromSubframe, { harness: 'claude_code', workingFolder: '/w/repo' })).toBeNull();
    for (const request of [undefined, null, '/w/repo', { harness: 'codex_engine', workingFolder: '/w/repo' },
      { harness: 'claude_code', workingFolder: 'w/repo' }, { harness: 'claude_code', workingFolder: '/w/../etc' },
      { harness: 'claude_code', workingFolder: '/w/repo', baseRef: 7 }, { harness: 'claude_code', workingFolder: null, baseRef: 'main' }]) {
      expect(await call(IPC.FACTORY_PERMISSION_READ, fromTop, request)).toBeNull();
    }
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => false, undefined, read);
    expect(await call(IPC.FACTORY_PERMISSION_READ, fromTop, { harness: 'claude_code', workingFolder: '/w/repo' })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('passes a well-formed branch check and a launch that carries a branch to the launcher', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const target = { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/wi-12-fix' };
    expect(await call(IPC.FACTORY_BRANCH_CHECK, fromTop, target)).toMatchObject({ ok: true, check: { name: 'jdoe/wi-12-fix' } });
    expect(fake.checkBranch).toHaveBeenCalledWith(target);
    await call(IPC.FACTORY_BRANCH_CHECK, fromTop, { ...target, name: null });
    expect(fake.checkBranch).toHaveBeenLastCalledWith({ ...target, name: null });
    const options = { expectedOpenedSeq: 8, branch: target };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options);
    expect(fake.launch).toHaveBeenCalledWith('ask_1', undefined, options);
  });

  it('passes well-formed worktree calls to the launcher, answers a malformed one as invalid and a subframe as unreachable', async () => {
    const answer = { kind: 'ok', value: true };
    const fake = { ...launcher(), previewWorktree: vi.fn(async () => answer), worktreeAuthority: vi.fn(async () => answer), reacquireWorktree: vi.fn(async () => answer) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    /* 200 code points, 400 UTF-16 units: the sidecar counts code points. */
    const opening = { ask_id: 'ask_1', opened_seq: 7, work_item_id: WORK_ITEM_ID, flow_agent: 'review', part_label: '😀'.repeat(200) };
    expect(await call(IPC.FACTORY_WORKTREE_PREVIEW, fromTop, opening)).toEqual(answer);
    expect(fake.previewWorktree).toHaveBeenCalledExactlyOnceWith(opening);
    expect(await call(IPC.FACTORY_WORKTREE_AUTHORITY, fromTop, AGENT)).toEqual(answer);
    expect(await call(IPC.FACTORY_WORKTREE_REACQUIRE, fromTop, AGENT, null)).toEqual(answer);
    expect(fake.reacquireWorktree).toHaveBeenCalledExactlyOnceWith(AGENT, null);
    for (const bad of [null, ...REFUSED_WORK_ITEM_IDS.map(id => ({ ...opening, work_item_id: id })), { ...opening, flow_agent: 'start_work' }, { ...opening, opened_seq: 0 },
      { ...opening, part_label: '' }, { ...opening, part_label: '😀'.repeat(201) }]) {
      expect(await call(IPC.FACTORY_WORKTREE_PREVIEW, fromTop, bad)).toEqual(WORKTREE_INVALID_REQUEST);
    }
    expect(await call(IPC.FACTORY_WORKTREE_AUTHORITY, fromTop, '..')).toEqual(WORKTREE_INVALID_REQUEST);
    expect(await call(IPC.FACTORY_WORKTREE_REACQUIRE, fromTop, AGENT, 7)).toEqual(WORKTREE_INVALID_REQUEST);
    expect(await call(IPC.FACTORY_WORKTREE_PREVIEW, fromSubframe, opening)).toEqual(WORKTREE_UNREACHABLE);
    expect(await call(IPC.FACTORY_WORKTREE_AUTHORITY, fromSubframe, AGENT)).toEqual(WORKTREE_UNREACHABLE);
    expect(await call(IPC.FACTORY_WORKTREE_REACQUIRE, fromSubframe, AGENT, null)).toEqual(WORKTREE_UNREACHABLE);
    expect(fake.previewWorktree).toHaveBeenCalledOnce();
    expect(fake.worktreeAuthority).toHaveBeenCalledOnce();
    expect(fake.reacquireWorktree).toHaveBeenCalledOnce();
  });

  it('passes on the taking of a background task, and nothing with any value but true', async () => {
    const fake = { ...launcher(), previewWorktree: vi.fn(async () => ({ kind: 'ok', value: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const opening = { ask_id: 'ask_1', opened_seq: 7, work_item_id: WORK_ITEM_ID, flow_agent: 'review', take_background: true };
    const worktree = { workItemId: WORK_ITEM_ID, flowAgent: 'review', expectedHolder: AGENT, takeBackground: true };
    await call(IPC.FACTORY_WORKTREE_PREVIEW, fromTop, opening);
    expect(fake.previewWorktree).toHaveBeenCalledExactlyOnceWith(opening);
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { expectedOpenedSeq: 7, worktree });
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, { expectedOpenedSeq: 7, worktree });
    for (const bad of [false, null, 'true', 1]) {
      expect(await call(IPC.FACTORY_WORKTREE_PREVIEW, fromTop, { ...opening, take_background: bad })).toEqual(WORKTREE_INVALID_REQUEST);
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { expectedOpenedSeq: 7, worktree: { ...worktree, takeBackground: bad } }))
        .toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.previewWorktree).toHaveBeenCalledOnce();
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('passes an engine launch that names its work item by its canonical ID, and launches nothing for another spelling', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const options = { expectedOpenedSeq: 3, engineWorkItemId: WORK_ITEM_ID };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options);
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, options);
    for (const id of REFUSED_WORK_ITEM_IDS) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { ...options, engineWorkItemId: id }))
        .toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('launches with a well-formed worktree target and nothing with a malformed one', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const worktree = { workItemId: WORK_ITEM_ID, flowAgent: 'review', expectedHolder: AGENT, partLabel: '😀'.repeat(200) };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { expectedOpenedSeq: 8, worktree });
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, { expectedOpenedSeq: 8, worktree });
    for (const bad of [...REFUSED_WORK_ITEM_IDS.map(id => ({ ...worktree, workItemId: id })), { ...worktree, flowAgent: 'answer' }, { ...worktree, expectedHolder: '..' },
      { ...worktree, partLabel: '😀'.repeat(201) }, { expectedHolder: null }]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { expectedOpenedSeq: 8, worktree: bad }))
        .toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  /* A coordinator proposal's card approves a hand-off with the proposal it
     names, which main passes on to the branch route only when well formed. */
  it("passes a branch approval that names a coordinator's proposal, and launches nothing with a malformed one", async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const branch = { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/wi-12-fix' };
    const approval = {
      decision: 'start', opened_seq: 8, pick: { model: null, effort: null, ultracode: false }, memory_level: null,
      start_line: 'Build the fix.', coordinator_proposal: { ask_id: 'ask-proposal', opened_seq: 5 },
    };
    const options = { expectedOpenedSeq: 8, branch, branchApproval: approval };
    await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options);
    expect(fake.launch).toHaveBeenCalledExactlyOnceWith('ask_1', undefined, options);
    for (const link of [null, 'ask-proposal', { ask_id: '', opened_seq: 5 }, { ask_id: 'x'.repeat(257), opened_seq: 5 },
      { ask_id: 'ask-proposal', opened_seq: 0 }, { ask_id: 'ask-proposal', opened_seq: '5' }, { opened_seq: 5 }]) {
      const bad = { ...options, branchApproval: { ...approval, coordinator_proposal: link } };
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, bad)).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.launch).toHaveBeenCalledOnce();
  });

  it('checks no branch for a subframe or a malformed target, and launches nothing with a malformed branch', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    const target = { workItemId: WORK_ITEM_ID, flowAgent: 'build', name: 'jdoe/wi-12-fix' };
    const unavailable = { ok: false, error: 'unavailable' };
    expect(await call(IPC.FACTORY_BRANCH_CHECK, fromSubframe, target)).toEqual(unavailable);
    for (const bad of [null, WORK_ITEM_ID, { ...target, workItemId: '' }, ...REFUSED_WORK_ITEM_IDS.map(id => ({ ...target, workItemId: id })),
      { ...target, flowAgent: 'builder' },
      { ...target, name: 7 }, { ...target, name: 'x'.repeat(256) }, { flowAgent: 'build', name: null }]) {
      expect(await call(IPC.FACTORY_BRANCH_CHECK, fromTop, bad)).toEqual(unavailable);
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, { branch: bad })).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    }
    expect(fake.checkBranch).not.toHaveBeenCalled();
    expect(fake.launch).not.toHaveBeenCalled();
  });

  it('launches nothing and answers nothing for a subframe or another window', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    expect(await call(IPC.FACTORY_LAUNCH, fromSubframe, 'ask_1')).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    expect(await call(IPC.FACTORY_LAUNCH_PREFLIGHT, fromSubframe)).toEqual([]);
    expect(await call(IPC.FACTORY_LAUNCH_PROJECT_CHECKS, fromSubframe, { projectId: 'proj_alpha', flowAgent: 'start_work' })).toEqual([]);
    expect(fake.projectChecks).not.toHaveBeenCalled();
    expect(await call(IPC.FACTORY_MEMORY_READ, fromSubframe)).toBeNull();
    expect(readFactoryMemory).not.toHaveBeenCalled();
    expect(call(IPC.FACTORY_AGENTS, fromSubframe)).toEqual([]);
    expect(await call(IPC.FACTORY_HELD_SETUP, fromSubframe, 'ask_1')).toBeNull();
    expect(fake.heldSetup).not.toHaveBeenCalled();
    expect(call(IPC.FACTORY_RUNNING_STARTS, fromSubframe)).toEqual([]);
    expect(call(IPC.FACTORY_TERMINAL_PAGE, fromSubframe, 's1', 0)).toBeNull();
    call(IPC.FACTORY_TERMINAL_INPUT, fromSubframe, 's1', 'x');
    call(IPC.FACTORY_TERMINAL_RESIZE, fromSubframe, 's1', 100, 30);
    expect(await call(IPC.FACTORY_END_AGENT, fromSubframe, AGENT, null)).toEqual({ ok: false, reason: 'failed' });
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => false);
    expect(await call(IPC.FACTORY_END_AGENT, fromTop, AGENT, null)).toEqual({ ok: false, reason: 'failed' });
    for (const method of ['preflight', 'launch', 'agents', 'page', 'write', 'resize', 'end'] as const) {
      expect(fake[method]).not.toHaveBeenCalled();
    }
  });

  it('refuses stops from a subframe, another window, an expired store or malformed input', async () => {
    const stops: AgentStops = {
      coordinatorLifecycle: vi.fn(async () => true), stopNow: vi.fn(async () => true), stopAllNow: vi.fn(async () => true), stop: vi.fn(async () => true), stopAll: vi.fn(async () => true),
      ready: vi.fn(async () => true), clear: vi.fn(),
    };
    let access = true;
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => access, stops);
    for (const frame of [fromSubframe, { senderFrame: { name: 'preview' } }, { senderFrame: null }]) {
      expect(await call(IPC.FACTORY_STOP_NOW, frame, 's1')).toBe(false);
      expect(await call(IPC.FACTORY_STOP_ALL_NOW, frame)).toBe(false);
    }
    for (const args of [[null], [''], ['..'], ['a'.repeat(256)], ['s1', 'force'], ['s1', false, 'yes'], ['s1', false, false, 0], ['s1', false, false, '7']]) {
      expect(await call(IPC.FACTORY_STOP_NOW, fromTop, ...args)).toBe(false);
    }
    access = false;
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1')).toBe(false);
    expect(await call(IPC.FACTORY_STOP_ALL_NOW, fromTop)).toBe(false);
    expect(stops.stopNow).not.toHaveBeenCalled();
    expect(stops.stopAllNow).not.toHaveBeenCalled();
    access = true;
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1', false, true)).toBe(true);
    expect(stops.stopNow).toHaveBeenCalledWith('s1', false, true);
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1', false, true, 42)).toBe(true);
    expect(stops.stopNow).toHaveBeenCalledWith('s1', false, true, 42);
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1', false, true, undefined, 'item')).toBe(false);
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1', false, true, 42, 'item')).toBe(true);
    expect(stops.stopNow).toHaveBeenCalledWith('s1', false, true, 42, 'item', undefined);
    expect(await call(IPC.FACTORY_STOP_NOW, fromTop, 's1', false, false, 42, 'item', 'op1')).toBe(true);
    expect(stops.stopNow).toHaveBeenCalledWith('s1', false, false, 42, 'item', 'op1');
    expect(await call(IPC.FACTORY_STOP_ALL_NOW, fromTop)).toBe(true);
  });

  it("refuses Stop's wrap-up from a subframe, another window, an expired store or a malformed session id", async () => {
    const stops: AgentStops = {
      coordinatorLifecycle: vi.fn(async () => true), stopNow: vi.fn(async () => true), stopAllNow: vi.fn(async () => true), stop: vi.fn(async () => true), stopAll: vi.fn(async () => true),
      ready: vi.fn(async () => true), clear: vi.fn(),
    };
    let access = true;
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => access, stops);
    for (const frame of [fromSubframe, { senderFrame: { name: 'preview' } }, { senderFrame: null }]) {
      expect(await call(IPC.FACTORY_STOP, frame, 's1')).toBe(false);
      expect(await call(IPC.FACTORY_STOP_ALL, frame)).toBe(false);
    }
    for (const args of [[null], [''], ['..'], ['a'.repeat(256)], [7], ['s1', 1.5], ['s1', '7']]) {
      expect(await call(IPC.FACTORY_STOP, fromTop, ...args)).toBe(false);
    }
    access = false;
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1')).toBe(false);
    expect(await call(IPC.FACTORY_STOP_ALL, fromTop)).toBe(false);
    expect(stops.stop).not.toHaveBeenCalled();
    expect(stops.stopAll).not.toHaveBeenCalled();
    const choice = { project_id: 'p', session_id: 's1', ask_id: 'a', action: 'replace' };
    expect(await call(IPC.FACTORY_COORDINATOR_LIFECYCLE, fromTop, choice)).toBe(false);
    access = true;
    expect(await call(IPC.FACTORY_COORDINATOR_LIFECYCLE, fromSubframe, choice)).toBe(false);
    expect(await call(IPC.FACTORY_COORDINATOR_LIFECYCLE, fromTop, { ...choice, action: 'start' })).toBe(false);
    expect(await call(IPC.FACTORY_COORDINATOR_LIFECYCLE, fromTop, choice)).toBe(true);
    expect(stops.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith(choice);
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1')).toBe(true);
    expect(stops.stop).toHaveBeenCalledWith('s1');
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1', 41)).toBe(true);
    expect(stops.stop).toHaveBeenCalledWith('s1', 41);
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1', undefined, 'wi1')).toBe(false);
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1', 41, 'wi1')).toBe(true);
    expect(stops.stop).toHaveBeenCalledWith('s1', 41, 'wi1', undefined);
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1', 41, undefined, 'op1')).toBe(false);
    expect(await call(IPC.FACTORY_STOP, fromTop, 's1', 41, 'wi1', 'op1')).toBe(true);
    expect(stops.stop).toHaveBeenCalledWith('s1', 41, 'wi1', 'op1');
    expect(await call(IPC.FACTORY_STOP_ALL, fromTop)).toBe(true);
    expect(stops.stopAll).toHaveBeenCalledOnce();
    expect(stops.stopNow).not.toHaveBeenCalled();
    expect(stops.stopAllNow).not.toHaveBeenCalled();
  });

  it.each(['stopAll', 'stopAllNow'] as const)('ends every Resume that has typed nothing before %s, and no other stop does', async (which) => {
    const order: string[] = [];
    const stops: AgentStops = {
      coordinatorLifecycle: vi.fn(async () => true), stopNow: vi.fn(async () => true), stop: vi.fn(async () => true),
      stopAll: vi.fn(async () => { order.push('stopAll'); return true; }),
      stopAllNow: vi.fn(async () => { order.push('stopAllNow'); return true; }),
      ready: vi.fn(async () => true), clear: vi.fn(),
    };
    const wrapped = stopsEndingResumes(stops, () => { order.push('resumes'); });
    await wrapped.stop('s1');
    await wrapped.stopNow('s1', false);
    expect(order).toEqual([]);
    expect(await wrapped[which]()).toBe(true);
    expect(order).toEqual(['resumes', which]);
  });

  it('saves and restores the desktop layout offline, refusing account or org changes even before the first read', () => {
    server.running = false;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-workspace-offline-'));
    const accountRoot = vi.spyOn(home, 'accountDataRoot').mockReturnValue(root);
    try {
      const contents = new EventEmitter();
      const bound = { ...window, webContents: contents } as unknown as BrowserWindow;
      bindFactoryLaunchDocument(bound);
      const store = new WorkspaceStore(() => factoryWorkspaceAccount(bound));
      for (const change of [{ owner: '' }, { owner: 'a2' }, { orgId: 'org2' }, { storeRoot: '/moved' }]) {
        Object.assign(server, { owner: 'a1', orgId: 'org1', storeRoot: '/org1' }, change);
        expect(() => store.read()).toThrow('active account');
      }
      Object.assign(server, { owner: 'a1', orgId: 'org1', storeRoot: '/org1' });
      const first = store.read();
      const layout = { tabs: [{ key: 'home', history: [{ kind: 'start' }], index: 0 }], activeTab: 'home' };
      store.save(first.scope, layout);
      expect(accountRoot).toHaveBeenCalledWith({ kind: 'signed-in', accountId: 'a1' });
      contents.emit('did-navigate');
      const restored = store.read();
      expect(restored.layout).toEqual(layout);

      server.orgId = 'org2';
      expect(() => store.save(restored.scope, layout)).toThrow('changed account');
      expect(() => store.read()).toThrow('active account');
      contents.emit('did-navigate');
      expect(store.read().layout).toBeNull();
    } finally {
      accountRoot.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('wires the desktop launcher to the private settings check for Terminal status', () => {
    registerFactoryLaunchIpc(() => null);
    expect(wiring.deps?.settingsPredateStart).toBe(settingsPredateStart);
  });

  it('restricts Terminal status to the current main frame and a valid session and launch', async () => {
    const fake = launcher();
    let allowed = true;
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => allowed);
    const missing = { hosted: null, starting: false, restarted: false };
    expect(await call(IPC.FACTORY_AGENT_STATUS, fromSubframe, AGENT, 7)).toEqual(missing);
    expect(await call(IPC.FACTORY_AGENT_STATUS, fromTop, '../other', 7)).toEqual(missing);
    expect(await call(IPC.FACTORY_AGENT_STATUS, fromTop, [AGENT], 7)).toEqual(missing);
    for (const seq of [0, -1, 1.25, '7']) {
      expect(await call(IPC.FACTORY_AGENT_STATUS, fromTop, AGENT, seq)).toEqual(missing);
    }
    expect(fake.agentStatus).not.toHaveBeenCalled();
    expect(await call(IPC.FACTORY_AGENT_STATUS, fromTop, AGENT, 7)).toEqual({ ...missing, starting: true });
    expect(fake.agentStatus).toHaveBeenCalledExactlyOnceWith(AGENT, 7);
    for (const seq of [null, undefined]) {
      expect(await call(IPC.FACTORY_AGENT_STATUS, fromTop, AGENT, seq)).toEqual({ ...missing, starting: true });
    }
    const pending = call(IPC.FACTORY_AGENT_STATUS, fromTop, AGENT, 7);
    allowed = false;
    expect(await pending).toEqual(missing);
  });

  it('binds reads to the document’s account and drops in-flight replies after navigation', async () => {
    const fake = launcher();
    let navigate!: () => void;
    const bound = { ...window, webContents: { mainFrame: top, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => bound, undefined, undefined, permissionReaderOver({}));
    const result = call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1');
    const memory = call(IPC.FACTORY_MEMORY_READ, fromTop);
    const permission = call(IPC.FACTORY_PERMISSION_READ, fromTop, { harness: 'codex_tab', workingFolder: '/w/repo' });
    const setup = call(IPC.FACTORY_HELD_SETUP, fromTop, 'ask_1');
    const status = call(IPC.FACTORY_AGENT_STATUS, fromTop, AGENT, 7);
    const originalDocument = captureFactoryLaunchDocument(bound);
    expect(originalDocument?.()).toBe(true);
    server.owner = 'a2';
    expect(call(IPC.FACTORY_AGENTS, fromTop)).toEqual([]);
    expect(captureFactoryLaunchDocument(bound)).toBeNull();
    navigate();
    expect(call(IPC.FACTORY_AGENTS, fromTop)).toEqual([{ sessionId: 's1' }]);
    expect(await result).toEqual({ ok: false, refusal: { code: 'not_main_frame' } });
    expect(await memory).toBeNull();
    expect(await permission).toBeNull();
    expect(await setup).toBeNull();
    expect(originalDocument?.()).toBe(false);
    expect(await status).toEqual({ hosted: null, starting: false, restarted: false });
    expect(captureFactoryLaunchDocument(bound)?.()).toBe(true);
  });

  it('refuses a malformed ask id and reads a malformed seq as the start', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true);
    for (const askId of [undefined, '', 7, 'a'.repeat(257)]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, askId)).toEqual({ ok: false, refusal: { code: 'go_refused', go: 'go_not_found' } });
    }
    for (const options of [{ expectedOpenedSeq: 0 }, { expectedOpenedSeq: '4' }, { acknowledgedWarnings: ['effort_env_exported'] }]) {
      expect(await call(IPC.FACTORY_LAUNCH, fromTop, 'ask_1', undefined, options)).toMatchObject({ ok: false });
    }
    expect(fake.launch).not.toHaveBeenCalled();
    call(IPC.FACTORY_TERMINAL_PAGE, fromTop, 's1', -3);
    call(IPC.FACTORY_TERMINAL_PAGE, fromTop, 's1', 1.5);
    expect(fake.page.mock.calls).toEqual([['s1', 0], ['s1', 0]]);
    call(IPC.FACTORY_TERMINAL_INPUT, fromTop, 's1', { data: 'x' });
    call(IPC.FACTORY_TERMINAL_RESIZE, fromTop, 's1', '100', 30);
    expect(fake.write).not.toHaveBeenCalled();
    expect(fake.resize).not.toHaveBeenCalled();
    for (const sessionId of [undefined, '', 7, 'tab', `${AGENT}/../tokens`, AGENT.toUpperCase()]) {
      expect(await call(IPC.FACTORY_END_AGENT, fromTop, sessionId, null)).toEqual({ ok: false, reason: 'not_found' });
    }
    for (const askIds of [undefined, 'ask_1', {}, [7], [''], [null], ['ask_1', 'a'.repeat(257)]]) {
      expect(await call(IPC.FACTORY_END_AGENT, fromTop, AGENT, askIds)).toEqual({ ok: false, reason: 'failed' });
    }
    expect(fake.end).not.toHaveBeenCalled();
  });
});

describe('the restore IPC', () => {
  const AGENT = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
  const SCOPE = JSON.stringify(['a1', 'org1', '/org1']);
  const top = { name: 'top' };
  const send = vi.fn();
  const window = { isDestroyed: () => false, webContents: { mainFrame: top, send } } as unknown as BrowserWindow;
  const fromTop = { senderFrame: top };
  const fromSubframe = { senderFrame: { name: 'child' } };
  const CARD: RestoreCard = { closedAt: '2026-12-07T02:41:00.000Z', agentCount: 1, agents: [
    { sessionId: AGENT, name: 'build-12', flowAgent: 'build', workItemTitle: 'Fix the sync job', projectLabel: null, back: 'back' },
  ] };

  function exited(overrides: Partial<HostedAgentInfo> = {}): HostedAgentInfo {
    return {
      sessionId: AGENT, launchSeq: 41, name: 'build-12', flowAgent: 'build', workItemId: '00000012-0000-4000-8000-000000000012', cliVersion: null, model: null,
      effort: null, ultracode: false, permissionMode: null, cwd: '/w', commit: null, running: false, exitCode: 137, resumable: true,
      ...overrides,
    };
  }

  function launcher(agents: HostedAgentInfo[] = [exited()]) {
    return {
      agents: vi.fn(() => agents),
      relaunch: vi.fn(async () => ({ ok: true })),
    };
  }

  function cards() {
    return { read: vi.fn<RestoreCards['read']>(() => CARD), dismiss: vi.fn<RestoreCards['dismiss']>() };
  }

  function call(channel: string, event: object, ...args: unknown[]) {
    const handler = electron.handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    return handler(event, ...args);
  }

  beforeEach(() => send.mockClear());

  it('resumes an exited agent of this store in its newest launch, and opens its page', async () => {
    const fake = launcher();
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: true });
    expect(fake.relaunch).toHaveBeenCalledExactlyOnceWith(AGENT, { intent: 'resume', announce: true, seq: 41 });
  });

  it('resumes nothing for a subframe, a malformed or unknown session, or an agent still running', async () => {
    let access = true;
    const fake = launcher([exited(), exited({ sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001', running: true, exitCode: null })]);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromSubframe, AGENT)).toEqual({ ok: false, reason: 'not_main_frame' });
    for (const sessionId of [undefined, '', 7, `${AGENT}/..`, AGENT.toUpperCase()]) {
      expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, sessionId)).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a')).toEqual({ ok: false, reason: 'not_found' });
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, '3b2f6a9e-1c44-4d5e-9e8a-000000000001')).toEqual({ ok: false, reason: 'running' });
    access = false;
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: false, reason: 'not_main_frame' });
    expect(fake.relaunch).not.toHaveBeenCalled();
  });

  it('refuses a Resume unless main read the exit as one that offers it, as after End agent', async () => {
    const fake = launcher([exited({ resumable: false })]);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: false, reason: 'not_resumable' });
    fake.agents.mockReturnValue([exited({ resumable: undefined })]);
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: false, reason: 'not_resumable' });
    expect(fake.relaunch).not.toHaveBeenCalled();
    fake.agents.mockReturnValue([exited({ resumable: true })]);
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: true });
    expect(fake.relaunch).toHaveBeenCalledExactlyOnceWith(AGENT, { intent: 'resume', announce: true, seq: 41 });
  });

  it('resumes a Codex agent as a Codex tab', async () => {
    const fake = launcher([exited({ harness: 'codex_tab' })]);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT)).toEqual({ ok: true });
    expect(fake.relaunch).toHaveBeenCalledExactlyOnceWith(AGENT, { intent: 'resume', harness: 'codex_tab', announce: true, seq: 41 });
  });

  it('passes Start again for a well-formed session from the top frame only', async () => {
    const fake = { ...launcher(), startAgain: vi.fn(async () => ({ ok: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_START_AGAIN, fromTop, AGENT)).toEqual({ ok: true });
    expect(fake.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT, undefined);
    expect(await call(IPC.FACTORY_START_AGAIN, fromSubframe, AGENT)).toEqual({ ok: false, reason: 'not_main_frame' });
    for (const sessionId of [undefined, 7, `${AGENT}/..`, AGENT.toUpperCase()]) {
      expect(await call(IPC.FACTORY_START_AGAIN, fromTop, sessionId)).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(fake.startAgain).toHaveBeenCalledOnce();
  });

  /* With no tab of the agent, as after a restart, the window names the
     row's launch and the intent the row needs: start_again for a launch that
     owes its start line, resume after a trust step opened in place of a
     resume. Main passes only those two fields on. */
  it.each(['start_again', 'resume'] as const)("passes the agent row's launch seq and the %s intent with Start again", async (intent) => {
    const fake = { ...launcher(), startAgain: vi.fn(async () => ({ ok: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    expect(await call(IPC.FACTORY_START_AGAIN, fromTop, AGENT, { launchSeq: 43, intent, extra: 'dropped' })).toEqual({ ok: true });
    expect(fake.startAgain).toHaveBeenCalledExactlyOnceWith(AGENT, { launchSeq: 43, intent });
  });

  it('refuses a Start again row that is no launch seq with an intent Start again sends', async () => {
    const fake = { ...launcher(), startAgain: vi.fn(async () => ({ ok: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    const rows = [
      43, null, [43, 'resume'],
      ...[0, -1, 1.5, '43', null, undefined, Number.MAX_SAFE_INTEGER + 1].map((launchSeq) => ({ launchSeq, intent: 'resume' })),
      ...['restore', 'reopen', 'RESUME', '', null, undefined].map((intent) => ({ launchSeq: 43, intent })),
    ];
    for (const row of rows) {
      expect(await call(IPC.FACTORY_START_AGAIN, fromTop, AGENT, row)).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(fake.startAgain).not.toHaveBeenCalled();
  });

  /* A Stopped agent's Start names the newest launch, its harness, and the
     project profile when the coordinator's saved payer is MindsHub. */
  it.each(['claude_code', 'codex_tab'] as const)('passes a %s agent the user stopped to the launcher from the top frame only', async (harness) => {
    let access = true;
    const fake = { ...launcher(), resumeStopped: vi.fn(async () => ({ ok: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, cards());
    const launch = { launchSeq: 43, harness, ...(harness === 'claude_code' && { hostedProjectId: 'my-project' }) };
    expect(await call(IPC.FACTORY_RESUME_STOPPED, fromTop, AGENT, { ...launch, extra: 'dropped' })).toEqual({ ok: true });
    expect(fake.resumeStopped).toHaveBeenCalledExactlyOnceWith(AGENT, launch);
    expect(await call(IPC.FACTORY_RESUME_STOPPED, fromSubframe, AGENT, { launchSeq: 43, harness })).toEqual({ ok: false, reason: 'not_main_frame' });
    for (const sessionId of [undefined, '', 7, `${AGENT}/..`, AGENT.toUpperCase()]) {
      expect(await call(IPC.FACTORY_RESUME_STOPPED, fromTop, sessionId, { launchSeq: 43, harness })).toEqual({ ok: false, reason: 'not_found' });
    }
    access = false;
    expect(await call(IPC.FACTORY_RESUME_STOPPED, fromTop, AGENT, { launchSeq: 43, harness })).toEqual({ ok: false, reason: 'not_main_frame' });
    expect(fake.resumeStopped).toHaveBeenCalledOnce();
  });

  it('refuses a stopped launch that is no launch seq with a hosted harness', async () => {
    const fake = { ...launcher(), resumeStopped: vi.fn(async () => ({ ok: true })) };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, cards());
    const launches = [
      undefined, 43, null, [43, 'claude_code'],
      ...['', 'a'.repeat(256), 42, null].map(hostedProjectId => ({ launchSeq: 43, harness: 'claude_code', hostedProjectId })),
      { launchSeq: 43, harness: 'codex_tab', hostedProjectId: 'project' },
      ...[0, -1, 1.5, '43', null, undefined, Number.MAX_SAFE_INTEGER + 1].map((launchSeq) => ({ launchSeq, harness: 'claude_code' })),
      ...['codex_engine', 'CLAUDE_CODE', '', null, undefined].map((harness) => ({ launchSeq: 43, harness })),
    ];
    for (const launch of launches) {
      expect(await call(IPC.FACTORY_RESUME_STOPPED, fromTop, AGENT, launch)).toEqual({ ok: false, reason: 'not_found' });
    }
    expect(fake.resumeStopped).not.toHaveBeenCalled();
  });

  /* A coordinator's bring with no click writes one desktop.log line, of a
     fixed shape, for the top frame alone. */
  it('writes a bring line for the top frame alone, and only of its fixed shape', async () => {
    const lines: string[] = [];
    setDiagnosticSink(line => { lines.push(line); });
    onTestFinished(() => setDiagnosticSink(null));
    let access = true;
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, cards());
    const line = { trigger: 'entry', projectId: AGENT, bring: 'own_sign_in' };
    await call(IPC.FACTORY_COORDINATOR_BRING_LOG, fromTop, line);
    for (const refused of [undefined, null, 'entry', [line], { ...line, trigger: 'focus' }, { ...line, bring: 'started' },
      { ...line, projectId: 'my project' }, { ...line, projectId: AGENT.toUpperCase() }, { ...line, projectId: undefined }]) {
      await call(IPC.FACTORY_COORDINATOR_BRING_LOG, fromTop, refused);
    }
    await call(IPC.FACTORY_COORDINATOR_BRING_LOG, fromSubframe, line);
    access = false;
    await call(IPC.FACTORY_COORDINATOR_BRING_LOG, fromTop, line);
    const brings = lines.map(text => JSON.parse(text)).filter(entry => entry.event === 'factory_coordinator_bring');
    expect(brings).toEqual([expect.objectContaining({ log_level: 'INFO', bring_trigger: 'entry', project_id: AGENT, bring: 'own_sign_in' })]);
  });

  it("drops a stopped agent's resume answer once the document changed during the relaunch", async () => {
    const fake = { ...launcher(), resumeStopped: vi.fn(async () => ({ ok: true })) };
    let navigate!: () => void;
    const bound = { ...window, webContents: { mainFrame: top, send, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => bound, undefined, undefined, undefined, cards());
    const answer = call(IPC.FACTORY_RESUME_STOPPED, fromTop, AGENT, { launchSeq: 43, harness: 'claude_code' });
    navigate();
    expect(await answer).toEqual({ ok: false, reason: 'not_main_frame' });
    expect(fake.resumeStopped).toHaveBeenCalledOnce();
  });

  it("drops a Resume's answer once the document changed during the relaunch", async () => {
    const fake = launcher();
    let navigate!: () => void;
    const bound = { ...window, webContents: { mainFrame: top, send, on: (_event: string, fn: () => void) => { navigate = fn; } } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => bound, undefined, undefined, undefined, cards());
    const answer = call(IPC.FACTORY_RESUME_AGENT, fromTop, AGENT);
    navigate();
    expect(await answer).toEqual({ ok: false, reason: 'not_main_frame' });
    expect(fake.relaunch).toHaveBeenCalledOnce();
  });

  it("reads and dismisses the current store's card, and tells the window it closed", async () => {
    const store = cards();
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => true, undefined, undefined, store);
    expect(factoryScopeKey()).toBe(SCOPE);
    expect(call(IPC.FACTORY_RESTORE_CARD, fromTop)).toEqual(CARD);
    expect(store.read).toHaveBeenCalledWith(SCOPE);
    call(IPC.FACTORY_RESTORE_CARD_DISMISS, fromTop);
    expect(store.dismiss).toHaveBeenCalledExactlyOnceWith(SCOPE);
    expect(send).toHaveBeenCalledExactlyOnceWith(IPC.FACTORY_RESTORE_CARD_CHANGED, null);
  });

  it('shows and dismisses no card for a subframe or another document', async () => {
    let access = true;
    const store = cards();
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, store);
    expect(call(IPC.FACTORY_RESTORE_CARD, fromSubframe)).toBeNull();
    call(IPC.FACTORY_RESTORE_CARD_DISMISS, fromSubframe);
    access = false;
    expect(call(IPC.FACTORY_RESTORE_CARD, fromTop)).toBeNull();
    call(IPC.FACTORY_RESTORE_CARD_DISMISS, fromTop);
    expect(store.read).not.toHaveBeenCalled();
    expect(store.dismiss).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("sends an exit's resumable flag to the window beside its code", () => {
    const sent = vi.fn();
    const bound = { isDestroyed: () => false, webContents: { mainFrame: top, send: sent, on: vi.fn() } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    emitTo(() => bound)({ type: 'exit', sessionId: AGENT, exitCode: 137, resumable: true });
    emitTo(() => bound)({ type: 'exit', sessionId: AGENT, exitCode: null, resumable: false });
    expect(sent.mock.calls).toEqual([[IPC.FACTORY_TERMINAL_EXIT, AGENT, 137, true], [IPC.FACTORY_TERMINAL_EXIT, AGENT, null, false]]);
  });

  it("pushes a restore's confirmed row to the window on its own channel, which opens no page", () => {
    const sent = vi.fn();
    const bound = { isDestroyed: () => false, webContents: { mainFrame: top, send: sent, on: vi.fn() } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    emitTo(() => bound)({ type: 'status', sessionId: AGENT });
    emitTo(() => bound)({ type: 'relaunched', sessionId: AGENT });
    expect(sent.mock.calls).toEqual([[IPC.FACTORY_AGENT_STATUS_CHANGED, AGENT], [IPC.FACTORY_AGENT_RELAUNCHED, AGENT]]);
  });

  it('pushes a relaunch an extra folder stopped to the window on its own channel', () => {
    const sent = vi.fn();
    const bound = { isDestroyed: () => false, webContents: { mainFrame: top, send: sent, on: vi.fn() } } as unknown as BrowserWindow;
    bindFactoryLaunchDocument(bound);
    const notice = { sessionId: AGENT, folder: '/Users/me/notes' };
    emitTo(() => bound)({ type: 'extra_folder_unavailable', notice });
    expect(sent.mock.calls).toEqual([[IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE, notice]]);
  });

  it("reads and dismisses the relaunches an extra folder stopped, for the main window's top frame only", () => {
    let access = true;
    const notice = { sessionId: AGENT, folder: '/Users/me/notes' };
    const fake = { ...launcher(), extraFoldersUnavailable: vi.fn(() => [notice]), dismissExtraFolderUnavailable: vi.fn() };
    registerFactoryLaunchHandlers(fake as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, cards());
    expect(call(IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE, fromTop)).toEqual([notice]);
    call(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, fromTop, AGENT);
    expect(fake.dismissExtraFolderUnavailable).toHaveBeenCalledExactlyOnceWith(AGENT);
    expect(call(IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE, fromSubframe)).toEqual([]);
    call(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, fromSubframe, AGENT);
    call(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, fromTop, 7);
    access = false;
    expect(call(IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE, fromTop)).toEqual([]);
    call(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, fromTop, AGENT);
    expect(fake.extraFoldersUnavailable).toHaveBeenCalledOnce();
    expect(fake.dismissExtraFolderUnavailable).toHaveBeenCalledOnce();
  });

  it("runs the restore again on the notice's Retry, for the main window's top frame only", async () => {
    let access = true;
    const again = vi.fn(async () => {});
    registerFactoryLaunchHandlers(launcher() as unknown as FactoryLauncher, () => window, () => access, undefined, undefined, cards(), again);
    await call(IPC.FACTORY_EXTRA_FOLDERS_RETRY, fromTop);
    expect(again).toHaveBeenCalledOnce();
    await call(IPC.FACTORY_EXTRA_FOLDERS_RETRY, fromSubframe);
    access = false;
    await call(IPC.FACTORY_EXTRA_FOLDERS_RETRY, fromTop);
    expect(again).toHaveBeenCalledOnce();
  });
});

describe("a relaunch's folder check", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-folder-'));
  afterAll(() => {
    fs.chmodSync(path.join(root, 'locked'), 0o700);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('answers false only for a path that is not there or is not a folder, and rejects one it cannot read', async () => {
    fs.mkdirSync(path.join(root, 'here'));
    fs.writeFileSync(path.join(root, 'file'), 'x');
    fs.mkdirSync(path.join(root, 'locked', 'inside'), { recursive: true });
    fs.chmodSync(path.join(root, 'locked'), 0o000);
    expect(await folderExists(path.join(root, 'here'))).toBe(true);
    expect(await folderExists(path.join(root, 'gone'))).toBe(false);
    expect(await folderExists(path.join(root, 'file'))).toBe(false);
    expect(await folderExists(path.join(root, 'file', 'below'))).toBe(false);
    await expect(folderExists(path.join(root, 'locked', 'inside'))).rejects.toMatchObject({ code: 'EACCES' });
  });

  /* An extra folder's check compares this with the path the sidecar's
     Path.resolve() stored, which resolves links and keeps the rest as typed. */
  it('resolves links, keeps every other name as spelled, and rejects a path it cannot read', async () => {
    const real = fs.realpathSync(root);
    fs.mkdirSync(path.join(root, 'Notes'));
    fs.symlinkSync(path.join(root, 'Notes'), path.join(root, 'link'));
    expect(await spelledRealpath(path.join(root, 'link'))).toBe(path.join(real, 'Notes'));
    await expect(spelledRealpath(path.join(root, 'gone'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(spelledRealpath(path.join(root, 'locked', 'inside'))).rejects.toMatchObject({ code: 'EACCES' });
    /* On a case-insensitive disk, as macOS's default, the native realpath
       answers the disk's own spelling, Notes. */
    if (fs.existsSync(path.join(root, 'NOTES'))) expect(await spelledRealpath(path.join(real, 'NOTES'))).toBe(path.join(real, 'NOTES'));
  });
});

describe('the quit dialog list', () => {
  const BUILD = '5b6a9c1e-2f4d-4a8b-9c3e-7d1f0a2b4c6e';
  const COORDINATOR = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';

  function agent(sessionId: string, flowAgent: string, running = true): HostedAgentInfo {
    return {
      sessionId, launchSeq: 1, name: `${flowAgent}-12`, flowAgent, workItemId: null, cliVersion: null, model: null, effort: null,
      ultracode: false, permissionMode: null, cwd: '/w', commit: null, running, exitCode: null,
    };
  }

  function tab(sessionId: string, title: string | null, label: string | null): RestorableTab {
    return {
      session_id: sessionId, launch_seq: 1, name: 'x', flow_agent: 'build', work_item_id: null, work_item_title: title,
      project_label: label, state: 'working', tab_open: true, pid: 1, harness: 'claude_code', harness_session_id: null,
    };
  }

  const running = { agents: () => [agent(BUILD, 'build'), agent(COORDINATOR, 'coordinator'), agent('9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a', 'review', false)] };

  it('names each running agent with its work item, or the coordinator with its project', async () => {
    const client = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [tab(BUILD, 'Fix the sync job', null), tab(COORDINATOR, null, 'engineering')] })) };
    expect(await quitAskAgents(running, client)).toEqual({
      agents: [
        { flowAgent: 'build', name: 'build-12', workItemTitle: 'Fix the sync job', projectLabel: null },
        { flowAgent: 'coordinator', name: 'coordinator-12', workItemTitle: null, projectLabel: 'engineering' },
      ],
      stoppedCount: 0,
      kept: null,
    });
  });

  /* The restorable list leaves out a Stopped agent (relaunch.py's restore
     gate), whose process still runs: the dialog counts it, and names only
     the agents that come back. */
  it('counts a running agent the list leaves out as stopped, and names only the agents that come back', async () => {
    const client = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [tab(COORDINATOR, null, 'engineering')] })) };
    expect(await quitAskAgents(running, client)).toEqual({
      agents: [{ flowAgent: 'coordinator', name: 'coordinator-12', workItemTitle: null, projectLabel: 'engineering' }],
      stoppedCount: 1,
      kept: null,
    });
  });

  it('names no agent when the list holds none of the running agents', async () => {
    const client = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [] })) };
    expect(await quitAskAgents(running, client)).toEqual({ agents: [], stoppedCount: 2, kept: null });
  });

  it('still names every running agent when the list cannot be read, and asks nothing when none runs', async () => {
    const client = { restorableTabs: vi.fn(async () => ({ ok: false as const, status: null })) };
    expect(await quitAskAgents(running, client)).toEqual({
      agents: [
        { flowAgent: 'build', name: 'build-12', workItemTitle: null, projectLabel: null },
        { flowAgent: 'coordinator', name: 'coordinator-12', workItemTitle: null, projectLabel: null },
      ],
      stoppedCount: 0,
      kept: null,
    });
    expect(await quitAskAgents(running, null)).toEqual({
      agents: [
        { flowAgent: 'build', name: 'build-12', workItemTitle: null, projectLabel: null },
        { flowAgent: 'coordinator', name: 'coordinator-12', workItemTitle: null, projectLabel: null },
      ],
      stoppedCount: 0,
      kept: null,
    });
    client.restorableTabs.mockClear();
    expect(await quitAskAgents({ agents: () => [] }, client)).toEqual({ agents: [], stoppedCount: 0, kept: null });
    expect(await quitAskAgents(null, client)).toEqual({ agents: [], stoppedCount: 0, kept: null });
    expect(client.restorableTabs).not.toHaveBeenCalled();
  });

  it('sums what a quit keeps over the agents it names, and leaves out a stopped agent and a row without the count', async () => {
    const stopped = '9d8c7b6a-5f4e-4d3c-8b2a-1f0e9d8c7b6a';
    const client = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [
      { ...tab(BUILD, 'Fix the sync job', null), kept_on_quit: { plans: 1, questions: 2, requests: 0 } },
      { ...tab(COORDINATOR, null, 'engineering'), kept_on_quit: { plans: 0, questions: 1, requests: 1 } },
      /* Not running, so neither named nor counted. */
      { ...tab(stopped, 'Review the sync job', null), kept_on_quit: { plans: 5, questions: 5, requests: 5 } },
    ] })) };
    expect((await quitAskAgents(running, client)).kept).toEqual({ plans: 1, questions: 3, requests: 1 });
  });

  it('shows no count when no named row carries one, or every count is 0', async () => {
    const bare = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [tab(BUILD, 'Fix the sync job', null), tab(COORDINATOR, null, 'engineering')] })) };
    expect((await quitAskAgents(running, bare)).kept).toBeNull();
    const zero = { restorableTabs: vi.fn(async () => ({ ok: true as const, tabs: [
      { ...tab(BUILD, 'Fix the sync job', null), kept_on_quit: { plans: 0, questions: 0, requests: 0 } },
    ] })) };
    expect((await quitAskAgents(running, zero)).kept).toBeNull();
    expect(sumKeptOnQuit([])).toBeNull();
    expect(sumKeptOnQuit([{}, { kept_on_quit: { plans: 0, questions: 0, requests: 2 } }])).toEqual({ plans: 0, questions: 0, requests: 2 });
  });

  it('names the agents without titles once a sidecar that holds the list read keeps it past QUIT_LIST_WAIT_MS', async () => {
    vi.useFakeTimers();
    try {
      const client = { restorableTabs: vi.fn(() => new Promise<RestorableTabsResult>(() => {})) };
      let named: QuitAskAgents | undefined;
      void quitAskAgents(running, client).then((agents) => { named = agents; });
      await vi.advanceTimersByTimeAsync(QUIT_LIST_WAIT_MS - 1);
      expect(named).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(named).toEqual({
        agents: [
          { flowAgent: 'build', name: 'build-12', workItemTitle: null, projectLabel: null },
          { flowAgent: 'coordinator', name: 'coordinator-12', workItemTitle: null, projectLabel: null },
        ],
        stoppedCount: 0,
        kept: null,
      });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('quit recovery storage', () => {
  it('reads only valid cleanup work, survives restart and removes an acknowledged journal', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-cleanup-'));
    const journal = path.join(dir, 'factory-launch-cleanup.json');
    const sessionId = '3b2f6a9e-1c44-4d5e-9e8a-000000000001';
    const entry: LaunchRecovery = { scope: 'org-a', sessionId, operation: { kind: 'row', visible: null,
      spawn: null, exit: { quitting: true, pid: 12, exit_code: null } } };
    try {
      const store = launchRecoveryStore(dir);
      store.save([entry]);
      const restored = launchRecoveryStore(dir);
      expect(restored.load()).toEqual([entry]);
      const cancellation: LaunchRecovery = { scope: 'org-a', sessionId, operation: {
        kind: 'failure', reason: 'go_check_unanswered', askId: 'ask_1', expectedOpenedSeq: 37,
      } };
      /* A failure that an extra folder stopped names the folder. */
      const folderFailure: LaunchRecovery = { scope: 'org-a', sessionId, operation: {
        kind: 'failure', reason: 'extra_folder_unavailable', folder: '/Users/me/work/fixtures',
      } };
      const sequenced = { ...entry, operation: { ...entry.operation, seq: 41 } };
      const legacyRelease: LaunchRecovery = { ...entry, operation: { kind: 'release' } };
      const release: LaunchRecovery = { ...entry, operation: { kind: 'release', seq: 41 } };
      /* A relaunch that started no process closes its launch with a receipt
         that names no pid. */
      const closedRelaunch: LaunchRecovery = { scope: 'org-a', sessionId, operation: {
        kind: 'row', seq: 42, visible: null, spawn: null, exit: { quitting: false, exit_code: null },
      } };
      /* A spawn row takes the conversation id HostedTabSpawned takes: Claude
         Code's v4 id, a Codex tab's id of any UUID version, or none on a
         Codex tab whose first id hasn't reached Cowork. */
      const spawn = { harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55', pid: 4242, cwd: '/w/main', worktree: 'wt_1',
        extra_dirs: ['/w/other'], resume_effort: 'high', permission_pick: null, cowork_tools: 'flags' } satisfies HostedTabSpawned;
      const spawnedWith = (harnessSessionId: unknown) => ({ scope: 'org-a', sessionId, operation: {
        kind: 'row', seq: 42, visible: true, spawn: { ...spawn, harness_session_id: harnessSessionId }, exit: null } });
      const spawned = spawnedWith(spawn.harness_session_id);
      const withProfile = (profile: unknown) => ({ ...spawned, operation: { ...spawned.operation,
        spawn: { ...spawned.operation.spawn, claude_config_dir: profile } } });
      fs.writeFileSync(journal, JSON.stringify([withProfile('/Users/me/hosted-profile'), withProfile(null), withProfile('../other')]));
      expect(restored.load()).toEqual([withProfile('/Users/me/hosted-profile'), withProfile(null)]);
      /* A quit's receipt carries when Cowork hung its agent up. */
      const hungUp: LaunchRecovery = { scope: 'org-a', sessionId, operation: { kind: 'row', visible: null, spawn: null,
        exit: { quitting: true, pid: 12, exit_code: null, hung_up_at: '2026-12-16T19:30:00.000Z' } } };
      const rows = [entry, sequenced, cancellation, folderFailure, legacyRelease, release, closedRelaunch, spawned,
        spawnedWith('019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31'), spawnedWith(null), hungUp] as LaunchRecovery[];
      restored.save(rows);
      expect(launchRecoveryStore(dir).load()).toEqual(rows);
      fs.writeFileSync(journal, JSON.stringify([spawned, spawnedWith('--last'), spawnedWith(`../${spawn.harness_session_id}`), spawnedWith(7)]));
      expect(restored.load()).toEqual([spawned]);
      fs.writeFileSync(journal, JSON.stringify([entry, { ...entry, sessionId: '../invalid' },
        { ...entry, operation: { kind: 'release', seq: null } },
        { ...entry, operation: { ...entry.operation, exit: { quitting: false, exit_code: null, pid: 0 } } },
        { ...entry, operation: { ...entry.operation, exit: { quitting: false, exit_code: 1, pid: 12, hung_up_at: '2026-12-16T19:30:00.000Z' } } },
        { ...entry, operation: { ...entry.operation, exit: { quitting: true, exit_code: null, pid: 12, hung_up_at: 'soon' } } },
        { ...entry, operation: { ...entry.operation, exit: { quitting: false, exit_code: 1, pid: 12, relaunching: true } } },
        { ...entry, operation: { ...entry.operation, exit: { quitting: true, exit_code: null, pid: 12, relaunching: 'yes' } } },
        { ...entry, operation: { ...entry.operation, seq: 0 } },
        { ...cancellation, operation: { ...cancellation.operation, expectedOpenedSeq: 0 } },
        { ...cancellation, operation: { ...cancellation.operation, folder: '/Users/me/work/fixtures' } },
        { ...folderFailure, operation: { ...folderFailure.operation, folder: '' } },
        { ...folderFailure, operation: { ...folderFailure.operation, folder: 7 } }]));
      expect(restored.load()).toEqual([entry]);
      fs.writeFileSync(journal, '{');
      expect(restored.load()).toEqual([]);
      restored.save([]);
      expect(fs.existsSync(journal)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /* A Codex row carries the Codex home its process runs with, which the
     sidecar takes as an absolute path with no NUL within
     CODEX_HOME_MAX_CHARS. A row without one, as a Claude Code row or an
     older build's row, is kept. */
  it.each<[string, unknown, boolean]>([
    ['no Codex home', undefined, true],
    ['an absolute Codex home', '/Users/me/.codex', true],
    ['a Codex home at the bound', '/' + 'a'.repeat(CODEX_HOME_MAX_CHARS - 1), true],
    ['a Codex home past the bound', '/' + 'a'.repeat(CODEX_HOME_MAX_CHARS), false],
    ['a relative Codex home', '.codex', false],
    ['a Codex home under ~', '~/.codex', false],
    ['an empty Codex home', '', false],
    ['a Codex home with a NUL', '/Users/me/\0/.codex', false],
    ['a Codex home that is no string', 7, false],
    ['a null Codex home', null, false],
  ])('keeps a stored spawn write with %s only when the sidecar takes it', (_case, codexHome, kept) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-cleanup-'));
    const spawn = { harness_session_id: '019a8c3e-7b2f-7d10-9c4e-2f1a6b8d0e31', pid: 12, cwd: '/w/repo', worktree: 'wt_1',
      extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'flags', ...(codexHome !== undefined && { codex_home: codexHome }) };
    const row = { scope: 'org-a', sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
      operation: { kind: 'row', seq: 41, visible: null, spawn, exit: null } };
    try {
      fs.writeFileSync(path.join(dir, 'factory-launch-cleanup.json'), JSON.stringify([row]));
      expect(launchRecoveryStore(dir).load()).toEqual(kept ? [row] : []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /* A Codex row that runs the trust step says so; the sidecar takes
     trust_step only as a boolean. A row without it, as any other row or an
     older build's, is kept. */
  it.each<[string, unknown, boolean]>([
    ['no trust_step', undefined, true],
    ['trust_step true', true, true],
    ['trust_step false', false, true],
    ['trust_step as text', 'true', false],
    ['trust_step as a number', 1, false],
    ['a null trust_step', null, false],
  ])('keeps a stored spawn write with %s only when the sidecar takes it', (_case, trustStep, kept) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-cleanup-'));
    const spawn = { harness_session_id: null, pid: 12, cwd: '/w/repo', worktree: 'wt_1', extra_dirs: [], resume_effort: null,
      permission_pick: null, cowork_tools: 'flags', codex_home: '/Users/me/.codex', ...(trustStep !== undefined && { trust_step: trustStep }) };
    const row = { scope: 'org-a', sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
      operation: { kind: 'row', seq: 41, visible: null, spawn, exit: null } };
    try {
      fs.writeFileSync(path.join(dir, 'factory-launch-cleanup.json'), JSON.stringify([row]));
      expect(launchRecoveryStore(dir).load()).toEqual(kept ? [row] : []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("drops a spawn write whose cowork_tools the sidecar can't take, as an older build saved it", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-cleanup-'));
    const spawn = { harness_session_id: '3b2f6a9e-1c44-4d5e-9e8a-000000000009', pid: 12, cwd: '/w/repo', worktree: 'wt_1',
      extra_dirs: [], resume_effort: null, permission_pick: null, cowork_tools: 'local_entry' as const };
    const row = (written: unknown): LaunchRecovery => ({ scope: 'org-a', sessionId: '3b2f6a9e-1c44-4d5e-9e8a-000000000001',
      operation: { kind: 'row', seq: 41, visible: null, spawn: written as typeof spawn, exit: null } });
    const older = { ...spawn, cowork_tools: undefined };
    try {
      fs.writeFileSync(path.join(dir, 'factory-launch-cleanup.json'), JSON.stringify([row(spawn), row(older), row({ ...spawn, cowork_tools: 'plugin' })]));
      expect(launchRecoveryStore(dir).load()).toEqual([row(spawn)]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('forkFactoryPtyHost', () => {
  it('hangs claude up and keeps the host for its exit message, and stop ends the host too', () => {
    const child = { postMessage: vi.fn(), kill: vi.fn(), on: vi.fn(), once: vi.fn(), pid: 42 };
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as never);
    const host = forkFactoryPtyHost();
    host.hangUp();
    expect(child.postMessage.mock.calls).toEqual([[{ type: 'kill' }]]);
    expect(child.kill).not.toHaveBeenCalled();
    host.stop();
    expect(child.postMessage.mock.calls).toEqual([[{ type: 'kill' }], [{ type: 'kill' }]]);
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it("carries a write's restore watch arm, and the restore watch's updates, to the host", () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    const host = forkFactoryPtyHost();
    const restore = { id: 'ts_1', message: { first: 'ts1', last: 'end', marks: ['ts1', 'end'] } };
    void host.writeWithReceipt('ts_1', restore);
    void host.writeWithReceipt('\r');
    host.updateRestoreWatch({ kind: 'hook', startedAt: 900, head: 'ts1' });
    host.updateRestoreWatch({ kind: 'unwatch', id: 'ts_1' });
    const sent = child.postMessage.mock.calls.map(([message]) => message);
    expect(sent[0]).toMatchObject({ type: 'write', data: 'ts_1', restore });
    expect(sent[1]).not.toHaveProperty('restore');
    expect(sent.slice(2)).toEqual([{ type: 'restore-hook', startedAt: 900, head: 'ts1' }, { type: 'restore-unwatch', id: 'ts_1' }]);
  });

  /* The relay answers a PreToolUse that waits for the Enter's receipt after
     ENTER_RECEIPT_WAIT_MS at most, so the host must not write the Enter
     past the time the launcher gave it. */
  it("marks Cowork's Enter for the host, which refuses it while a dialog shows and from its own deadline on, and no other write", () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    const host = forkFactoryPtyHost();
    const enterBy = Date.now() + ENTER_WRITE_WINDOW_MS;
    void host.writeWithReceipt('fix the intro');
    void host.writeWithReceipt('\r', undefined, enterBy);
    const sent = child.postMessage.mock.calls.map(([message]) => message);
    expect(sent[0]).not.toHaveProperty('enter');
    expect(sent[1]).toMatchObject({ type: 'write', data: '\r', enter: true, expiresAt: enterBy });
  });
});

describe('forkPtyChild', () => {
  it('forks the host without Cowork variables in its own environment', () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    vi.stubEnv('COWORK_DEV_HOME', '/Users/me/.cowork-factory');
    vi.stubEnv('MINDSHUB_API_KEY', 'mdb_planted_key_value');
    try {
      forkPtyChild();
      const env = { ...vi.mocked(utilityProcess.fork).mock.calls.at(-1)?.[2]?.env } as Record<string, string | undefined>;
      expect(env.COWORK_DEV_HOME).toBeUndefined();
      expect(env.MINDSHUB_API_KEY).toBeUndefined();
      expect(env.PATH).toBe(process.env.PATH);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("starts a terminal tab's program with no screen mirror, which only an agent's host asks for", () => {
    const shellChild = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(shellChild as unknown as Electron.UtilityProcess);
    const request = { cliPath: '/bin/zsh', args: ['-l'], cwd: '/w', env: {}, cols: 100, rows: 30 };
    forkPtyChild().start(request);
    expect(shellChild.postMessage.mock.calls).toEqual([[{ type: 'start', ...request }]]);
    const agentChild = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(agentChild as unknown as Electron.UtilityProcess);
    forkFactoryPtyHost().start({ ...request, harness: 'claude_code', cliPath: '/bin/claude' });
    expect(agentChild.postMessage.mock.calls).toEqual([[{ type: 'start', ...request, harness: 'claude_code', cliPath: '/bin/claude', screen: 'claude_code' }]]);
  });

  /* A Codex tab's mirror checks Cowork's Enter with Codex's reader
     (pty-host-screen.ts); a host told `true`, as before, read every Codex
     screen with Claude Code's and refused each Enter. */
  it("names a Codex tab's harness to its host, so its mirror reads Codex's screen", () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    forkFactoryPtyHost().start({ harness: 'codex_tab', cliPath: '/bin/codex', args: [], cwd: '/w', env: {}, cols: 100, rows: 30 });
    expect(child.postMessage.mock.calls[0][0]).toMatchObject({ type: 'start', screen: 'codex_tab' });
  });

  it('ends a host stopped before it spawned as soon as it spawns', () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn(), pid: undefined as number | undefined });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    forkPtyChild().stop();
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'kill' });
    expect(child.kill).not.toHaveBeenCalled();
    child.pid = 4242;
    child.emit('spawn');
    expect(child.kill).toHaveBeenCalledOnce();
  });

  it('ends a spawned host at once', () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn(), pid: 4242 });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    forkPtyChild().stop();
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'kill' });
    expect(child.kill).toHaveBeenCalledOnce();
    expect(child.listenerCount('spawn')).toBe(0);
  });

  it('removes each listener with the call its subscription returns', () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    vi.mocked(utilityProcess.fork).mockReturnValueOnce(child as unknown as Electron.UtilityProcess);
    const pty = forkPtyChild();
    const messages = vi.fn();
    const stopMessages = pty.onMessage(messages);
    const stopGone = pty.onGone(vi.fn());
    child.emit('message', { type: 'data', data: 'hi' });
    child.emit('message', { type: 'other' });
    expect(messages.mock.calls).toEqual([[{ type: 'data', data: 'hi' }]]);
    stopMessages();
    stopGone();
    expect(child.listenerCount('message')).toBe(0);
    expect(child.listenerCount('exit')).toBe(0);
  });
});

describe('readPtyHostMessage', () => {
  it.each([
    [{ type: 'started', pid: 12 }, { type: 'started', pid: 12 }],
    [{ type: 'data', data: 'hi' }, { type: 'data', data: 'hi' }],
    [{ type: 'data', data: 'hi', cols: 120, rows: 32 }, { type: 'data', data: 'hi', size: { cols: 120, rows: 32 } }],
    [{ type: 'data', data: 'hi', cols: 120 }, { type: 'data', data: 'hi' }],
    [{ type: 'data', data: 'hi', cols: '120', rows: 32 }, { type: 'data', data: 'hi' }],
    [{ type: 'data', data: 'hi', cols: 0, rows: 32 }, { type: 'data', data: 'hi' }],
    [{ type: 'data', data: 'hi', cols: 80.5, rows: 32 }, { type: 'data', data: 'hi' }],
    [{ type: 'data', data: 'hi', cols: 80, rows: 1001 }, { type: 'data', data: 'hi' }],
    [{ type: 'exit', exitCode: 0 }, { type: 'exit', exitCode: 0 }],
    [{ type: 'exit', exitCode: 0, signal: 9 }, { type: 'exit', exitCode: 0, signal: 9 }],
    [{ type: 'exit', exitCode: 1, signal: 0 }, { type: 'exit', exitCode: 1 }],
    [{ type: 'exit', exitCode: 0, signal: '9' }, { type: 'exit', exitCode: 0 }],
    [{ type: 'exit', exitCode: 0, signal: -9 }, { type: 'exit', exitCode: 0 }],
    [{ type: 'exit', exitCode: 0, signal: 1.5 }, { type: 'exit', exitCode: 0 }],
    [{ type: 'exit', exitCode: 0, signal: 15 }, { type: 'exit', exitCode: 0, signal: 15 }],
    [{ type: 'exit', exitCode: 0, signal: 0 }, { type: 'exit', exitCode: 0 }],
    [{ type: 'exit', exitCode: 0, signal: 'SIGTERM' }, { type: 'exit', exitCode: 0 }],
    [{ type: 'error', reason: 'spawn ENOENT', where: 'start', stack: 'x' }, { type: 'error', reason: 'spawn ENOENT', where: 'start' }],
    [{ type: 'write-receipt', receiptId: 'r1', writtenAt: '2026-12-07T10:00:00.000Z' }, { type: 'write-receipt', receiptId: 'r1', writtenAt: '2026-12-07T10:00:00.000Z' }],
    [{ type: 'write-receipt', receiptId: 'r1', writtenAt: false }, { type: 'write-receipt', receiptId: 'r1', writtenAt: false }],
    [{ type: 'write-receipt', receiptId: 'r1', writtenAt: null }, { type: 'write-receipt', receiptId: 'r1', writtenAt: null }],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'idle' } }, { type: 'process', requestId: 'q1', foreground: { kind: 'idle' } }],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'program', name: 'vim' } }, { type: 'process', requestId: 'q1', foreground: { kind: 'program', name: 'vim' } }],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'unknown' } }, { type: 'process', requestId: 'q1', foreground: { kind: 'unknown' } }],
    [
      { type: 'process', requestId: 'q1', foreground: { kind: 'leader', name: 'ssh', command: 'ssh bastion', pid: 7 } },
      { type: 'process', requestId: 'q1', foreground: { kind: 'leader', name: 'ssh', command: 'ssh bastion' } },
    ],
    [{ type: 'write-receipt', writtenAt: false }, null],
    [{ type: 'write-receipt', receiptId: 'r1' }, null],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'program', name: '' } }, null],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'busy' } }, null],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'leader', name: '', command: 'ssh bastion' } }, null],
    [{ type: 'process', requestId: 'q1', foreground: { kind: 'leader', name: 'ssh' } }, null],
    [{ type: 'process', requestId: 'q1', name: 'vim' }, null],
    [{ type: 'screen', requestId: 's1', screen: { cols: 2, rows: [[{ text: '❯ ', dim: false }]] }, unread: null }, { type: 'screen', requestId: 's1', screen: { cols: 2, rows: [[{ text: '❯ ', dim: false }]] }, unread: null }],
    [{ type: 'screen', requestId: 's1', screen: null, unread: 'no_mirror' }, { type: 'screen', requestId: 's1', screen: null, unread: 'no_mirror' }],
    [{ type: 'screen', requestId: 's1', screen: null, unread: 'mirror_dropped' }, { type: 'screen', requestId: 's1', screen: null, unread: 'mirror_dropped' }],
    [{ type: 'screen', requestId: 's1', screen: null }, { type: 'screen', requestId: 's1', screen: null, unread: 'no_mirror' }],
    [{ type: 'screen', requestId: 's1', screen: null, unread: 'timeout' }, { type: 'screen', requestId: 's1', screen: null, unread: 'no_mirror' }],
    [{ type: 'screen', requestId: 's1', screen: { cols: 2, rows: [[{ text: 1 }]] } }, { type: 'screen', requestId: 's1', screen: null, unread: 'no_mirror' }],
    [{ type: 'restored', id: 'ts_1', kind: 'restored', at: 1_000 }, { type: 'restored', id: 'ts_1', kind: 'restored', at: 1_000 }],
    [{ type: 'restored', id: 'ts_1', kind: 'stopped', at: 1_000 }, { type: 'restored', id: 'ts_1', kind: 'stopped', at: 1_000 }],
    [{ type: 'restored', id: 'ts_1', at: 1_000 }, null],
    [{ type: 'restored', id: 'ts_1', kind: 'typed', at: 1_000 }, null],
    [{ type: 'restored', id: 'ts_1', kind: 'restored', at: '1000' }, null],
    [{ type: 'restored', id: 'ts_1', kind: 'restored', at: Number.NaN }, null],
    [{ type: 'restored', kind: 'restored', at: 1_000 }, null],
    [{ type: 'screen', requestId: 's1' }, null],
    [{ type: 'screen', screen: null }, null],
    [{ type: 'started', pid: '12' }, null],
    [{ type: 'data', data: 7 }, null],
    [{ type: 'other' }, null],
    [null, null],
    ['started', null],
  ])('reads %j as %j', (raw, message) => {
    expect(readPtyHostMessage(raw)).toEqual(message);
  });
});

describe('mainCheckoutRoot', () => {
  const GIT_ENV = {
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
  };
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'launch-wiring-')));
  const checkout = path.join(root, 'repo');
  const worktree = path.join(root, 'wt');
  const plain = path.join(root, 'plain');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'ignore' });
  fs.mkdirSync(checkout);
  fs.mkdirSync(plain);
  git(checkout, 'init', '-q');
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(checkout, 'worktree', 'add', '-q', '--detach', worktree);

  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('names the main checkout of a linked worktree', async () => {
    expect(await mainCheckoutRoot(worktree, GIT_ENV)).toBe(checkout);
  });

  it('is null for the main checkout itself and for a folder outside git', async () => {
    expect(await mainCheckoutRoot(checkout, GIT_ENV)).toBeNull();
    expect(await mainCheckoutRoot(plain, { ...GIT_ENV, GIT_CEILING_DIRECTORIES: root })).toBeNull();
  });
});

describe('gitRoots', () => {
  const GIT_ENV = {
    PATH: process.env.PATH ?? '',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.test',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.test',
  };
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-roots-')));
  const checkout = path.join(root, 'repo');
  const worktree = path.join(root, 'wt');
  const plain = path.join(root, 'plain');
  const victim = path.join(root, 'victim');
  const victimWorktree = path.join(root, 'victim-wt');
  const forged = path.join(root, 'forged');
  const borrowed = path.join(root, 'borrowed');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, stdio: 'ignore' });
  fs.mkdirSync(path.join(checkout, 'docs'), { recursive: true });
  fs.mkdirSync(plain);
  fs.mkdirSync(victim);
  fs.mkdirSync(forged);
  fs.mkdirSync(borrowed);
  git(checkout, 'init', '-q');
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(checkout, 'worktree', 'add', '-q', '--detach', worktree);
  git(victim, 'init', '-q');
  git(victim, 'commit', '-q', '--allow-empty', '-m', 'first');
  git(victim, 'worktree', 'add', '-q', '--detach', victimWorktree);
  /* .git files that point at another repository's git folder, as a
     downloaded archive's can: its own, and its linked worktree's record. */
  fs.writeFileSync(path.join(forged, '.git'), `gitdir: ${path.join(victim, '.git')}\n`);
  fs.writeFileSync(path.join(borrowed, '.git'), `gitdir: ${path.join(victim, '.git', 'worktrees', 'victim-wt')}\n`);
  const outside = { ...GIT_ENV, GIT_CEILING_DIRECTORIES: root };
  const trustDeps = (env: Record<string, string> = GIT_ENV): TrustRootDeps => ({
    gitRoots: (folder) => gitRoots(folder, env), realpath: (folder) => fs.promises.realpath(folder), home: os.homedir(),
  });

  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it("names a linked worktree's own root and git folder, the main checkout's git folder, and the record that names it back", async () => {
    expect(await gitRoots(worktree, GIT_ENV)).toEqual({
      kind: 'repository', topLevel: worktree, commonDir: path.join(checkout, '.git'), gitDir: path.join(checkout, '.git', 'worktrees', 'wt'),
      backLink: path.join(worktree, '.git'),
    });
    expect(await gitRoots(checkout, GIT_ENV)).toEqual({
      kind: 'repository', topLevel: checkout, commonDir: path.join(checkout, '.git'), gitDir: path.join(checkout, '.git'), backLink: null,
    });
  });

  it("names the checkout's root for a folder inside it", async () => {
    expect(await gitRoots(path.join(checkout, 'docs'), GIT_ENV)).toEqual({
      kind: 'repository', topLevel: checkout, commonDir: path.join(checkout, '.git'), gitDir: path.join(checkout, '.git'), backLink: null,
    });
  });

  it('answers not_repository outside git, and null when git cannot answer', async () => {
    expect(await gitRoots(plain, outside)).toEqual({ kind: 'not_repository' });
    expect(await gitRoots(path.join(root, 'gone'), GIT_ENV)).toBeNull();
    expect(await gitRoots(checkout, { ...GIT_ENV, PATH: path.join(root, 'no-git') })).toBeNull();
  });

  it("keys a linked worktree on its main checkout and a forged .git file's folder on nothing, so trust for it writes nothing", async () => {
    expect(await trustRoot(worktree, trustDeps())).toEqual({ root: checkout, repository: true, linkedWorktree: true });
    expect(await trustRoot(victimWorktree, trustDeps())).toEqual({ root: victim, repository: true, linkedWorktree: true });
    for (const folder of [forged, borrowed]) {
      expect(await gitRoots(folder, GIT_ENV)).toMatchObject({ kind: 'repository', topLevel: folder, commonDir: path.join(victim, '.git') });
      expect(await trustRoot(folder, trustDeps())).toEqual({ refused: 'foreign_git_dir' });
    }
    const found = await findTrustRoots([forged, borrowed], trustDeps());
    expect(trustedRoots([forged, borrowed], [], found)).toEqual({ roots: [], refused: [{ refused: 'foreign_git_dir' }, { refused: 'foreign_git_dir' }] });
  });

  /* Claude Code 2.1.352 keys a submodule's checkout and a --separate-git-dir
     repository on their own work tree. */
  it('keys a submodule checkout and a repository with a separate git folder on their own root', async () => {
    const superproject = path.join(root, 'super');
    const separate = path.join(root, 'separate');
    fs.mkdirSync(superproject);
    git(superproject, 'init', '-q');
    git(superproject, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', victim, 'lib');
    git(root, 'init', '-q', '--separate-git-dir', path.join(root, 'separate-git'), separate);
    const submodule = path.join(superproject, 'lib');
    expect(await gitRoots(submodule, GIT_ENV)).toMatchObject({ topLevel: submodule, commonDir: path.join(superproject, '.git', 'modules', 'lib') });
    expect(await trustRoot(submodule, trustDeps())).toEqual({ root: submodule, repository: true, linkedWorktree: false });
    expect(await trustRoot(separate, trustDeps())).toEqual({ root: separate, repository: true, linkedWorktree: false });
  });

  /* An exported GIT_DIR would make git answer every folder as that
     repository's checkout. */
  it('reads each folder as its own, whatever git redirects the environment exports', async () => {
    const redirected = {
      ...outside, GIT_DIR: path.join(victim, '.git'), GIT_WORK_TREE: victim, GIT_COMMON_DIR: path.join(victim, '.git'),
      GIT_INDEX_FILE: path.join(victim, '.git', 'index'), GIT_OBJECT_DIRECTORY: path.join(victim, '.git', 'objects'),
    };
    expect(await gitRoots(plain, redirected)).toEqual({ kind: 'not_repository' });
    expect(await gitRoots(checkout, redirected)).toMatchObject({ topLevel: checkout, commonDir: path.join(checkout, '.git') });
    expect(await mainCheckoutRoot(worktree, redirected)).toBe(checkout);
    expect(await mainCheckoutRoot(plain, redirected)).toBeNull();
  });

  /* A git built with gettext translates "not a git repository" under the
     login shell's LANG, so git runs with its messages in English. */
  it("runs git with English messages and no redirects, so a translated message still reads as no repository", async () => {
    const bin = path.join(root, 'bin');
    const seen = path.join(root, 'seen-env');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'git'), [
      '#!/bin/sh',
      `printf 'LC_ALL=%s LANGUAGE=%s GIT_DIR=%s GIT_DISCOVERY_ACROSS_FILESYSTEM=%s' "$LC_ALL" "\${LANGUAGE-unset}" "\${GIT_DIR-unset}" "\${GIT_DISCOVERY_ACROSS_FILESYSTEM-unset}" > '${seen}'`,
      'if [ "$LC_ALL" = C ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2;',
      'else echo "fatal: Kein Git-Repository (oder irgendeines der Elternverzeichnisse): .git" >&2; fi',
      'exit 128',
    ].join('\n'), { mode: 0o755 });
    const env = { PATH: `${bin}:${process.env.PATH ?? ''}`, LANG: 'de_DE.UTF-8', LANGUAGE: 'de', LC_ALL: 'de_DE.UTF-8', GIT_DIR: '/x/.git', GIT_DISCOVERY_ACROSS_FILESYSTEM: '1' };
    expect(await gitRoots(plain, env)).toEqual({ kind: 'not_repository' });
    expect(fs.readFileSync(seen, 'utf8')).toBe('LC_ALL=C LANGUAGE= GIT_DIR=unset GIT_DISCOVERY_ACROSS_FILESYSTEM=unset');
    expect(gitReadEnv(env)).toEqual({ PATH: env.PATH, LANG: 'de_DE.UTF-8', LANGUAGE: '', LC_ALL: 'C' });
  });
});

describe("the app launcher's trust write", () => {
  it("names only the signed-in account's MindsHub config folder as Cowork's own", () => {
    const home = '/Users/me/accounts/a1';
    expect(inCoworkClaudeConfig(`${home}/claude-mindshub-config/.claude.json`, home)).toBe(true);
    expect(inCoworkClaudeConfig(`${home}/claude-mindshub-config/.config.json`, home)).toBe(true);
    for (const file of ['/Users/me/.claude.json', '/Users/me/.claude-work/.claude.json', `${home}/claude-mindshub-config/x/.claude.json`]) {
      expect(inCoworkClaudeConfig(file, home)).toBe(false);
    }
    expect(inCoworkClaudeConfig(`${home}/claude-mindshub-config/.claude.json`, null)).toBe(false);
  });

  /* The account's first MindsHub launch finds no config file in Cowork's
     own folder, while a person's own folder is left to Claude Code. */
  it.skipIf(process.platform === 'win32')("makes a missing config file in Cowork's own folder, and in no other", async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trust-write-wiring-')));
    const before = server.accountRoot;
    try {
      server.accountRoot = path.join(root, 'account');
      const hosted = path.join(server.accountRoot, 'claude-mindshub-config');
      const own = path.join(root, 'own-config');
      fs.mkdirSync(hosted, { recursive: true });
      fs.mkdirSync(own);
      registerFactoryLaunchIpc(() => null);
      if (!wiring.deps) throw new Error('the app launcher was not built');
      const trusted = path.join(root, 'repo');
      expect(await wiring.deps.claudeTrust.record(path.join(own, '.claude.json'), [trusted])).toEqual({ kind: 'skipped', reason: 'missing' });
      expect(fs.readdirSync(own)).toEqual([]);
      expect(await wiring.deps.claudeTrust.record(path.join(hosted, '.claude.json'), [trusted])).toEqual({ kind: 'recorded', roots: [trusted] });
      expect(JSON.parse(fs.readFileSync(path.join(hosted, '.claude.json'), 'utf8'))).toEqual({ projects: { [trusted]: { hasTrustDialogAccepted: true } } });
    } finally {
      server.accountRoot = before;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* A checkout's script runs its compiled helper, and a packaged app's runs the
   app with its hook switch. */
it.skipIf(process.platform === 'win32').each([
  ["a checkout's compiled helper", false, path.join(__dirname, 'cowork-hook.js'), '--cowork-factory-hook'],
  ["a packaged app's hook switch", true, '--cowork-factory-hook', 'cowork-hook.js'],
] as const)('installs a send gate that runs %s', (_name, packaged, helper, otherHelper) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'send-gate-wiring-'));
  vi.mocked(factoryRunEnabled).mockReturnValue(true);
  Object.assign(app, { isPackaged: packaged });
  try {
    registerFactoryLaunchIpc(() => null);
    if (!wiring.deps) throw new Error('the app launcher was not built');
    wiring.deps.installSendGate(home);
    const script = fs.readFileSync(path.join(home, 'bin', 'cowork-send-gate'), 'utf8');
    expect(script).toContain(helper);
    expect(script).not.toContain(otherHelper);
    expect(script).toContain(process.execPath);
  } finally {
    vi.mocked(factoryRunEnabled).mockReset();
    Object.assign(app, { isPackaged: false });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

describe("the app launcher's editor mode reader", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'editor-mode-wiring-')));
  const home = path.join(root, 'home');
  const project = path.join(root, 'project');
  const flagSettingsFile = path.join(root, 'session', 'settings.json');
  const write = (file: string, value: unknown) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(value));
  };
  fs.mkdirSync(project, { recursive: true });

  afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

  function readEditorMode(env: Record<string, string>) {
    registerFactoryLaunchIpc(() => null);
    if (!wiring.deps) throw new Error('the app launcher was not built');
    wiring.managedDir = path.join(root, 'managed');
    return wiring.deps.readEditorMode({ env, workingFolder: project, mainCheckoutRoot: null, flagSettingsFile });
  }

  it("reads the user settings in the tab env's CLAUDE_CONFIG_DIR over its HOME", async () => {
    write(path.join(root, 'vim-config', 'settings.json'), { editorMode: 'vim' });
    write(path.join(root, 'normal-config', 'settings.json'), { editorMode: 'normal' });
    write(path.join(home, '.claude', 'settings.json'), { editorMode: 'normal' });
    await expect(readEditorMode({ HOME: home, CLAUDE_CONFIG_DIR: path.join(root, 'vim-config') })).resolves.toBe('vim');
    write(path.join(home, '.claude', 'settings.json'), { editorMode: 'vim' });
    await expect(readEditorMode({ HOME: home, CLAUDE_CONFIG_DIR: path.join(root, 'normal-config') })).resolves.toBe('normal');
  });

  it("reads the user settings and the global config in the tab env's HOME", async () => {
    const own = path.join(root, 'own-home');
    write(path.join(own, '.claude', 'settings.json'), { editorMode: 'vim' });
    await expect(readEditorMode({ HOME: own })).resolves.toBe('vim');
    const fallback = path.join(root, 'fallback-home');
    write(path.join(fallback, '.claude.json'), { editorMode: 'vim' });
    await expect(readEditorMode({ HOME: fallback })).resolves.toBe('vim');
    await expect(readEditorMode({ HOME: path.join(root, 'empty-home') })).resolves.toBe('normal');
  });

  it("reads the tab's --settings file and the managed settings folder over the user settings", async () => {
    const user = path.join(root, 'flag-home');
    write(path.join(user, '.claude', 'settings.json'), { editorMode: 'normal' });
    write(flagSettingsFile, { editorMode: 'vim' });
    try {
      await expect(readEditorMode({ HOME: user })).resolves.toBe('vim');
      write(path.join(root, 'managed', 'managed-settings.json'), { editorMode: 'normal' });
      await expect(readEditorMode({ HOME: user })).resolves.toBe('normal');
    } finally {
      fs.rmSync(flagSettingsFile, { force: true });
      fs.rmSync(path.join(root, 'managed'), { recursive: true, force: true });
    }
  });
});
