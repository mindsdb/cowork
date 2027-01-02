import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readdir, realpath, stat } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { READ_GATE_COMMAND, buildAskRules, readGate } from './ask-rules';
import { OBSERVATION_DEADLINE_MS, PLAN_STOP_DEADLINE_MS } from './cowork-hook';
import {
  CARVE_OUTS,
  COWORK_ALLOW_RULE,
  HOOK_EVENTS,
  OBSERVATIONAL_HOOK_TIMEOUT_SECONDS,
  OTHER_TOOLS_MATCHER,
  PERMISSION_REQUEST_STATUS,
  PERMISSION_REQUEST_TIMEOUT_SECONDS,
  PLAN_STOP_HOOK_TIMEOUT_SECONDS,
  PLAN_STOP_MATCHER,
  SEND_GATE_HOOK_TIMEOUT_SECONDS,
  SEND_GATE_MATCHER,
  SEND_TOOLS,
  SESSION_END_HOOK_TIMEOUT_SECONDS,
  TOOL_GATE_HOOK_TIMEOUT_SECONDS,
  agentConfigCheck,
  buildSessionSettings,
  checkExtraFolders,
  folderReachesAgentConfig,
  hookCommand,
  launchEditRules,
  memoryFolderReachesConfig,
  NO_AGENT_FOLDERS,
  NO_EDIT_RULES,
  RULE_PATH_SPECIALS,
  readFolderRule,
  sendGateCommand,
  realPathOfNearest,
  refusedEditRules,
  worktreeEditRules,
  type SessionSettingsInput,
} from './session-settings';

/* The comparison's reads, counted where a test asks, and the link walk's
   folder reads, which a test can fail. */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: vi.fn(actual.readdir), realpath: vi.fn(actual.realpath), stat: vi.fn(actual.stat) };
});

const HOME = '/Users/tester/Library/Application Support/MindsHub Cowork/accounts/a1';
const FOLDER = `${HOME}/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23`;
const TOKEN = 'dGVsZW1ldHJ5LXRva2VuLWZvci10ZXN0cy1vbmx5LTAw';

/* The user's own Claude Code config folder, which an ordinary tab runs with. */
const CLAUDE_CONFIG = { tab: '/Users/tester/.claude', personal: '/Users/tester/.claude' };
const SEND_GATE = {
  matcher: SEND_GATE_MATCHER,
  hooks: [{
    type: 'command', command: sendGateCommand(HOME, FOLDER, CLAUDE_CONFIG), timeout: SEND_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block',
  }],
};

function input(overrides: Partial<SessionSettingsInput> = {}): SessionSettingsInput {
  return {
    accountHome: HOME,
    sessionFolder: FOLDER,
    claudeVersion: '2.1.337',
    sendGateHolds: true,
    configFolders: CLAUDE_CONFIG,
    asks: { rules: buildAskRules(['linear']), readGate: null },
    telemetry: { choice: 'cowork', sidecarPort: 47_831, token: TOKEN },
    ultracodeInSettings: false,
    autoMemoryDirectory: null,
    askFirst: false,
    editRules: NO_EDIT_RULES,
    readFolders: [],
    refusedEdits: [],
    ...overrides,
  };
}

/* The words /bin/sh splits a hook command into, as Claude Code runs it. */
function shellWords(command: string): string[] {
  return execFileSync('/bin/sh', ['-c', `printf '%s\\0' ${command}`], { encoding: 'utf8' }).split('\0').slice(0, -1);
}

