import { app, ipcMain, Notification, shell, type BrowserWindow } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import type { FactoryNotificationStatus } from '../../shared/factory-notification-bridge';
import type { FactoryNotificationEvent, FactoryNotificationTarget } from '../../shared/factory-notifications';
import { authHeader } from '../server-auth';
import { activeStoreRoot, activeAccountDataRoot, factoryEditScope, canEditFactoryStore } from '../server-process';
import { answeredSend, FactoryActivityNotifier, isActivityFailureCandidate, refreshForActivity } from './activity-notifier';
import { createNotificationAuthorizationReader, type NotificationAuthorization } from './notification-authorization';
import { NotificationPreferencesStore, registerNotificationPreferencesIpc } from './notification-preferences';
import { FactoryAskNotifier } from './ask-notifier';
import {
  dropDoneFactoryChatDrafts, factoryCoordinatorStopped, factoryPausingTurnChanged, factorySendRecordChanged, factorySnapshotRead, factoryWorkItemClosed,
  launchSidecarTarget,
} from './launch-wiring';
import { changedSendRecord } from './send-queue';
import { notificationLanguage } from './notification-language';
import { startFactoryNotifierStream } from './notifier-stream';
import { fromMainWindowTopFrame } from './sender-frame';
import { factoryRunEnabled } from './worktrees';

/* cowork-server's work_items.WorkItemChanged: a change of `state` to one of
   CLOSED_WORK_ITEM_STATES, every state but draft and in_progress. */
export function closedWorkItem(event: { kind: string; data: Record<string, unknown> }): boolean {
  const state = event.data.state;
  return event.kind === 'work_item.changed' && typeof state === 'object' && state !== null && 'new' in state
    && typeof state.new === 'string' && state.new !== 'draft' && state.new !== 'in_progress';
}

function activeTarget() {
  if (!factoryRunEnabled()) return null;
  const sidecar = launchSidecarTarget();
  const storeKey = activeStoreRoot();
  return sidecar && storeKey ? { origin: sidecar.origin, generation: sidecar.generation, storeKey, headers: authHeader() } : null;
}

