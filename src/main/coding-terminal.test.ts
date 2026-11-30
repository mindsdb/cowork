import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { transcriptFolderName } from './coding-resume';

const detectClaudeCodeMock = vi.hoisted(() => vi.fn());
vi.mock('./coding-mode', () => ({ detectClaudeCode: detectClaudeCodeMock }));
vi.mock('./uv-paths', () => ({ getEnvPath: () => '/fake/path' }));

const homes = vi.hoisted(() => ({ cowork: '', account: '' }));
vi.mock('./cowork-home', () => ({
  coworkHome: () => homes.cowork,
  ensureAccountDataRoot: () => {
    require('fs').mkdirSync(homes.account, { recursive: true });
    return homes.account;
  },
}));

class FakeUtilityProcess extends EventEmitter {
  postMessage = vi.fn();
  kill = vi.fn();
}
const forkMock = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ utilityProcess: { fork: forkMock } }));

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.test',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.test',
};
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const SAVED_ENV = { ...process.env };

let root: string;
let project: string;
let ownConfig: string;

function write(file: string, text = 'x\n'): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function transcript(configDir: string, cwd: string, sessionId: string, modifiedSecondsAgo: number): string {
  const file = path.join(configDir, 'projects', transcriptFolderName(cwd), `${sessionId}.jsonl`);
  write(file, '{}\n');
  const when = Date.now() / 1000 - modifiedSecondsAgo;
  fs.utimesSync(file, when, when);
  return file;
}

/* A project as an earlier build left it: a repository with its `.gitignore`
   entries, a task worktree on `claude/<taskId>`, and the legacy config whose
   `.claude.json` already marks the worktree as trusted. */
function savedTask(taskId: string): string {
  git(project, 'init', '-q', '-b', 'main');
  write(path.join(project, '.gitignore'), '.anton/\nskills/\n.claude-mindshub/\n');
  write(path.join(project, 'README.md'));
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'initial');
  const worktree = path.join(project, '.claude-mindshub', 'tasks', taskId);
  git(project, 'worktree', 'add', '-q', worktree, '-b', `claude/${taskId}`, 'main');
  write(path.join(project, '.claude-mindshub', 'config', '.claude.json'), JSON.stringify({ projects: { [worktree]: { hasTrustDialogAccepted: true } } }));
  return worktree;
}

/* Every file under `dir` with its size and modification time, to show a
   relaunch wrote nothing there. */
function snapshot(dir: string): string[] {
  const entries: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const stat = fs.lstatSync(full);
      entries.push(`${path.relative(dir, full)} ${stat.size} ${stat.mtimeMs}`);
      if (entry.isDirectory() && !entry.isSymbolicLink()) walk(full);
    }
  };
  if (fs.existsSync(dir)) walk(dir);
  return entries.sort();
}

function startMessage(child: FakeUtilityProcess): any {
  return child.postMessage.mock.calls.map(([msg]) => msg).find((msg) => msg?.type === 'start');
}

/* Starts a relaunch and acks it from the fake PTY host. */
async function relaunch(taskId: string, opts: { projectPath?: string; projectId?: string | null } = {}) {
  const { startCodingTerminal } = await import('./coding-terminal');
  const child = new FakeUtilityProcess();
  forkMock.mockReturnValue(child);
  const sender = { send: vi.fn() } as any;
  const pending = startCodingTerminal(taskId, { projectPath: opts.projectPath ?? project, projectId: opts.projectId ?? 'project-1' }, 80, 24, sender);
  await vi.waitFor(() => {
    if (!forkMock.mock.calls.length) throw new Error('not forked yet');
  }).catch(() => undefined);
  if (forkMock.mock.calls.length) {
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());
    child.emit('message', { type: 'started' });
  }
  const result = await pending;
  return { result, child, start: startMessage(child), sender };
}

beforeEach(async () => {
  vi.resetModules();
  forkMock.mockReset();
  detectClaudeCodeMock.mockReset().mockResolvedValue({ installed: true, path: '/usr/local/bin/claude' });
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-terminal-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
  ownConfig = path.join(root, 'own-claude');
  homes.cowork = path.join(root, 'cowork-home');
  homes.account = path.join(root, 'cowork-home', 'accounts', 'a');
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE|CLAUDE_CONFIG_DIR|COWORK_|MINDSHUB_)/.test(key)) delete process.env[key];
  }
  process.env.CLAUDE_CONFIG_DIR = ownConfig;
});

afterEach(async () => {
  const { killAllCodingTerminals } = await import('./coding-terminal');
  killAllCodingTerminals();
  process.env = { ...SAVED_ENV };
  fs.rmSync(root, { recursive: true, force: true });
});

