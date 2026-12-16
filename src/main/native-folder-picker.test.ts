import path from 'node:path';
import type { BrowserWindow } from 'electron';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { nativeFolderPicker } from './native-folder-picker';
import { clearServerCredentials, newServerCredentials, publishServerCredentials, repositoryFolderGrant } from './server-auth';

const { showOpenDialog, currentDocument, editable } = vi.hoisted(() => ({
  showOpenDialog: vi.fn(), currentDocument: vi.fn(), editable: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: () => process.cwd() }, dialog: { showOpenDialog } }));
vi.mock('./factory/launch-wiring', () => ({ captureFactoryLaunchDocument: () => currentDocument }));
vi.mock('./server-process', () => ({
  factoryEditScope: () => ({ owner: 'person', orgId: null, storeRoot: process.cwd() }), canEditFactoryStore: editable,
}));

const frame = {} as Electron.WebFrameMain;
const window = { isDestroyed: () => false, webContents: { mainFrame: frame } } as BrowserWindow;
const project = '00000000-0000-4000-8000-000000000001';
const folder = path.resolve('src');
const request = { repositoryImportProjectId: project, parent: true, title: 'Choose a parent' };

beforeEach(() => {
  vi.resetAllMocks();
  publishServerCredentials(newServerCredentials());
  currentDocument.mockReturnValue(true);
  editable.mockReturnValue(true);
  showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [folder] });
});
afterEach(clearServerCredentials);

it('returns a grant for the native selection and reopens on that parent', async () => {
  const pick = nativeFolderPicker(() => window);
  const result = await pick({ senderFrame: frame }, request);
  expect(result).toEqual({ ok: true, path: folder, folderGrant: repositoryFolderGrant(project, folder) });
  expect(showOpenDialog).toHaveBeenCalledWith(window, expect.objectContaining({ title: 'Choose a parent' }));
  await pick({ senderFrame: frame }, {});
  expect(showOpenDialog).toHaveBeenLastCalledWith(window, expect.objectContaining({ defaultPath: folder }));
});

it('requires the main frame before showing a project picker', async () => {
  const pick = nativeFolderPicker(() => window);
  expect((await pick({ senderFrame: null }, request)).ok).toBe(false);
  expect(showOpenDialog).not.toHaveBeenCalled();
});

it('checks the document and store again when the selection returns', async () => {
  const pick = nativeFolderPicker(() => window);
  showOpenDialog.mockImplementationOnce(async () => {
    currentDocument.mockReturnValue(false);
    return { canceled: false, filePaths: [folder] };
  });
  expect((await pick({ senderFrame: frame }, request)).ok).toBe(false);
  currentDocument.mockReturnValue(true);
  editable.mockReturnValue(false);
  expect((await pick({ senderFrame: frame }, request)).ok).toBe(false);
});

it('keeps cancellation and ordinary folder selections usable', async () => {
  const pick = nativeFolderPicker(() => window);
  showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
  expect(await pick({ senderFrame: frame }, request)).toEqual({ ok: false, cancelled: true });
  expect(await pick({ senderFrame: frame }, {})).toEqual({ ok: true, path: folder });
});
