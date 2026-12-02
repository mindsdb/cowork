import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const findOnPathMock = vi.hoisted(() => vi.fn());
const getEnvPathMock = vi.hoisted(() => vi.fn(() => process.env.PATH ?? ''));
vi.mock('./uv-paths', () => ({
  findOnPath: findOnPathMock,
  getEnvPath: getEnvPathMock,
}));

import { MIN_RELAUNCH_VERSION, claudeCodeVersion, detectClaudeCode, isOlderVersion } from './coding-mode';

describe('detectClaudeCode', () => {
  beforeEach(() => findOnPathMock.mockReset());

  it('reports installed with the resolved path when found', async () => {
    findOnPathMock.mockResolvedValue('/usr/local/bin/claude');
    await expect(detectClaudeCode()).resolves.toEqual({
      installed: true,
      path: '/usr/local/bin/claude',
    });
  });

  it('reports not installed when absent from PATH', async () => {
    findOnPathMock.mockResolvedValue(null);
    await expect(detectClaudeCode()).resolves.toEqual({ installed: false, path: null });
  });
});

describe.skipIf(process.platform === 'win32')('claudeCodeVersion', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-version-'));
    getEnvPathMock.mockReset().mockImplementation(() => process.env.PATH ?? '');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  /* A stand-in `claude` that prints `output` and exits with `code`. */
  function fakeClaude(output: string, code = 0): string {
    const file = path.join(dir, 'claude');
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' '${output}'\nexit ${code}\n`, { mode: 0o755 });
    return file;
  }

  it('reads the version from "<version> (Claude Code)"', async () => {
    await expect(claudeCodeVersion(fakeClaude('2.1.322 (Claude Code)'))).resolves.toBe('2.1.322');
  });

  it('answers null for output it does not recognize, a failed run, or a missing CLI', async () => {
    await expect(claudeCodeVersion(fakeClaude('Claude Code, latest'))).resolves.toBeNull();
    await expect(claudeCodeVersion(fakeClaude('2.1.322 (Claude Code)', 1))).resolves.toBeNull();
    await expect(claudeCodeVersion(path.join(dir, 'missing'))).resolves.toBeNull();
  });

  it("reads the version of a claude whose interpreter only the detection's PATH finds, as an npm install's `#!/usr/bin/env node` does", async () => {
    /* The stand-in for node: it runs the script it is handed with sh, and
       sits in a folder that only getEnvPath() puts on PATH. */
    const interpreterDir = path.join(dir, 'interpreter-bin');
    fs.mkdirSync(interpreterDir);
    fs.writeFileSync(path.join(interpreterDir, 'fake-claude-interpreter'), '#!/bin/sh\nexec /bin/sh "$@"\n', { mode: 0o755 });
    const claude = path.join(dir, 'claude');
    fs.writeFileSync(claude, "#!/usr/bin/env fake-claude-interpreter\nprintf '%s\\n' '2.1.322 (Claude Code)'\n", { mode: 0o755 });
    getEnvPathMock.mockReturnValue(`${interpreterDir}${path.delimiter}/usr/bin${path.delimiter}/bin`);

    await expect(claudeCodeVersion(claude)).resolves.toBe('2.1.322');
  });
});

describe('isOlderVersion', () => {
  it('compares each part as a number', () => {
    expect(MIN_RELAUNCH_VERSION).toBe('2.1.282');
    expect(isOlderVersion('2.1.119', MIN_RELAUNCH_VERSION)).toBe(true);
    expect(isOlderVersion('2.1.281', MIN_RELAUNCH_VERSION)).toBe(true);
    expect(isOlderVersion('2.1.282', MIN_RELAUNCH_VERSION)).toBe(false);
    expect(isOlderVersion('2.1.1000', MIN_RELAUNCH_VERSION)).toBe(false);
    expect(isOlderVersion('2.0.999', MIN_RELAUNCH_VERSION)).toBe(true);
    expect(isOlderVersion('10.0.0', MIN_RELAUNCH_VERSION)).toBe(false);
  });
});
