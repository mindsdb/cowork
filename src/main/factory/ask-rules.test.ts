import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLAUDE_CODE_AUTO_BUILTIN_VERSION } from '../../shared/factory-permission';
import {
  CLAUDE_AI_CONNECTOR_RULES,
  CLAUDE_AI_CONNECTOR_SERVERS,
  COWORK_WRITE_TOOL_RULES,
  GH_ASK_GROUPS,
  GH_WRITE_COMMANDS,
  GITHUB_READ_TOOLS,
  GITHUB_WRITE_TOOLS,
  GIT_PUSH_RULE,
  LINEAR_GITHUB_READ_TOOLS,
  LINEAR_GITHUB_WRITE_TOOLS,
  LINEAR_READ_TOOLS,
  LINEAR_WRITE_TOOLS,
  READ_GATE_CLAUDE_VERSION,
  READ_GATE_COMMAND,
  READ_GATE_HOOK_TIMEOUT_SECONDS,
  READ_GATE_REASON,
  buildAskRules,
  claudeAsks,
  ghAskRules,
  readGate,
  readGateApplies,
  serverWriteRules,
  writeAskRules,
} from './ask-rules';
import { claudeCodeAtLeast } from './claude-cli';

/* One gh command from gh 2.103.0's `gh help reference`: the words after
   `gh` in its heading, and the alias paths its Aliases block lists. */
interface GhCommand {
  readonly path: string;
  readonly aliases: readonly string[];
}

function ghReference(): GhCommand[] {
  const text = readFileSync(join(__dirname, '__fixtures__', 'gh-2.103.0-reference.md'), 'utf8');
  const commands: { path: string; aliases: string[] }[] = [];
  let inAliases = false;
  for (const line of text.split('\n')) {
    const heading = /^#{2,} gh (.*)$/.exec(line);
    if (heading) {
      const words: string[] = [];
      for (const word of heading[1].split(' ')) {
        if (!/^[a-z][a-z0-9-]*$/.test(word)) break;
        words.push(word);
      }
      commands.push({ path: words.join(' '), aliases: [] });
      inAliases = false;
    } else if (line === 'Aliases') {
      inAliases = true;
    } else if (inAliases && line.startsWith('gh ')) {
      commands.at(-1)!.aliases.push(...line.split(', ').map((alias) => alias.replace(/^gh /, '')));
      inAliases = false;
    }
  }
  return commands;
}

const REFERENCE = ghReference();
const PATHS = REFERENCE.flatMap((command) => [command.path, ...command.aliases]);

/* The gh commands that only read GitHub or change only this machine, which
   run with no ask. Every other path in the reference asks. */