describe('buildSessionSettings', () => {
  it("refuses a sub-session's edits in its parent's folders, beside the send tools where the gate can't hold", () => {
    const refusedEdits = ['Edit(//w/parent/**)'];
    expect(buildSessionSettings(input({ refusedEdits })).permissions.deny).toEqual(refusedEdits);
    expect(buildSessionSettings(input({ refusedEdits, sendGateHolds: false })).permissions.deny).toEqual([...SEND_TOOLS, ...refusedEdits]);
    expect(buildSessionSettings(input()).permissions).not.toHaveProperty('deny');
  });

  /* A rule that named the folder above a hard name would refuse the
     sub-session's own folder beside it, and one for the root every edit. */
  it('names every refused folder, whatever its path holds, and never a folder above it', async () => {
    const asIs = async (folder: string) => folder;
    expect(await refusedEditRules([
      '/w/parent', '/w/a*b', '/w/Code [old]/app (2), v{1}', '/w/#c!/d\\e', '/w/ends /in space ', '/w/line\nbreak', '/', '/w/parent/',
      'C:\\Users\\me\\app',
    ], asIs)).toEqual([
      'Edit(//w/parent/**)', 'Edit(//w/a?b/**)', 'Edit(//w/Code ?old?/app ?2?? v?1?/**)', 'Edit(//w/?c?/d?e/**)', 'Edit(//w/ends?/in space?/**)',
      'Edit(//w/line?break/**)', 'Edit(//c/Users/me/app/**)',
    ]);
    expect(await refusedEditRules(['/link/app'], async () => '/real/app')).toEqual(['Edit(//real/app/**)']);
    expect(await refusedEditRules([])).toEqual([]);
  });

  it('runs the cowork-hook shim on every event, with the timeouts and the PermissionRequest status line', () => {
    const settings = buildSessionSettings(input());
    const command = hookCommand(HOME, FOLDER);
    expect(Object.keys(settings.hooks)).toEqual([...HOOK_EVENTS]);
    for (const event of HOOK_EVENTS) {
      const timeout = event === 'PermissionRequest'
        ? PERMISSION_REQUEST_TIMEOUT_SECONDS
        : event === 'SessionEnd' ? SESSION_END_HOOK_TIMEOUT_SECONDS
          : event === 'PreToolUse' || event === 'PermissionDenied' ? TOOL_GATE_HOOK_TIMEOUT_SECONDS : OBSERVATIONAL_HOOK_TIMEOUT_SECONDS;
      const hook = event === 'PermissionRequest'
        ? { type: 'command', command, timeout, statusMessage: PERMISSION_REQUEST_STATUS }
        : { type: 'command', command, timeout };
      const mail = { type: 'command', command: join(HOME, 'bin', 'cowork-mail'), args: ['wait', FOLDER], asyncRewake: true, timeout: 86_400 };
      const planStop = { matcher: PLAN_STOP_MATCHER, hooks: [{ type: 'command', command, timeout: PLAN_STOP_HOOK_TIMEOUT_SECONDS }] };
      expect(settings.hooks[event]).toEqual(event === 'PostToolUse'
        ? [{ matcher: OTHER_TOOLS_MATCHER, hooks: [hook] }, planStop]
        : [{ hooks: event === 'Stop' ? [hook, mail] : [hook] }, ...(event === 'PreToolUse' ? [SEND_GATE] : [])]);
    }
    expect([PERMISSION_REQUEST_TIMEOUT_SECONDS, SESSION_END_HOOK_TIMEOUT_SECONDS, OBSERVATIONAL_HOOK_TIMEOUT_SECONDS, TOOL_GATE_HOOK_TIMEOUT_SECONDS,
      PLAN_STOP_HOOK_TIMEOUT_SECONDS]).toEqual([86_400, 1.5, 3, 2, 60]);
  });

  /* ExitPlanMode's PostToolUse answer may stop the agent for a restart, and
     the sidecar gives it once the store commits, so it gets a long timeout of
     its own. Claude Code runs every entry whose matcher fits the tool, so the
     other entry must leave ExitPlanMode out, or the hook runs twice for it. */
  it("gives ExitPlanMode's PostToolUse its own entry and long timeout, and runs the 3 s entry for every other tool", () => {
    const [others, planStop] = buildSessionSettings(input()).hooks.PostToolUse!;
    expect(planStop).toEqual({ matcher: 'ExitPlanMode', hooks: [{ type: 'command', command: hookCommand(HOME, FOLDER), timeout: 60 }] });
    expect(others.hooks.map((hook) => hook.timeout)).toEqual([OBSERVATIONAL_HOOK_TIMEOUT_SECONDS]);
    /* Claude Code reads a matcher with any character beside letters,
       digits, `_` and `|` as a JavaScript regular expression, and one
       without as exact tool names. */
    expect(PLAN_STOP_MATCHER).toMatch(/^[A-Za-z0-9_|]+$/);
    expect(others.matcher).not.toMatch(/^[A-Za-z0-9_|]+$/);
    const runsFor = (tool: string) => new RegExp(others.matcher!).test(tool);
    expect(runsFor('ExitPlanMode')).toBe(false);
    for (const tool of ['Bash', 'Read', 'AskUserQuestion', 'ExitPlanModeV2', 'EnterPlanMode', 'mcp__cowork__linear_issue_create']) {
      expect(runsFor(tool), tool).toBe(true);
    }
    /* Each client gives up before Claude Code's timeout, with room for the
       shim's start and exit. */
    expect(PLAN_STOP_DEADLINE_MS).toBeLessThanOrEqual(PLAN_STOP_HOOK_TIMEOUT_SECONDS * 1000 - 5_000);
    expect(OBSERVATION_DEADLINE_MS).toBeLessThan(OBSERVATIONAL_HOOK_TIMEOUT_SECONDS * 1000);
  });

  it('adds PostModelSwitch only from Claude Code 2.1.251', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.250' })).hooks).not.toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.251' })).hooks).toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('PostModelSwitch');
    expect(Object.keys(buildSessionSettings(input({ claudeVersion: '2.1.250' })).hooks)).toHaveLength(HOOK_EVENTS.length - 3);
  });

  it('adds Interrupt only from Claude Code 2.1.337, the release that fired it', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).not.toHaveProperty('Interrupt');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).toHaveProperty('PostModelSwitch');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.337' })).hooks).toHaveProperty('Interrupt');
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('Interrupt');
    expect(Object.keys(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks)).toHaveLength(HOOK_EVENTS.length - 2);
  });

  /* Cowork's Enter holds from a tool's PreToolUse to its end, since a lone
     Enter that reaches a permission dialog approves it, and Claude Code
     awaits PreToolUse before its permission check. */
  it('adds PreToolUse for every tool on every version, with the tool gate timeout', () => {
    for (const claudeVersion of ['2.1.250', '2.1.337', null]) {
      expect(buildSessionSettings(input({ claudeVersion })).hooks.PreToolUse![0], String(claudeVersion)).toEqual({
        hooks: [{ type: 'command', command: hookCommand(HOME, FOLDER), timeout: TOOL_GATE_HOOK_TIMEOUT_SECONDS }],
      });
    }
  });

  it('adds the send gate where it holds, with the hooks pinned on and other computers kept apart', () => {
    const settings = buildSessionSettings(input());
    expect(settings.hooks.PreToolUse!.slice(1)).toEqual([SEND_GATE]);
    expect(settings).toMatchObject({ disableAllHooks: false, isolatePeerMachines: true });
    expect(settings.permissions).not.toHaveProperty('deny');
    expect(SEND_GATE.matcher).toBe('^(SendMessage|SendFile)$');
    expect(SEND_GATE.hooks[0]).toMatchObject({ timeout: 10, onFailure: 'block' });
  });

  /* isolatePeerMachines still asks before a message to another computer on a
     Claude Code that drops both denies. */
  it('denies SendMessage and SendFile, pins no hook on, and still keeps other computers apart where the send gate can’t hold', () => {
    const settings = buildSessionSettings(input({ sendGateHolds: false }));
    expect(settings.hooks.PreToolUse).toHaveLength(1);
    expect(settings.permissions.deny).toEqual(['SendMessage', 'SendFile']);
    expect(settings).not.toHaveProperty('disableAllHooks');
    expect(settings.isolatePeerMachines).toBe(true);
    expect(SEND_TOOLS).toEqual(['SendMessage', 'SendFile']);
  });

  it('gives the send gate the session folder and both config folders as three words, with no slash at the end', () => {
    const personal = "/Users/tester/it's mine/.claude/";
    expect(shellWords(sendGateCommand(HOME, FOLDER, { tab: '/Users/tester/hosted//claude', personal })))
      .toEqual([join(HOME, 'bin', 'cowork-send-gate'), FOLDER, '/Users/tester/hosted/claude', "/Users/tester/it's mine/.claude"]);
  });

  it('adds PermissionDenied, which clears a tool that auto mode denied, only from Claude Code 2.1.337', () => {
    expect(buildSessionSettings(input({ claudeVersion: '2.1.336' })).hooks).not.toHaveProperty('PermissionDenied');
    expect(buildSessionSettings(input({ claudeVersion: '2.1.337' })).hooks.PermissionDenied).toEqual([{
      hooks: [{ type: 'command', command: hookCommand(HOME, FOLDER), timeout: TOOL_GATE_HOOK_TIMEOUT_SECONDS }],
    }]);
    expect(buildSessionSettings(input({ claudeVersion: null })).hooks).not.toHaveProperty('PermissionDenied');
  });

  /* The screen tells what a turn showed, so no hook runs per streamed batch
     of a reply, and none holds each batch of tool calls, where a shim run
     added a median of more than 25 ms. */
  it('never adds PostToolBatch or MessageDisplay', () => {
    for (const claudeVersion of ['2.1.250', '2.1.337', null]) {
      const { hooks } = buildSessionSettings(input({ claudeVersion }));
      expect(hooks, String(claudeVersion)).not.toHaveProperty('PostToolBatch');
      expect(hooks, String(claudeVersion)).not.toHaveProperty('MessageDisplay');
    }
  });

  it('runs no other hook command', () => {
    const settings = buildSessionSettings(input());
    const commands = Object.values(settings.hooks).flatMap((matchers) => matchers!.flatMap((matcher) => matcher.hooks.map((hook) => hook.command)));
    expect(new Set(commands)).toEqual(new Set([hookCommand(HOME, FOLDER), join(HOME, 'bin', 'cowork-mail'), sendGateCommand(HOME, FOLDER, CLAUDE_CONFIG)]));
  });

  it('allows Cowork tools, asks with the given rules, and denies nothing where the send gate holds', () => {
    const rules = buildAskRules(['linear']);
    const settings = buildSessionSettings(input({ asks: { rules, readGate: null } }));
    expect(settings.permissions).toEqual({ allow: [COWORK_ALLOW_RULE], ask: rules });
    expect(COWORK_ALLOW_RULE).toBe('mcp__cowork__*');
  });

  /* Claude Code reads `//` as the start of an absolute path in a rule. The
     folder never goes in as --add-dir, which would make it writable. */
  it('lets the agent read each folder the answer names, with no write rule', () => {
    const images = '/Users/me/Library/Application Support/MindsHub Cowork/library/alpha/images';
    const settings = buildSessionSettings(input({ readFolders: [images, '/Users/me/beta/images/'] }));
    expect(settings.permissions.allow).toEqual([
      COWORK_ALLOW_RULE,
      'Read(//Users/me/Library/Application Support/MindsHub Cowork/library/alpha/images/**)',
      'Read(//Users/me/beta/images/**)',
    ]);
    expect(JSON.stringify(settings)).not.toMatch(/\b(?:Edit|Write)\(/);
  });

  /* A rule for such a path could grant more or less than the folder, so
     none goes in, and the agent asks before it reads there. */
  it.each([
    ['a glob star', '/Users/me/a*b/images'],
    ['a question mark', '/Users/me/what?/images'],
    ['brackets', '/Users/me/[draft]/images'],
    ['braces', '/Users/me/{a,b}/images'],
    ['parentheses', '/Users/me/notes (old)/images'],
    ['a backslash', 'C:\\Users\\me\\images'],
    ['a line break', '/Users/me/two\nlines/images'],
    ['the root', '/'],
    ['a relative path', 'images'],
  ])('adds no read rule for a folder with %s', (_case, folder) => {
    expect(readFolderRule(folder)).toBeNull();
    expect(buildSessionSettings(input({ readFolders: [folder, '/Users/me/alpha/images'] })).permissions.allow)
      .toEqual([COWORK_ALLOW_RULE, 'Read(//Users/me/alpha/images/**)']);
  });

  /* An agent gets the read gate after the tool gate where it applies, and
     Claude Code runs both for a Linear or GitHub tool. */
  it('adds the read gate as a second PreToolUse entry, before the send gate, and changes no other hook', () => {
    const gate = readGate(['linear']);
    const without = buildSessionSettings(input());
    const settings = buildSessionSettings(input({ asks: { rules: ['mcp__cowork__pr_create_draft'], readGate: gate } }));
    expect(settings.hooks.PreToolUse).toEqual([without.hooks.PreToolUse![0], gate, SEND_GATE]);
    expect({ ...settings.hooks, PreToolUse: without.hooks.PreToolUse }).toEqual(without.hooks);
    expect(settings.permissions).toEqual({ allow: [COWORK_ALLOW_RULE], ask: ['mcp__cowork__pr_create_draft'] });
    const commands = Object.values(settings.hooks).flatMap((matchers) => matchers!.flatMap((matcher) => matcher.hooks.map((hook) => hook.command)));
    expect(new Set(commands)).toEqual(new Set([
      hookCommand(HOME, FOLDER), join(HOME, 'bin', 'cowork-mail'), READ_GATE_COMMAND, sendGateCommand(HOME, FOLDER, CLAUDE_CONFIG),
    ]));
    expect(settings.disableAllHooks).toBe(false);
    expect(Object.keys(settings)).toEqual(['hooks', 'disableAllHooks', 'isolatePeerMachines', 'permissions', 'env']);
  });

  it('sends telemetry to the sidecar on loopback when Cowork owns it', () => {
    expect(buildSessionSettings(input()).env).toEqual({
      CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0',
      CLAUDE_CODE_ENABLE_TELEMETRY: '1',
      OTEL_LOGS_EXPORTER: 'otlp',
      OTEL_LOGS_EXPORT_INTERVAL: '1000',
      OTEL_METRICS_EXPORTER: 'otlp',
      OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp',
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp/v1/logs',
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: `Authorization=Bearer ${TOKEN}`,
      OTEL_EXPORTER_OTLP_METRICS_PROTOCOL: 'http/json',
      OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://127.0.0.1:47831/api/v1/factory/otlp/v1/metrics',
      OTEL_EXPORTER_OTLP_METRICS_HEADERS: `Authorization=Bearer ${TOKEN}`,
      OTEL_LOG_MANAGED_SETTINGS: '1',
    });
  });

  it('leaves the user exporter alone and keeps MCP calls in the foreground', () => {
    expect(buildSessionSettings(input({ telemetry: { choice: 'user_exporter' } })).env).toEqual({ CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS: '0' });
  });

  it('sets nothing else: no status line, model, login variable or usage-limit choice', () => {
    for (const telemetry of [input().telemetry, { choice: 'user_exporter' } as const]) {
      const settings = buildSessionSettings(input({ telemetry }));
      expect(Object.keys(settings).sort()).toEqual(['disableAllHooks', 'env', 'hooks', 'isolatePeerMachines', 'permissions']);
      for (const key of Object.keys(settings.env)) {
        expect(key).toMatch(/^(CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS|CLAUDE_CODE_ENABLE_TELEMETRY|OTEL_[A-Z_]+)$/);
      }
    }
    const text = JSON.stringify(buildSessionSettings(input()));
    for (const key of ['statusLine', 'model', 'autoContinueAtUsageLimit', 'apiKeyHelper', 'ANTHROPIC_', 'CLAUDE_CODE_OAUTH', 'deny']) {
      expect(text).not.toContain(key);
    }
  });

  it('turns Ultracode on in settings only when asked to', () => {
    expect(buildSessionSettings(input({ ultracodeInSettings: true })).ultracode).toBe(true);
    expect(buildSessionSettings(input())).not.toHaveProperty('ultracode');
  });

  it('names the memory folder only when one is in effect', () => {
    const folder = '/Users/tester/notes/claude-memory';
    expect(buildSessionSettings(input({ autoMemoryDirectory: folder })).autoMemoryDirectory).toBe(folder);
    expect(buildSessionSettings(input())).not.toHaveProperty('autoMemoryDirectory');
  });

  it('turns auto mode off during plan mode only for an agent that asks first in the Inbox', () => {
    expect(buildSessionSettings(input({ askFirst: true })).useAutoModeDuringPlan).toBe(false);
    expect(buildSessionSettings(input())).not.toHaveProperty('useAutoModeDuringPlan');
  });

  it('adds the worktree edit rules after Cowork’s allow rule and the ask rules', () => {
    const rules = buildAskRules(['linear']);
    const editRules = { allow: ['Edit(//wt/a/**)'], ask: ['Edit(//wt/a/.git)'] };
    const settings = buildSessionSettings(input({ asks: { rules, readGate: null }, askFirst: true, editRules }));
    expect(settings.permissions).toEqual({ allow: [COWORK_ALLOW_RULE, 'Edit(//wt/a/**)'], ask: [...rules, 'Edit(//wt/a/.git)'] });
  });

  it('throws on a port or token desktop main made wrong', () => {
    for (const sidecarPort of [0, 65_536, 1.5, Number.NaN]) {
      expect(() => buildSessionSettings(input({ telemetry: { choice: 'cowork', sidecarPort, token: TOKEN } }))).toThrow();
    }
    for (const token of ['', 'a b', 'tok\nX-Other=1', 'a,b']) {
      expect(() => buildSessionSettings(input({ telemetry: { choice: 'cowork', sidecarPort: 1, token } }))).toThrow();
    }
  });
});

