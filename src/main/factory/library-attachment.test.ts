import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAttachment } from '../../shared/library-attachment';
import { actOnLibraryAttachment } from './library-attachment';

/* The hash starts once the file is open and its identity checked. */
const reading = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>();
  return { ...crypto, createHash: (algorithm: string) => { reading.start(); return crypto.createHash(algorithm); } };
});
const exposed = vi.hoisted(() => ({ bridge: null as { supportsLibraryAttachmentActions: boolean } | null }));
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (_name: string, bridge: { supportsLibraryAttachmentActions: boolean }) => { exposed.bridge = bridge; } },
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn(), send: vi.fn() },
  webUtils: { getPathForFile: vi.fn() },
}));

it.each([['darwin', true], ['linux', true], ['win32', false]] as const)('on %s, the window shows the file actions: %s', async (platform, shown) => {
  const real = vi.spyOn(process, 'platform', 'get').mockReturnValue(platform);
  try {
    vi.resetModules();
    await import('../preload');
    expect(exposed.bridge?.supportsLibraryAttachmentActions).toBe(shown);
  } finally {
    real.mockRestore();
  }
});

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('native Library attachments', () => {
  let scratch: string;
  let root: string;
  let attachment: LibraryAttachment;
  const name = 'report.pdf';
  const bytes = Buffer.from('%PDF-1.7\n');
  const host = { origin: 'http://127.0.0.1', headers: {}, isCurrent: vi.fn(() => true),
    shell: { openPath: vi.fn<(target: string) => Promise<string>>(async () => ''), showItemInFolder: vi.fn() } };
  const run = (action: 'open' | 'reveal' = 'open') => actOnLibraryAttachment(host, 'pg_file', action);

  beforeEach(async () => {
    vi.clearAllMocks();
    host.isCurrent.mockReturnValue(true);
    scratch = await mkdtemp(path.join(tmpdir(), 'library-attachment-'));
    root = path.join(scratch, 'project');
    await mkdir(root);
    const file = path.join(root, name);
    await writeFile(file, bytes);
    const dirStat = await stat(root, { bigint: true });
    const fileStat = await stat(file, { bigint: true });
    attachment = { name, device: String(fileStat.dev), inode: String(fileStat.ino),
      directory_device: String(dirStat.dev), directory_inode: String(dirStat.ino), sha256: createHash('sha256').update(bytes).digest('hex') };
    reading.start.mockClear();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(url.endsWith('/projects/')
      ? [{ id: 'alpha', path: root }] : { page_id: 'pg_file', project_id: 'alpha', kind: 'source', attachment })));
  });
  afterEach(async () => {
    vi.unstubAllGlobals();
    await rm(scratch, { recursive: true, force: true });
  });

  it('opens and reveals the recorded file identity, including after the project moves', async () => {
    expect(await run()).toBeNull();
    const old = root;
    root = path.join(scratch, 'renamed');
    await rename(old, root);
    expect(await run('reveal')).toBeNull();
    const target = process.platform === 'linux' ? path.join(root, name) : host.shell.openPath.mock.calls[0][0];
    expect((await stat(target, { bigint: true })).ino.toString()).toBe(attachment.inode);
    expect(host.shell.showItemInFolder).toHaveBeenCalledWith(target);
    if (process.platform === 'linux') expect(host.shell.openPath).toHaveBeenCalledWith(path.join(old, name));
  });

  it('refuses changed bytes, a replacement directory entry and an absent attachment', async () => {
    const file = path.join(root, name);
    await writeFile(file, 'revised');
    expect(await run()).toBe('fileMissing');
    await rename(file, file + '.bak');
    await mkdir(file);
    expect(await run()).toBe('fileMissing');
    await rm(file, { recursive: true });
    expect(await run()).toBe('fileMissing');
    expect(host.shell.openPath).not.toHaveBeenCalled();
  });

  it('refuses a replaced project folder, a link to it and a link in the place of the attachment', async () => {
    const file = path.join(root, name);
    const real = path.join(scratch, 'real');
    await rename(root, real);
    await mkdir(root);
    await copyFile(path.join(real, name), file);
    expect(await run()).toBe('fileMissing');
    await rm(root, { recursive: true });
    await symlink(real, root);
    expect(await run()).toBe('fileMissing');
    await rm(root);
    await rename(real, root);
    expect(await run()).toBeNull();
    await rename(file, path.join(scratch, name));
    await symlink(path.join(scratch, name), file);
    expect(await run('reveal')).toBe('fileMissing');
    expect(host.shell.openPath).toHaveBeenCalledOnce();
    expect(host.shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it.each([
    ['the attachment', () => { const file = path.join(root, name); renameSync(file, file + '.old'); writeFileSync(file, bytes); }],
    ['the project folder', () => { renameSync(root, root + '.old'); mkdirSync(root); writeFileSync(path.join(root, name), bytes); }],
  ])('refuses when another file takes the place of %s while the bytes are read', async (_name, swap) => {
    reading.start.mockImplementationOnce(swap);
    expect(await run()).toBe('fileMissing');
    expect(reading.start).toHaveBeenCalledOnce();
    expect(host.shell.openPath).not.toHaveBeenCalled();
  });

  it('refuses an obsolete account or document and distinguishes native open errors', async () => {
    host.isCurrent.mockImplementationOnce(() => true).mockImplementationOnce(() => true).mockImplementationOnce(() => false);
    expect(await run()).toBe('actionFailed');
    expect(host.shell.openPath).not.toHaveBeenCalled();
    host.shell.openPath.mockResolvedValueOnce('No default application');
    expect(await run()).toBe('actionFailed');
  });
});
