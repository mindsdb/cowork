import { execFileSync } from 'child_process';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { transcriptFolderName } from './coding-resume';
import type { AnthropicTerminalClient, TerminalAccess } from './coding-anthropic';
import type { CodingTerminalOptions } from './coding-terminal';
import type { TaskWork } from './coding-workspace';

const detectClaudeCodeMock = vi.hoisted(() => vi.fn());
const claudeCodeVersionMock = vi.hoisted(() => vi.fn());
vi.mock('./coding-mode', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./coding-mode')>()),
  detectClaudeCode: detectClaudeCodeMock,
  claudeCodeVersion: claudeCodeVersionMock,
}));
vi.mock('./uv-paths', () => ({ getEnvPath: () => '/fake/path' }));
/* The launch reads the machine's managed Claude Code settings for the user's
   model. Point it at a folder that doesn't exist, so a machine whose Claude Code
   is managed can't change what these tests see. */
vi.mock('./coding-resume', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./coding-resume')>();
  const nodeOs = await import('os');
  const nodePath = await import('path');
  const noManagedSettings = nodePath.join(nodeOs.tmpdir(), 'no-managed-claude-settings-here');
  return {
    ...actual,
    userModel: (env: NodeJS.ProcessEnv, ownConfigDir: string, cwd: string) =>
      actual.userModel(env, ownConfigDir, cwd, noManagedSettings),
  };
});

const managedPin = vi.hoisted(() => vi.fn(async () => false));
vi.mock('./coding-managed-login', () => ({ claudeLoginPinned: managedPin }));

const homes = vi.hoisted(() => ({ cowork: '', account: '' }));
vi.mock('./cowork-home', async () => {
  const nodeFs = await import('fs');
  return {
    coworkHome: () => homes.cowork,
    ensureAccountDataRoot: () => {
      nodeFs.mkdirSync(homes.account, { recursive: true });
      return homes.account;
    },
  };
});

/* A utility process running a PTY host, as coding-pty-host.ts does. Asked to
   stop its claude, it posts claude's 'exit' on the next turn by default, as
   Claude Code with no SessionEnd hook does; `onStopClaude` replaces that. The
   host process exits soon after a kill, once, and `exit()` ends it at once,
   as a crash would. */
class FakeUtilityProcess extends EventEmitter {
  exited = false;
  claudeGone = false;
  onStopClaude: () => void = () => setImmediate(() => this.claudeExit(129));
  postMessage = vi.fn((msg: { type?: string }) => {
    if (msg?.type === 'kill' && !this.exited && !this.claudeGone) this.onStopClaude();
  });
  kill = vi.fn((): boolean => {
    if (!this.exited) setImmediate(() => this.exit());
    return true;
  });
  constructor() {
    super();
    this.on('message', (msg: { type?: string }) => {
      if (msg?.type === 'exit') this.claudeGone = true;
    });
  }
  /* The host's claude exits, and the host says so. */
  claudeExit(exitCode = 0): void {
    if (this.exited || this.claudeGone) return;
    this.emit('message', { type: 'exit', exitCode });
  }
  exit(code = 0): void {
    if (this.exited) return;
    this.exited = true;
    this.emit('exit', code);
  }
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
  /* A newer Git runs maintenance in the background after a commit, and its
     lock file in .git/objects can come and go between two snapshots. */
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'maintenance.auto',
  GIT_CONFIG_VALUE_0: 'false',
};
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' }).trim();
}

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

/* Account credentials a shell launcher might leave in variables whose names
   no prefix rule drops: a made-up key in the shape auth issues, and a header
   that carries a token from MindsDB's sign-in realm. */
const KEY_SHAPED = ['mdb_tEst0nly', 'Q7wErTy9uIoP3aSdFgH2jKlZxCvBnM45'].join('.');
const MINDSDB_SIGN_IN = ['eyJ0eXAiOiJKV1QifQ', Buffer.from(JSON.stringify({ iss: 'https://login.example.test/realms/mindsdb', sub: 'test' })).toString('base64url'), 'test'].join('.');
function plantAccountCredentials(): void {
  process.env.TEAM_TOOL_KEY = KEY_SHAPED;
  process.env.GATEWAY_HEADERS = `Authorization: Bearer ${MINDSDB_SIGN_IN}`;
}
/* Whether a launch environment holds either planted credential, by name or
   anywhere in a value. It answers a boolean, so a failure prints no value. */
function holdsAccountCredential(env: NodeJS.ProcessEnv): boolean {
  return Object.keys(env).some((key) => key === 'TEAM_TOOL_KEY' || key === 'GATEWAY_HEADERS')
    || Object.values(env).some((value) => !!value && (value.includes(KEY_SHAPED) || value.includes(MINDSDB_SIGN_IN)));
}
const SAVED_ENV = { ...process.env };
const STOPPED = { ok: false, reason: 'The coding terminal was stopped before it started.', code: 'stopped' };

const originalPlatform = process.platform;
function setPlatform(value: string): void {
  Object.defineProperty(process, 'platform', { value, configurable: true });
}

/* Work as checkTaskWork finds it in a task with nothing to lose. */
const NOTHING_TO_LOSE: TaskWork = {
  worktree: null,
  branch: null,
  uncommitted: [],
  ignored: [],
  unheldCommits: [],
  unheldCommitCount: 0,
  unheldShas: [],
  head: null,
  branchTip: null,
};

/* Puts the environment back in place. Replacing process.env with a copy
   would cut it off from the process's real environment, which os.homedir()
   reads. */
function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in SAVED_ENV)) delete process.env[key];
  }
  Object.assign(process.env, SAVED_ENV);
}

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

function sessionsRecord(): string {
  return path.join(homes.account, 'claude-code-sessions.json');
}

/* Where Cowork writes the repaired copy of a session's transcript for a task
   folder. */
function repairedCopy(cwd: string, sessionId: string): string {
  return path.join(homes.account, 'claude-code', 'projects', transcriptFolderName(cwd), `${sessionId}.jsonl`);
}

/* A legacy transcript as Claude Code 2.1.322 saved it while MindsHub served a
   Gemini model: one tool call whose id MindsHub built as
   "gsig.<hex>.<signature>", which Anthropic's API refuses, and its result. */
function geminiTranscript(worktree: string, sessionId: string): string {
  const file = path.join(project, '.claude-mindshub', 'config', 'projects', transcriptFolderName(worktree), `${sessionId}.jsonl`);
  const id = 'gsig.1a2b3c4d.EnMKcQEBcm9vdF9zaWduYXR1cmU';
  write(file, [
    { parentUuid: null, type: 'user', uuid: 'u1', sessionId, message: { role: 'user', content: 'Remember PELICAN.' } },
    { parentUuid: 'u1', type: 'assistant', uuid: 'a1', sessionId, message: { role: 'assistant', model: 'gemini-flash', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] }, wireToolInputs: { [id]: { command: 'ls' } } },
    { parentUuid: 'a1', type: 'user', uuid: 'r1', sessionId, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'README.md' }] }, sourceToolAssistantUUID: 'a1' },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');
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

function fakeSender() {
  return { send: vi.fn(), isDestroyed: () => false } as any;
}

function startMessage(child: FakeUtilityProcess): any {
  return child.postMessage.mock.calls.map(([msg]) => msg).find((msg) => msg?.type === 'start');
}

function exitsSent(sender: { send: ReturnType<typeof vi.fn> }): unknown[][] {
  return sender.send.mock.calls.filter(([channel]) => channel === 'coding:terminal-exit');
}

/* Starts a relaunch and acks it from the fake PTY host. */
async function relaunch(taskId: string, opts: Partial<CodingTerminalOptions> = {}, hosted?: AnthropicTerminalClient) {
  const { startCodingTerminal } = await import('./coding-terminal');
  const child = new FakeUtilityProcess();
  forkMock.mockReturnValue(child);
  const sender = fakeSender();
  const pending = startCodingTerminal(taskId, { ...opts, projectPath: opts.projectPath ?? project, projectId: opts.projectId ?? 'project-1' }, 80, 24, sender, hosted);
  /* A refused start answers and never forks. */
  let answered = false;
  void pending.then(() => { answered = true; }, () => { answered = true; });
  await vi.waitFor(() => {
    if (!answered && !forkMock.mock.calls.length) throw new Error('neither answered nor forked yet');
  }, { timeout: 10_000 });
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
  managedPin.mockReset().mockResolvedValue(false);
  detectClaudeCodeMock.mockReset().mockResolvedValue({ installed: true, path: '/usr/local/bin/claude' });
  claudeCodeVersionMock.mockReset().mockResolvedValue('2.1.322');
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coding-terminal-')));
  project = path.join(root, 'project');
  fs.mkdirSync(project);
  ownConfig = path.join(root, 'own-claude');
  homes.cowork = path.join(root, 'cowork-home');
  homes.account = path.join(root, 'cowork-home', 'accounts', 'a');
  for (const key of Object.keys(process.env)) {
    if (/^(ANTHROPIC_|CLAUDE_CODE_|CLAUDECODE|CLAUDE_CONFIG_DIR|CLAUDE_PID|CLAUDE_EFFORT|AI_AGENT|TRACEPARENT|COWORK_|MINDSHUB_)/.test(key)) delete process.env[key];
  }
  process.env.CLAUDE_CONFIG_DIR = ownConfig;
});

