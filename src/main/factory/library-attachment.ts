import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { FACTORY_LIBRARY_PAGES_PATH } from '../../shared/factory-contract';
import type { LibraryAttachment, LibraryFileAction, LibraryFileProblem } from '../../shared/library-attachment';

interface LibraryFileHost {
  origin: string;
  headers: Record<string, string>;
  isCurrent: () => boolean;
  shell: { openPath(target: string): Promise<string>; showItemInFolder(target: string): void };
}

function missing(error: unknown): boolean {
  return !!error && typeof error === 'object' && 'code' in error && ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(String(error.code));
}

function matches(identity: { dev: bigint; ino: bigint }, device: string, inode: string): boolean {
  return String(identity.dev) === device && String(identity.ino) === inode;
}

/** Resolve records from this launch and keep the verified file open until the OS accepts the action.
 * Darwin's volume file-ID path continues to name that inode if the directory entry changes.
 * Linux has no path for an inode that another process can open. The checks there run in the
 * project's folder, held open through /proc/self/fd, and the opener gets the file's own path right
 * after the last check. A rename between that check and the opener's lookup can still redirect it. */
export async function actOnLibraryAttachment(
  host: LibraryFileHost, pageId: string, action: LibraryFileAction,
): Promise<LibraryFileProblem | null> {
  if (!/^[a-zA-Z0-9_-]+$/.test(pageId) || !['open', 'reveal'].includes(action) || !host.isCurrent()) return 'actionFailed';
  const init: RequestInit = { headers: host.headers, redirect: 'error', signal: AbortSignal.timeout(10_000) };
  let root: string;
  let attachment: LibraryAttachment;
  try {
    const page = await fetch(host.origin + FACTORY_LIBRARY_PAGES_PATH + '/' + encodeURIComponent(pageId), init);
    if (!page.ok) return page.status === 404 ? 'fileMissing' : 'actionFailed';
    const detail = await page.json();
    if (detail.page_id !== pageId || detail.kind !== 'source' || !detail.attachment) return 'fileMissing';
    attachment = detail.attachment;
    if (typeof attachment.name !== 'string' || !attachment.name || attachment.name.startsWith('.') ||
        /[/\\\0]/.test(attachment.name)) return 'fileMissing';
    if (!host.isCurrent()) return 'actionFailed';
    const response = await fetch(host.origin + '/api/v1/projects/', init);
    if (!response.ok) return 'projectsLoadFailed';
    const list = await response.json();
    const projects = Array.isArray(list) ? list : list.projects;
    const project = projects.find((row: { id: string }) => row.id === detail.project_id);
    if (!project || typeof project.path !== 'string' || !path.isAbsolute(project.path)) return 'projectMissing';
    root = project.path;
  } catch {
    return 'projectsLoadFailed';
  }

  const linux = process.platform === 'linux';
  if (process.platform !== 'darwin' && !linux) return 'actionFailed';
  let folder: FileHandle | undefined;
  try {
    if (linux) folder = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    const dir = await (folder ? folder.stat({ bigint: true }) : lstat(root, { bigint: true }));
    if (!dir.isDirectory() || !matches(dir, attachment.directory_device, attachment.directory_inode)) return 'fileMissing';
    const inside = folder ? path.join('/proc/self/fd', String(folder.fd), attachment.name)
      : path.join('/.vol', String(dir.dev), String(dir.ino), attachment.name);
    // O_NONBLOCK lets us refuse a changed nonregular entry without waiting on its producer.
    const file = await open(inside, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || !matches(stat, attachment.device, attachment.inode)) return 'fileMissing';
      const hash = createHash('sha256');
      for await (const bytes of file.createReadStream({ autoClose: false })) hash.update(bytes);
      if (hash.digest('hex') !== attachment.sha256) return 'fileMissing';
      const [named, parent] = await Promise.all([lstat(inside, { bigint: true }), lstat(root, { bigint: true })]);
      if (!matches(parent, attachment.directory_device, attachment.directory_inode) || !matches(named, attachment.device, attachment.inode)
          || named.ctimeNs !== stat.ctimeNs) return 'fileMissing';
      if (!host.isCurrent()) return 'actionFailed';
      const target = linux ? path.join(root, attachment.name) : path.join('/.vol', String(stat.dev), String(stat.ino));
      if (action === 'open') return (await host.shell.openPath(target)) ? 'actionFailed' : null;
      host.shell.showItemInFolder(target);
      return null;
    } finally {
      await file.close();
    }
  } catch (error) {
    return missing(error) ? 'fileMissing' : 'actionFailed';
  } finally {
    await folder?.close();
  }
}