const EXPECTED_READS = [
  'attestation', 'at', 'attestation download', 'attestation trusted-root', 'attestation verify',
  'browse',
  'completion',
  'config', 'config clear-cache', 'config get', 'config list', 'config ls', 'config set',
  'issue', 'issue artifact', 'issue artifact download', 'issue artifact list', 'issue artifact ls',
  'issue artifact view', 'issue list', 'issue ls', 'issue status', 'issue view',
  'licenses',
  'org', 'org list', 'org ls',
  'pr', 'pr checkout', 'pr co', 'pr checks', 'pr diff', 'pr list', 'pr ls', 'pr status', 'pr view',
  'preview', 'preview prompter',
  'ruleset', 'rs', 'ruleset check', 'ruleset list', 'rs ls', 'ruleset ls', 'ruleset view',
  'run', 'run download', 'run list', 'run ls', 'run view', 'run watch',
  'search', 'search code', 'search commits', 'search issues', 'search prs', 'search repos',
  'status',
  'workflow', 'workflow list', 'workflow ls', 'workflow view',
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* Claude Code's Bash rule matching, as code.claude.com/docs/en/permissions
   ("Wildcard patterns") describes it: `:*` at the end is the same as ` *`; a
   rule whose only wildcard is a trailing ` *` matches the bare command and
   the command followed by a space and anything; otherwise each `*` matches
   any text, spaces included, and the rest must match exactly. */
function bashRuleMatches(rule: string, command: string): boolean {
  const body = /^Bash\((.*)\)$/s.exec(rule)?.[1];
  if (body === undefined) return false;
  const pattern = body.endsWith(':*') ? `${body.slice(0, -2)} *` : body;
  const stars = pattern.split('*').length - 1;
  if (stars === 1 && pattern.endsWith(' *')) {
    const prefix = pattern.slice(0, -2);
    return command === prefix || command.startsWith(`${prefix} `);
  }
  return new RegExp(`^${pattern.split('*').map(escapeRegExp).join('.*')}$`, 's').test(command);
}

const RULES = buildAskRules([]);

function asks(command: string): boolean {
  return RULES.some((rule) => bashRuleMatches(rule, command));
}

/* The ways an agent can type a gh command: bare, with arguments, and with a
   repository flag before the group, between its words, or after it, in each
   spelling cobra accepts. */
function forms(path: string): string[] {
  const words = path.split(' ');
  const found = [
    `gh ${path}`,
    `gh ${path} 12`,
    `gh ${path} -R o/r 12`,
    `gh -R o/r ${path}`,
    `gh -R o/r ${path} 12 --body x`,
    `gh -Ro/r ${path}`,
    `gh --repo=o/r ${path} 12`,
    `gh --repo o/r ${path}`,
  ];
  for (let at = 1; at < words.length; at++) {
    const before = words.slice(0, at).join(' ');
    const after = words.slice(at).join(' ');
    found.push(`gh ${before} -R o/r ${after}`, `gh ${before} --repo=o/r ${after} 12`, `gh ${before} -Ro/r ${after} 12`);
  }
  return found;
}

describe('the gh ask rules against gh 2.103.0', () => {
  it('reads every command of the reference, aliases included', () => {
    expect(REFERENCE).toHaveLength(235);
    expect(PATHS).toHaveLength(293);
    expect(new Set(PATHS).size).toBe(PATHS.length);
  });

  it('asks for every command but the reads, so a new gh write shows up here', () => {
    const free = PATHS.filter((path) => !asks(`gh ${path}`));
    expect(free.sort()).toEqual([...EXPECTED_READS].sort());
  });

  it('names only groups and commands the reference has', () => {
    for (const group of GH_ASK_GROUPS) expect(PATHS).toContain(group);
    for (const words of GH_WRITE_COMMANDS) expect(PATHS).toContain(words.join(' '));
  });

  it('asks for each write however its repository flag is placed', () => {
    for (const path of PATHS.filter((p) => !EXPECTED_READS.includes(p))) {
      for (const command of forms(path)) expect({ command, asks: asks(command) }).toEqual({ command, asks: true });
    }
  });

  it('never asks for a read, however its repository flag is placed', () => {
    for (const path of EXPECTED_READS) {
      for (const command of forms(path)) expect({ command, asks: asks(command) }).toEqual({ command, asks: false });
    }
    for (const command of [
      'gh pr -R o/r view 12 --json mergeable',
      'gh -R o/r pr view 12 --json title,mergeable',
      'gh pr checks 12 --watch',
      'gh run view 99 --log-failed',
      'gh issue view 7 --comments',
      'gh search prs --merged review',
    ]) {
      expect({ command, asks: asks(command) }).toEqual({ command, asks: false });
    }
  });

  it('gives a group alias the answer of its group', () => {
    const groupAliases = REFERENCE.filter((command) => !command.path.includes(' ')).flatMap((command) =>
      command.aliases.filter((alias) => !alias.includes(' ')).map((alias) => ({ group: command.path, alias })),
    );
    expect(groupAliases.map(({ alias }) => alias).sort()).toEqual(
      ['agent', 'agent-tasks', 'agents', 'at', 'cs', 'ext', 'extensions', 'rs', 'skills'].sort(),
    );
    for (const { group, alias } of groupAliases) {
      for (const path of PATHS.filter((p) => p.startsWith(`${group} `))) {
        const aliased = `${alias} ${path.slice(group.length + 1)}`;
        expect({ aliased, asks: asks(`gh ${aliased}`) }).toEqual({ aliased, asks: asks(`gh ${path}`) });
      }
    }
  });

  it('retains combined option positions and keeps ordinary PR views available', () => {
    expect(ghAskRules()).toContain('Bash(gh -* pr -* review *)');
    expect(asks('gh --repo example/sample pr view 2 --json title')).toBe(false);
  });

  it('holds each rule once', () => {
    const rules = ghAskRules();
    expect(new Set(rules).size).toBe(rules.length);
    expect(rules).toHaveLength(GH_ASK_GROUPS.length * 3 + GH_WRITE_COMMANDS.reduce((sum, words) => sum + 1 + 2 * (2 ** words.length - 1), 0));
  });
});

describe('buildAskRules', () => {
  it('asks for git push in every spelling Claude Code matches', () => {
    for (const command of ['git push', 'git push origin main', 'git push --force-with-lease']) expect(asks(command)).toBe(true);
    for (const command of ['git pushx', 'git status', 'git log --grep push']) expect(asks(command)).toBe(false);
  });

  it('starts with the fixed entries and then each Linear or GitHub server, sorted and once', () => {
    const rules = buildAskRules(['linear', 'github-enterprise', 'linear', 'plugin_tools_linear']);
    expect(rules.slice(0, 9)).toEqual([
      ...COWORK_WRITE_TOOL_RULES,
      ...CLAUDE_AI_CONNECTOR_RULES,
      'mcp__github-enterprise__*',
      'mcp__linear__*',
      'mcp__plugin_tools_linear__*',
      GIT_PUSH_RULE,
    ]);
    expect(rules).toEqual([
      'mcp__cowork__pr_create_draft',
      'mcp__cowork__linear_issue_create',
      'mcp__cowork__linear_issue_update',
      'mcp__claude_ai_Linear__*',
      'mcp__claude_ai_GitHub__*',
      'mcp__github-enterprise__*',
      'mcp__linear__*',
      'mcp__plugin_tools_linear__*',
      'Bash(git push:*)',
      'Bash(git -* push)',
      'Bash(git -* push *)',
      ...ghAskRules(),
    ]);
  });

  it('throws on a server name that is not its tool-name form', () => {
    for (const server of ['', 'claude.ai Linear', 'plugin:tools:linear', 'linear*', 'a b', 'x__y)']) {
      expect(() => buildAskRules([server])).toThrow();
    }
  });
});

describe('the paired sidecar', () => {
  /* The sidecar offers no "Allow and remember" on a command these rules ask
     before, since an ask rule wins over the remembered allow. */
  it.skipIf(!process.env.FACTORY_SIDECAR_CHECKOUT)('keeps the same commands that ask', () => {
    const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', process.env.FACTORY_SIDECAR_CHECKOUT!, 'python', '-c', [
      'import json',
      'from cowork.factory.contract import GH_ASK_GROUPS, GH_WRITE_COMMANDS, GIT_PUSH_COMMAND',
      'print(json.dumps([GIT_PUSH_COMMAND, GH_ASK_GROUPS, GH_WRITE_COMMANDS]))',
    ].join('\n')], { encoding: 'utf8' });
    expect(JSON.parse(output)).toEqual([['git', 'push'], GH_ASK_GROUPS, GH_WRITE_COMMANDS]);
    expect(GIT_PUSH_RULE).toBe('Bash(git push:*)');
  }, 30_000);
});