/* Folders and the allow rules they get. cowork-server's
   tests/factory/test_worktree_edit_rules.py holds the same table for
   worktree_edit_rules(), so both repositories write the same rule text for
   the same folder: the approval's hook answer adds the server's, and a
   relaunch's settings carry these. The folders sit under a root that
   doesn't exist, so neither side's real path changes them. */
const RULE_VECTORS: readonly (readonly [readonly string[], readonly string[]])[] = [
  [['/vectors/wt/cowork'], ['//vectors/wt/cowork/**']],
  [['/vectors/wt/a b'], ['//vectors/wt/a b/**']],
  [['/vectors/wt/ünï'], ['//vectors/wt/ünï/**']],
  [['/vectors/wt/x/../y'], ['//vectors/wt/y/**']],
  [['/vectors/wt/x', '/vectors/wt/x/'], ['//vectors/wt/x/**']],
  [['/vectors/wt/one', '/vectors/wt/two'], ['//vectors/wt/one/**', '//vectors/wt/two/**']],
  [['/vectors/wt/a*b', '/vectors/wt/a?b', '/vectors/wt/a[b]', '/vectors/wt/a\\b', '/vectors/wt/!a',
    '/vectors/wt/#a', '/vectors/wt/a(b)', '/vectors/wt/a\nb', '/vectors/wt/a\x7fb', '/vectors/wt/trailing ',
    '/vectors/trailing /wt', 'relative/wt', '', '/'], []],
];
const CARVE_OUT_VECTOR = ['//vectors/wt/cowork/.git', '//vectors/wt/cowork/.codex/**', '//vectors/wt/cowork/.agents/**',
  '//vectors/wt/cowork/.mcp.json'];

