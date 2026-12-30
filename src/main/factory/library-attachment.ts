import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { FACTORY_LIBRARY_PAGES_PATH } from '../../shared/factory-contract';
import type { LibraryAttachment, LibraryFileAction, LibraryFileProblem } from '../../shared/library-attachment';
import { sanitizedParentEnv } from '../agent-env';
import { withoutEnvNames } from '../factory-env';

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

/* Whether a Linux desktop's opener runs a file of this name instead of showing
   it, even with no execute bit. Xfce's exo-open runs the command in a file whose
   name ends in `.desktop`, in lower case alone. Every opener hands a `.jar`, in
   any case, to the Java runtime where Java registers itself for the type. A
   script, an AppImage, a plain Linux program and a desktop entry under another
   name open as text, or not at all. LXDE's PCManFM asks before it runs a
   desktop entry under another name. A jar or a Windows program can run under
   any name, so holdsProgramLinuxOpens reads the content for those. */
function runsWhenOpenedOnLinux(name: string): boolean {
  return name.endsWith('.desktop') || name.toLowerCase().endsWith('.jar');
}

async function bytesAt(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
  return buffer.subarray(0, bytesRead);
}

/* A DOS header is this long. No complete ZIP with an entry is shorter. */
const PROGRAM_HEADER_BYTES = 64;

/* Whether a Linux opener can run this file for its content, whatever its name.
   On a desktop xdg-open doesn't know, such as sway, i3 or Hyprland, the type can
   come from the `file` command. It calls a ZIP a Java archive when the first
   entry is the META-INF/ folder or its manifest, or when that entry's extra data
   starts with 0xCAFE, the mark the jar tool writes. A first entry in word/,
   xl/, ppt/ or visio/ makes it an Office file before that mark is read. An Office
   file that a Java tool packed with [Content_Types].xml first is refused, since a
   jar can start the same way. So is an older Android package that starts at its
   manifest, though `file` tells most of them apart. Where Wine is installed, an
   opener that goes by content hands it a Windows program: a file that starts
   with MZ and has a PE header where the four bytes at 60 say. */
async function holdsProgramLinuxOpens(file: FileHandle): Promise<boolean> {
  const start = await bytesAt(file, 0, PROGRAM_HEADER_BYTES);
  if (start.length < PROGRAM_HEADER_BYTES) return false;
  if (start.toString('latin1', 0, 2) === 'MZ') {
    return (await bytesAt(file, start.readUInt32LE(60), 4)).toString('latin1') === 'PE\0\0';
  }
  if (start.toString('latin1', 0, 4) !== 'PK\x03\x04') return false;
  const nameLength = start.readUInt16LE(26);
  const entry = await bytesAt(file, 30, nameLength + 2);
  const name = entry.toString('latin1', 0, nameLength);
  if (['META-INF/', 'META-INF/MANIFEST.MF'].includes(name)) return true;
  if (/^(word|xl|ppt|visio)\//.test(name)) return false;
  return entry.length === nameLength + 2 && entry.readUInt16LE(nameLength) === 0xcafe;
}

/* xdg-open ends well within this when no app takes the file. On a desktop it
   doesn't know, it runs until the viewer closes. */
const XDG_OPEN_WAIT_MS = 3_000;

const OPENER_DROPPED_ENV_NAMES: ReadonlySet<string> = new Set(['ELECTRON_RUN_AS_NODE']);

/** Whether xdg-open took the file. Electron's shell.openPath starts the same
 * program on Linux but answers before it ends, so a file with no app reads as
 * opened. An opener still running after `waitMs` counts as opened. It leads its
 * own session with no pipe to Cowork, so the app it opens outlives both. */
export function openWithXdgOpen(target: string, waitMs = XDG_OPEN_WAIT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const opener = spawn('xdg-open', [target], {
      cwd: path.dirname(target),
      detached: true,
      stdio: 'ignore',
      // Electron sets MM_NOTTTY too: it tells a mailcap program that it has no terminal.
      env: { ...withoutEnvNames(sanitizedParentEnv(process.env, { forClaudeCode: true }), OPENER_DROPPED_ENV_NAMES), MM_NOTTTY: '1' },
    });
    const timer = setTimeout(() => resolve(true), waitMs);
    const settle = (opened: boolean) => {
      clearTimeout(timer);
      resolve(opened);
    };
    opener.once('error', () => settle(false));
    opener.once('exit', (code) => settle(code === 0));
    opener.unref();
  });
}

/** Resolve records from this launch, check the recorded file and act on it.
 * The checked file stays open until Darwin's openPath answers, or on Linux until xdg-open ends or
 * its wait runs out. Neither system answers for Show in folder.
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
      const runs = linux && (runsWhenOpenedOnLinux(attachment.name) || await holdsProgramLinuxOpens(file));
      const [named, parent] = await Promise.all([lstat(inside, { bigint: true }), lstat(root, { bigint: true })]);
      if (!matches(parent, attachment.directory_device, attachment.directory_inode) || !matches(named, attachment.device, attachment.inode)
          || named.ctimeNs !== stat.ctimeNs) return 'fileMissing';
      if (!host.isCurrent()) return 'actionFailed';
      const target = linux ? path.join(root, attachment.name) : path.join('/.vol', String(stat.dev), String(stat.ino));
      if (action === 'reveal') {
        host.shell.showItemInFolder(target);
        return null;
      }
      if (!linux) return (await host.shell.openPath(target)) ? 'actionFailed' : null;
      if (runs) return 'actionFailed';
      return (await openWithXdgOpen(target)) ? null : 'actionFailed';
    } finally {
      await file.close();
    }
  } catch (error) {
    return missing(error) ? 'fileMissing' : 'actionFailed';
  } finally {
    await folder?.close();
  }
}