describe('relaunching a saved Claude Code task on the user\'s own sign-in', () => {
  it("runs the user's own claude with no MindsHub credential, base URL, config folder or model flag of Cowork's", async () => {
    const worktree = savedTask('task-1');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(start).toMatchObject({ claudePath: '/usr/local/bin/claude', cwd: worktree });
    expect(start.args).toEqual(['--session-id', expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(start).not.toHaveProperty('initialInput');
    for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT']) {
      expect(start.env).not.toHaveProperty(name);
    }
    expect(start.env.CLAUDE_CONFIG_DIR).toBe(ownConfig);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps the user's own ANTHROPIC_* and drops a parent Claude Code session's markers and Cowork's own variables", async () => {
    savedTask('task-1');
    Object.assign(process.env, {
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      ANTHROPIC_API_KEY: 'sk-the-users-own',
      CLAUDECODE: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'outer-session',
      COWORK_AUTH_TOKEN: 'ab'.repeat(32),
      MINDSHUB_API_KEY: 'mdb_should_not_leak',
    });

    const { start } = await relaunch('task-1');

    expect(start.env).toMatchObject({ ANTHROPIC_BASE_URL: 'https://gateway.example.test', ANTHROPIC_API_KEY: 'sk-the-users-own', PATH: '/fake/path' });
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'COWORK_AUTH_TOKEN', 'MINDSHUB_API_KEY']) {
      expect(start.env).not.toHaveProperty(name);
    }
  });

  it.each([
    ['the legacy config folder', () => path.join(project, '.claude-mindshub', 'config')],
    ['the project folder', () => project],
  ])("leaves out a CLAUDE_CONFIG_DIR that points into %s, whose .claude.json already trusts the task", async (_name, value) => {
    savedTask('task-1');
    process.env.CLAUDE_CONFIG_DIR = value();

    const { result, start } = await relaunch('task-1');

    expect(result.ok).toBe(true);
    expect(start.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
  });

  it("resumes the newest transcript in the task's own legacy folder by path, on the account's default model, and never passes --continue", async () => {
    const worktree = savedTask('task-1');
    const legacy = path.join(project, '.claude-mindshub', 'config');
    transcript(legacy, worktree, SESSION_B, 300);
    const newest = transcript(legacy, worktree, SESSION_A, 10);
    transcript(legacy, path.join(project, '.claude-mindshub', 'tasks', 'task-2'), SESSION_B, 1);

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'resumed' });
    expect(start.args).toEqual(['--resume', newest, '--model', 'default']);
    expect(start.args).not.toContain('--continue');
  });

  it('records the session id, and a second relaunch resumes it in the user\'s own folder once that changed last', async () => {
    const worktree = savedTask('task-1');
    transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 300);
    await relaunch('task-1');
    const { killCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const own = transcript(ownConfig, worktree, SESSION_A, 5);

    const { start } = await relaunch('task-1');

    expect(JSON.parse(fs.readFileSync(path.join(homes.account, 'claude-code-sessions.json'), 'utf8'))).toEqual({ 'task-1': SESSION_A });
    expect(start.args).toEqual(['--resume', own]);
  });

  it("resumes from the MindsHub-backed mode's folder when that changed last, on the account's default model", async () => {
    const worktree = savedTask('task-1');
    write(path.join(homes.account, 'claude-code-sessions.json'), JSON.stringify({ 'task-1': SESSION_A }));
    transcript(ownConfig, worktree, SESSION_A, 300);
    const mindshub = transcript(path.join(homes.cowork, 'claude-mindshub', 'project-1'), worktree, SESSION_A, 5);

    const { start } = await relaunch('task-1', { projectId: 'project-1' });

    expect(start.args).toEqual(['--resume', mindshub, '--model', 'default']);
  });

  it('starts a new session it can find again when the task has no transcript', async () => {
    savedTask('task-1');

    const first = await relaunch('task-1');
    const sessionId = first.start.args[1];
    const { killCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const file = transcript(ownConfig, first.start.cwd, sessionId, 5);
    const second = await relaunch('task-1');

    expect(first.result).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(second.result).toEqual({ ok: true, notice: 'resumed' });
    expect(second.start.args).toEqual(['--resume', file]);
  });

  it('writes nothing into the project, its repository or the user\'s Claude config', async () => {
    const worktree = savedTask('task-1');
    transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 10);
    write(path.join(ownConfig, 'settings.json'), '{"theme":"light"}');
    // git status refreshes .git/index, so it runs before the snapshots.
    const statusBefore = git(project, 'status', '--porcelain', '--ignored');
    const branchesBefore = git(project, 'branch', '--list');
    const projectBefore = snapshot(project);
    const ownBefore = snapshot(ownConfig);

    await relaunch('task-1');

    expect(snapshot(project)).toEqual(projectBefore);
    expect(snapshot(ownConfig)).toEqual(ownBefore);
    expect(git(project, 'status', '--porcelain', '--ignored')).toBe(statusBefore);
    expect(git(project, 'branch', '--list')).toBe(branchesBefore);
  });

  it.each([
    ['a Git repository', true],
    ['a plain folder', false],
  ])('runs a task with no worktree in the project folder of %s, and makes no worktree, branch or .git', async (_name, isRepository) => {
    if (isRepository) {
      git(project, 'init', '-q', '-b', 'main');
      git(project, 'commit', '-q', '--allow-empty', '-m', 'initial');
    }
    write(path.join(project, 'notes.md'));
    const before = snapshot(project);

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'new-project-folder' });
    expect(start.cwd).toBe(project);
    expect(snapshot(project)).toEqual(before);
    expect(fs.existsSync(path.join(project, '.git'))).toBe(isRepository);
    if (isRepository) expect(git(project, 'branch', '--list')).toBe('* main');
  });

  it('refuses, and starts nothing, when the repository committed .claude-mindshub as a link', async () => {
    git(project, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'tasks', 'task-1'), { recursive: true });
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/is a link/) });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('refuses, and starts nothing, when the legacy config folder is a link', async () => {
    savedTask('task-1');
    const legacy = path.join(project, '.claude-mindshub', 'config');
    fs.rmSync(legacy, { recursive: true });
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), legacy, 'dir');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/is a link/) });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it("says so, and starts nothing, when Cowork's record of sessions can't be read", async () => {
    savedTask('task-1');
    write(path.join(homes.account, 'claude-code-sessions.json'), '{not json');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^Couldn't prepare the relaunch/) });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(homes.account, 'claude-code-sessions.json'), 'utf8')).toBe('{not json');
  });

  it('fails when the claude CLI is not installed', async () => {
    detectClaudeCodeMock.mockResolvedValue({ installed: false, path: null });

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: 'Claude Code CLI not found on PATH.' });
  });

  it('reconnects to a running session without starting a second one', async () => {
    savedTask('task-1');
    await relaunch('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');

    const result = await startCodingTerminal('task-1', { projectPath: project }, 80, 24, { send: vi.fn() } as any);

    expect(result).toEqual({ ok: true });
    expect(forkMock).toHaveBeenCalledTimes(1);
  });
});

