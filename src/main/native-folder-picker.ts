import fs from 'node:fs';
import path from 'node:path';
import { app, dialog, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import type { CodeFolderPickResult } from '../shared/code-folder-pick';
import { captureFactoryLaunchDocument } from './factory/launch-wiring';
import { fromMainWindowTopFrame } from './factory/sender-frame';
import { folderPickerDefaultPath, folderPickOptions } from './folder-picker';
import { repositoryFolderGrant } from './server-auth';
import { canEditFactoryStore, factoryEditScope } from './server-process';

export function nativeFolderPicker(getWindow: () => BrowserWindow | null) {
  let lastPicked: string | null = null;
  let lastPickWasParent = false;

  return async (event: Pick<IpcMainInvokeEvent, 'senderFrame'>, requested: unknown): Promise<CodeFolderPickResult> => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return { ok: false, reason: 'window unavailable' };
    const options = folderPickOptions(requested);
    const projectId = options.repositoryImportProjectId;
    const document = projectId && fromMainWindowTopFrame(event, window) ? captureFactoryLaunchDocument(window) : null;
    if (projectId && !document) return { ok: false, reason: 'project window unavailable' };
    const result = await dialog.showOpenDialog(window, {
      title: options.title || 'Choose a folder',
      ...(options.buttonLabel ? { buttonLabel: options.buttonLabel } : {}),
      ...(options.message ? { message: options.message } : {}),
      defaultPath: folderPickerDefaultPath({
        lastPicked, lastPickWasParent, home: app.getPath('home'), documents: app.getPath('documents'), exists: fs.existsSync,
      }),
      properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
    });
    if (result.canceled || !result.filePaths[0]) return { ok: false, cancelled: true };
    const folder = path.resolve(result.filePaths[0]);
    let folderGrant: string | null = null;
    if (projectId) {
      // The dialog can outlive the account or the document that opened it.
      if (!document?.()) return { ok: false, reason: 'project window changed' };
      const scope = factoryEditScope();
      if (scope && canEditFactoryStore(scope)) folderGrant = repositoryFolderGrant(projectId, folder);
      if (!folderGrant) return { ok: false, reason: 'project store unavailable' };
    }
    lastPicked = folder;
    lastPickWasParent = options.parent === true;
    return folderGrant ? { ok: true, path: folder, folderGrant } : { ok: true, path: folder };
  };
}
