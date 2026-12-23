import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  quit: vi.fn(),
}));
const revealServerLog = vi.hoisted(() => vi.fn(async () => {}));
const readFactoryCliVersions = vi.hoisted(() => vi.fn());
const readCodexBundledModels = vi.hoisted(() => vi.fn());
const personalSignIn = vi.hoisted(() => ({
  readPersonalHarnessSignIn: vi.fn(async () => 'signed_out'),
  openPersonalHarnessSignIn: vi.fn(async () => true),
}));

vi.mock('electron', () => ({
  app: { quit: electron.quit },
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => { electron.handlers.set(channel, handler); } },
}));
vi.mock('./server-log-reveal', () => ({ revealServerLog }));
vi.mock('./cli-versions', () => ({ readFactoryCliVersions }));
vi.mock('./codex-models', () => ({ readCodexBundledModels }));
vi.mock('./personal-harness-sign-in', () => personalSignIn);
/* The Records handlers' real dependencies read the signed-in session and the
   running sidecar; these tests pass their own. */
vi.mock('../server-process', () => ({ canEditFactoryStore: vi.fn(), factoryEditScope: vi.fn(), noOtherServerLeft: vi.fn() }));
vi.mock('./launch-wiring', () => ({
  captureFactoryLaunchDocument: vi.fn(), forgetOwnersExitedFactoryTerminals: vi.fn(), launchSidecarTarget: vi.fn(),
}));
vi.mock('../minds-auth', () => ({ listMindsOrgs: vi.fn() }));

import { IPC } from '../../shared/ipc-channels';
import { FACTORY_NEWER_REFUSAL } from '../../shared/factory-contract';
import { SERVER_REFUSAL_PREFIX } from '../../shared/server-launch';
import type { CodexModelsRead, FactoryCliVersions } from '../../shared/factory-cli';
import { listMindsOrgs } from '../minds-auth';
import { organizationIds, registerFactoryDraftIpc, registerFactoryHealthIpc, registerFactoryRecordsIpc, registerFactoryStartIpc, type FactoryRecordsIpc } from './ipc';
import { noteFactoryStart, resetFactoryStartGuardForTests, settleFailedFactoryStart } from './restore-guard';

/* A newer-data refusal publishes without touching any file. */
async function publishNewerData(): Promise<void> {
  await settleFailedFactoryStart(noteFactoryStart({ DATABASE_URI: 'postgresql://db.internal/cowork' }), {
    output: `${SERVER_REFUSAL_PREFIX}${FACTORY_NEWER_REFUSAL}: 4af18a03 (revision 0044).\n`,
    exitMessage: 'The backend exited while starting up (code 1) after 1.0s.',
    sidecarExited: true,
  });
}

function fakeWindow(destroyed = false) {
  const send = vi.fn();
  const window = { isDestroyed: () => destroyed, webContents: { send } } as unknown as BrowserWindow;
  return { window, send };
}

beforeEach(() => {
  electron.handlers.clear();
  electron.quit.mockReset();
  revealServerLog.mockClear();
  readFactoryCliVersions.mockReset();
  readCodexBundledModels.mockReset();
  resetFactoryStartGuardForTests();
});

describe('registerFactoryStartIpc', () => {
  it('answers the state read with what the guard holds', async () => {
    registerFactoryStartIpc(() => null);
    expect(electron.handlers.get(IPC.FACTORY_START_STATE_GET)?.()).toBeNull();

    await publishNewerData();
    expect(electron.handlers.get(IPC.FACTORY_START_STATE_GET)?.()).toEqual({ kind: 'newer-commit' });
  });

  it('pushes each change to the main window', async () => {
    const { window, send } = fakeWindow();
    registerFactoryStartIpc(() => window);

    await publishNewerData();

    expect(send).toHaveBeenCalledWith(IPC.FACTORY_START_STATE, { kind: 'newer-commit' });
  });

  it('pushes nothing to a window that is gone', async () => {
    const { window, send } = fakeWindow(true);
    registerFactoryStartIpc(() => window);

    await publishNewerData();

    expect(send).not.toHaveBeenCalled();
  });

  it('shows the log the way Help > Reveal Logs does, and quits through the normal quit', async () => {
    registerFactoryStartIpc(() => null);

    await electron.handlers.get(IPC.FACTORY_SHOW_SERVER_LOG)?.();
    electron.handlers.get(IPC.FACTORY_QUIT)?.();

    expect(revealServerLog).toHaveBeenCalledOnce();
    expect(electron.quit).toHaveBeenCalledOnce();
  });
});

