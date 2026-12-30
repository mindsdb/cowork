import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { copyFile, mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAttachment } from '../../shared/library-attachment';
import { actOnLibraryAttachment, openWithXdgOpen } from './library-attachment';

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

/* Puts an xdg-open first on PATH that notes each file it gets in `opened`, then runs `then`. */
async function standInOpener(folder: string, then = 'exit 0'): Promise<void> {
  const bin = path.join(folder, 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'xdg-open'), `#!/bin/sh\nprintf '%s\\n' "$@" >> '${path.join(folder, 'opened')}'\n${then}\n`, { mode: 0o755 });
  vi.stubEnv('PATH', bin + ':/usr/bin:/bin');
}

async function linesOf(file: string): Promise<string[]> {
  return (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean);
}

describe.skipIf(process.platform === 'win32')('the Linux opener', () => {
  let scratch: string;
  let file: string;
  beforeEach(async () => {
    scratch = await mkdtemp(path.join(tmpdir(), 'xdg-open-'));
    file = path.join(scratch, '$(touch ran) report; "x".pdf');
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  it('hands xdg-open the path as one argument and answers by its exit code', async () => {
    await standInOpener(scratch);
    expect(await openWithXdgOpen(file)).toBe(true);
    expect(await linesOf(path.join(scratch, 'opened'))).toEqual([file]);
    await standInOpener(scratch, 'exit 3');
    expect(await openWithXdgOpen(file)).toBe(false);
  });

  it('reports a computer with no xdg-open', async () => {
    vi.stubEnv('PATH', path.join(scratch, 'nothing'));
    expect(await openWithXdgOpen(file)).toBe(false);
  });

  it('counts an opener that still runs as opened, and leaves it running in its own session', async () => {
    await standInOpener(scratch, `echo $$ > '${path.join(scratch, 'pid')}'; exec sleep 30`);
    expect(await openWithXdgOpen(file, 500)).toBe(true);
    const [line] = await linesOf(path.join(scratch, 'pid'));
    const pid = Number(line);
    expect(pid).toBeGreaterThan(0);
    // The signal goes to the group the opener leads, so it throws if the opener ended or stayed in Cowork's group.
    expect(() => process.kill(-pid, 'SIGKILL')).not.toThrow();
  });

  it("keeps Cowork's own values and account credentials out, and the desktop's in", async () => {
    const env = path.join(scratch, 'env');
    await standInOpener(scratch, `env > '${env}'`);
    for (const [name, value] of Object.entries({ COWORK_TOKEN: 'planted', MINDSHUB_SECRET: 'planted', ELECTRON_RUN_AS_NODE: '1',
      SOME_KEY: ['mdb_abcd1234', 'abcdefghijklmnopqrstuvwxyz012345'].join('.'), XDG_CURRENT_DESKTOP: 'KDE', KDE_SESSION_VERSION: '6' })) vi.stubEnv(name, value);
    expect(await openWithXdgOpen(file)).toBe(true);
    const lines = await linesOf(env);
    expect(lines).toEqual(expect.arrayContaining(['XDG_CURRENT_DESKTOP=KDE', 'KDE_SESSION_VERSION=6', 'MM_NOTTTY=1']));
    expect(lines.join('\n')).not.toMatch(/COWORK_TOKEN|MINDSHUB_SECRET|ELECTRON_RUN_AS_NODE|SOME_KEY/);
  });
});

/* A ZIP with one empty entry. Each extra field is its ID and its data. */
function zipWith(name: string, extraFields: [id: number, data: Buffer][] = []): Buffer {
  const extra = Buffer.concat(extraFields.map(([id, data]) => {
    const head = Buffer.alloc(4);
    head.writeUInt16LE(id, 0);
    head.writeUInt16LE(data.length, 2);
    return Buffer.concat([head, data]);
  }));
  const local = Buffer.alloc(30);
  local.write('PK\x03\x04', 'latin1');
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(name.length, 26);
  local.writeUInt16LE(extra.length, 28);
  const central = Buffer.alloc(46);
  central.write('PK\x01\x02', 'latin1');
  local.copy(central, 6, 4, 30);
  const entry = Buffer.concat([local, Buffer.from(name), extra]);
  const directory = Buffer.concat([central, Buffer.from(name), extra]);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(entry.length, 16);
  return Buffer.concat([entry, directory, end]);
}
const JAR_MARK: [number, Buffer] = [0xcafe, Buffer.alloc(0)];
const UNIX_TIMES: [number, Buffer] = [0x5455, Buffer.alloc(9)];

/* A file with the MZ mark whose header says `mark` stands at `offset`. */
function dosFile(offset: number, mark: string): Buffer {
  const bytes = Buffer.alloc(offset + 256);
  bytes.write('MZ', 'latin1');
  bytes.writeUInt32LE(offset, 60);
  bytes.write(mark, offset, 'latin1');
  return bytes;
}

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')('native Library attachments', () => {
  const linux = process.platform === 'linux';
  let scratch: string;
  let root: string;
  let attachment: LibraryAttachment;
  const name = 'report.pdf';
  const bytes = Buffer.from('%PDF-1.7\n');
  const host = { origin: 'http://127.0.0.1', headers: {}, isCurrent: vi.fn(() => true),
    shell: { openPath: vi.fn<(target: string) => Promise<string>>(async () => ''), showItemInFolder: vi.fn() } };
  const run = (action: 'open' | 'reveal' = 'open') => actOnLibraryAttachment(host, 'pg_file', action);
  /* The paths the system got to open: xdg-open's on Linux, Electron's on a Mac. */
  const opened = async () => linux ? linesOf(path.join(scratch, 'opened')) : host.shell.openPath.mock.calls.map(([target]) => target);

  beforeEach(async () => {
    vi.clearAllMocks();
    host.isCurrent.mockReturnValue(true);
    scratch = await mkdtemp(path.join(tmpdir(), 'library-attachment-'));
    await standInOpener(scratch);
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
    vi.unstubAllEnvs();
    await rm(scratch, { recursive: true, force: true });
  });

  it('opens and reveals the recorded file identity, including after the project moves', async () => {
    expect(await run()).toBeNull();
    const old = root;
    root = path.join(scratch, 'renamed');
    await rename(old, root);
    expect(await run('reveal')).toBeNull();
    const [first] = await opened();
    const target = linux ? path.join(root, name) : first;
    expect((await stat(target, { bigint: true })).ino.toString()).toBe(attachment.inode);
    expect(host.shell.showItemInFolder).toHaveBeenCalledWith(target);
    if (linux) expect(first).toBe(path.join(old, name));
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
    expect(await opened()).toEqual([]);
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
    expect(await opened()).toHaveLength(1);
    expect(host.shell.showItemInFolder).not.toHaveBeenCalled();
  });

  it.each([
    ['the attachment', () => { const file = path.join(root, name); renameSync(file, file + '.old'); writeFileSync(file, bytes); }],
    ['the project folder', () => { renameSync(root, root + '.old'); mkdirSync(root); writeFileSync(path.join(root, name), bytes); }],
  ])('refuses when another file takes the place of %s while the bytes are read', async (_name, swap) => {
    reading.start.mockImplementationOnce(swap);
    expect(await run()).toBe('fileMissing');
    expect(reading.start).toHaveBeenCalledOnce();
    expect(await opened()).toEqual([]);
  });

  it('refuses an obsolete account or document and distinguishes native open errors', async () => {
    host.isCurrent.mockImplementationOnce(() => true).mockImplementationOnce(() => true).mockImplementationOnce(() => false);
    expect(await run()).toBe('actionFailed');
    expect(await opened()).toEqual([]);
    host.shell.openPath.mockResolvedValueOnce('No default application');
    await standInOpener(scratch, 'exit 4');
    expect(await run()).toBe('actionFailed');
  });

  it.each([
    ['report.desktop', true], ['tool.jar', true], ['TOOL.JAR', true],
    ['REPORT.DESKTOP', false], ['report.desktop.txt', false], ['desktop', false], ['notes.jar.txt', false],
    ['setup.sh', false], ['script.py', false], ['Tool.AppImage', false], ['photo.png', false], ['README', false],
  ])('on Linux, Open refuses %s: %s, and Show in folder works', async (given, refused) => {
    await rename(path.join(root, name), path.join(root, given));
    const entry = await stat(path.join(root, given), { bigint: true });
    attachment = { ...attachment, name: given, inode: String(entry.ino) };
    expect(await run()).toBe(linux && refused ? 'actionFailed' : null);
    expect(await opened()).toHaveLength(linux && refused ? 0 : 1);
    expect(await run('reveal')).toBeNull();
    expect(host.shell.showItemInFolder).toHaveBeenCalledOnce();
  });

  it.each<[string, string, Buffer, boolean]>([
    ['a jar as the jar tool writes it', 'report.pdf', zipWith('META-INF/', [JAR_MARK]), true],
    ['a jar with no manifest', 'notes', zipWith('demo/App.class', [JAR_MARK]), true],
    ['a jar Maven or Gradle writes', 'data.zip', zipWith('META-INF/'), true],
    ['a jar that starts at its manifest', 'data.zip', zipWith('META-INF/MANIFEST.MF', [UNIX_TIMES]), true],
    ['a Windows program', 'report.pdf', dosFile(128, 'PE\0\0'), true],
    ['a Windows program with a far header', 'notes', dosFile(200_000, 'PE\0\0'), true],
    ['a Word file', 'report.docx', zipWith('[Content_Types].xml'), false],
    ['a jar that starts like a Word file', 'report.docx', zipWith('[Content_Types].xml', [JAR_MARK]), true],
    ['a Word file a Java tool packed', 'report.docx', zipWith('word/document.xml', [JAR_MARK]), false],
    ['an Excel file a Java tool packed', 'sheet.xlsx', zipWith('xl/workbook.xml', [JAR_MARK]), false],
    ['an Excel file', 'sheet.xlsx', zipWith('xl/_rels/workbook.xml.rels'), false],
    ['a PowerPoint file a Java tool packed', 'slides.pptx', zipWith('ppt/presentation.xml', [JAR_MARK]), false],
    ['an OpenDocument file', 'report.odt', zipWith('mimetype'), false],
    ['an e-book', 'book.epub', zipWith('mimetype'), false],
    ['an e-book packed with its container file first', 'book.epub', zipWith('META-INF/container.xml'), false],
    ['a plain ZIP', 'data.zip', zipWith('notes.md', [UNIX_TIMES]), false],
    ['a ZIP with the jar mark in a later field', 'data.zip', zipWith('notes.md', [UNIX_TIMES, JAR_MARK]), false],
    ['a file cut inside a ZIP header', 'data.zip', zipWith('META-INF/').subarray(0, 28), false],
    ['text that starts with MZ', 'notes.txt', Buffer.from('MZ is a mark, and this text is longer than the header of a program. '.repeat(2)), false],
    ['a DOS program', 'old.exe', dosFile(128, 'NE'), false],
    ['a script', 'setup.sh', Buffer.from('#!/bin/sh\nexec java -jar tool.jar\n'), false],
  ])('on Linux, Open reads the content of %s named %s, and Show in folder works', async (_what, given, content, refused) => {
    const file = path.join(root, given);
    await rename(path.join(root, name), file);
    await writeFile(file, content);
    attachment = { ...attachment, name: given, sha256: createHash('sha256').update(content).digest('hex') };
    expect(await run()).toBe(linux && refused ? 'actionFailed' : null);
    expect(await opened()).toHaveLength(linux && refused ? 0 : 1);
    expect(await run('reveal')).toBeNull();
    expect(host.shell.showItemInFolder).toHaveBeenCalledOnce();
  });
});