/* The tool lists of the two servers the read list follows, as recorded. */
interface RecordedTools<T> {
  readonly source: string;
  readonly tools: readonly T[];
}

function recorded<T>(file: string): RecordedTools<T> {
  return JSON.parse(readFileSync(join(__dirname, '__fixtures__', file), 'utf8')) as RecordedTools<T>;
}

const GITHUB = recorded<{ readonly name: string; readonly readOnly: boolean }>('github-mcp-server-v2.3.0-tools.json').tools;
const LINEAR = recorded<string>('linear-mcp-tools-2026-12-17.json').tools;
/* Linear's server sends no read-only mark Claude Code shows, so its reads are
   its get_, list_ and search_ tools, extract_images and whoami. */
const LINEAR_READS = LINEAR.filter((name) => /^(get|list|search)_/.test(name) || name === 'extract_images' || name === 'whoami');
const WRITES = [...new Set([...GITHUB.filter((tool) => !tool.readOnly).map((tool) => tool.name), ...LINEAR.filter((name) => !LINEAR_READS.includes(name))])];

/* Whether Claude Code runs the read gate for a tool, which tests a matcher
   that holds any character but letters, digits, `_` and `|` as a regular
   expression. */
function gated(servers: readonly string[], tool: string): boolean {
  return new RegExp(readGate(servers).matcher!).test(tool);
}

const SERVERS = ['github', 'linear', 'plugin_tools_linear'];
const AUTO = { mode: null, claudeVersion: '2.1.351', hooksMayBeOff: false, autoModeDisabled: false } as const;

