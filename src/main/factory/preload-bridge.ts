import type { IpcRenderer, IpcRendererEvent } from 'electron';
import type { FactoryWorkspaceBridge } from '../../shared/factory-workspace';
import type { FactoryChatDraftsBridge } from '../../shared/factory-chat-drafts';
import type { FactoryNotificationBridge } from '../../shared/factory-notification-bridge';
import type { FactoryHealthBridge } from '../../shared/factory-cli';
import {
  hostedAgentsRun, type FactoryLaunchBridge, type HostedAgentInfo, type QuitAsk, type RestoreCard, type RestoreStopNotice, type TerminalChunk,
} from '../../shared/factory-launch';
import type { FactoryRecordsBridge } from '../../shared/factory-records';
import type { FactoryStartBridge, FactoryStartFailure } from '../../shared/factory-start';
import type { FactorySendQueueBridge, SendQueueSnapshot } from '../../shared/factory-send-queue';
import type { FactoryTrayBridge } from '../../shared/factory-tray';
import type { QueuedStartChange } from '../../shared/factory-queued-start';
import { IPC } from '../../shared/ipc-channels';

/* The preload's `factoryStart` member (preload.ts). The renderer reaches it
   only through platform/host.ts. */
export function factoryStartBridge(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): FactoryStartBridge {
  return {
    getState: () => ipc.invoke(IPC.FACTORY_START_STATE_GET),
    onStateChange: (callback) => {
      const listener = (_event: IpcRendererEvent, state: FactoryStartFailure | null) => callback(state);
      ipc.on(IPC.FACTORY_START_STATE, listener);
      return () => { ipc.removeListener(IPC.FACTORY_START_STATE, listener); };
    },
    showServerLog: () => ipc.invoke(IPC.FACTORY_SHOW_SERVER_LOG),
    quit: () => ipc.invoke(IPC.FACTORY_QUIT),
  };
}

export function factoryWorkspaceBridge(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): FactoryWorkspaceBridge {
  return {
    read: () => ipc.invoke(IPC.FACTORY_WORKSPACE_READ),
    save: (scope, layout) => ipc.invoke(IPC.FACTORY_WORKSPACE_SAVE, scope, layout),
    captureClose: active => ipc.invoke(IPC.FACTORY_WORKSPACE_CAPTURE_CLOSE, active),
    onCloseTab(callback) {
      const listener = () => callback();
      ipc.on(IPC.FACTORY_WORKSPACE_CLOSE_TAB, listener);
      return () => { ipc.removeListener(IPC.FACTORY_WORKSPACE_CLOSE_TAB, listener); };
    },
  };
}

export function factoryNotificationBridge(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): FactoryNotificationBridge {
  return {
    readPreferences: () => ipc.invoke(IPC.FACTORY_NOTIFICATION_PREFERENCES_GET),
    setPreference: (scope, key, enabled) => ipc.invoke(IPC.FACTORY_NOTIFICATION_PREFERENCE_SET, scope, key, enabled),
    status: (locale, handledClick) => ipc.invoke(IPC.FACTORY_NOTIFIER_STATUS, locale, handledClick),
    onChange(callback) {
      const listener = () => callback();
      ipc.on(IPC.FACTORY_NOTIFIER_CHANGE, listener);
      return () => { ipc.removeListener(IPC.FACTORY_NOTIFIER_CHANGE, listener); };
    },
    openSystemSettings: () => ipc.invoke(IPC.FACTORY_NOTIFIER_SYSTEM_SETTINGS),
  };
}

/* The preload's `factoryHealth` member (preload.ts), for the Factory health
   pane and the Start box's Codex model menu. The renderer reaches it only
   through platform/host.ts. */
export function factoryHealthBridge(ipc: Pick<IpcRenderer, 'invoke'>): FactoryHealthBridge {
  return {
    cliVersions: () => ipc.invoke(IPC.FACTORY_CLI_VERSIONS),
    codexModels: () => ipc.invoke(IPC.FACTORY_CODEX_MODELS),
    personalSignInStatus: (harness) => ipc.invoke(IPC.FACTORY_PERSONAL_SIGN_IN_STATUS, harness),
    openPersonalSignIn: (harness) => ipc.invoke(IPC.FACTORY_PERSONAL_SIGN_IN_OPEN, harness),
  };
}

