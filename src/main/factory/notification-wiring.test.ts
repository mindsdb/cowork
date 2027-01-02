import { beforeEach, expect, it, vi } from 'vitest';
import type { FactoryAskNotifierOptions } from './ask-notifier';
import type { BrowserWindow } from 'electron';
import type { NotificationAuthorization } from './notification-authorization';
import { registerFactoryNotifications } from './notification-wiring';
import { IPC } from '../../shared/ipc-channels';
import type { FactoryNotificationSnapshot } from '../../shared/factory-notifications';

const test = vi.hoisted(() => ({
  store: 'first' as string | null,
  options: undefined as FactoryAskNotifierOptions | undefined,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  appEvents: new Map<string, (...args: unknown[]) => unknown>(),
  permissionRestored: vi.fn(),
  setBadge: vi.fn(),
  factoryRun: true,
  dropDone: vi.fn(),
  workItemClosed: vi.fn(),
  coordinatorStopped: vi.fn(),
  pausingTurnChanged: vi.fn(),
  snapshotRead: vi.fn(),
  stream: undefined as {
    onSnapshot(snapshot: FactoryNotificationSnapshot, after: number): void;
    onEvent(event: unknown, readBefore: unknown, readProjectLabel: () => Promise<string | null>): Promise<void>;
    onReset(): void;
  } | undefined,
}));
vi.mock('electron', () => ({
  app: {
    getLocale: () => 'en', dock: { setBadge: test.setBadge },
    on: (name: string, fn: (...args: unknown[]) => unknown) => test.appEvents.set(name, fn),
  },
  shell: {}, Notification: vi.fn(),
  ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => test.handlers.set(channel, fn) },
}));
vi.mock('../server-process', () => ({
  activeStoreRoot: () => test.store,
  activeAccountDataRoot: () => test.store,
  factoryEditScope: () => test.store ? { storeRoot: test.store } : null,
  canEditFactoryStore: () => test.store !== null,
}));
vi.mock('../server-auth', () => ({ authHeader: () => ({}) }));
vi.mock('./worktrees', () => ({ factoryRunEnabled: () => test.factoryRun }));
vi.mock('./launch-wiring', () => ({
  launchSidecarTarget: () => ({ origin: 'http://127.0.0.1:8000', generation: 'one' }),
  dropDoneFactoryChatDrafts: test.dropDone,
  factoryWorkItemClosed: test.workItemClosed,
  factoryCoordinatorStopped: test.coordinatorStopped,
  factoryPausingTurnChanged: test.pausingTurnChanged,
  factorySnapshotRead: test.snapshotRead,
}));
vi.mock('./notifier-stream', () => ({ startFactoryNotifierStream: (options: NonNullable<typeof test.stream>) => {
  test.stream = options;
  return { refresh() {}, stop() {} };
} }));
vi.mock('./ask-notifier', () => ({ FactoryAskNotifier: class {
  constructor(options: FactoryAskNotifierOptions) { test.options = options; }
  permissionRestored() { test.permissionRestored(); }
  onSnapshot() {}
  onEvent() {}
  reset() {}
} }));
vi.mock('./sender-frame', () => ({ fromMainWindowTopFrame: () => true }));

beforeEach(() => {
  test.store = 'first';
  test.handlers.clear();
  test.appEvents.clear();
  test.permissionRestored.mockClear();
  test.setBadge.mockClear();
  test.factoryRun = true;
  test.dropDone.mockClear();
  test.workItemClosed.mockClear();
  test.coordinatorStopped.mockClear();
  test.pausingTurnChanged.mockClear();
  test.snapshotRead.mockClear();
});

const unknown = async () => 'unknown' as const;

it('draws a dot with no number on the Dock while something waits, clears it after, and leaves the Dock alone outside a Factory run', () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  test.options!.setBadge(true);
  expect(test.setBadge).toHaveBeenLastCalledWith('•');
  test.options!.setBadge(false);
  expect(test.setBadge).toHaveBeenLastCalledWith('');
  test.factoryRun = false;
  test.options!.setBadge(true);
  expect(test.setBadge).toHaveBeenCalledTimes(2);
});

it('drops a queued click and the failed-alert status on an account switch before the restart hook runs', () => {
  const focus = vi.fn();
  registerFactoryNotifications(() => null, focus, unknown);
  const status = test.handlers.get(IPC.FACTORY_NOTIFIER_STATUS)!;
  const target = { kind: 'work-item', workItemId: 'previous-work' } as const;
  test.options!.open(target);
  test.options!.onFailed();
  expect(focus).toHaveBeenCalledOnce();
  expect(status({}, 'en')).toEqual({ click: { id: 1, target }, unavailable: true });
  test.store = 'second';
  expect(status({}, 'en')).toEqual({ click: null, unavailable: false });
  test.store = 'first';
  expect(status({}, 'en')).toMatchObject({ click: null });
});

