import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CLAUDE_CODE_INBOX_ANSWERS_VERSION } from '../../shared/factory-contract';
import {
  CLAUDE_CODE_FULL_RECORDS_VERSION,
  CLAUDE_CODE_POST_MODEL_SWITCH_VERSION,
  claudeCodeAtLeast,
  codexVersionFromOutput,
  findClaudeOnPath,
  parseClaudeCodeVersion,
  readClaudeVersion,
} from './claude-cli';

describe.skipIf(process.platform === 'win32')('the CLI on the tab environment', () => {
  let root: string;

  beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'cw-claude-cli-'))); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  function folder(name: string): string {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  function script(dir: string, body: string, mode = 0o755): string {
    const file = join(dir, 'claude');
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, mode);
    return file;
  }

  describe('findClaudeOnPath', () => {
    it('takes the first executable regular file, past a file it cannot run and a folder named claude', () => {
      const notExecutable = folder('a');
      script(notExecutable, 'exit 0', 0o644);
      const holdsFolder = folder('b');
      mkdirSync(join(holdsFolder, 'claude'));
      const real = folder('c');
      const claude = script(real, 'exit 0');
      const later = folder('d');
      script(later, 'exit 0');
      const PATH = [join(root, 'missing'), notExecutable, holdsFolder, real, later].join(':');
      expect(findClaudeOnPath({ PATH })).toBe(claude);
    });

    it('follows a link, as the native installer leaves one in ~/.local/bin, and answers the link', () => {
      const versions = folder('versions');
      const target = join(versions, '2.1.335');
      writeFileSync(target, '#!/bin/sh\n', { mode: 0o755 });
      const bin = folder('bin');
      symlinkSync(target, join(bin, 'claude'));
      expect(findClaudeOnPath({ PATH: bin })).toBe(join(bin, 'claude'));
    });

    it('never looks in an empty or relative entry, which names the current folder', () => {
      const looked: string[] = [];
      const found = findClaudeOnPath({ PATH: ['', '.', 'node_modules/.bin', '/opt/bin'].join(':') }, (file) => {
        looked.push(file);
        return false;
      });
      expect(found).toBeNull();
      expect(looked).toEqual(['/opt/bin/claude']);
    });

    it('answers null for an environment with no PATH, or a lowercase path that Claude Code never reads', () => {
      const bin = folder('bin');
      script(bin, 'exit 0');
      expect(findClaudeOnPath({})).toBeNull();
      expect(findClaudeOnPath({ path: bin })).toBeNull();
    });
  });

  describe('readClaudeVersion', () => {
    it('parses the version, runs in the given environment and folder, and closes stdin', async () => {
      const bin = folder('bin');
      const work = folder('work');
      /* `cat` waits for stdin to close, so an open stdin would hang this run
         until its timeout. */
      const claude = script(bin, 'cat >/dev/null; [ "$PROBE" = tab ] && [ "$(pwd -P)" = "$EXPECT_CWD" ] && printf "2.1.335 (Claude Code)\\n"');
      await expect(readClaudeVersion(claude, { PROBE: 'tab', EXPECT_CWD: work }, work)).resolves.toEqual({ ok: true, version: '2.1.335' });
    });

    it('reports a failed run with its exit code, not as an old version', async () => {
      const claude = script(folder('bin'), 'echo "boom" >&2; exit 3');
      await expect(readClaudeVersion(claude, {}, root)).resolves.toEqual({ ok: false, reason: 'failed', detail: '3' });
    });

    it('reports output that names no version as unrecognized', async () => {
      const claude = script(folder('bin'), 'echo "claude: unknown option"');
      await expect(readClaudeVersion(claude, {}, root)).resolves.toEqual({ ok: false, reason: 'unrecognized', detail: null });
    });
  });
});

describe('parseClaudeCodeVersion', () => {
  it('reads the leading dotted version', () => {
    expect(parseClaudeCodeVersion('2.1.335 (Claude Code)\n')).toBe('2.1.335');
    expect(parseClaudeCodeVersion('  2.10.0 (Claude Code)')).toBe('2.10.0');
    expect(parseClaudeCodeVersion('Claude Code 2.1.335')).toBeNull();
  });
});

describe('codexVersionFromOutput', () => {
  it('reads the version after the name on the first line, as codex-cli 0.175.0 prints it', () => {
    expect(codexVersionFromOutput('codex-cli 0.175.0\n')).toBe('0.175.0');
    expect(codexVersionFromOutput('codex-cli 1.0\n')).toBeNull();
    expect(codexVersionFromOutput('codex-cli\n0.175.0\n')).toBeNull();
  });

  it('keeps a prerelease suffix, cut at 32 characters', () => {
    expect(codexVersionFromOutput('codex-cli 0.173.0-alpha.1\n')).toBe('0.173.0-alpha.1');
    expect(codexVersionFromOutput('codex-cli 0.173.0-\n')).toBe('0.173.0');
    expect(codexVersionFromOutput('codex-cli 0.173.0+build.7\n')).toBe('0.173.0');
    expect(codexVersionFromOutput(`codex-cli 0.173.0-${'a'.repeat(40)}\n`)).toBe(`0.173.0-${'a'.repeat(32)}`);
  });
});

describe('claudeCodeAtLeast', () => {
  it('compares part by part at each minimum', () => {
    expect(claudeCodeAtLeast('2.1.336', CLAUDE_CODE_INBOX_ANSWERS_VERSION)).toBe(false);
    expect(claudeCodeAtLeast('2.1.337', CLAUDE_CODE_INBOX_ANSWERS_VERSION)).toBe(true);
    expect(claudeCodeAtLeast('2.1.309', CLAUDE_CODE_FULL_RECORDS_VERSION)).toBe(false);
    expect(claudeCodeAtLeast('2.1.310', CLAUDE_CODE_FULL_RECORDS_VERSION)).toBe(true);
    expect(claudeCodeAtLeast('2.1.250', CLAUDE_CODE_POST_MODEL_SWITCH_VERSION)).toBe(false);
    expect(claudeCodeAtLeast('2.1.251', CLAUDE_CODE_POST_MODEL_SWITCH_VERSION)).toBe(true);
    expect(claudeCodeAtLeast('2.2.0', CLAUDE_CODE_INBOX_ANSWERS_VERSION)).toBe(true);
    expect(claudeCodeAtLeast('2.1.1000', CLAUDE_CODE_INBOX_ANSWERS_VERSION)).toBe(true);
  });
});