/* The preload's `factoryRecords` member (preload.ts), for Settings › Factory ›
   Records. The renderer reaches it only through platform/host.ts. */
export function factoryRecordsBridge(ipc: Pick<IpcRenderer, 'invoke'>): FactoryRecordsBridge {
  return {
    deleteAll: () => ipc.invoke(IPC.FACTORY_RECORDS_DELETE_ALL),
    pending: () => ipc.invoke(IPC.FACTORY_RECORDS_PENDING),
  };
}

/* The preload's `factoryLaunch` member (preload.ts): a go's Claude Code
   launch and its agent's Terminal. */
export function factoryLaunchBridge(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): FactoryLaunchBridge {
  function subscribe<A extends unknown[]>(channel: string, callback: (...args: A) => void): () => void {
    const listener = (_event: IpcRendererEvent, ...args: unknown[]) => callback(...(args as A));
    ipc.on(channel, listener);
    return () => { ipc.removeListener(channel, listener); };
  }
  return {
    preflight: (harness, checkouts) => ipc.invoke(IPC.FACTORY_LAUNCH_PREFLIGHT,
      ...(harness === undefined ? [] : checkouts === undefined ? [harness] : [harness, checkouts])),
    projectChecks: (context) => ipc.invoke(IPC.FACTORY_LAUNCH_PROJECT_CHECKS, context),
    supportsEngine: () => true,
    supportsHostedClaude: () => hostedAgentsRun(process.platform, process.arch),
    readMemory: () => ipc.invoke(IPC.FACTORY_MEMORY_READ),
    readPermission: (request) => ipc.invoke(IPC.FACTORY_PERMISSION_READ, request),
    checkLibraryFolder: (folder) => ipc.invoke(IPC.FACTORY_LIBRARY_FOLDER_CHECK, folder),
    checkExtraFolders: (folders) => ipc.invoke(IPC.FACTORY_EXTRA_FOLDERS_CHECK, folders),
    readClaudeTrust: (folders) => ipc.invoke(IPC.FACTORY_CLAUDE_TRUST_READ, folders),
    heldSetup: (askId) => ipc.invoke(IPC.FACTORY_HELD_SETUP, askId),
    runningStarts: () => ipc.invoke(IPC.FACTORY_RUNNING_STARTS),
    cancelQueuedStart: (askId, queuedAt) => ipc.invoke(IPC.FACTORY_QUEUED_START_CANCEL, askId, queuedAt),
    onQueuedStart(callback) {
      const onChange = (_event: IpcRendererEvent, change: QueuedStartChange) => callback(change);
      ipc.on(IPC.FACTORY_QUEUED_START_CHANGED, onChange);
      return () => { ipc.removeListener(IPC.FACTORY_QUEUED_START_CHANGED, onChange); };
    },
    checkBranch: (target) => ipc.invoke(IPC.FACTORY_BRANCH_CHECK, target),
    previewWorktree: (opening) => ipc.invoke(IPC.FACTORY_WORKTREE_PREVIEW, opening),
    worktreeAuthority: (id) => ipc.invoke(IPC.FACTORY_WORKTREE_AUTHORITY, id),
    reacquireWorktree: (id, expectedHolder) => ipc.invoke(IPC.FACTORY_WORKTREE_REACQUIRE, id, expectedHolder),
    launch: (askId, ...args) => ipc.invoke(IPC.FACTORY_LAUNCH, askId, ...args),
    endAgent: (sessionId, askIds) => ipc.invoke(IPC.FACTORY_END_AGENT, sessionId, askIds),
    setVisible: (sessionId, visible) => ipc.invoke(IPC.FACTORY_TERMINAL_VISIBILITY, sessionId, visible),
    agents: () => ipc.invoke(IPC.FACTORY_AGENTS),
    agentStatus: (sessionId, launchSeq) => ipc.invoke(IPC.FACTORY_AGENT_STATUS, sessionId, launchSeq),
    stopNow: (sessionId, force = false, interruptPending = false, ...confirmation) =>
      ipc.invoke(IPC.FACTORY_STOP_NOW, sessionId, force, interruptPending, ...confirmation),
    stopAllNow: () => ipc.invoke(IPC.FACTORY_STOP_ALL_NOW),
    stop: (sessionId, ...confirmation) => ipc.invoke(IPC.FACTORY_STOP, sessionId, ...confirmation),
    stopAll: () => ipc.invoke(IPC.FACTORY_STOP_ALL),
    page: (sessionId, after) => ipc.invoke(IPC.FACTORY_TERMINAL_PAGE, sessionId, after),
    write: (sessionId, data, launchSeq) => { void ipc.invoke(IPC.FACTORY_TERMINAL_INPUT, sessionId, data, ...(launchSeq === undefined ? [] : [launchSeq])); },
    resize: (sessionId, cols, rows) => { void ipc.invoke(IPC.FACTORY_TERMINAL_RESIZE, sessionId, cols, rows); },
    onData: (callback) => subscribe<[string, TerminalChunk]>(IPC.FACTORY_TERMINAL_DATA, callback),
    onExit: (callback) => subscribe<[string, number | null, boolean?]>(IPC.FACTORY_TERMINAL_EXIT, callback),
    onOpened: (callback) => subscribe<[HostedAgentInfo]>(IPC.FACTORY_AGENT_OPENED, callback),
    onAgentStatusChanged: (callback) => subscribe<[string]>(IPC.FACTORY_AGENT_STATUS_CHANGED, callback),
    previewStoppedAgent: sessionId => ipc.invoke(IPC.FACTORY_RESUME_PREVIEW, sessionId),
    coordinatorLifecycle: action => ipc.invoke(IPC.FACTORY_COORDINATOR_LIFECYCLE, action),
    promptStoppedCoordinator: (sessionId, revision, prompt) => ipc.invoke(IPC.FACTORY_COORDINATOR_PROMPT, sessionId, revision, prompt),
    replaceCoordinator: (sessionId, revision, edits, replacement) =>
      ipc.invoke(IPC.FACTORY_COORDINATOR_REPLACE, sessionId, revision, edits, replacement),
    continueStoppedAgent: (sessionId, revision, edits = [], reviewed = false) => ipc.invoke(IPC.FACTORY_RESUME_CONTINUE, sessionId, revision, edits, reviewed),
    resumeAgent: (sessionId, mode) => ipc.invoke(IPC.FACTORY_RESUME_AGENT, sessionId, ...(mode ? [mode] : [])),
    restartForPlan: (request) => ipc.invoke(IPC.FACTORY_PLAN_RESTART, request),
    restartForPicks: (request) => ipc.invoke(IPC.FACTORY_PICKS_RESTART, request),
    mindshubNotices: () => ipc.invoke(IPC.FACTORY_MINDSHUB_NOTICES),
    startAgain: (sessionId, row) => ipc.invoke(IPC.FACTORY_START_AGAIN, sessionId, ...(row === undefined ? [] : [row])),
    resumeStopped: (sessionId, launch) => ipc.invoke(IPC.FACTORY_RESUME_STOPPED, sessionId, launch),
    logCoordinatorBring: (line) => { void ipc.invoke(IPC.FACTORY_COORDINATOR_BRING_LOG, line); },
    restoreCard: () => ipc.invoke(IPC.FACTORY_RESTORE_CARD),
    dismissRestoreCard: () => ipc.invoke(IPC.FACTORY_RESTORE_CARD_DISMISS),
    onRestoreCard: (callback) => subscribe<[RestoreCard | null]>(IPC.FACTORY_RESTORE_CARD_CHANGED, callback),
    onQuitAsk: (callback) => subscribe<[QuitAsk]>(IPC.FACTORY_QUIT_ASK, callback),
    onQuitAskClosed: (callback) => subscribe<[string]>(IPC.FACTORY_QUIT_ASK_CLOSED, callback),
    onRelaunched: (callback) => subscribe<[string]>(IPC.FACTORY_AGENT_RELAUNCHED, callback),
    extraFoldersUnavailable: () => ipc.invoke(IPC.FACTORY_EXTRA_FOLDERS_UNAVAILABLE),
    dismissExtraFolderUnavailable: (sessionId) => ipc.invoke(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE_DISMISS, sessionId),
    retryExtraFolders: () => ipc.invoke(IPC.FACTORY_EXTRA_FOLDERS_RETRY),
    onExtraFolderUnavailable: (callback) => subscribe<[RestoreStopNotice]>(IPC.FACTORY_EXTRA_FOLDER_UNAVAILABLE, callback),
    quitAskShown: (id) => ipc.invoke(IPC.FACTORY_QUIT_ASK_SHOWN, id),
    answerQuit: (id, quit) => ipc.invoke(IPC.FACTORY_QUIT_ANSWER, id, quit),
  };
}