it('keeps a new click pending across an acknowledgment of the previous click in the same store', () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  const status = test.handlers.get(IPC.FACTORY_NOTIFIER_STATUS)!;
  test.options!.open({ kind: 'inbox', needsYou: true });
  const newer = { kind: 'work-item', workItemId: 'second-work' } as const;
  test.options!.open(newer);
  expect(status({}, 'en', 1)).toEqual({ click: { id: 2, target: newer }, unavailable: false });
  expect(status({}, 'en', 2)).toEqual({ click: null, unavailable: false });
});

/* A reader whose answers the test hands out one at a time. */
function scriptedReader(...answers: NotificationAuthorization[]) {
  const read = vi.fn(async () => answers.shift() ?? 'unknown');
  return read;
}

function launch(read: () => Promise<NotificationAuthorization>) {
  const send = vi.fn();
  const window = { isDestroyed: () => false, webContents: { send } } as unknown as BrowserWindow;
  registerFactoryNotifications(() => window, vi.fn(), read);
  const status = test.handlers.get(IPC.FACTORY_NOTIFIER_STATUS)!;
  const focusWindow = async (which: BrowserWindow = window) => {
    test.appEvents.get('browser-window-focus')!({}, which);
    await flush();
  };
  return { status, focusWindow, send };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

it('shows the notice at launch, before any ask, when macOS denies notifications', async () => {
  const { status, send } = launch(scriptedReader('denied'));
  await flush();
  expect(send).toHaveBeenCalledWith(IPC.FACTORY_NOTIFIER_CHANGE);
  expect(status({}, 'en')).toEqual({ click: null, unavailable: true });
});

it.each(['allowed', 'unknown'] as const)('keeps the notice hidden at launch when the read says %s', async (answer) => {
  const { status } = launch(scriptedReader(answer));
  await flush();
  expect(status({}, 'en')).toEqual({ click: null, unavailable: false });
});

it('reads without constructing a notification', async () => {
  const { Notification } = await import('electron');
  launch(scriptedReader('denied'));
  await flush();
  expect(Notification).not.toHaveBeenCalled();
});

it('reads again when the main window gains focus, and clears the notice once notifications are on', async () => {
  const read = scriptedReader('denied', 'allowed');
  const { status, focusWindow } = launch(read);
  await flush();
  test.options!.onFailed();
  expect(status({}, 'en')).toMatchObject({ unavailable: true });
  expect(test.permissionRestored).not.toHaveBeenCalled();
  await focusWindow();
  expect(read).toHaveBeenCalledTimes(2);
  expect(status({}, 'en')).toMatchObject({ unavailable: false });
  expect(test.permissionRestored).toHaveBeenCalledOnce();
});

it('ignores focus on another window', async () => {
  const read = scriptedReader('denied');
  const { focusWindow } = launch(read);
  await flush();
  await focusWindow({} as BrowserWindow);
  expect(read).toHaveBeenCalledOnce();
});

it('still raises the notice on a refused delivery after an allowed launch', async () => {
  const { status, focusWindow } = launch(scriptedReader('allowed', 'allowed'));
  await flush();
  test.options!.onFailed();
  expect(status({}, 'en')).toMatchObject({ unavailable: true });
  await focusWindow();
  expect(status({}, 'en')).toMatchObject({ unavailable: true });
  expect(test.permissionRestored).not.toHaveBeenCalled();
});

it('keeps an earlier failed delivery when a focus read cannot tell', async () => {
  const { status, focusWindow } = launch(scriptedReader('denied', 'unknown'));
  await flush();
  test.options!.onFailed();
  await focusWindow();
  expect(status({}, 'en')).toMatchObject({ unavailable: true });
});

it('hides the notice once a notification shows, whatever the launch read said', async () => {
  const { status } = launch(scriptedReader('denied'));
  await flush();
  test.options!.onAvailable!();
  expect(status({}, 'en')).toMatchObject({ unavailable: false });
});

it('runs one read at a time, and a focus during a read reads once more after it with only the newer answer applied', async () => {
  let releaseFirst!: (value: NotificationAuthorization) => void;
  const answers: Array<Promise<NotificationAuthorization>> = [
    new Promise(resolve => { releaseFirst = resolve; }),
    Promise.resolve('allowed'),
  ];
  const read = vi.fn(() => answers.shift()!);
  const { status, focusWindow, send } = launch(read);
  await focusWindow();
  await focusWindow();
  expect(read).toHaveBeenCalledOnce();
  releaseFirst('denied');
  await flush();
  expect(read).toHaveBeenCalledTimes(2);
  expect(status({}, 'en')).toMatchObject({ unavailable: false });
  expect(send).not.toHaveBeenCalled();
});

it('shows no notice while no store is active, and shows it once one is', async () => {
  test.store = null;
  const { status } = launch(scriptedReader('denied'));
  await flush();
  expect(status({}, 'en')).toMatchObject({ unavailable: false });
  test.store = 'first';
  expect(status({}, 'en')).toMatchObject({ unavailable: true });
});

it("hands each snapshot's agents to the Chat drafts' Done drop, for the store the snapshot came from", () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  const sessions = [{ session_id: '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55', name: 'build-1', state: 'done' }];
  test.stream!.onSnapshot({ epoch: 1, as_of_seq: 4, open_asks: [], sessions, work_items: [] }, 4);
  expect(test.dropDone).toHaveBeenCalledExactlyOnceWith('first', sessions);
  test.store = null;
  test.stream!.onSnapshot({ epoch: 1, as_of_seq: 5, open_asks: [], sessions, work_items: [] }, 5);
  expect(test.dropDone).toHaveBeenCalledOnce();
});