describe('the read lists against the recorded servers', () => {
  it('reads every recorded server as a case of both kinds', () => {
    expect(GITHUB.filter((tool) => tool.readOnly).length).toBeGreaterThan(0);
    expect(LINEAR_READS.length).toBeGreaterThan(0);
    expect(WRITES.length).toBeGreaterThan(0);
  });

  it("takes GitHub's reads from its own read-only marks, every one and nothing else", () => {
    expect([...GITHUB_READ_TOOLS].sort()).toEqual(GITHUB.filter((tool) => tool.readOnly).map((tool) => tool.name).sort());
  });

  it("takes Linear's reads from its recorded tool list, every one and nothing else", () => {
    expect([...LINEAR_READ_TOOLS].sort()).toEqual([...LINEAR_READS].sort());
  });

  it('names no write of either server as a read', () => {
    for (const write of WRITES) expect(LINEAR_GITHUB_READ_TOOLS, write).not.toContain(write);
  });

  it("takes each server's writes as every recorded tool its reads leave, and no read", () => {
    expect([...GITHUB_WRITE_TOOLS].sort()).toEqual(GITHUB.filter((tool) => !tool.readOnly).map((tool) => tool.name).sort());
    expect([...LINEAR_WRITE_TOOLS].sort()).toEqual(LINEAR.filter((name) => !LINEAR_READS.includes(name)).sort());
    expect([...LINEAR_GITHUB_WRITE_TOOLS].sort()).toEqual([...WRITES].sort());
    for (const write of LINEAR_GITHUB_WRITE_TOOLS) expect(LINEAR_GITHUB_READ_TOOLS, write).not.toContain(write);
  });

  it('holds only names a regular expression reads as written', () => {
    for (const name of [...LINEAR_GITHUB_READ_TOOLS, ...LINEAR_GITHUB_WRITE_TOOLS]) expect(name).toMatch(/^[a-z0-9_]+$/);
  });
});