/* The preload's `factoryTray` member (preload.ts): a tray send, a Sent
   row's Retry or Ask again, and a Proposed send's Reopen and composer send,
   which desktop main posts to the sidecar and types into the writer's
   terminal, and the check of the writer's conversation before a Reopen's
   go. */
export function factoryTrayBridge(ipc: Pick<IpcRenderer, 'invoke'>): FactoryTrayBridge {
  return {
    send: (request) => ipc.invoke(IPC.FACTORY_TRAY_SEND, request),
    transfer: (request) => ipc.invoke(IPC.FACTORY_TRAY_TRANSFER, request),
    antonAdmission: true,
    antonReceipt: (receipt) => ipc.invoke(IPC.FACTORY_TRAY_ANTON_RECEIPT, receipt),
    retry: (request) => ipc.invoke(IPC.FACTORY_TRAY_RETRY, request),
    reopen: (request) => ipc.invoke(IPC.FACTORY_TRAY_REOPEN, request),
    reopenSend: (request) => ipc.invoke(IPC.FACTORY_TRAY_REOPEN_SEND, request),
    reopenCheck: (request) => ipc.invoke(IPC.FACTORY_TRAY_REOPEN_CHECK, request),
  };
}

/* The preload's `factoryChatDrafts` member (preload.ts): a hosted agent's
   unsent Chat text, which desktop main keeps per session. */