afterEach(async () => {
  setPlatform(originalPlatform);
  vi.useRealTimers();
  const { killAllCodingTerminals } = await import('./coding-terminal');
  killAllCodingTerminals();
  restoreEnv();
  fs.rmSync(root, { recursive: true, force: true });
});

// Each test loads the module afresh, which takes seconds on a loaded runner.
describe('relaunching a saved Claude Code task on the user\'s own sign-in', { timeout: 15_000 }, () => {
  it("runs the user's own claude with no MindsHub credential, base URL, config folder or model flag of Cowork's", async () => {
    const worktree = savedTask('task-1');
    process.env.ANTHROPIC_MODEL = 'the-users-own-model';
    plantAccountCredentials();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const { result, start } = await relaunch('task-1');

    expect(holdsAccountCredential(start.env)).toBe(false);
    expect(result).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(start).toMatchObject({ cliPath: '/usr/local/bin/claude', cwd: worktree });
    expect(start.args).toEqual(['--session-id', expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(start).not.toHaveProperty('initialInput');
    for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT']) {
      expect(start.env).not.toHaveProperty(name);
    }
    expect(start.env.CLAUDE_CONFIG_DIR).toBe(ownConfig);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("keeps the user's own ANTHROPIC_* and CLAUDE_CODE_* settings, and drops a parent Claude Code session's markers and Cowork's own variables", async () => {
    savedTask('task-1');
    Object.assign(process.env, {
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      ANTHROPIC_API_KEY: 'sk-the-users-own',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'the-users-own-sign-in',
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
      CLAUDECODE: '1',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'outer-session',
      CLAUDE_CODE_ENTRYPOINT: 'sdk-ts',
      CLAUDE_CODE_SANDBOXED: '1',
      CLAUDE_PID: '4242',
      CLAUDE_EFFORT: 'high',
      AI_AGENT: 'claude-code_2-1-322_agent',
      COWORK_AUTH_TOKEN: 'ab'.repeat(32),
      MINDSHUB_API_KEY: 'mdb_should_not_leak',
    });

    const { start } = await relaunch('task-1');

    expect(start.env).toMatchObject({
      ANTHROPIC_BASE_URL: 'https://gateway.example.test',
      ANTHROPIC_API_KEY: 'sk-the-users-own',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_OAUTH_TOKEN: 'the-users-own-sign-in',
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
      CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000',
      PATH: '/fake/path',
    });
    for (const name of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SANDBOXED', 'CLAUDE_PID', 'CLAUDE_EFFORT', 'AI_AGENT', 'COWORK_AUTH_TOKEN', 'MINDSHUB_API_KEY']) {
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

  it("leaves out a Windows Claude_Config_Dir, whatever its case, that points into the project", async () => {
    savedTask('task-1');
    delete process.env.CLAUDE_CONFIG_DIR;
    process.env.Claude_Config_Dir = path.join(project, '.claude-mindshub', 'config');
    const { startCodingTerminal } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);

    /* Only around the launch's own preparation, which reads the platform. */
    setPlatform('win32');
    const pending = startCodingTerminal('task-1', { projectPath: project, projectId: 'project-1' }, 80, 24, fakeSender());
    try {
      await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());
    } finally {
      setPlatform(originalPlatform);
    }
    child.emit('message', { type: 'started' });

    expect(await pending).toMatchObject({ ok: true });
    expect(Object.keys(startMessage(child).env).filter((key) => key.toUpperCase() === 'CLAUDE_CONFIG_DIR')).toEqual([]);
  });

  it("sets no CLAUDE_CONFIG_DIR for a user who never set one, and finds the task's session in ~/.claude", async () => {
    const worktree = savedTask('task-1');
    const home = path.join(root, 'home');
    fs.mkdirSync(home);
    delete process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    process.env.USERPROFILE = home;
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    const own = transcript(path.join(home, '.claude'), worktree, SESSION_A, 5);

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'resumed' });
    expect(start.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(start.env.HOME).toBe(home);
    expect(start.args).toEqual(['--resume', own]);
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

  it.each([
    ['ANTHROPIC_MODEL in its environment', () => { process.env.ANTHROPIC_MODEL = 'gateway-sonnet'; }, 'gateway-sonnet'],
    ['"model" in its own settings.json', () => write(path.join(ownConfig, 'settings.json'), JSON.stringify({ model: 'opus' })), 'opus'],
    ['ANTHROPIC_MODEL in the "env" of its own settings.json', () => write(path.join(ownConfig, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_MODEL: 'us.anthropic.claude-sonnet' } })), 'us.anthropic.claude-sonnet'],
    ['no model of its own', () => undefined, 'default'],
  ])("resumes a legacy transcript on the user's own model when the user names %s", async (_name, arrange, model) => {
    const worktree = savedTask('task-1');
    const legacy = transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 10);
    arrange();
    const settingsBefore = snapshot(ownConfig);

    const { start } = await relaunch('task-1');

    expect(start.args).toEqual(['--resume', legacy, '--model', model]);
    expect(snapshot(ownConfig)).toEqual(settingsBefore);
  });

  it("resumes a legacy transcript on the model the task folder's own .claude/settings.json names", async () => {
    const worktree = savedTask('task-1');
    const legacy = transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 10);
    write(path.join(worktree, '.claude', 'settings.json'), JSON.stringify({ model: 'claude-sonnet-4-5' }));

    const { start } = await relaunch('task-1');

    expect(start.args).toEqual(['--resume', legacy, '--model', 'claude-sonnet-4-5']);
  });

  it("records the session id, and a second relaunch resumes it in the user's own folder once that changed last, with the user's own pick of model", async () => {
    const worktree = savedTask('task-1');
    transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 300);
    await relaunch('task-1');
    const { killCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const own = transcript(ownConfig, worktree, SESSION_A, 5);
    process.env.ANTHROPIC_MODEL = 'the-users-own-model';

    const { start } = await relaunch('task-1');

    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({ 'task-1': [SESSION_A] });
    expect(start.args).toEqual(['--resume', own]);
  });

  it("resumes from the MindsHub-backed mode's folder when that changed last, on the user's own model", async () => {
    const worktree = savedTask('task-1');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    transcript(ownConfig, worktree, SESSION_A, 300);
    const mindshub = transcript(path.join(homes.cowork, 'claude-mindshub', 'project-1'), worktree, SESSION_A, 5);
    process.env.ANTHROPIC_MODEL = 'gateway-sonnet';

    const { start } = await relaunch('task-1', { projectId: 'project-1' });

    expect(start.args).toEqual(['--resume', mindshub, '--model', 'gateway-sonnet']);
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

  it("resumes a repaired copy in the account's data folder when the legacy transcript holds a call id Anthropic refuses, and changes neither the transcript, the project nor the user's Claude config", async () => {
    const worktree = savedTask('task-1');
    const legacy = geminiTranscript(worktree, SESSION_A);
    const legacyText = fs.readFileSync(legacy, 'utf8');
    const statusBefore = git(project, 'status', '--porcelain', '--ignored');
    const projectBefore = snapshot(project);
    const ownBefore = snapshot(ownConfig);

    const { result, start } = await relaunch('task-1');

    const copy = repairedCopy(worktree, SESSION_A);
    expect(result).toEqual({ ok: true, notice: 'resumed' });
    expect(start.args).toEqual(['--resume', copy, '--model', 'default']);
    const lines = fs.readFileSync(copy, 'utf8').trim().split('\n').map((text) => JSON.parse(text));
    const id = lines[1].message.content[0].id;
    expect(id).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(lines[2].message.content[0].tool_use_id).toBe(id);
    expect(fs.readFileSync(legacy, 'utf8')).toBe(legacyText);
    expect(snapshot(project)).toEqual(projectBefore);
    expect(snapshot(ownConfig)).toEqual(ownBefore);
    expect(git(project, 'status', '--porcelain', '--ignored')).toBe(statusBefore);
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({ 'task-1': [SESSION_A] });
  });

  it('resumes the repaired copy on every later relaunch, though the legacy transcript changed after it', async () => {
    const worktree = savedTask('task-1');
    const legacy = geminiTranscript(worktree, SESSION_A);
    await relaunch('task-1');
    const { killCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const copy = repairedCopy(worktree, SESSION_A);
    fs.appendFileSync(copy, `${JSON.stringify({ parentUuid: 'r1', type: 'user', uuid: 'u2', sessionId: SESSION_A, message: { role: 'user', content: 'A turn on the user\'s own sign-in.' } })}\n`);
    const later = Date.now() / 1000 + 60;
    fs.utimesSync(legacy, later, later);
    const copyText = fs.readFileSync(copy, 'utf8');

    const { start } = await relaunch('task-1');

    expect(start.args).toEqual(['--resume', copy, '--model', 'default']);
    expect(fs.readFileSync(copy, 'utf8')).toBe(copyText);
  });

  it("resumes a transcript in the user's own folder in place, with no copy and no --model, when its scan finds nothing to repair though Claude Code's request records repeat its call ids", async () => {
    const worktree = savedTask('task-1');
    const own = path.join(ownConfig, 'projects', transcriptFolderName(worktree), `${SESSION_A}.jsonl`);
    const id = 'toolu_01LMyVod8Mduk5YfJiXxk573';
    const toolUse = { type: 'tool_use', id, name: 'Edit', input: { file_path: 'README.md', old_string: 'a', new_string: 'b' } };
    write(own, [
      { parentUuid: null, type: 'user', uuid: 'u1', sessionId: SESSION_A, message: { role: 'user', content: 'Edit the README.' } },
      { parentUuid: 'u1', type: 'assistant', uuid: 'a1', sessionId: SESSION_A, message: { role: 'assistant', content: [toolUse] }, wireToolInputs: { [id]: toolUse.input } },
      { parentUuid: 'a1', type: 'user', uuid: 'r1', sessionId: SESSION_A, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'Edited.' }] }, sourceToolAssistantUUID: 'a1' },
      { type: 'api-request-blob', sessionId: SESSION_A, hash: 'h1', message: { role: 'assistant', content: [toolUse] } },
    ].map((line) => JSON.stringify(line)).join('\n') + '\n');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    const ownText = fs.readFileSync(own, 'utf8');
    const open = vi.spyOn(fs.promises, 'open');

    try {
      const { start } = await relaunch('task-1');

      expect(start.args).toEqual(['--resume', own]);
      expect(open.mock.calls.map(([file]) => String(file))).toContain(own);
      expect(fs.existsSync(repairedCopy(worktree, SESSION_A))).toBe(false);
      expect(fs.readFileSync(own, 'utf8')).toBe(ownText);
    } finally {
      open.mockRestore();
    }
  });

  it('removes the copy it wrote when it is stopped during the repair, so a later delete leaves no copy behind', async () => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    const { killCodingTerminal, removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const copy = repairedCopy(worktree, SESSION_A);
    const rename = fs.promises.rename;
    const stopAtRename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === copy) killCodingTerminal('task-1');
      return rename(from, to);
    });

    try {
      const { result } = await relaunch('task-1');

      expect(result).toMatchObject({ ok: false, code: 'stopped' });
      expect(stopAtRename).toHaveBeenCalled();
      expect(forkMock).not.toHaveBeenCalled();
      expect(fs.existsSync(path.dirname(copy))).toBe(false);
    } finally {
      stopAtRename.mockRestore();
    }
    expect(await removeCodingTask('task-1', project, await inspectTaskWork(project, 'task-1'))).toEqual({ ok: true });
    expect(fs.existsSync(copy)).toBe(false);
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({});
  });

  it('stops reading the transcript once the relaunch is stopped, and opens no copy', async () => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    const { killCodingTerminal } = await import('./coding-terminal');
    const open = fs.promises.open;
    const opened: string[] = [];
    const stopAtRead = vi.spyOn(fs.promises, 'open').mockImplementation((async (file: any, ...rest: any[]) => {
      opened.push(String(file));
      if (String(file).includes(`${path.sep}.claude-mindshub${path.sep}config${path.sep}`)) killCodingTerminal('task-1');
      return open(file, ...rest);
    }) as any);

    try {
      const { result } = await relaunch('task-1');

      expect(result).toMatchObject({ ok: false, code: 'stopped' });
      expect(opened.some((file) => file.endsWith(`${SESSION_A}.jsonl`))).toBe(true);
      expect(opened.filter((file) => file.endsWith('.tmp'))).toEqual([]);
      expect(fs.existsSync(repairedCopy(worktree, SESSION_A))).toBe(false);
    } finally {
      stopAtRead.mockRestore();
    }
  });

  it("removes a session's copy once the record drops the session, since no relaunch looks it up again", async () => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    await relaunch('task-1');
    const { killCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const copy = repairedCopy(worktree, SESSION_A);
    expect(fs.existsSync(copy)).toBe(true);
    const newer = [1, 2, 3, 4].map((digit) => `0000000${digit}-0000-4000-8000-00000000000${digit}`);
    write(sessionsRecord(), JSON.stringify({ 'task-1': [...newer, SESSION_A] }));
    /* With the worktree gone, the task runs in the project folder, where no
       transcript of its sessions sits, so it starts a new session. */
    fs.rmSync(worktree, { recursive: true, force: true });

    const { start } = await relaunch('task-1');

    expect(start.args[0]).toBe('--session-id');
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))['task-1']).toEqual([start.args[1], ...newer]);
    expect(fs.existsSync(copy)).toBe(false);
  });

  it("says the relaunch couldn't be prepared, and starts nothing, when the transcript to repair can't be read", async () => {
    const worktree = savedTask('task-1');
    const legacy = geminiTranscript(worktree, SESSION_A);
    if (process.getuid?.() === 0) return;
    fs.chmodSync(legacy, 0o000);

    const { result } = await relaunch('task-1');

    fs.chmodSync(legacy, 0o600);
    expect(result).toMatchObject({ ok: false, code: 'prepareFailed', detail: expect.stringContaining('EACCES') });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.existsSync(repairedCopy(worktree, SESSION_A))).toBe(false);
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

  it('refuses with the link code and path, and starts nothing, when the repository committed .claude-mindshub as a link', async () => {
    git(project, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'tasks', 'task-1'), { recursive: true });
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/is a link/), code: 'link', path: path.join(project, '.claude-mindshub') });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('refuses with the link code and path, and starts nothing, when the legacy config folder is a link', async () => {
    savedTask('task-1');
    const legacy = path.join(project, '.claude-mindshub', 'config');
    fs.rmSync(legacy, { recursive: true });
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), legacy, 'dir');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringMatching(/is a link/), code: 'link', path: legacy });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it("says so with the record's code and path, and starts nothing, when Cowork's record of sessions can't be read", async () => {
    savedTask('task-1');
    write(sessionsRecord(), '{not json');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: expect.stringContaining(sessionsRecord()), code: 'recordUnreadable', path: sessionsRecord() });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.readFileSync(sessionsRecord(), 'utf8')).toBe('{not json');
  });

  it("says the relaunch couldn't be prepared, with the system's own message as the detail, and starts nothing", async () => {
    savedTask('task-1');
    write(path.join(root, 'not-a-folder'));
    homes.account = path.join(root, 'not-a-folder', 'account');

    const { result } = await relaunch('task-1');

    expect(result).toEqual({
      ok: false,
      reason: expect.stringMatching(/^Couldn't prepare the relaunch: /),
      code: 'prepareFailed',
      detail: expect.stringContaining('ENOTDIR'),
    });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('fails with its code when the claude CLI is not installed', async () => {
    detectClaudeCodeMock.mockResolvedValue({ installed: false, path: null });

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: false, reason: 'Claude Code CLI not found on PATH.', code: 'notInstalled' });
  });

  it.each(['2.1.118', '2.1.281'])('refuses to resume on Claude Code %s, which can\'t resume a transcript MindsHub\'s models wrote, and starts, records and copies nothing', async (version) => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    claudeCodeVersionMock.mockResolvedValue(version);

    const { result } = await relaunch('task-1');

    expect(result).toMatchObject({ ok: false, code: 'oldClaudeCode', version, minimum: '2.1.282' });
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.existsSync(sessionsRecord())).toBe(false);
    expect(fs.existsSync(repairedCopy(worktree, SESSION_A))).toBe(false);
  });

  it("resumes a transcript in the user's own config folder by its session id on a Claude Code too old to resume by file", async () => {
    const worktree = savedTask('task-1');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    transcript(ownConfig, worktree, SESSION_A, 5);
    claudeCodeVersionMock.mockResolvedValue('2.1.100');

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'resumed' });
    expect(start.args).toEqual(['--resume', SESSION_A]);
  });

  it.each([
    ['the legacy config folder', (worktree: string) => transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 10)],
    ["the MindsHub-backed mode's folder", (worktree: string) => {
      write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
      return transcript(path.join(homes.cowork, 'claude-mindshub', 'project-1'), worktree, SESSION_A, 5);
    }],
  ])('still refuses to resume a transcript in %s on Claude Code 2.1.100, and starts nothing', async (_name, arrange) => {
    const worktree = savedTask('task-1');
    arrange(worktree);
    claudeCodeVersionMock.mockResolvedValue('2.1.100');

    const { result } = await relaunch('task-1');

    expect(result).toMatchObject({ ok: false, code: 'oldClaudeCode', version: '2.1.100', minimum: '2.1.282' });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it("still refuses, on Claude Code 2.1.100, a transcript of the user's own that sits outside the folder Claude Code names for the task's folder", async () => {
    /* A task folder whose name passes 200 characters, so a folder that shares
       the name's first 200 characters can hold the session too. */
    project = path.join(root, 'p'.repeat(120), 'q'.repeat(120));
    fs.mkdirSync(project, { recursive: true });
    const worktree = savedTask('task-1');
    const name = transcriptFolderName(worktree);
    expect(name.length).toBeGreaterThan(200);
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    write(path.join(ownConfig, 'projects', `${name.slice(0, 200)}-otherhash`, `${SESSION_A}.jsonl`), '{}\n');
    claudeCodeVersionMock.mockResolvedValue('2.1.100');

    const { result } = await relaunch('task-1');

    expect(result).toMatchObject({ ok: false, code: 'oldClaudeCode', version: '2.1.100' });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('starts a new session on a Claude Code too old to resume, since --session-id works on it', async () => {
    savedTask('task-1');
    claudeCodeVersionMock.mockResolvedValue('2.1.100');

    const { result, start } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(start.args).toEqual(['--session-id', expect.stringMatching(/^[0-9a-f-]{36}$/)]);
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({ 'task-1': [start.args[1]] });
  });

  it('resumes when the Claude Code version can\'t be read', async () => {
    const worktree = savedTask('task-1');
    transcript(path.join(project, '.claude-mindshub', 'config'), worktree, SESSION_A, 10);
    claudeCodeVersionMock.mockResolvedValue(null);

    const { result } = await relaunch('task-1');

    expect(result).toEqual({ ok: true, notice: 'resumed' });
    expect(forkMock).toHaveBeenCalledTimes(1);
  });

  it('reconnects to a running session without starting a second one', async () => {
    savedTask('task-1');
    await relaunch('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');

    const result = await startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());

    expect(result).toEqual({ ok: true });
    expect(forkMock).toHaveBeenCalledTimes(1);
  });

  it('answers two overlapping starts of one task with one host and one recorded session', async () => {
    savedTask('task-1');
    const { startCodingTerminal, isCodingTerminalRunning } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);

    const first = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    const second = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());
    child.emit('message', { type: 'started' });

    expect(await first).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(await second).toEqual({ ok: true, notice: 'new-no-transcript' });
    expect(forkMock).toHaveBeenCalledTimes(1);
    expect(isCodingTerminalRunning('task-1')).toBe(true);
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))['task-1']).toHaveLength(1);
  });

  it("kills a host that is still starting, and a 'started' that arrives after the kill registers nothing", async () => {
    savedTask('task-1');
    const { startCodingTerminal, killCodingTerminal, isCodingTerminalRunning } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);
    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());

    killCodingTerminal('task-1');
    child.emit('message', { type: 'started' });

    await expect(pending).resolves.toEqual(STOPPED);
    expect(child.kill).toHaveBeenCalled();
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });

  it('forks nothing and records nothing when the kill comes before the fork', async () => {
    savedTask('task-1');
    let detected!: (value: unknown) => void;
    detectClaudeCodeMock.mockReturnValue(new Promise((resolve) => { detected = resolve; }));
    const { startCodingTerminal, killCodingTerminal } = await import('./coding-terminal');

    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    killCodingTerminal('task-1');
    detected({ installed: true, path: '/usr/local/bin/claude' });

    await expect(pending).resolves.toEqual(STOPPED);
    expect(forkMock).not.toHaveBeenCalled();
    expect(fs.existsSync(sessionsRecord())).toBe(false);
  });
});