it("asks the Stop poll at every new snapshot, which finds a deleted project's coordinator still to end", () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  expect(test.snapshotRead).not.toHaveBeenCalled();
  for (const seq of [4, 5]) test.stream!.onSnapshot({ epoch: 1, as_of_seq: seq, open_asks: [], sessions: [], work_items: [] }, seq);
  expect(test.snapshotRead).toHaveBeenCalledTimes(2);
});

it("asks the Stop poll for the closed item's agents when a work item closes, and only then", async () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  const event = (data: Record<string, unknown>, kind = 'work_item.changed') => ({
    kind, seq: 9, project_id: 'project', work_item_id: 'wi_1', session_id: null, at: '2026-12-16T00:00:00Z', data,
  });
  const send = (data: Record<string, unknown>, kind?: string) => test.stream!.onEvent(event(data, kind), vi.fn(), async () => null);
  for (const closed of ['done', 'dropped', 'combined']) await send({ state: { old: 'in_progress', new: closed } });
  expect(test.workItemClosed).toHaveBeenCalledTimes(3);
  test.workItemClosed.mockClear();
  await send({ state: { old: 'done', new: 'in_progress' } });
  await send({ state: { old: null, new: 'draft' } });
  await send({ title: { old: 'a', new: 'b' } });
  await send({ state: 'done' });
  await send({ state: { old: 'in_progress', new: 'done' } }, 'work_item.created');
  expect(test.workItemClosed).not.toHaveBeenCalled();
});

/* A pause whose text was typed leaves the Stop poll nothing to wait for, so
   without this ask nobody ends the process once the note's turn ends. */
it('asks the Stop poll when a coordinator stops, and for no other agent or event', async () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  const send = (kind: string, work_item_id: string | null) => test.stream!.onEvent({
    kind, seq: 9, project_id: 'project', work_item_id, session_id: 'coord', at: '2026-12-24T00:00:00Z', data: { how: 'wrap_up' },
  }, vi.fn(), async () => null);
  await send('stopped', 'wi_1');
  await send('stop.requested', null);
  expect(test.coordinatorStopped).not.toHaveBeenCalled();
  await send('stopped', null);
  expect(test.coordinatorStopped).toHaveBeenCalledOnce();
});

/* The turn's end moves a Pause to its note, whose command the Stop poll's own
   tick would bring up to five seconds later. */
it("asks the Stop poll when a pausing agent's turn ends or starts, and for no other agent's turn", async () => {
  registerFactoryNotifications(() => null, vi.fn(), unknown);
  const send = (kind: string, session_id: string | null, data: Record<string, unknown> = {}) => test.stream!.onEvent({
    kind, seq: 9, project_id: 'project', work_item_id: 'wi_1', session_id, at: '2026-12-30T00:00:00Z', data,
  }, vi.fn(), async () => null);
  /* A turn that starts by itself before the note needs a key of its own. */
  const asked = async (session_id: string | null) => {
    test.pausingTurnChanged.mockClear();
    await send('turn.ended', session_id, { reason: 'interrupt' });
    const ended = test.pausingTurnChanged.mock.calls.length;
    await send('turn.started', session_id, { opened_by: 'peer_message' });
    expect(test.pausingTurnChanged).toHaveBeenCalledTimes(2 * ended);
    return ended;
  };
  expect(await asked('build-1')).toBe(0);
  await send('stop.requested', 'build-1', { how: 'wrap_up' });
  await send('stop.updated', 'build-1', { outcome: 'dispatched' });
  expect(test.pausingTurnChanged).not.toHaveBeenCalled();
  expect(await asked('build-1')).toBe(1);
  expect(await asked('build-2')).toBe(0);
  expect(await asked(null)).toBe(0);
  /* The note's own turn ends too, and then the agent is Paused. */
  expect(await asked('build-1')).toBe(1);
  await send('stopped', 'build-1', { how: 'wrap_up' });
  expect(await asked('build-1')).toBe(0);
  /* A command the paused agent left in the background finished, and its notice opened a turn, which the sidecar stops. */
  await send('turn.started', 'build-1', { opened_by: 'task_notification' });
  expect(test.pausingTurnChanged).toHaveBeenCalledOnce();
  /* A Stop that takes the Pause over needs no note. */
  await send('stop.requested', 'build-1', { how: 'wrap_up' });
  await send('stop.requested', 'build-1', { how: 'now' });
  expect(await asked('build-1')).toBe(0);
  /* Another store's agents start from none. */
  await send('stop.requested', 'build-1', { how: 'wrap_up' });
  test.stream!.onReset();
  expect(await asked('build-1')).toBe(0);
});