export function registerFactoryNotifications(
  window: () => BrowserWindow | null,
  focus: () => void,
  readAuthorization: () => Promise<NotificationAuthorization> = createNotificationAuthorizationReader(),
) {
  let unavailableStore: string | undefined;
  /* macOS's own setting, read at launch and on each focus of the window, so the
     notice shows before any ask and clears once the user turns notifications on. */
  let systemDenied = false;
  let reading = false;
  let readAgain = false;
  let pending: { store: string; click: NonNullable<FactoryNotificationStatus['click']> } | null = null;
  let clickId = 0;
  let locale = app.getLocale();
  let translate = notificationLanguage(locale);
  const changed = () => {
    const win = window();
    if (win && !win.isDestroyed()) win.webContents.send(IPC.FACTORY_NOTIFIER_CHANGE);
  };
  /* One read at a time: each holds a libuv worker until macOS answers. A focus
     during a read asks for one more read after it, and only that newer answer
     applies. */
  async function readSystemSetting() {
    if (reading) { readAgain = true; return; }
    reading = true;
    try {
      do {
        readAgain = false;
        const authorization = await readAuthorization();
        if (!readAgain) applySystemSetting(authorization);
      } while (readAgain);
    } finally {
      reading = false;
    }
  }
  function applySystemSetting(authorization: NotificationAuthorization) {
    const denied = authorization === 'denied';
    if (denied === systemDenied) return;
    /* Turning notifications on in System Settings also retires an earlier
       failed delivery, the Dock dot included; a later refusal raises the
       notice again. */
    if (authorization === 'allowed') {
      unavailableStore = undefined;
      policy.permissionRestored();
    }
    systemDenied = denied;
    changed();
  }
  function open(target: FactoryNotificationTarget) {
    const store = activeTarget()?.storeKey;
    if (!store) return;
    pending = { store, click: { id: ++clickId, target } };
    focus();
    changed();
  }
  const settings = new NotificationPreferencesStore(() => {
    const scope = factoryEditScope();
    return scope && canEditFactoryStore(scope) ? activeAccountDataRoot() : null;
  });
  let project: { id: string; label: string } | undefined;
  const projectName = (id: string) => project?.id === id ? project.label : undefined;
  const policy = new FactoryAskNotifier({
    projectName,
    now: Date.now,
    isFocused: () => window()?.isFocused() ?? false,
    asksEnabled: () => settings.current().asks,
    badgeEnabled: () => activeTarget() !== null && settings.current().badge,
    /* `app.dock` is there only on macOS, the one platform Factory runs on. */
    setBadge: (waiting) => { if (factoryRunEnabled()) app.dock?.setBadge(waiting ? '•' : ''); },
    translate: (key, vars) => translate(key, vars),
    onFailed: () => { unavailableStore = activeTarget()?.storeKey; changed(); },
    onAvailable: () => { unavailableStore = undefined; systemDenied = false; changed(); },
    open,
    post: (content, handlers) => {
      const store = activeTarget()?.storeKey;
      if (!Notification.isSupported()) {
        handlers.failed();
        return { close() {} };
      }
      const notification = new Notification(content);
      notification.on('show', () => { if (store && activeTarget()?.storeKey === store) handlers.shown(); });
      notification.on('click', () => { if (store && activeTarget()?.storeKey === store) handlers.click(); });
      notification.on('failed', () => { if (store && activeTarget()?.storeKey === store) handlers.failed(); });
      notification.show();
      return notification;
    },
  });
  const activity = new FactoryActivityNotifier({
    projectName,
    enabled: kind => settings.current()[kind],
    isFocused: () => window()?.isFocused() ?? false,
    post: (banner, target) => { policy.post(banner, target); },
    translate: (key, vars) => translate(key, vars),
  });
  registerNotificationPreferencesIpc(window, settings, () => policy.refreshBadge());
  /* The agents a Pause is stopping, from the store's events: cowork-server's
     `stop.requested` says `how`, "wrap_up" for a Pause, and a Stop that takes
     the Pause over, or the agent's `stopped`, ends it. The end of a pausing
     agent's turn makes its note due, and a turn that starts by itself before
     the note needs a key of its own. The set holds no Pause
     from before the stream opened, which the Stop poll's own tick covers.
     Claude Code can also open a turn in a paused agent when a command it left
     in the background finishes, and the sidecar stops that one too. */
  const pausing = new Set<string>();
  function followPause(event: FactoryNotificationEvent) {
    const id = event.session_id;
    if (!id) return;
    if (event.kind === 'stop.requested' && event.data.how === 'wrap_up') pausing.add(id);
    else if (event.kind === 'stop.requested' || event.kind === 'stopped') pausing.delete(id);
    else if ((event.kind === 'turn.ended' || event.kind === 'turn.started') && pausing.has(id)) factoryPausingTurnChanged();
    else if (event.kind === 'turn.started' && event.data.opened_by === 'task_notification') factoryPausingTurnChanged();
  }
  const stream = startFactoryNotifierStream({
    target: activeTarget,
    refreshForEvent: (event, state) => refreshForActivity(event, state)
      || (event.kind === 'stopped' && state.open_asks.some(ask => ask.coordinator_writing && ask.session_id === event.session_id)),
    onSnapshot: (state, after) => {
      policy.onSnapshot(state);
      activity.onSnapshot(state, after);
      /* The stream checked that the snapshot is the active store's. */
      const store = activeStoreRoot();
      if (store) dropDoneFactoryChatDrafts(store, state.sessions);
      factorySnapshotRead();
    },
    onEvent: async (event, readBefore, readProjectLabel) => {
      const record = changedSendRecord(event);
      if (record) factorySendRecordChanged(record.recordId, record.state);
      if (closedWorkItem(event)) factoryWorkItemClosed();
      /* Only a coordinator works on no work item. */
      if (event.kind === 'stopped' && !event.work_item_id) factoryCoordinatorStopped();
      followPause(event);
      project = undefined;
      if (!event.work_item_id && !window()?.isFocused() && (
        (event.kind === 'ask.opened' && settings.current().asks)
        || (isActivityFailureCandidate(event) && settings.current().failures)
        || (answeredSend(event) && settings.current().notes)
      )) {
        const label = await readProjectLabel();
        if (label) project = { id: event.project_id, label };
      }
      policy.onEvent(event);
      await activity.onEvent(event, readBefore);
    },
    onReset: () => {
      policy.reset();
      activity.reset();
      pausing.clear();
      unavailableStore = undefined;
      pending = null;
      changed();
    },
  });

  ipcMain.handle(IPC.FACTORY_NOTIFIER_STATUS, (event, language: unknown, handled: unknown) => {
    if (!fromMainWindowTopFrame(event, window())) throw new Error('refused');
    if (typeof language === 'string' && language !== locale) {
      locale = language;
      translate = notificationLanguage(language);
    }
    /* A queued click belongs to the account/store that posted it. The window
       may ask for status after sign-out and before the sidecar restart hook. */
    const store = factoryEditScope()?.storeRoot;
    if (pending && (pending.store !== store || pending.click.id === handled)) pending = null;
    return { unavailable: !!store && (systemDenied || unavailableStore === store), click: pending?.click ?? null } satisfies FactoryNotificationStatus;
  });
  ipcMain.handle(IPC.FACTORY_NOTIFIER_SYSTEM_SETTINGS, (event) => {
    if (!fromMainWindowTopFrame(event, window()) || !factoryRunEnabled()) throw new Error('refused');
    return shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension');
  });
  app.on('browser-window-focus', (_event, focused) => {
    if (focused === window()) void readSystemSetting();
  });
  void readSystemSetting();
  return stream;
}