describe('the PTY host', () => {
  it('streams data to the renderer, and on exit forgets the session, says so once and stops the host', async () => {
    savedTask('task-1');
    const { child, sender } = await relaunch('task-1');
    const { isCodingTerminalRunning } = await import('./coding-terminal');

    child.emit('message', { type: 'data', data: 'hello' });
    child.emit('message', { type: 'exit', exitCode: 0 });
    await vi.waitFor(() => expect(child.exited).toBe(true));

    expect(sender.send).toHaveBeenCalledWith('coding:terminal-data', 'task-1', 'hello');
    expect(exitsSent(sender)).toEqual([['coding:terminal-exit', 'task-1', 0]]);
    expect(child.kill).toHaveBeenCalled();
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });

  it('says so with its code when the host process ends before claude started', async () => {
    savedTask('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);
    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());

    child.exit(1);

    await expect(pending).resolves.toEqual({ ok: false, reason: 'Coding terminal process exited unexpectedly.', code: 'hostExited' });
  });

  it('tells the renderer once when the host process ends after it started', async () => {
    savedTask('task-1');
    const { child, sender } = await relaunch('task-1');
    const { isCodingTerminalRunning } = await import('./coding-terminal');

    child.exit(1);

    expect(exitsSent(sender)).toEqual([['coding:terminal-exit', 'task-1', -1]]);
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });

  it('keeps a newer session of the same task when an older host ends late', async () => {
    savedTask('task-1');
    const first = await relaunch('task-1');
    first.child.kill.mockImplementation(() => true);
    const { killCodingTerminal, isCodingTerminalRunning, writeToCodingTerminal } = await import('./coding-terminal');
    killCodingTerminal('task-1');
    const second = await relaunch('task-1');

    first.child.emit('message', { type: 'data', data: 'late' });
    first.child.emit('message', { type: 'exit', exitCode: 0 });
    first.child.exit();
    writeToCodingTerminal('task-1', 'ls\n');

    expect(isCodingTerminalRunning('task-1')).toBe(true);
    expect(second.child.postMessage).toHaveBeenCalledWith({ type: 'write', data: 'ls\n' });
    expect(second.child.kill).not.toHaveBeenCalled();
    expect(first.sender.send).not.toHaveBeenCalled();
  });

  it("reports the host process error with its code and the error as the detail, and stops the host", async () => {
    savedTask('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);

    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());
    child.emit('message', { type: 'error', reason: 'node-pty unavailable', where: 'start' });

    await expect(pending).resolves.toEqual({ ok: false, reason: 'node-pty unavailable', code: 'hostError', detail: 'node-pty unavailable' });
    expect(child.kill).toHaveBeenCalled();
  });

  it('stops the host when it never says it started', async () => {
    savedTask('task-1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { startCodingTerminal } = await import('./coding-terminal');
      const child = new FakeUtilityProcess();
      forkMock.mockReturnValue(child);
      const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
      for (let turn = 0; turn < 200 && !startMessage(child); turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(startMessage(child)).toBeTruthy();

      vi.advanceTimersByTime(15_000);

      await expect(pending).resolves.toEqual({ ok: false, reason: 'Timed out starting the coding terminal.', code: 'timedOut' });
      expect(child.kill).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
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
  it('stops its terminal, removes its worktree and branch, and forgets its session ids', async () => {
    const worktree = savedTask('task-1');
    const { child } = await relaunch('task-1');
    const { removeCodingTask, isCodingTerminalRunning } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');

    const result = await removeCodingTask('task-1', project, confirmed);

    expect(result).toEqual({ ok: true });
    expect(child.kill).toHaveBeenCalled();
    expect(child.exited).toBe(true);
    expect(isCodingTerminalRunning('task-1')).toBe(false);
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'branch', '--list', 'claude/task-1')).toBe('');
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({});
  });

  it("removes the repaired copies of its sessions, and keeps another task's", async () => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    await relaunch('task-1');
    const copy = repairedCopy(worktree, SESSION_A);
    const otherTask = path.join(project, '.claude-mindshub', 'tasks', 'task-2');
    const otherCopy = repairedCopy(otherTask, SESSION_B);
    write(otherCopy, '{}\n');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A], 'task-2': [SESSION_B] }));
    expect(fs.existsSync(copy)).toBe(true);
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');

    const result = await removeCodingTask('task-1', project, await inspectTaskWork(project, 'task-1'));

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(copy)).toBe(false);
    expect(fs.existsSync(otherCopy)).toBe(true);
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({ 'task-2': [SESSION_B] });
  });

  it("removes the copies in its worktree's folder even when the record no longer names them, as after the user moved it aside", async () => {
    const worktree = savedTask('task-1');
    geminiTranscript(worktree, SESSION_A);
    await relaunch('task-1');
    const copy = repairedCopy(worktree, SESSION_A);
    expect(fs.existsSync(copy)).toBe(true);
    fs.renameSync(sessionsRecord(), `${sessionsRecord()}.aside`);
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');

    const result = await removeCodingTask('task-1', project, await inspectTaskWork(project, 'task-1'));

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(path.dirname(copy))).toBe(false);
  });

  it('waits for claude itself to exit before it checks the worktree again, and keeps what claude wrote as it exited', async () => {
    const worktree = savedTask('task-1');
    const { child } = await relaunch('task-1');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    /* As Claude Code does when it is stopped: a SessionEnd hook writes into
       the worktree, and claude exits well after the host process would have,
       had it been killed at once. */
    child.onStopClaude = () => {
      setTimeout(() => {
        write(path.join(worktree, 'last-words.txt'));
        child.claudeExit(129);
      }, 500);
    };

    const result = await removeCodingTask('task-1', project, confirmed);

    expect(result).toEqual({ ok: false, step: 'newWork', newWork: expect.objectContaining({ uncommitted: ['last-words.txt'] }) });
    expect(child.exited).toBe(true);
    expect(fs.existsSync(path.join(worktree, 'last-words.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  /* Removes task-1 while its claude never exits, and answers once the
     delete's 65 s wait runs out. */
  async function removeWhileClaudeKeepsRunning(child: FakeUtilityProcess, confirmed: TaskWork | null) {
    const { removeCodingTask } = await import('./coding-terminal');
    child.onStopClaude = () => undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = removeCodingTask('task-1', project, confirmed);
    await vi.advanceTimersByTimeAsync(65_000);
    vi.useRealTimers();
    return pending;
  }

  it("keeps the worktree and branch, says claude is still running, and forgets the task's session ids, when claude doesn't exit within 65 s", async () => {
    const worktree = savedTask('task-1');
    write(path.join(worktree, 'notes.txt'));
    const { child } = await relaunch('task-1');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    child.onStopClaude = () => undefined;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const pending = removeCodingTask('task-1', project, confirmed);
    await vi.advanceTimersByTimeAsync(64_999);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    vi.useRealTimers();
    const result = await pending;

    expect(result).toEqual({
      ok: false,
      step: 'worktree',
      reason: expect.any(String),
      code: 'stillRunning',
      worktree,
      branch: 'claude/task-1',
    });
    expect(child.kill).toHaveBeenCalled();
    expect(fs.existsSync(path.join(worktree, 'notes.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
    expect(JSON.parse(fs.readFileSync(sessionsRecord(), 'utf8'))).toEqual({});
  });

  it("waits out a SessionEnd hook that runs to Claude Code's 60 s cap, and the 5 s Claude Code allows itself after it", async () => {
    const worktree = savedTask('task-1');
    const { child } = await relaunch('task-1');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    child.onStopClaude = () => {
      setTimeout(() => child.claudeExit(129), 64_000);
    };

    const pending = removeCodingTask('task-1', project, confirmed);
    await vi.advanceTimersByTimeAsync(64_000);
    vi.useRealTimers();
    const result = await pending;

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it("waits as long as the launch's own CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS plus 5 s, when that is longer than 65 s", async () => {
    const worktree = savedTask('task-1');
    process.env.CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS = '90000';
    const { child, start } = await relaunch('task-1');
    expect(start.env.CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS).toBe('90000');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    child.onStopClaude = () => {
      setTimeout(() => child.claudeExit(129), 94_000);
    };

    const pending = removeCodingTask('task-1', project, confirmed);
    await vi.advanceTimersByTimeAsync(94_000);
    vi.useRealTimers();
    const result = await pending;

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(worktree)).toBe(false);
  });

  it("counts a host process that ends before claude's own exit as claude still running, and removes nothing", async () => {
    const worktree = savedTask('task-1');
    write(path.join(worktree, 'notes.txt'));
    const { child } = await relaunch('task-1');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    /* The host process ends, as a crash would, before it says its claude
       exited, so claude may still run its SessionEnd hooks. */
    child.onStopClaude = () => setImmediate(() => child.exit(1));

    const result = await removeCodingTask('task-1', project, confirmed);

    expect(result).toEqual({ ok: false, step: 'worktree', reason: expect.any(String), code: 'stillRunning', worktree, branch: 'claude/task-1' });
    expect(fs.existsSync(path.join(worktree, 'notes.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  it.each([
    ['the prompt checked it', true],
    ['the user deleted under a failed check', false],
  ])('names no worktree and no branch when claude is still running in a task that has neither, and %s', async (_name, checked) => {
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'initial');
    const { child } = await relaunch('task-1');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = checked ? await inspectTaskWork(project, 'task-1') : null;

    const result = await removeWhileClaudeKeepsRunning(child, confirmed);

    expect(result).toEqual({ ok: false, step: 'worktree', reason: expect.any(String), code: 'stillRunning', worktree: null, branch: null });
  });

  it("names the task's folder and branch when claude is still running and the user deleted under a failed check", async () => {
    const worktree = savedTask('task-1');
    const { child } = await relaunch('task-1');
    // Without its .git file, git no longer treats the folder as a worktree.
    fs.rmSync(path.join(worktree, '.git'));

    const result = await removeWhileClaudeKeepsRunning(child, null);

    expect(result).toEqual({ ok: false, step: 'worktree', reason: expect.any(String), code: 'stillRunning', worktree, branch: 'claude/task-1' });
    expect(fs.existsSync(worktree)).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  it.each([
    [
      'a new file',
      (worktree: string) => write(path.join(worktree, 'new.txt')),
      { uncommitted: ['new.txt'] },
    ],
    [
      'a new commit',
      (worktree: string) => {
        write(path.join(worktree, 'new.txt'));
        git(worktree, 'add', '-A');
        git(worktree, 'commit', '-q', '-m', 'written after the prompt');
      },
      { uncommitted: [], unheldCommitCount: 1, unheldCommits: [expect.objectContaining({ subject: 'written after the prompt' })] },
    ],
  ])('keeps the worktree and branch, and names the work, when %s appeared after the user confirmed', async (_name, change, named) => {
    const worktree = savedTask('task-1');
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    change(worktree);

    const result = await removeCodingTask('task-1', project, confirmed);

    expect(result).toEqual({ ok: false, step: 'newWork', newWork: expect.objectContaining(named) });
    expect(fs.existsSync(path.join(worktree, 'new.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  it('keeps the worktree and branch, and answers with the check\'s code and what it kept, when the second check fails', async () => {
    const worktree = savedTask('task-1');
    write(path.join(worktree, 'notes.txt'));
    const { removeCodingTask } = await import('./coding-terminal');
    const { inspectTaskWork } = await import('./coding-workspace');
    const confirmed = await inspectTaskWork(project, 'task-1');
    // Without its .git file, git no longer treats the folder as a worktree.
    fs.rmSync(path.join(worktree, '.git'));

    const result = await removeCodingTask('task-1', project, confirmed);

    expect(result).toMatchObject({ ok: false, step: 'worktree', code: 'notAWorktree', path: worktree, worktree, branch: 'claude/task-1' });
    expect(fs.existsSync(path.join(worktree, 'notes.txt'))).toBe(true);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  it("keeps the task's branch, and says how many commits only it holds, when the user confirmed under a failed check", async () => {
    const worktree = savedTask('task-1');
    write(path.join(worktree, 'feature.txt'));
    git(worktree, 'add', '-A');
    git(worktree, 'commit', '-q', '-m', 'only on the task branch');
    // Without its .git file, git no longer treats the folder as a worktree.
    fs.rmSync(path.join(worktree, '.git'));
    const { removeCodingTask } = await import('./coding-terminal');

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toEqual({
      ok: false,
      step: 'branch',
      reason: expect.any(String),
      code: 'branchHasUnheldCommits',
      branch: 'claude/task-1',
      count: 1,
    });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'log', '-1', '--format=%s', 'claude/task-1')).toBe('only on the task branch');
  });

  it('removes the worktree, and a branch whose commits another branch holds, when the user confirmed under a failed check', async () => {
    const worktree = savedTask('task-1');
    write(path.join(worktree, 'notes.txt'));
    const { removeCodingTask } = await import('./coding-terminal');

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'branch', '--list', 'claude/task-1')).toBe('');
  });

  it("answers ok when the worktree went but Cowork's record of sessions can't be edited", async () => {
    const worktree = savedTask('task-1');
    write(sessionsRecord(), '{not json');
    const { removeCodingTask } = await import('./coding-terminal');

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(fs.readFileSync(sessionsRecord(), 'utf8')).toBe('{not json');
  });

  it("answers 'branch' when the worktree went but its branch couldn't be deleted", async () => {
    const worktree = savedTask('task-1');
    git(project, 'checkout', '-q', '--ignore-other-worktrees', 'claude/task-1');
    const { removeCodingTask } = await import('./coding-terminal');

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toMatchObject({ ok: false, step: 'branch', code: 'gitFailed', branch: 'claude/task-1' });
    expect(fs.existsSync(worktree)).toBe(false);
    expect(git(project, 'branch', '--list', 'claude/task-1')).not.toBe('');
  });

  it('answers a refused folder with its code and path, and removes nothing', async () => {
    git(project, 'init', '-q', '-b', 'main');
    fs.mkdirSync(path.join(root, 'tasks', 'task-1'), { recursive: true });
    fs.symlinkSync('..', path.join(project, '.claude-mindshub'), 'dir');
    const { removeCodingTask } = await import('./coding-terminal');

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toEqual({ ok: false, step: 'worktree', reason: expect.stringMatching(/is a link/), code: 'link', path: path.join(project, '.claude-mindshub') });
    expect(fs.existsSync(path.join(root, 'tasks', 'task-1'))).toBe(true);
  });

  it('stops a session that is still starting before it removes the worktree', async () => {
    const worktree = savedTask('task-1');
    const { startCodingTerminal, removeCodingTask, isCodingTerminalRunning } = await import('./coding-terminal');
    const child = new FakeUtilityProcess();
    forkMock.mockReturnValue(child);
    const pending = startCodingTerminal('task-1', { projectPath: project }, 80, 24, fakeSender());
    await vi.waitFor(() => expect(startMessage(child)).toBeTruthy());

    const result = await removeCodingTask('task-1', project, null);

    expect(child.kill).toHaveBeenCalled();
    await expect(pending).resolves.toEqual(STOPPED);
    expect(isCodingTerminalRunning('task-1')).toBe(false);
    expect(result).toEqual({ ok: true });
    expect(fs.existsSync(worktree)).toBe(false);
  });
});

describe('removing tasks deleted together', () => {
  /* coding-workspace with its check and removal replaced, so a test sees
     every call and can hold a task's removal until it lets it go. Each
     project is its own repository unless `replaced` names another
     repositoryKey, and `replaced` can stand in for any other export too. */
  async function withWatchedWorkspace(held: readonly string[] = [], replaced: Partial<typeof import('./coding-workspace')> = {}) {
    const calls: string[] = [];
    const releases = new Map<string, () => void>();
    const checkTaskWork = vi.fn<typeof import('./coding-workspace').checkTaskWork>(async (_projectPath, taskId) => {
      calls.push(`check ${taskId}`);
      return { ok: true as const, work: NOTHING_TO_LOSE };
    });
    const removeTaskWorktree = vi.fn<typeof import('./coding-workspace').removeTaskWorktree>(async (_projectPath, taskId) => {
      calls.push(`remove ${taskId}`);
      if (held.includes(taskId)) await new Promise<void>((resolve) => releases.set(taskId, resolve));
      calls.push(`removed ${taskId}`);
    });
    const repositoryKey = vi.fn(async (projectPath: string) => projectPath);
    vi.doMock('./coding-workspace', async (importOriginal) => ({
      ...(await importOriginal<typeof import('./coding-workspace')>()),
      checkTaskWork,
      removeTaskWorktree,
      repositoryKey,
      ...replaced,
    }));
    const { removeCodingTask } = await import('./coding-terminal');
    return { removeCodingTask, calls, releases, checkTaskWork, removeTaskWorktree };
  }

  /* Starts task-1's removal in `first` and task-2's in `second`, holds
     task-1's until task-2's has had time to start, and answers both results
     with the calls made while task-1's was held. */
  async function overlappingRemovals(first: string, second: string, replaced: Partial<typeof import('./coding-workspace')> = {}) {
    const { removeCodingTask, calls, releases } = await withWatchedWorkspace(['task-1'], replaced);
    const one = removeCodingTask('task-1', first, NOTHING_TO_LOSE, []);
    const two = removeCodingTask('task-2', second, NOTHING_TO_LOSE, []);
    await vi.waitFor(() => expect(releases.has('task-1')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileTheFirstRuns = [...calls];
    releases.get('task-1')?.();
    return { results: [await one, await two], whileTheFirstRuns, calls };
  }

  const ONE_AFTER_THE_OTHER = ['check task-1', 'remove task-1', 'removed task-1', 'check task-2', 'remove task-2', 'removed task-2'];

  afterEach(() => {
    vi.doUnmock('./coding-workspace');
  });

  it('runs two removals in one project one after the other', async () => {
    const { removeCodingTask, calls, releases } = await withWatchedWorkspace(['task-1']);

    const first = removeCodingTask('task-1', project, NOTHING_TO_LOSE, ['task-2']);
    const second = removeCodingTask('task-2', project, NOTHING_TO_LOSE, ['task-1']);
    await vi.waitFor(() => expect(releases.has('task-1')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const whileTheFirstRuns = [...calls];
    releases.get('task-1')?.();

    expect(await first).toEqual({ ok: true });
    expect(await second).toEqual({ ok: true });
    expect(whileTheFirstRuns).toEqual(['check task-1', 'remove task-1']);
    expect(calls).toEqual(ONE_AFTER_THE_OTHER);
  });

  it('runs the removals of two projects in one repository one after the other', async () => {
    const nested = path.join(project, 'packages', 'app');
    fs.mkdirSync(nested, { recursive: true });
    const repositoryKey = vi.fn<typeof import('./coding-workspace').repositoryKey>(async () => path.join(project, '.git'));

    const { results, whileTheFirstRuns, calls } = await overlappingRemovals(project, nested, { repositoryKey });

    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(repositoryKey).toHaveBeenCalledWith(project);
    expect(repositoryKey).toHaveBeenCalledWith(nested);
    expect(whileTheFirstRuns).toEqual(['check task-1', 'remove task-1']);
    expect(calls).toEqual(ONE_AFTER_THE_OTHER);
  });

  it("still answers, and runs two removals in one project one after the other, when the repository can't be told", async () => {
    const repositoryKey = vi.fn<typeof import('./coding-workspace').repositoryKey>(async () => {
      throw new Error('git failed');
    });

    const { results, whileTheFirstRuns, calls } = await overlappingRemovals(project, project, { repositoryKey });

    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(whileTheFirstRuns).toEqual(['check task-1', 'remove task-1']);
    expect(calls).toEqual(ONE_AFTER_THE_OTHER);
  });

  it('names the worktree and branch still on disk when the removal stops at the worktree', async () => {
    const worktree = savedTask('task-1');
    const removeTaskWorktree = vi.fn<typeof import('./coding-workspace').removeTaskWorktree>(async () => {
      const { TaskRemovalFailed } = await import('./coding-workspace');
      throw new TaskRemovalFailed('worktree', 'EACCES: permission denied', { detail: 'EACCES: permission denied' });
    });
    const { removeCodingTask } = await withWatchedWorkspace([], { removeTaskWorktree });

    const result = await removeCodingTask('task-1', project, null);

    expect(result).toEqual({ ok: false, step: 'worktree', reason: 'EACCES: permission denied', detail: 'EACCES: permission denied', worktree, branch: 'claude/task-1' });
  });

  it('hands the other tasks of the same delete to the second check and to the removal', async () => {
    const { removeCodingTask, checkTaskWork, removeTaskWorktree } = await withWatchedWorkspace();

    const result = await removeCodingTask('task-1', project, NOTHING_TO_LOSE, ['task-2', 'task-3']);

    expect(result).toEqual({ ok: true });
    expect(checkTaskWork).toHaveBeenCalledWith(project, 'task-1', ['task-2', 'task-3']);
    expect(removeTaskWorktree).toHaveBeenCalledWith(project, 'task-1', { keepUnheldBranch: false, alsoDeleting: ['task-2', 'task-3'] });
  });

  it('asks the removal to keep a branch holding commits no other branch holds when the user confirmed under a failed check', async () => {
    const { removeCodingTask, checkTaskWork, removeTaskWorktree } = await withWatchedWorkspace();

    const result = await removeCodingTask('task-1', project, null, ['task-2']);

    expect(result).toEqual({ ok: true });
    expect(checkTaskWork).not.toHaveBeenCalled();
    expect(removeTaskWorktree).toHaveBeenCalledWith(project, 'task-1', { keepUnheldBranch: true, alsoDeleting: ['task-2'] });
  });
});

describe('MindsHub relaunch', () => {
  const baseUrl = 'http://127.0.0.1:9876/api/v1/coding/anthropic';
  function client() {
    const lease = { token: 'ephemeral-test-capability', baseUrl, revoke: vi.fn(async () => {}), access: vi.fn(async (): Promise<TerminalAccess> => 'active') };
    return { proxyPort: () => 9876, mint: vi.fn(async () => lease), lease };
  }
  const options = { mode: 'mindshub' as const, model: 'saved-alias', projectId: 'p1' };

  it('passes only the session capability and saved alias, resumes across modes, and revokes on close', async () => {
    const server = client();
    const worktree = savedTask('task-1');
    const old = transcript(ownConfig, worktree, SESSION_A, 1);
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    write(path.join(ownConfig, 'settings.json'), JSON.stringify({ cleanupPeriodDays: 9, permissions: { defaultMode: 'acceptEdits' } }));
    process.env.ANTHROPIC_AUTH_TOKEN = 'mdb_synthetic';
    process.env.CLAUDE_CODE_USE_VERTEX = 'true';
    plantAccountCredentials();
    const { result, start } = await relaunch('task-1', options, server);
    expect(result).toMatchObject({ ok: true, mode: 'mindshub' });
    expect(server.mint).toHaveBeenCalledWith('task-1', undefined, 9876);
    expect(managedPin).toHaveBeenCalledWith({ projectDir: worktree, proxyPort: 9876 });
    expect(holdsAccountCredential(start.env)).toBe(false);
    const config = path.join(homes.cowork, 'claude-mindshub', 'p1');
    expect(start.env).toMatchObject({ ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: server.lease.token,
      CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT: '1', CLAUDE_CONFIG_DIR: config });
    expect(start.env).not.toHaveProperty('CLAUDE_CODE_USE_VERTEX');
    expect(Object.values(start.env).includes(process.env.ANTHROPIC_AUTH_TOKEN)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(config, 'settings.json'), 'utf8'))).toEqual({ cleanupPeriodDays: 9 });
    expect(start.args).toEqual(['--resume', old, '--model', 'saved-alias']);
    const terminal = await import('./coding-terminal');
    expect(await terminal.getCodingTerminalMode('task-1')).toBe('mindshub');
    server.lease.access.mockResolvedValue('restarted');
    expect(await terminal.getCodingTerminalMode('task-1')).toBe('mindshub_restarted');
    server.lease.access.mockResolvedValue('revoked');
    expect(await terminal.getCodingTerminalMode('task-1')).toBe('mindshub_revoked');
    await terminal.killCodingTerminal('task-1');
    expect(server.lease.revoke).toHaveBeenCalled();
    expect(await terminal.getCodingTerminalMode('task-1')).toBe(null);
  });

  it.each(['managedLogin', 'mintFailed', 'missingModel'] as const)('keeps a refused %s launch out of the terminal', async (reason) => {
    const server = client();
    savedTask('task-1');
    managedPin.mockResolvedValue(reason === 'managedLogin');
    if (reason === 'mintFailed') server.mint.mockRejectedValue(new Error('refused'));
    const { startCodingTerminal } = await import('./coding-terminal');
    const result = await startCodingTerminal('task-1', { ...options, projectPath: project,
      model: reason === 'missingModel' ? undefined : options.model }, 80, 24, fakeSender(), server);
    expect(result).toMatchObject({ ok: false, code: reason });
    expect(forkMock).not.toHaveBeenCalled();
    if (reason !== 'mintFailed') expect(server.mint).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(homes.cowork, 'claude-mindshub', 'p1'))).toBe(false);
  });

  it.each(['signedOut', 'organizationKeyUnavailable'] as const)('returns the actionable %s mint refusal', async (code) => {
    const server = client();
    savedTask('task-1');
    const { MindsHubLaunchError } = await import('./coding-anthropic');
    server.mint.mockRejectedValue(new MindsHubLaunchError('Recover this credential.', code));
    const { startCodingTerminal } = await import('./coding-terminal');
    await expect(startCodingTerminal('task-1', { ...options, projectPath: project }, 80, 24, fakeSender(), server))
      .resolves.toEqual({ ok: false, code, reason: 'Recover this credential.' });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('refuses a task with no project id before it mints a token', async () => {
    const server = client();
    savedTask('task-1');
    const { startCodingTerminal } = await import('./coding-terminal');
    const result = await startCodingTerminal('task-1', { ...options, projectPath: project, projectId: null }, 80, 24, fakeSender(), server);
    expect(result).toMatchObject({ ok: false, code: 'prepareFailed' });
    expect(server.mint).not.toHaveBeenCalled();
    expect(server.lease.revoke).not.toHaveBeenCalled();
    expect(forkMock).not.toHaveBeenCalled();
  });

  it("keeps the user's own Git Bash path, shell, temporary folder and nonessential-traffic opt-out, and drops the rest of the provider families", async () => {
    savedTask('task-1');
    const kept = {
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Program Files\\Git\\bin\\bash.exe',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_SHELL: '/bin/zsh',
      CLAUDE_CODE_TMPDIR: '/var/tmp/claude',
    };
    Object.assign(process.env, kept, { CLAUDE_CODE_USE_BEDROCK: '1', ANTHROPIC_MODEL: 'the-users-own-model', OPENAI_BASE_URL: 'https://example.test/v1' });
    const { start } = await relaunch('task-1', options, client());
    expect(start.env).toMatchObject(kept);
    for (const name of ['CLAUDE_CODE_USE_BEDROCK', 'ANTHROPIC_MODEL', 'OPENAI_BASE_URL']) expect(start.env).not.toHaveProperty(name);
  });

  it.each([
    ["adds the loopback names after the user's own entries", { NO_PROXY: 'corp.example.test, localhost' }, 'corp.example.test,localhost,127.0.0.1'],
    ['merges both spellings once each', { NO_PROXY: 'corp.example.test', no_proxy: '.internal.example.test,CORP.example.test' }, 'corp.example.test,.internal.example.test,127.0.0.1,localhost'],
    ['sets the loopback names when the user set none', {}, '127.0.0.1,localhost'],
  ])('%s in NO_PROXY and no_proxy, so an HTTPS proxy never carries a turn for the local proxy', async (_label, proxyEnv, expected) => {
    savedTask('task-1');
    delete process.env.NO_PROXY;
    delete process.env.no_proxy;
    Object.assign(process.env, { HTTPS_PROXY: 'http://proxy.example.test:8080' }, proxyEnv);
    const { start } = await relaunch('task-1', options, client());
    expect(start.env.NO_PROXY).toBe(expected);
    expect(start.env.no_proxy).toBe(expected);
    expect(start.env.HTTPS_PROXY).toBe('http://proxy.example.test:8080');
  });

  /* Each of these asserts the revoke at once, before the host process's own
     exit, which revokes too, so each pins its own path. */
  it('revokes the token when the host says Claude exited', async () => {
    const server = client();
    savedTask('task-1');
    const { child } = await relaunch('task-1', options, server);
    child.kill.mockImplementation(() => true);
    child.emit('message', { type: 'exit', exitCode: 0 });
    expect(server.lease.revoke).toHaveBeenCalled();
  });

  it('revokes the token when the host process exits', async () => {
    const server = client();
    savedTask('task-1');
    const { child } = await relaunch('task-1', options, server);
    child.exit(1);
    expect(server.lease.revoke).toHaveBeenCalled();
  });

  it("revokes the token at once when a task delete stops the session, before Claude's exit", async () => {
    const server = client();
    savedTask('task-1');
    await relaunch('task-1', options, server);
    const { stopCodingTerminal } = await import('./coding-terminal');
    const stopping = stopCodingTerminal('task-1');
    expect(server.lease.revoke).toHaveBeenCalled();
    await expect(stopping).resolves.toEqual({ claudeExited: true });
  });

  it('finishes a close within its wait while the revoke keeps retrying in the background', async () => {
    const server = client();
    savedTask('task-1');
    await relaunch('task-1', options, server);
    server.lease.revoke.mockImplementation(() => new Promise<void>(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { killCodingTerminal, isCodingTerminalRunning } = await import('./coding-terminal');
    let closed = false;
    const close = killCodingTerminal('task-1').then(() => { closed = true; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await close;
    expect(closed).toBe(true);
    expect(server.lease.revoke).toHaveBeenCalled();
    expect(isCodingTerminalRunning('task-1')).toBe(false);
  });

  /* A user line, then a tool call MindsHub passed on with `id` and its
     result, as Claude Code 2.1.322 saves them. */
  function toolTurn(id: string, parent: string, call: string, result: string): string {
    return [
      { parentUuid: parent, type: 'assistant', uuid: call, sessionId: SESSION_A, message: { role: 'assistant', model: 'saved-alias', content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'ls' } }] }, wireToolInputs: { [id]: { command: 'ls' } } },
      { parentUuid: call, type: 'user', uuid: result, sessionId: SESSION_A, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'README.md' }] }, sourceToolAssistantUUID: call },
    ].map((line) => JSON.stringify(line) + '\n').join('');
  }

  /* Every call id and result id a transcript holds, in order. */
  function callIds(file: string): string[] {
    return fs.readFileSync(file, 'utf8').trim().split('\n').map((text) => JSON.parse(text))
      .flatMap((line) => Array.isArray(line.message?.content) ? line.message.content : [])
      .flatMap((block: { id?: string; tool_use_id?: string }) => [block.id, block.tool_use_id].filter((id): id is string => typeof id === 'string'));
  }

  it("repairs MindsHub's ids before the next own-sign-in resume, in the user's own transcript and again in its repaired copy", async () => {
    const server = client();
    const worktree = savedTask('task-1');
    const own = path.join(ownConfig, 'projects', transcriptFolderName(worktree), `${SESSION_A}.jsonl`);
    write(own, JSON.stringify({ parentUuid: null, type: 'user', uuid: 'u1', sessionId: SESSION_A, message: { role: 'user', content: 'Remember PELICAN.' } }) + '\n');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    const terminal = await import('./coding-terminal');
    const copy = repairedCopy(worktree, SESSION_A);
    const anthropicId = /^[a-zA-Z0-9_-]+$/;

    expect((await relaunch('task-1')).start.args).toEqual(['--resume', own]);
    await terminal.killCodingTerminal('task-1');
    expect((await relaunch('task-1', options, server)).start.args).toEqual(['--resume', own, '--model', 'saved-alias']);
    fs.appendFileSync(own, toolTurn('gsig.abc', 'u1', 'a1', 'r1'));
    await terminal.killCodingTerminal('task-1');

    expect((await relaunch('task-1')).start.args).toEqual(['--resume', copy, '--model', 'default']);
    expect(callIds(copy)).toHaveLength(2);
    expect(callIds(copy).every((id) => anthropicId.test(id))).toBe(true);
    await terminal.killCodingTerminal('task-1');

    expect((await relaunch('task-1', options, server)).start.args).toEqual(['--resume', copy, '--model', 'saved-alias']);
    fs.appendFileSync(copy, toolTurn('functions.Bash:0', 'r1', 'a2', 'r2'));
    await terminal.killCodingTerminal('task-1');

    expect((await relaunch('task-1')).start.args).toEqual(['--resume', copy, '--model', 'default']);
    const ids = callIds(copy);
    expect(ids).toHaveLength(4);
    expect(ids.every((id) => anthropicId.test(id))).toBe(true);
    expect(ids[2]).toBe(ids[3]);
    expect(fs.readdirSync(path.dirname(copy)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the repaired copy it resumed from when a stop lands while the copy is rewritten in place', async () => {
    const server = client();
    const worktree = savedTask('task-1');
    const own = path.join(ownConfig, 'projects', transcriptFolderName(worktree), `${SESSION_A}.jsonl`);
    write(own, JSON.stringify({ parentUuid: null, type: 'user', uuid: 'u1', sessionId: SESSION_A, message: { role: 'user', content: 'Remember PELICAN.' } }) + '\n');
    write(sessionsRecord(), JSON.stringify({ 'task-1': [SESSION_A] }));
    const terminal = await import('./coding-terminal');
    const copy = repairedCopy(worktree, SESSION_A);

    await relaunch('task-1', options, server);
    fs.appendFileSync(own, toolTurn('gsig.abc', 'u1', 'a1', 'r1'));
    await terminal.killCodingTerminal('task-1');
    expect((await relaunch('task-1')).start.args).toEqual(['--resume', copy, '--model', 'default']);
    await terminal.killCodingTerminal('task-1');
    expect((await relaunch('task-1', options, server)).start.args).toEqual(['--resume', copy, '--model', 'saved-alias']);
    fs.appendFileSync(copy, toolTurn('functions.Bash:0', 'r1', 'a2', 'r2'));
    await terminal.killCodingTerminal('task-1');

    const forks = forkMock.mock.calls.length;
    const rename = fs.promises.rename.bind(fs.promises);
    const stopDuringRename = vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
      if (String(to) === copy) void terminal.killCodingTerminal('task-1');
      return rename(from, to);
    });
    try {
      const result = await terminal.startCodingTerminal('task-1', { projectPath: project, projectId: 'project-1' }, 80, 24, fakeSender());
      expect(result).toMatchObject({ ok: false, code: 'stopped' });
    } finally {
      stopDuringRename.mockRestore();
    }
    expect(forkMock.mock.calls.length).toBe(forks);
    const ids = callIds(copy);
    expect(ids).toHaveLength(4);
    expect(ids.every((id) => /^[a-zA-Z0-9_-]+$/.test(id))).toBe(true);
  });
});

it('refuses a config directory linked into the task and cleans up a mint if config preparation fails', async () => {
  const server = { proxyPort: () => 9876, mint: vi.fn(async () => lease) };
  const lease = { baseUrl: 'http://127.0.0.1:9876', token: 'test-capability', revoke: vi.fn(async () => {}), access: vi.fn(async (): Promise<TerminalAccess> => 'active') };
  savedTask('task-1');
  fs.mkdirSync(homes.cowork, { recursive: true });
  fs.symlinkSync(project, path.join(homes.cowork, 'claude-mindshub'), 'junction');
  const { startCodingTerminal } = await import('./coding-terminal');
  const result = await startCodingTerminal('task-1', { projectId: 'p1', projectPath: project, mode: 'mindshub',
    model: 'alias' }, 80, 24, fakeSender(), server);
  expect(result.ok).toBe(false);
  expect(forkMock).not.toHaveBeenCalled();
  expect(fs.existsSync(path.join(project, 'p1', 'settings.json'))).toBe(false);
  expect(lease.revoke).toHaveBeenCalledOnce();
});

it('cancels a hosted relaunch while the token service is still minting', async () => {
  savedTask('task-1');
  const lease = { baseUrl: 'http://127.0.0.1:9876', token: 'test-capability', revoke: vi.fn(async () => {}), access: vi.fn(async (): Promise<TerminalAccess> => 'active') };
  let finishMint!: (result: typeof lease) => void;
  const server = { proxyPort: () => 9876, mint: vi.fn(() => new Promise<typeof lease>((resolve) => { finishMint = resolve; })) };
  const { startCodingTerminal, killCodingTerminal } = await import('./coding-terminal');
  const pending = startCodingTerminal('task-1', { projectId: 'p1', projectPath: project, mode: 'mindshub',
    model: 'alias' }, 80, 24, fakeSender(), server);
  await vi.waitFor(() => expect(server.mint).toHaveBeenCalledOnce());
  const close = killCodingTerminal('task-1');
  finishMint(lease);
  await expect(pending).resolves.toMatchObject({ ok: false, code: 'stopped' });
  await close;
  expect(lease.revoke).toHaveBeenCalled();
  expect(forkMock).not.toHaveBeenCalled();
});