export function factoryChatDraftsBridge(ipc: Pick<IpcRenderer, 'invoke'>): FactoryChatDraftsBridge {
  return {
    read: (sessionId) => ipc.invoke(IPC.FACTORY_CHAT_DRAFT_READ, sessionId),
    write: (sessionId, text) => ipc.invoke(IPC.FACTORY_CHAT_DRAFT_WRITE, sessionId, text),
  };
}

/* The preload's `factorySendQueue` member (preload.ts): the window's text
   send to a hosted tab, its actions on queued items, and the queues'
   snapshot, which desktop main also pushes at each change. */
export function factorySendQueueBridge(ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>): FactorySendQueueBridge {
  return {
    deliverMail: (sessionId, mailBatchId) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, mailBatchId, box: 'mail_delivery' }),
    deliverSignOff: (sessionId, askId, line) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, askId, box: 'sign_off_delivery', ...(line && { line }) }),
    deliverPlanLine: (sessionId, askId, line) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, askId, line, box: 'plan_delivery' }),
    askCoordinator: (sessionId, box, workItemId) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, workItemId, box }),
    answerKept: (sessionId, askId, kept) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, askId, kept, box: 'kept_ask' }),
    askForReport: (sessionId) => ipc.invoke(IPC.FACTORY_SEND_TYPE, { sessionId, box: 'sub_session_report' }),
    type: (request) => ipc.invoke(IPC.FACTORY_SEND_TYPE, request),
    act: (action) => ipc.invoke(IPC.FACTORY_SEND_QUEUE_ACT, action),
    snapshot: () => ipc.invoke(IPC.FACTORY_SEND_QUEUE_SNAPSHOT),
    onChanged(listener) {
      const onSnapshot = (_event: IpcRendererEvent, snapshot: SendQueueSnapshot) => listener(snapshot);
      ipc.on(IPC.FACTORY_SEND_QUEUE_CHANGED, onSnapshot);
      return () => { ipc.removeListener(IPC.FACTORY_SEND_QUEUE_CHANGED, onSnapshot); };
    },
  };
}