describe('the PTY host', () => {
  it('streams data to the renderer and forgets the session on exit', async () => {
    savedTask('task-1');
    const { child, sender } = await relaunch('task-1');
    const { isCodingTerminalRunning } = await import('./coding-terminal');

    child.emit('message', { type: 'data', data: 'hello' });
    child.emit('message', { type: 'exit', exitCode: 0 });

    expect(sender.send).toHaveBeenCalledWith('coding:terminal-data', 'task-1', 'hello');
    expect(sender.send).toHaveBeenCalledWith('coding:terminal-exit', 'task-1', 0);
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });

  it('reports the host process error as the reason', async () => {
    savedTask('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);

    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, { send: vi.fn() } as any);
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());
    child.emit('message', { type: 'error', reason: 'node-pty unavailable', where: 'start' });

    await expect(pending).resolves.toEqual({ ok: false, reason: 'node-pty unavailable' });
  });

  it('writes input, resizes and kills the right session', async () => {
    savedTask('task-1');
    const { child } = await relaunch('task-1');
    const { writeToCodingTerminal, resizeCodingTerminal, killCodingTerminal, isCodingTerminalRunning } = await import('./coding-terminal');

    writeToCodingTerminal('task-1', 'ls\n');
    resizeCodingTerminal('task-1', 100, 40);
    killCodingTerminal('task-1');

    expect(child.postMessage).toHaveBeenCalledWith({ type: 'write', data: 'ls\n' });
    expect(child.postMessage).toHaveBeenCalledWith({ type: 'resize', cols: 100, rows: 40 });
    expect(child.kill).toHaveBeenCalled();
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });
});

describe('removing a deleted task', () => {
  it('stops its terminal, removes its worktree and branch, and forgets its session id', async () => {
    const worktree = savedTask('task-1');
    const { child } = await relaunch('task-1');
    const { removeCodingTask, isCodingTerminalRunning } = await import('./coding-terminal');

    await removeCodingTask('task-1', project);

    expect(child.kill).toHaveBeenCalled();
    expect(isCodingTerminalRunning('task-1')).toBe(false);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'branch', '--list', 'claude/task-1')).toBe('');
    expect(JSON.parse(fs.readFileSync(path.join(homes.account, 'claude-code-sessions.json'), 'utf8'))).toEqual({});
  });
});
