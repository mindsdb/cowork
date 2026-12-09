import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAttachment } from '../../shared/library-attachment';
import { actOnLibraryAttachment } from './library-attachment';

describe.skipIf(process.platform !== 'darwin')('native Library attachments on macOS', () => {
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
    const target = host.shell.openPath.mock.calls[0][0];
    expect((await stat(target, { bigint: true })).ino.toString()).toBe(attachment.inode);
    expect(host.shell.showItemInFolder).toHaveBeenCalledWith(target);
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

  it('refuses an obsolete account or document and distinguishes native open errors', async () => {
    host.isCurrent.mockImplementationOnce(() => true).mockImplementationOnce(() => true).mockImplementationOnce(() => false);
    expect(await run()).toBe('actionFailed');
    expect(host.shell.openPath).not.toHaveBeenCalled();
    host.shell.openPath.mockResolvedValueOnce('No default application');
    expect(await run()).toBe('actionFailed');
  });
});