describe('registerFactoryHealthIpc', () => {
  const versions: FactoryCliVersions = {
    claude: { kind: 'version', version: '2.1.322' },
    codex: { kind: 'not_installed' },
  };

  /* A main window and the frames an IPC call can come from. */
  function mainWindowWithFrames(destroyed = false) {
    const mainFrame = { name: 'main frame' };
    const window = { isDestroyed: () => destroyed, webContents: { mainFrame } } as unknown as BrowserWindow;
    return { window, mainFrame };
  }

  function ask(senderFrame: unknown): unknown {
    return electron.handlers.get(IPC.FACTORY_CLI_VERSIONS)?.({ senderFrame });
  }

  it("answers the main window's main frame with a fresh read each time", async () => {
    readFactoryCliVersions.mockResolvedValue(versions);
    const { window, mainFrame } = mainWindowWithFrames();
    registerFactoryHealthIpc(() => window);

    await expect(ask(mainFrame)).resolves.toEqual(versions);
    await expect(ask(mainFrame)).resolves.toEqual(versions);
    expect(readFactoryCliVersions).toHaveBeenCalledTimes(2);
  });

  it("refuses a subframe of the main window and another window's frame", () => {
    const { window } = mainWindowWithFrames();
    const other = mainWindowWithFrames();
    registerFactoryHealthIpc(() => window);

    expect(() => ask({ name: 'subframe' })).toThrow('refused');
    expect(() => ask(other.mainFrame)).toThrow('refused');
    expect(readFactoryCliVersions).not.toHaveBeenCalled();
  });

  it('refuses a call with no sender frame, with no main window, or once the window is gone', () => {
    const { window, mainFrame } = mainWindowWithFrames();
    registerFactoryHealthIpc(() => window);
    expect(() => ask(null)).toThrow('refused');

    electron.handlers.clear();
    registerFactoryHealthIpc(() => null);
    expect(() => ask(mainFrame)).toThrow('refused');

    const gone = mainWindowWithFrames(true);
    electron.handlers.clear();
    registerFactoryHealthIpc(() => gone.window);
    expect(() => ask(gone.mainFrame)).toThrow('refused');

    expect(readFactoryCliVersions).not.toHaveBeenCalled();
  });

  it.each([
    [IPC.FACTORY_PERSONAL_SIGN_IN_STATUS, 'readPersonalHarnessSignIn', 'signed_out'],
    [IPC.FACTORY_PERSONAL_SIGN_IN_OPEN, 'openPersonalHarnessSignIn', true],
  ] as const)('accepts only personal harnesses from the main frame on %s', async (channel, method, answer) => {
    const { window, mainFrame } = mainWindowWithFrames();
    registerFactoryHealthIpc(() => window);
    const call = electron.handlers.get(channel)!;
    expect(() => call({ senderFrame: null }, 'claudeOwn')).toThrow('refused');
    expect(() => call({ senderFrame: {} }, 'codexOwn')).toThrow('refused');
    expect(() => call({ senderFrame: mainFrame }, 'codexMindsHub')).toThrow('refused');
    expect(() => call({ senderFrame: mainFrame }, { path: 'codexOwn' })).toThrow('refused');
    expect(personalSignIn[method]).not.toHaveBeenCalled();

    await expect(call({ senderFrame: mainFrame }, 'claudeOwn')).resolves.toBe(answer);
    await expect(call({ senderFrame: mainFrame }, 'codexOwn')).resolves.toBe(answer);
    expect(personalSignIn[method].mock.calls).toEqual([['claudeOwn'], ['codexOwn']]);
  });

  it("answers the main window's main frame with a fresh read of Codex's bundled models, and refuses any other frame", async () => {
    const models: CodexModelsRead = { kind: 'models', models: [{ id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', efforts: ['low', 'high'] }] };
    readCodexBundledModels.mockResolvedValue(models);
    const { window, mainFrame } = mainWindowWithFrames();
    const other = mainWindowWithFrames();
    registerFactoryHealthIpc(() => window);
    const askModels = (senderFrame: unknown) => electron.handlers.get(IPC.FACTORY_CODEX_MODELS)?.({ senderFrame });

    expect(() => askModels({ name: 'subframe' })).toThrow('refused');
    expect(() => askModels(other.mainFrame)).toThrow('refused');
    expect(() => askModels(null)).toThrow('refused');
    expect(readCodexBundledModels).not.toHaveBeenCalled();

    await expect(askModels(mainFrame)).resolves.toEqual(models);
    await expect(askModels(mainFrame)).resolves.toEqual(models);
    expect(readCodexBundledModels).toHaveBeenCalledTimes(2);
    expect(readFactoryCliVersions).not.toHaveBeenCalled();
  });
});

describe('registerFactoryDraftIpc', () => {
  /* A main window whose session counts the writes of its storage to disk. */
  function mainWindowWithSession(destroyed = false) {
    const mainFrame = { name: 'main frame' };
    const flushStorageData = vi.fn();
    const window = { isDestroyed: () => destroyed, webContents: { mainFrame } } as unknown as BrowserWindow;
    return { window, mainFrame, flushStorageData };
  }

  function ask(senderFrame: unknown, flushStorageData: () => void): unknown {
    return electron.handlers.get(IPC.FACTORY_LIBRARY_DRAFTS_FLUSH)?.({ senderFrame, sender: { session: { flushStorageData } } });
  }

  it("writes the main window's storage to disk when its main frame asks", () => {
    const { window, mainFrame, flushStorageData } = mainWindowWithSession();
    registerFactoryDraftIpc(() => window);

    ask(mainFrame, flushStorageData);
    ask(mainFrame, flushStorageData);
    expect(flushStorageData).toHaveBeenCalledTimes(2);
  });

  it("refuses a subframe, another window's frame, and a window that is gone", () => {
    const { window, flushStorageData } = mainWindowWithSession();
    const other = mainWindowWithSession();
    registerFactoryDraftIpc(() => window);
    expect(() => ask({ name: 'subframe' }, flushStorageData)).toThrow('refused');
    expect(() => ask(other.mainFrame, flushStorageData)).toThrow('refused');

    const gone = mainWindowWithSession(true);
    electron.handlers.clear();
    registerFactoryDraftIpc(() => gone.window);
    expect(() => ask(gone.mainFrame, flushStorageData)).toThrow('refused');
    expect(flushStorageData).not.toHaveBeenCalled();
  });
});

describe('registerFactoryRecordsIpc', () => {
  function mainWindowWithFrames(destroyed = false) {
    const mainFrame = { name: 'main frame' };
    const window = { isDestroyed: () => destroyed, webContents: { mainFrame } } as unknown as BrowserWindow;
    return { window, mainFrame };
  }

  /* The handlers' dependencies, with a document that belongs to the
     signed-in store unless `current` says otherwise. */
  function records(current: boolean | null = true) {
    const documentIsCurrent = vi.fn(() => current === true);
    const fake = {
      document: vi.fn(() => (current === null ? null : documentIsCurrent)),
      deleteAll: vi.fn(async () => ({ ok: true as const })),
      pending: vi.fn(() => ({ stores: [{ orgId: 'org-b', state: 'marked' as const }] })),
    } satisfies FactoryRecordsIpc;
    return { fake, documentIsCurrent };
  }

  const deleteAll = (senderFrame: unknown) => electron.handlers.get(IPC.FACTORY_RECORDS_DELETE_ALL)?.({ senderFrame });
  const pending = (senderFrame: unknown) => electron.handlers.get(IPC.FACTORY_RECORDS_PENDING)?.({ senderFrame });

  it("deletes for the main window's top frame, bound to the document it captured there", async () => {
    const { window, mainFrame } = mainWindowWithFrames();
    const { fake, documentIsCurrent } = records();
    registerFactoryRecordsIpc(() => window, fake);

    await expect(deleteAll(mainFrame)).resolves.toEqual({ ok: true });
    expect(fake.document).toHaveBeenCalledWith(window);
    expect(fake.deleteAll).toHaveBeenCalledWith(documentIsCurrent);
    expect(pending(mainFrame)).toEqual({ stores: [{ orgId: 'org-b', state: 'marked' }] });
  });

  it("refuses a subframe, another window's frame, no frame, and a window that is gone, and deletes nothing", () => {
    const { window } = mainWindowWithFrames();
    const other = mainWindowWithFrames();
    const { fake } = records();
    registerFactoryRecordsIpc(() => window, fake);
    for (const frame of [{ name: 'subframe' }, other.mainFrame, null]) {
      expect(() => deleteAll(frame)).toThrow('refused');
      expect(() => pending(frame)).toThrow('refused');
    }

    const gone = mainWindowWithFrames(true);
    electron.handlers.clear();
    registerFactoryRecordsIpc(() => gone.window, fake);
    expect(() => deleteAll(gone.mainFrame)).toThrow('refused');

    electron.handlers.clear();
    registerFactoryRecordsIpc(() => null, fake);
    expect(() => deleteAll(gone.mainFrame)).toThrow('refused');

    expect(fake.document).not.toHaveBeenCalled();
    expect(fake.deleteAll).not.toHaveBeenCalled();
    expect(fake.pending).not.toHaveBeenCalled();
  });

  it("refuses a document that doesn't belong to the signed-in store", () => {
    const { window, mainFrame } = mainWindowWithFrames();
    const { fake } = records(null);
    registerFactoryRecordsIpc(() => window, fake);
    expect(() => deleteAll(mainFrame)).toThrow('refused');
    expect(fake.deleteAll).not.toHaveBeenCalled();
  });
});

/* Delete all marks the store of an organization missing from these ids as
   one no process serves again, so a read that may miss organizations must
   answer null, which marks every store as one a process may serve again. */
describe('organizationIds', () => {
  const acme = { id: 'org-acme', name: 'acme', displayName: 'Acme', isPersonal: false };
  const personal = { id: 'org-me', name: 'personal_u1', displayName: 'Personal Organization', isPersonal: true };

  it("answers the ids of a full read of the person's organizations", async () => {
    vi.mocked(listMindsOrgs).mockResolvedValue({ orgs: [acme, personal], activeOrgId: 'org-me' });
    expect(await organizationIds()).toEqual(new Set(['org-acme', 'org-me']));
  });

  it('answers null for a read that may have missed some', async () => {
    vi.mocked(listMindsOrgs).mockResolvedValue({ orgs: [personal], activeOrgId: 'org-me', complete: false });
    expect(await organizationIds()).toBeNull();
  });
});