describe('the read gate', () => {
  it('asks before every recorded write, through each Linear or GitHub server and claude.ai connector', () => {
    for (const server of [...SERVERS, ...CLAUDE_AI_CONNECTOR_SERVERS]) {
      for (const write of WRITES) expect(gated(SERVERS, `mcp__${server}__${write}`), `${server} ${write}`).toBe(true);
    }
  });

  it('leaves every recorded read to auto mode, through each Linear or GitHub server and claude.ai connector', () => {
    for (const server of [...SERVERS, ...CLAUDE_AI_CONNECTOR_SERVERS]) {
      for (const read of LINEAR_GITHUB_READ_TOOLS) expect(gated(SERVERS, `mcp__${server}__${read}`), `${server} ${read}`).toBe(false);
    }
  });

  it('asks before a tool it can not place as a read', () => {
    for (const tool of ['archive_issue', 'get_issue_and_close', 'xget_issue', 'list_issues_v2', 'issue_read_write', 'run']) {
      expect(gated(SERVERS, `mcp__linear__${tool}`), tool).toBe(true);
      expect(gated([], `mcp__claude_ai_GitHub__${tool}`), tool).toBe(true);
    }
  });

  it('runs for no other server and no other tool', () => {
    for (const tool of ['mcp__notion__save_page', 'mcp__cowork__linear_issue_create', 'mcp__linear-two__save_issue', 'mcp__linearx__save_issue',
      'mcp__claude_ai_Notion__create_page', 'Bash', 'Edit', 'linear__save_issue', 'mcp__linear__']) {
      expect(gated(SERVERS, tool), tool).toBe(false);
    }
  });

  it("always covers claude.ai's connectors, and each server once", () => {
    expect(gated([], 'mcp__claude_ai_Linear__save_issue')).toBe(true);
    expect(gated([], 'mcp__linear__save_issue')).toBe(false);
    expect(readGate(['linear', 'linear', 'claude_ai_Linear']).matcher).toBe(readGate(['linear']).matcher);
  });

  it('prints an ask with its reason, and blocks the call when it fails', () => {
    const [hook] = readGate([]).hooks;
    expect(hook).toEqual({ type: 'command', command: READ_GATE_COMMAND, timeout: READ_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block' });
    expect(JSON.parse(execFileSync('/bin/sh', ['-c', READ_GATE_COMMAND], { encoding: 'utf8' }))).toEqual({
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: READ_GATE_REASON },
    });
  });

  it('throws on a server name that is not its tool-name form', () => {
    for (const server of ['', 'claude.ai Linear', 'linear|notion', 'linear*', '(linear)']) expect(() => readGate([server])).toThrow();
  });
});

describe('the asks by start mode', () => {
  it('applies the gate in auto mode or the built-in one, on a Claude Code that runs it, with hooks on', () => {
    const start = (mode: string | null, claudeVersion: string | null, hooksMayBeOff = false, autoModeDisabled = false) =>
      readGateApplies({ mode, claudeVersion, hooksMayBeOff, autoModeDisabled });
    expect(start('auto', '2.1.351')).toBe(true);
    expect(start(null, '2.1.351')).toBe(true);
    expect(start(null, READ_GATE_CLAUDE_VERSION)).toBe(true);
    for (const mode of ['default', 'plan', 'acceptEdits', 'dontAsk', 'bypassPermissions']) expect(start(mode, '2.1.351'), mode).toBe(false);
    for (const claudeVersion of ['2.1.294', null]) {
      expect(start('auto', claudeVersion), String(claudeVersion)).toBe(false);
      expect(start(null, claudeVersion), String(claudeVersion)).toBe(false);
    }
    expect(start('auto', '2.1.351', true)).toBe(false);
    expect(start(null, '2.1.351', true)).toBe(false);
    expect(start('auto', '2.1.351', false, true)).toBe(false);
  });

  /* A null mode reads as auto only from CLAUDE_CODE_AUTO_BUILTIN_VERSION on,
     so the gate's own minimum must not be older. */
  it('needs a Claude Code whose built-in mode is auto', () => {
    expect(claudeCodeAtLeast(READ_GATE_CLAUDE_VERSION, CLAUDE_CODE_AUTO_BUILTIN_VERSION)).toBe(true);
  });

  it('keeps every write rule in auto mode, so a write rule that drops out fails here', () => {
    const { rules } = claudeAsks(SERVERS, AUTO);
    for (const rule of [...COWORK_WRITE_TOOL_RULES, GIT_PUSH_RULE, 'Bash(git -* push)', 'Bash(git -* push *)', ...ghAskRules()]) {
      expect(rules, rule).toContain(rule);
    }
    expect(rules).toEqual(writeAskRules(SERVERS));
  });

  /* The gate is a hook, so a managed policy Cowork can't read, which turns
     hooks off, would leave the writes to auto mode without these rules. */
  it('asks before each recorded write by a rule too, on every Linear or GitHub server and connector', () => {
    const { rules } = claudeAsks(SERVERS, AUTO);
    for (const server of [...SERVERS, ...CLAUDE_AI_CONNECTOR_SERVERS]) {
      for (const write of WRITES) expect(rules, `${server} ${write}`).toContain(`mcp__${server}__${write}`);
    }
    for (const rule of rules.filter((each) => each.startsWith('mcp__') && !each.startsWith('mcp__cowork__'))) {
      expect(LINEAR_GITHUB_READ_TOOLS, rule).not.toContain(rule.split('__')[2]);
      expect(rule, rule).not.toContain('*');
    }
  });

  it("swaps only the Linear and GitHub servers' wildcards for their write rules in auto mode, and adds the gate", () => {
    const wildcards = [...CLAUDE_AI_CONNECTOR_RULES, ...SERVERS.map((server) => `mcp__${server}__*`)];
    const swapped = buildAskRules(SERVERS).flatMap((rule) => rule === CLAUDE_AI_CONNECTOR_RULES[0] ? serverWriteRules(SERVERS)
      : wildcards.includes(rule) ? [] : [rule]);
    expect(claudeAsks(SERVERS, AUTO)).toEqual({ rules: swapped, readGate: readGate(SERVERS) });
    expect(serverWriteRules(SERVERS)).toHaveLength((SERVERS.length + CLAUDE_AI_CONNECTOR_SERVERS.length) * LINEAR_GITHUB_WRITE_TOOLS.length);
  });

  it('keeps every Linear and GitHub tool asking in every other start, with no gate', () => {
    for (const start of [
      { ...AUTO, mode: 'default' }, { ...AUTO, mode: 'plan' }, { ...AUTO, mode: 'bypassPermissions' },
      { ...AUTO, mode: 'auto', claudeVersion: '2.1.294' }, { ...AUTO, claudeVersion: null }, { ...AUTO, hooksMayBeOff: true }, { ...AUTO, mode: 'auto', autoModeDisabled: true },
    ]) {
      expect(claudeAsks(SERVERS, start), JSON.stringify(start)).toEqual({ rules: buildAskRules(SERVERS), readGate: null });
    }
  });
});