describe.skipIf(process.platform === 'win32')('worktreeEditRules', () => {
  it.each(RULE_VECTORS)('gives %j one allow at its absolute path, or none', async (folders, allow) => {
    const rules = await worktreeEditRules(folders);
    expect(rules.allow).toEqual(allow.map((rule) => `Edit(${rule})`));
    expect(rules.ask).toHaveLength(allow.length * CARVE_OUTS.length);
  });

  it('keeps the four carve-outs asking inside each allowed folder', async () => {
    expect((await worktreeEditRules(['/vectors/wt/cowork'])).ask).toEqual(CARVE_OUT_VECTOR.map((rule) => `Edit(${rule})`));
    expect(RULE_PATH_SPECIALS).toBe('*?[]\\!#()');
    expect(await worktreeEditRules([])).toEqual(NO_EDIT_RULES);
  });

  it('names a link’s real folder, so a rule never follows a link elsewhere', async () => {
    const root = mkdtempSync(join(tmpdir(), 'edit-rules-'));
    try {
      mkdirSync(join(root, 'real'));
      symlinkSync(join(root, 'real'), join(root, 'link'));
      expect((await worktreeEditRules([join(root, 'link')])).allow).toEqual([`Edit(/${realpathSync(join(root, 'real'))}/**)`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/* Folders and the path their ask rules name in auto mode: the folder itself
   when an allow rule could name it, else the nearest folder above it that
   one could, with `**` for the names below it, so an ask never covers less
   than its folder. cowork-server's tests/factory/test_worktree_edit_rules.py
   holds the same table for auto_mode_edit_asks(). */
const ASK_VECTORS: readonly (readonly [string, string])[] = [
  ['/vectors/wt/cowork', '//vectors/wt/cowork'],
  ['/vectors/wt/a b', '//vectors/wt/a b'],
  ['/vectors/wt/x/../y', '//vectors/wt/y'],
  ['/vectors/wt/a(b)', '//vectors/wt/**'],
  ['/vectors/wt/a#b/c', '//vectors/wt/**'],
  ['/vectors/My (old)/notes', '//vectors/**'],
  ['/vectors/wt/a\nb', '//vectors/wt/**'],
  ['/vectors/trailing /wt', '//vectors/**'],
  ['/(x)/wt', '//**'],
  ['/', '//**'],
  ['relative/wt', '//**'],
];

describe.skipIf(process.platform === 'win32')('launchEditRules', () => {
  const carveOuts = (path: string) => CARVE_OUTS.map((carveOut) => `Edit(${path}/${carveOut})`);

  it('asks before each carve-out inside a folder Cowork made, with no allow', async () => {
    const rules = await launchEditRules({ approvedWorktrees: [], autoMode: { made: ['/vectors/wt/cowork'], inPlace: [] } });
    expect(rules).toEqual({ allow: [], ask: CARVE_OUT_VECTOR.map((rule) => `Edit(${rule})`) });
  });

  it('asks before every edit inside each folder the agent works in in place', async () => {
    const rules = await launchEditRules({
      approvedWorktrees: [], autoMode: { made: [], inPlace: ['/vectors/projects/alpha', '/vectors/notes/alpha'] },
    });
    expect(rules).toEqual({ allow: [], ask: ['Edit(//vectors/projects/alpha/**)', 'Edit(//vectors/notes/alpha/**)'] });
  });

  it.each(ASK_VECTORS)('names %j by %s in its asks, never by less than the folder', async (folder, path) => {
    const made = await launchEditRules({ approvedWorktrees: [], autoMode: { made: [folder], inPlace: [] } });
    expect(made).toEqual({ allow: [], ask: carveOuts(path) });
    const inPlace = await launchEditRules({ approvedWorktrees: [], autoMode: { made: [], inPlace: [folder] } });
    expect(inPlace).toEqual({ allow: [], ask: [`Edit(${path}/**)`] });
  });

  it('writes each carve-out once beside an approved writer’s worktree edit rules', async () => {
    const rules = await launchEditRules({
      approvedWorktrees: ['/vectors/wt/cowork'], autoMode: { made: ['/vectors/wt/cowork', '/vectors/wt/other'], inPlace: [] },
    });
    expect(rules).toEqual({
      allow: ['Edit(//vectors/wt/cowork/**)'],
      ask: [...CARVE_OUT_VECTOR.map((rule) => `Edit(${rule})`), ...carveOuts('//vectors/wt/other')],
    });
  });

  it('writes only the approved writer’s rules for an agent that may not run in auto mode', async () => {
    const approved = ['/vectors/wt/cowork'];
    expect(await launchEditRules({ approvedWorktrees: approved, autoMode: NO_AGENT_FOLDERS })).toEqual(await worktreeEditRules(approved));
    expect(await launchEditRules({ approvedWorktrees: [], autoMode: NO_AGENT_FOLDERS })).toEqual(NO_EDIT_RULES);
  });

  it('names a linked in-place folder by its real folder, so the ask covers what the agent edits', async () => {
    const root = mkdtempSync(join(tmpdir(), 'edit-asks-'));
    try {
      mkdirSync(join(root, 'real'));
      symlinkSync(join(root, 'real'), join(root, 'link'));
      const rules = await launchEditRules({ approvedWorktrees: [], autoMode: { made: [], inPlace: [join(root, 'link')] } });
      expect(rules.ask).toEqual([`Edit(/${realpathSync(join(root, 'real'))}/**)`]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('memoryFolderReachesConfig', () => {
  const ME = '/Users/me';
  const PLAIN = { HOME: ME };
  /* A login shell that moves every folder the check reads. */
  const MOVED = {
    HOME: ME,
    CLAUDE_CONFIG_DIR: `${ME}/claude-config`,
    CLAUDE_CODE_PLUGIN_CACHE_DIR: `${ME}/plugin-cache`,
    CODEX_HOME: `${ME}/codex-home`,
  };

  afterEach(() => { vi.unstubAllEnvs(); });

  it.each([
    `${ME}/notes/claude-memory`,
    `${ME}/.claude/projects/-Users-me-src-repo`,
    `${ME}/.claude/projects/-Users-me-src-repo/memory`,
    /* Names that only start like a config folder's. */
    `${ME}/.claude-memory`,
    `${ME}/.agents-notes`,
    `${ME}/.codexes`,
  ])('keeps %s with the default folders', async (folder) => {
    expect(await memoryFolderReachesConfig(folder, PLAIN, ME, 'linux')).toBe(false);
  });

  it.each([
    /* Claude Code's config folder, what holds it, and what sits inside it
       outside its projects folder. */
    `${ME}/.claude`,
    `${ME}/.claude/`,
    ME,
    '/',
    `${ME}/.claude/agents`,
    `${ME}/.claude/commands`,
    `${ME}/.claude/skills/review`,
    `${ME}/.claude/plugins/cache/some-plugin`,
    `${ME}/.claude/projects/../agents`,
    /* The projects folder itself spans every repository's memory. */
    `${ME}/.claude/projects`,
    `${ME}/.claude/projects/`,
    `${ME}/.claude/projects/.`,
    /* Codex's home and ~/.agents, what holds them, and what sits inside them. */
    `${ME}/.codex`,
    `${ME}/.codex/prompts`,
    `${ME}/.agents`,
    `${ME}/.agents/skills`,
    `${ME}/.agents/skills/review`,
  ])('drops %s with the default folders', async (folder) => {
    expect(await memoryFolderReachesConfig(folder, PLAIN, ME, 'linux')).toBe(true);
  });

  it('reads the folders the tab environment moves', async () => {
    const reaches = (folder: string) => memoryFolderReachesConfig(folder, MOVED, ME, 'linux');
    expect(await reaches(`${ME}/claude-config`)).toBe(true);
    expect(await reaches(`${ME}/claude-config/agents`)).toBe(true);
    expect(await reaches(`${ME}/claude-config/projects`)).toBe(true);
    expect(await reaches(`${ME}/claude-config/projects/-Users-me-src-repo/memory`)).toBe(false);
    expect(await reaches(`${ME}/plugin-cache`)).toBe(true);
    expect(await reaches(`${ME}/plugin-cache/some-plugin/skills`)).toBe(true);
    expect(await reaches(`${ME}/codex-home`)).toBe(true);
    expect(await reaches(`${ME}/codex-home/prompts`)).toBe(true);
    expect(await reaches(`${ME}/.agents/skills`)).toBe(true);
    expect(await reaches(`${ME}/notes/claude-memory`)).toBe(false);
  });

  /* The sidecar reads its own environment, which it inherits from desktop
     main, so the check must read the tab's alone. */
  it("reads the tab's environment, never this process's", async () => {
    vi.stubEnv('HOME', '/Users/someone-else');
    vi.stubEnv('CLAUDE_CONFIG_DIR', `${ME}/.claude`);
    vi.stubEnv('CODEX_HOME', `${ME}/.codex`);
    expect(await memoryFolderReachesConfig(`${ME}/claude-config/agents`, MOVED, ME, 'linux')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/codex-home/prompts`, MOVED, ME, 'linux')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/claude-config/projects/-Users-me-src-repo`, MOVED, ME, 'linux')).toBe(false);
  });

  it('takes the given home folder when the environment names none', async () => {
    expect(await memoryFolderReachesConfig(`${ME}/.claude/agents`, {}, ME, 'linux')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/.codex`, { HOME: 'relative/home' }, ME, 'linux')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/notes`, {}, ME, 'linux')).toBe(false);
  });

  it('ignores a relative CLAUDE_CONFIG_DIR or CODEX_HOME, as Claude Code and Codex do', async () => {
    const relative = { HOME: ME, CLAUDE_CONFIG_DIR: 'claude-config', CODEX_HOME: 'codex-home' };
    expect(await memoryFolderReachesConfig(`${ME}/.claude/agents`, relative, ME, 'linux')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/.codex/prompts`, relative, ME, 'linux')).toBe(true);
  });

  /* Windows makes a link only with a privilege CI's user lacks. */
  it.skipIf(process.platform === 'win32')('follows a link to a config folder on this computer, and keeps names that do not exist yet', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'memory-folder-')));
    try {
      const config = join(home, 'claude-config');
      mkdirSync(join(config, 'projects', 'repo'), { recursive: true });
      symlinkSync(config, join(home, 'dotfiles'));
      const env = { HOME: home, CLAUDE_CONFIG_DIR: config };
      expect(await memoryFolderReachesConfig(join(home, 'dotfiles', 'agents'), env, home)).toBe(true);
      expect(await memoryFolderReachesConfig(join(home, 'dotfiles'), env, home)).toBe(true);
      expect(await memoryFolderReachesConfig(join(home, 'dotfiles', 'projects', 'repo', 'memory'), env, home)).toBe(false);
      expect(await realPathOfNearest(join(home, 'dotfiles', 'new', 'memory'))).toBe(join(config, 'new', 'memory'));
      expect(await memoryFolderReachesConfig(join(home, 'notes'), env, home)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('folds case and the Unicode form on macOS, folds case on Windows, and folds neither on Linux', async () => {
    expect(await memoryFolderReachesConfig(`${ME}/.CLAUDE/Agents`, PLAIN, ME, 'darwin')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/.Codex`, PLAIN, ME, 'darwin')).toBe(true);
    expect(await memoryFolderReachesConfig(`${ME}/.CLAUDE/Projects/-Users-me-src-repo`, PLAIN, ME, 'darwin')).toBe(false);
    expect(await memoryFolderReachesConfig(`${ME}/.CLAUDE/agents`, PLAIN, ME, 'linux')).toBe(false);
    /* é composed in HOME and decomposed in the folder. */
    const composed = { HOME: '/Users/zo\u00e9' };
    expect(await memoryFolderReachesConfig('/Users/zoe\u0301/.claude/agents', composed, ME, 'darwin')).toBe(true);
    expect(await memoryFolderReachesConfig('/Users/zoe\u0301/.claude/agents', composed, ME, 'linux')).toBe(false);
    expect(await memoryFolderReachesConfig('c:\\users\\ME\\.Claude\\agents', {}, 'C:\\Users\\me', 'win32')).toBe(true);
    expect(await memoryFolderReachesConfig('C:\\Users\\me\\.claude\\projects\\C--src-repo', {}, 'C:\\Users\\me', 'win32')).toBe(false);
  });
});

describe('folderReachesAgentConfig', () => {
  const ME = '/Users/me';
  const PLAIN = { HOME: ME };
  /* A login shell that moves every folder the check reads. */
  const MOVED = {
    HOME: ME,
    CLAUDE_CONFIG_DIR: `${ME}/dotfiles/claude`,
    CLAUDE_CODE_PLUGIN_CACHE_DIR: `${ME}/plugin-cache`,
    CODEX_HOME: `${ME}/codex-home`,
  };

  /* Each row names the config folder the check names to the window, as
     the tab's environment names it. */
  it.each([
    /* Claude Code's config folder, what holds it, and what sits inside it,
       its projects folder and each repository's memory folder included. */
    [`${ME}/.claude`, PLAIN, 'claude_config', `${ME}/.claude`],
    [`${ME}/.claude/`, PLAIN, 'claude_config', `${ME}/.claude`],
    [ME, PLAIN, 'claude_config', `${ME}/.claude`],
    ['/', PLAIN, 'claude_config', `${ME}/.claude`],
    [`${ME}/.claude/skills/review`, PLAIN, 'claude_config', `${ME}/.claude`],
    [`${ME}/.claude/projects`, PLAIN, 'claude_config', `${ME}/.claude`],
    [`${ME}/.claude/projects/-Users-me-src-repo/memory`, PLAIN, 'claude_config', `${ME}/.claude`],
    /* Codex's home and ~/.agents, what holds them, and what sits inside them. */
    [`${ME}/.codex`, PLAIN, 'agent_config', `${ME}/.codex`],
    [`${ME}/.codex/prompts`, PLAIN, 'agent_config', `${ME}/.codex`],
    [`${ME}/.agents`, PLAIN, 'agent_config', `${ME}/.agents`],
    [`${ME}/.agents/skills/review`, PLAIN, 'agent_config', `${ME}/.agents`],
    /* The folders the tab's login shell moves. */
    [`${ME}/dotfiles`, MOVED, 'claude_config', `${ME}/dotfiles/claude`],
    [`${ME}/dotfiles/claude/projects/-Users-me-src-repo/memory`, MOVED, 'claude_config', `${ME}/dotfiles/claude`],
    [`${ME}/plugin-cache/some-plugin`, MOVED, 'agent_config', `${ME}/plugin-cache`],
    [`${ME}/codex-home`, MOVED, 'agent_config', `${ME}/codex-home`],
    [`${ME}/.agents/skills`, MOVED, 'agent_config', `${ME}/.agents`],
    /* Claude Code's config folder answers first. */
    [`${ME}/dotfiles`, { ...MOVED, CODEX_HOME: `${ME}/dotfiles/codex` }, 'claude_config', `${ME}/dotfiles/claude`],
  ] as const)('answers %s, with the environment %o, as %s for %s', async (folder, env, reach, configFolder) => {
    expect(await folderReachesAgentConfig(folder, env, ME, 'linux')).toEqual({ reach, configFolder });
  });

  it.each([
    `${ME}/notes`,
    `${ME}/.notes`,
    `${ME}/Projects/notes`,
    /* Names that only start like a config folder's. */
    `${ME}/.claude-notes`,
    `${ME}/.codex-notes`,
    `${ME}/.agents notes`,
  ])('lets %s beside the config folders through', async (folder) => {
    expect(await folderReachesAgentConfig(folder, PLAIN, ME, 'linux')).toBeNull();
  });

  it("reads the tab's environment, never this process's", async () => {
    vi.stubEnv('HOME', '/Users/someone-else');
    vi.stubEnv('CLAUDE_CONFIG_DIR', `${ME}/.claude`);
    try {
      expect((await folderReachesAgentConfig(`${ME}/dotfiles`, MOVED, ME, 'linux'))?.reach).toBe('claude_config');
      /* ~/.claude is no config folder of a tab whose shell moves it. */
      expect(await folderReachesAgentConfig(`${ME}/.claude/projects`, MOVED, ME, 'linux')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('folds case and the Unicode form on macOS, folds case on Windows, and folds neither on Linux', async () => {
    expect((await folderReachesAgentConfig(`${ME}/.CLAUDE`, PLAIN, ME, 'darwin'))?.reach).toBe('claude_config');
    expect((await folderReachesAgentConfig(`${ME}/.Codex/Prompts`, PLAIN, ME, 'darwin'))?.reach).toBe('agent_config');
    expect(await folderReachesAgentConfig(`${ME}/.CLAUDE`, PLAIN, ME, 'linux')).toBeNull();
    expect((await folderReachesAgentConfig('/Users/zoe\u0301/.claude', { HOME: '/Users/zo\u00e9' }, ME, 'darwin'))?.reach).toBe('claude_config');
    expect((await folderReachesAgentConfig('c:\\users\\ME\\.Claude', {}, 'C:\\Users\\me', 'win32'))?.reach).toBe('claude_config');
  });

  /* Windows makes a link only with a privilege CI's user lacks. */
  it.skipIf(process.platform === 'win32')('follows a link both ways on this computer', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'library-config-')));
    try {
      const config = join(home, 'dotfiles', 'claude');
      mkdirSync(join(config, 'projects'), { recursive: true });
      mkdirSync(join(home, 'notes', 'claude'), { recursive: true });
      symlinkSync(config, join(home, 'linked-config'));
      symlinkSync(join(home, 'dotfiles'), join(home, 'linked-dotfiles'));
      symlinkSync(join(home, 'notes', 'claude'), join(home, 'config-in-notes'));
      const env = { HOME: home, CLAUDE_CONFIG_DIR: config };
      /* A Library folder that links to the config folder, or to a folder that holds it. */
      expect((await folderReachesAgentConfig(join(home, 'linked-config'), env, home))?.reach).toBe('claude_config');
      expect((await folderReachesAgentConfig(join(home, 'linked-dotfiles'), env, home))?.reach).toBe('claude_config');
      /* A config folder the shell names through a link into the Library folder. */
      expect((await folderReachesAgentConfig(join(home, 'notes'), { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'config-in-notes') }, home))?.reach)
        .toBe('claude_config');
      expect(await folderReachesAgentConfig(join(home, 'notes'), env, home)).toBeNull();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  /* Claude Code writes only where the link points, and the sidecar's listing
     skips links, so nothing it writes would list. cowork-server's
     codex_config.within walks the resolved path's folders too. */
  it.skipIf(process.platform === 'win32')('lets a Library folder through when the config folder only links out of it', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'library-config-')));
    try {
      const config = join(home, 'dotfiles', 'claude');
      mkdirSync(config, { recursive: true });
      mkdirSync(join(home, 'notes'));
      symlinkSync(config, join(home, 'notes', 'claude'));
      const env = { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'notes', 'claude') };
      expect(await folderReachesAgentConfig(join(home, 'notes'), env, home)).toBeNull();
      expect(await memoryFolderReachesConfig(join(home, 'notes'), env, home)).toBe(false);
      /* The folder the link points to still counts. */
      expect((await folderReachesAgentConfig(join(home, 'dotfiles'), env, home))?.reach).toBe('claude_config');
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  /* macOS reaches every folder of the Data volume at /System/Volumes/Data
     too, a spelling no link resolves, so the folder's identity decides. */
  it.skipIf(process.platform !== 'darwin' || !existsSync('/System/Volumes/Data'))(
    "counts the Data volume's path to a config folder as that folder, both ways, and in the memory folder check", async () => {
      const home = realpathSync(mkdtempSync(join(tmpdir(), 'library-config-')));
      const data = `/System/Volumes/Data${home}`;
      try {
        mkdirSync(join(home, '.claude', 'projects', 'repo'), { recursive: true });
        mkdirSync(join(home, '.codex'));
        mkdirSync(join(home, 'notes'));
        const env = { HOME: home };
        expect(existsSync(join(data, '.claude'))).toBe(true);
        expect((await folderReachesAgentConfig(join(data, '.claude'), env, home))?.reach).toBe('claude_config');
        expect((await folderReachesAgentConfig(data, env, home))?.reach).toBe('claude_config');
        expect((await folderReachesAgentConfig(join(data, '.codex', 'prompts'), env, home))?.reach).toBe('agent_config');
        expect((await folderReachesAgentConfig(join(home, '.claude'), { HOME: home, CLAUDE_CONFIG_DIR: join(data, '.claude') }, home))?.reach)
          .toBe('claude_config');
        expect(await folderReachesAgentConfig(join(data, 'notes'), env, home)).toBeNull();
        expect(await memoryFolderReachesConfig(join(data, '.claude', 'agents'), env, home)).toBe(true);
        expect(await memoryFolderReachesConfig(join(data, '.claude', 'projects'), env, home)).toBe(true);
        expect(await memoryFolderReachesConfig(join(data, '.claude', 'projects', 'repo', 'memory'), env, home)).toBe(false);
        expect(await memoryFolderReachesConfig(join(data, 'notes'), env, home)).toBe(false);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe('agentConfigCheck', () => {
  const ME = '/Users/me';
  /* A login shell that moves every folder the check reads. */
  const MOVED = {
    HOME: ME,
    CLAUDE_CONFIG_DIR: `${ME}/dotfiles/claude`,
    CLAUDE_CODE_PLUGIN_CACHE_DIR: `${ME}/plugin-cache`,
    CODEX_HOME: `${ME}/codex-home`,
  };
  const CLAUDE_CONFIG = { reach: 'claude_config', configFolder: `${ME}/dotfiles/claude` } as const;
  const PLUGINS = { reach: 'agent_config', configFolder: `${ME}/plugin-cache` } as const;
  const CODEX_HOME = { reach: 'agent_config', configFolder: `${ME}/codex-home` } as const;
  const AGENTS = { reach: 'agent_config', configFolder: `${ME}/.agents` } as const;

  /* Each harness's tab loads its own config folders, and a folder any tab
     may meet, as the Library folder row's Save asks, is checked against
     every one of them. */
  it.each([
    [`${ME}/dotfiles`, { claude_code: CLAUDE_CONFIG, codex_tab: null, every_harness: CLAUDE_CONFIG }],
    [`${ME}/plugin-cache/some-plugin`, { claude_code: PLUGINS, codex_tab: null, every_harness: PLUGINS }],
    [`${ME}/codex-home/prompts`, { claude_code: null, codex_tab: CODEX_HOME, every_harness: CODEX_HOME }],
    [`${ME}/.agents`, { claude_code: null, codex_tab: AGENTS, every_harness: AGENTS }],
    [`${ME}/notes`, { claude_code: null, codex_tab: null, every_harness: null }],
  ] as const)('checks %s against the folders each harness loads', async (folder, answers) => {
    for (const harness of ['claude_code', 'codex_tab', 'every_harness'] as const) {
      expect(await agentConfigCheck(MOVED, ME, harness, 'linux')(folder)).toEqual(answers[harness]);
    }
  });

  /* Each folder's links and identity are read once per check, however many
     folders it compares, so a slow volume costs one wait per path. */
  it.skipIf(process.platform === 'win32')('reads each path once per check', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'library-config-')));
    try {
      mkdirSync(join(home, '.claude'), { recursive: true });
      const env = { HOME: home };
      const folders = [join(home, 'notes'), join(home, 'notes'), join(home, 'papers'), join(home, 'work', 'notes')];
      vi.mocked(realpath).mockClear();
      vi.mocked(stat).mockClear();
      const reaches = agentConfigCheck(env, home, 'every_harness');
      for (const folder of folders) expect(await reaches(folder)).toBeNull();
      const counts = (calls: readonly (readonly unknown[])[]) => {
        const seen = new Map<string, number>();
        for (const [path] of calls) seen.set(String(path), (seen.get(String(path)) ?? 0) + 1);
        return [...seen.values()];
      };
      expect(vi.mocked(realpath).mock.calls.length).toBeGreaterThan(0);
      expect(vi.mocked(stat).mock.calls.length).toBeGreaterThan(0);
      expect(counts(vi.mocked(realpath).mock.calls).every((count) => count === 1)).toBe(true);
      expect(counts(vi.mocked(stat).mock.calls).every((count) => count === 1)).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('hookCommand', () => {
  it('reaches the shim as three words through the shell, whatever the paths hold', () => {
    const home = "/Users/o'brien/MindsHub Cowork/$(id) `id`";
    const folder = `${home}/factory/sessions/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23`;
    expect(shellWords(hookCommand(home, folder))).toEqual([`${home}/bin/cowork-hook`, 'claude', folder]);
    expect(shellWords(hookCommand(HOME, FOLDER))).toEqual([`${HOME}/bin/cowork-hook`, 'claude', FOLDER]);
  });
});

/* A home laid out as a user's whose skills live in a prompts folder:
   ~/.claude/skills and ~/.codex/skills link into it one skill at a time,
   ~/.claude/settings.json links into a dotfiles folder, and ~/.agents/skills
   is itself a link. Windows makes a link only with a privilege CI's user
   lacks. */
describe.skipIf(process.platform === 'win32')('checkExtraFolders', () => {
  let home = '';

  function link(target: string, at: string): void {
    mkdirSync(join(at, '..'), { recursive: true });
    symlinkSync(target, at);
  }

  function makeHome(): string {
    const made = realpathSync(mkdtempSync(join(tmpdir(), 'extra-folders-')));
    for (const folder of [
      'tidbits/prompts/skills/close', 'tidbits/prompts/skills/review', 'tidbits-old', 'dotfiles/vim', 'notes', 'shared-skills/plan',
      '.claude/agents', '.claude/projects', '.codex/rules',
    ]) mkdirSync(join(made, folder), { recursive: true });
    writeFileSync(join(made, 'dotfiles', 'claude-settings.json'), '{}');
    link(join(made, 'tidbits/prompts/skills/close'), join(made, '.claude/skills/close'));
    /* A relative link resolves from its own folder. */
    link('../../tidbits/prompts/skills/review', join(made, '.claude/skills/review'));
    /* A dangling link: whatever an agent writes there, Claude Code loads. */
    link(join(made, 'tidbits/prompts/skills/gone'), join(made, '.claude/skills/gone'));
    link(join(made, 'dotfiles/claude-settings.json'), join(made, '.claude/settings.json'));
    /* A link in a folder no harness loads from. */
    link(join(made, 'notes'), join(made, '.claude/projects/notes-repo'));
    link(join(made, 'tidbits/prompts/skills/close'), join(made, '.codex/skills/close'));
    link(join(made, 'shared-skills'), join(made, '.agents/skills'));
    return made;
  }

  afterEach(() => {
    if (home) rmSync(home, { recursive: true, force: true });
    home = '';
    vi.mocked(readdir).mockClear();
  });

  const claudeLink = (path: string) => ({ harness: 'claude_code', link: join(home, '.claude', path) });
  const codexLink = (path: string) => ({ harness: 'codex', link: join(home, path) });

  it('names every link a folder holds the target of, Claude Code’s first, and leaves every other folder clear', async () => {
    home = makeHome();
    const folders = [
      'tidbits', 'tidbits/prompts/skills/close', 'dotfiles', 'shared-skills', 'shared-skills/plan',
      'tidbits-old', 'dotfiles/vim', 'notes', '.claude', '.',
    ].map((folder) => join(home, folder));
    expect(await checkExtraFolders(folders, { HOME: home }, home)).toEqual([
      { kind: 'links', links: [claudeLink('skills/close'), claudeLink('skills/gone'), claudeLink('skills/review'), codexLink('.codex/skills/close')] },
      /* A folder inside a link's target. */
      { kind: 'links', links: [claudeLink('skills/close'), codexLink('.codex/skills/close')] },
      { kind: 'links', links: [claudeLink('settings.json')] },
      { kind: 'links', links: [codexLink('.agents/skills')] },
      { kind: 'links', links: [codexLink('.agents/skills')] },
      /* Beside a target, a name that starts the same, and a folder only an unloaded link points to. */
      { kind: 'clear' },
      { kind: 'clear' },
      { kind: 'clear' },
      /* The config folder itself, and the home folder that holds it. */
      { kind: 'config_folder' },
      { kind: 'config_folder' },
    ]);
  });

  /* A tab runs with the login shell's environment, which can move Claude
     Code's config folder away from the one the checking process names. */
  it('reads the links in the config folder the tab environment names', async () => {
    home = makeHome();
    mkdirSync(join(home, 'other-prompts'));
    link(join(home, 'other-prompts'), join(home, 'dotfiles/claude/skills/other'));
    const moved = { HOME: home, CLAUDE_CONFIG_DIR: join(home, 'dotfiles/claude') };
    expect(await checkExtraFolders([join(home, 'other-prompts'), join(home, 'tidbits')], moved, home)).toEqual([
      { kind: 'links', links: [{ harness: 'claude_code', link: join(home, 'dotfiles/claude/skills/other') }] },
      { kind: 'links', links: [codexLink('.codex/skills/close')] },
    ]);
    expect(await checkExtraFolders([join(home, 'other-prompts')], { HOME: home }, home)).toEqual([{ kind: 'clear' }]);
  });

  it('reads each config folder once for every folder it checks', async () => {
    home = makeHome();
    await checkExtraFolders([join(home, 'tidbits'), join(home, 'notes'), join(home, 'dotfiles')], { HOME: home }, home);
    const reads = vi.mocked(readdir).mock.calls.map(([folder]) => String(folder));
    expect(reads.filter((folder) => folder === join(home, '.claude', 'skills'))).toHaveLength(1);
  });

  /* The harness runs as the same user, so a folder it can't read holds
     nothing it loads. */
  it('finds no links in a folder this user can’t read, and fails on any other read error', async () => {
    home = makeHome();
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const failing = (code: string) => vi.mocked(readdir).mockImplementation((async (folder: string, options: unknown) => {
      if (folder === join(home, '.claude', 'skills')) throw Object.assign(new Error(code), { code });
      return actual.readdir(folder, options as { withFileTypes: true });
    }) as unknown as typeof readdir);
    try {
      failing('EACCES');
      expect(await checkExtraFolders([join(home, 'tidbits')], { HOME: home }, home))
        .toEqual([{ kind: 'links', links: [codexLink('.codex/skills/close')] }]);
      failing('EIO');
      await expect(checkExtraFolders([join(home, 'tidbits')], { HOME: home }, home)).rejects.toThrow('EIO');
    } finally {
      vi.mocked(readdir).mockImplementation(actual.readdir as unknown as typeof readdir);
    }
  });

  it('reads no links for another platform', async () => {
    home = makeHome();
    const other = process.platform === 'linux' ? 'darwin' : 'linux';
    expect(await checkExtraFolders([join(home, 'tidbits')], { HOME: home }, home, other)).toEqual([{ kind: 'clear' }]);
  });
});
