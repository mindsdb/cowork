import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLAUDE_AI_CONNECTOR_PATTERNS,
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
  LINEAR_WRITE_VERBS,
  READ_GATE_CLAUDE_VERSION,
  READ_GATE_COMMAND,
  READ_GATE_HOOK_TIMEOUT_SECONDS,
  READ_GATE_REASON,
  SERVER_WRITE_PATTERNS,
  buildAskRules,
  claudeAsks,
  ghAskRules,
  readGate,
  readGateApplies,
  serverWriteRules,
  writeAskRules,
} from './ask-rules';

/* One gh command from gh 2.108.0's `gh help reference`: the words after
   `gh` in its heading, and the alias paths its Aliases block lists. */
interface GhCommand {
  readonly path: string;
  readonly aliases: readonly string[];
}

function ghReference(): GhCommand[] {
  const text = readFileSync(join(__dirname, '__fixtures__', 'gh-2.108.0-reference.md'), 'utf8');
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
   run with no ask. `gh event listen` also makes a subscription, the user's
   own, which reaches nobody else and ends after 24 hours, so an agent that
   waits on a pull request doesn't ask. Every other path in the reference
   asks. */
const EXPECTED_READS = [
  'attestation', 'at', 'attestation download', 'attestation trusted-root', 'attestation verify',
  'browse',
  'completion',
  'event', 'event listen', 'event subscription', 'event subscription list', 'event subscription ls', 'event subscription view',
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

describe('the gh ask rules against gh 2.108.0', () => {
  it('reads every command of the reference, aliases included', () => {
    expect(REFERENCE).toHaveLength(242);
    expect(PATHS).toHaveLength(301);
    expect(new Set(PATHS).size).toBe(PATHS.length);
  });

  it('asks for every command but the reads, so a new gh write shows up here', () => {
    const free = PATHS.filter((path) => !asks(`gh ${path}`));
    expect(free.sort()).toEqual([...EXPECTED_READS].sort());
  });

  it('names only groups and commands the reference has, and the stack extension', () => {
    for (const group of GH_ASK_GROUPS) expect(PATHS).toContain(group);
    for (const words of GH_WRITE_COMMANDS.filter(([group]) => group !== 'stack')) expect(PATHS).toContain(words.join(' '));
  });

  it('asks for each write however its repository flag is placed', () => {
    for (const path of PATHS.filter((p) => !EXPECTED_READS.includes(p))) {
      for (const command of forms(path)) expect({ command, asks: asks(command) }).toEqual({ command, asks: true });
    }
  });

  it('asks for the stack extension\'s writes, and for none of its local commands', () => {
    for (const path of ['stack submit', 'stack push', 'stack sync', 'stack merge', 'stack link', 'stack unstack', 'stack delete']) {
      for (const command of forms(path)) expect({ command, asks: asks(command) }).toEqual({ command, asks: true });
    }
    for (const command of ['view', 'init', 'add branch', 'checkout 12', 'rebase', 'up', 'down']) {
      expect({ command, asks: asks(`gh stack ${command}`) }).toEqual({ command, asks: false });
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
    expect(rules.slice(0, 12)).toEqual([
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
      'mcp__claude_ai_*inear*__*',
      'mcp__claude_ai_*itHub*__*',
      'mcp__claude_ai_*ithub*__*',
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
/* Linear's tools as it named them on 17 Dec 2026 and on 29 Dec 2026. The first
   list came with no read-only mark, so its reads are its get_, list_ and
   search_ tools, extract_images and whoami. The second marks each tool. */
const LINEAR_SNAKE = recorded<string>('linear-mcp-tools-2026-12-17.json').tools
  .map((name) => ({ name, readOnly: /^(get|list|search)_/.test(name) || name === 'extract_images' || name === 'whoami' }));
const LINEAR_PASCAL = recorded<{ readonly name: string; readonly readOnly: boolean }>('linear-mcp-tools-2026-12-29.json').tools;
const namesOf = (tools: readonly { readonly name: string; readonly readOnly: boolean }[], readOnly: boolean) =>
  tools.filter((tool) => tool.readOnly === readOnly).map((tool) => tool.name);
const LINEAR_READS = [...namesOf(LINEAR_SNAKE, true), ...namesOf(LINEAR_PASCAL, true)];
const WRITES = [...new Set([...namesOf(GITHUB, false), ...namesOf(LINEAR_SNAKE, false), ...namesOf(LINEAR_PASCAL, false)])];

/* Whether Claude Code applies an MCP ask rule to a tool: a `*` matches any
   text, or none, and upper and lower case differ (probed on 2.1.358). */
function mcpRuleMatches(rule: string, tool: string): boolean {
  return new RegExp(`^${rule.split('*').map(escapeRegExp).join('.*')}$`).test(tool);
}

/* Whether Claude Code runs the read gate for a tool, which tests a matcher
   that holds any character but letters, digits, `_` and `|` as a regular
   expression. */
function gated(servers: readonly string[], tool: string): boolean {
  return new RegExp(readGate(servers).matcher!).test(tool);
}

const SERVERS = ['github', 'linear', 'plugin_tools_linear'];
/* claude.ai's connectors, under their own names and under a user's. */
const CONNECTORS = [
  ...CLAUDE_AI_CONNECTOR_SERVERS, 'claude_ai_My_Linear_work', 'claude_ai_GitHub_2', 'claude_ai_linear', 'claude_ai_Github', 'claude_ai_my_github',
];
const START = { mode: 'default', claudeVersion: '2.1.358', hooksMayBeOff: false } as const;
const GATED_MODES = [null, 'default', 'plan', 'acceptEdits', 'auto', 'dontAsk'] as const;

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
    expect([...GITHUB_WRITE_TOOLS].sort()).toEqual(namesOf(GITHUB, false).sort());
    expect([...LINEAR_WRITE_TOOLS].sort()).toEqual(namesOf(LINEAR_SNAKE, false).sort());
    expect([...LINEAR_GITHUB_WRITE_TOOLS].sort()).toEqual([...new Set([...GITHUB_WRITE_TOOLS, ...LINEAR_WRITE_TOOLS])].sort());
    for (const write of LINEAR_GITHUB_WRITE_TOOLS) expect(LINEAR_GITHUB_READ_TOOLS, write).not.toContain(write);
  });

  it("takes Linear's write verbs from its newer list: each starts a write there, together they start every one, and none starts a read", () => {
    for (const verb of LINEAR_WRITE_VERBS) expect(namesOf(LINEAR_PASCAL, false).some((name) => name.startsWith(verb)), verb).toBe(true);
    expect(namesOf(LINEAR_PASCAL, false).filter((name) => !LINEAR_WRITE_VERBS.some((verb) => name.startsWith(verb)))).toEqual([]);
    expect(LINEAR_GITHUB_READ_TOOLS.filter((name) => LINEAR_WRITE_VERBS.some((verb) => name.startsWith(verb)))).toEqual([]);
  });

  it('holds only names a regular expression reads as written', () => {
    for (const name of [...LINEAR_GITHUB_READ_TOOLS, ...LINEAR_GITHUB_WRITE_TOOLS, ...LINEAR_WRITE_VERBS]) expect(name).toMatch(/^[A-Za-z0-9_]+$/);
  });
});

describe('the read gate', () => {
  it('asks before every recorded write, through each Linear or GitHub server and claude.ai connector', () => {
    for (const server of [...SERVERS, ...CONNECTORS]) {
      for (const write of WRITES) expect(gated(SERVERS, `mcp__${server}__${write}`), `${server} ${write}`).toBe(true);
    }
  });

  it('leaves every recorded read alone, through each Linear or GitHub server and claude.ai connector', () => {
    for (const server of [...SERVERS, ...CONNECTORS]) {
      for (const read of LINEAR_GITHUB_READ_TOOLS) expect(gated(SERVERS, `mcp__${server}__${read}`), `${server} ${read}`).toBe(false);
    }
  });

  it('asks before a tool it can not place as a read', () => {
    for (const tool of ['archive_issue', 'get_issue_and_close', 'xget_issue', 'list_issues_v2', 'issue_read_write', 'run', 'ArchiveIssue', 'ListIssuesAndClose', 'retrieveentities']) {
      expect(gated(SERVERS, `mcp__linear__${tool}`), tool).toBe(true);
      expect(gated([], `mcp__claude_ai_GitHub__${tool}`), tool).toBe(true);
    }
  });

  it('runs for no other server and no other tool', () => {
    for (const tool of ['mcp__notion__save_page', 'mcp__cowork__linear_issue_create', 'mcp__linear-two__save_issue', 'mcp__linearx__save_issue',
      'mcp__claude_ai_Notion__create_page', 'mcp__claude_ai_Notion__github_sync', 'mcp__claude_ai_Notion__Linear__save_issue', 'Bash', 'Edit', 'linear__save_issue', 'mcp__linear__']) {
      expect(gated(SERVERS, tool), tool).toBe(false);
    }
  });

  it("always covers claude.ai's connectors, and each server once", () => {
    expect(gated([], 'mcp__claude_ai_Linear__save_issue')).toBe(true);
    expect(gated([], 'mcp__linear__save_issue')).toBe(false);
    expect(gated([], 'mcp__claude_ai_team-linear__save_issue')).toBe(true);
    expect(readGate(['linear', 'linear']).matcher).toBe(readGate(['linear']).matcher);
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
  it('applies the gate in every start mode but bypassPermissions, on a Claude Code that runs it, with hooks on', () => {
    for (const mode of GATED_MODES) {
      expect(readGateApplies({ ...START, mode }), String(mode)).toBe(true);
      expect(readGateApplies({ ...START, mode, claudeVersion: READ_GATE_CLAUDE_VERSION }), String(mode)).toBe(true);
      for (const claudeVersion of ['2.1.294', null]) expect(readGateApplies({ ...START, mode, claudeVersion }), `${mode} ${claudeVersion}`).toBe(false);
      expect(readGateApplies({ ...START, mode, hooksMayBeOff: true }), String(mode)).toBe(false);
    }
    expect(readGateApplies({ ...START, mode: 'bypassPermissions' })).toBe(false);
  });

  it('keeps every write rule beside the gate, so a write rule that drops out fails here', () => {
    const { rules } = claudeAsks(SERVERS, START);
    for (const rule of [...COWORK_WRITE_TOOL_RULES, GIT_PUSH_RULE, 'Bash(git -* push)', 'Bash(git -* push *)', ...ghAskRules()]) {
      expect(rules, rule).toContain(rule);
    }
    expect(rules).toEqual(writeAskRules(SERVERS));
  });

  /* The gate is a hook, so a managed policy Cowork can't read, which turns
     hooks off, would leave the writes to auto mode without these rules. */
  it('asks before each recorded write by a rule too, on every Linear or GitHub server and connector', () => {
    const { rules } = claudeAsks(SERVERS, START);
    for (const server of [...SERVERS, ...CONNECTORS]) {
      for (const write of WRITES) {
        const tool = `mcp__${server}__${write}`;
        expect(rules.some((rule) => mcpRuleMatches(rule, tool)), tool).toBe(true);
      }
    }
  });

  /* No list names these, so where hooks silently don't run, only the verbs
     hold them. */
  it('asks by a rule before a write no list names, in either way of naming', () => {
    const { rules } = claudeAsks(SERVERS, START);
    for (const tool of ['ArchiveIssue', 'archive_issue', 'CreateWidget', 'create_widget', 'CloseIssue', 'move_issue', 'SendMessage', 'UnarchiveIssue']) {
      for (const server of [...SERVERS, ...CONNECTORS]) {
        expect(rules.some((rule) => mcpRuleMatches(rule, `mcp__${server}__${tool}`)), `${server} ${tool}`).toBe(true);
      }
    }
  });

  it('names no recorded read in a rule, so an allow the user saved for one works', () => {
    const { rules } = claudeAsks(SERVERS, START);
    const mcpRules = rules.filter((rule) => rule.startsWith('mcp__'));
    for (const server of [...SERVERS, ...CONNECTORS]) {
      for (const read of LINEAR_GITHUB_READ_TOOLS) {
        const tool = `mcp__${server}__${read}`;
        expect(mcpRules.filter((rule) => mcpRuleMatches(rule, tool)), tool).toEqual([]);
      }
    }
  });

  it("swaps only the Linear and GitHub servers' wildcards for their write rules, and adds the gate", () => {
    const wildcards = [...CLAUDE_AI_CONNECTOR_RULES, ...SERVERS.map((server) => `mcp__${server}__*`)];
    const swapped = buildAskRules(SERVERS).flatMap((rule) => rule === CLAUDE_AI_CONNECTOR_RULES[0] ? serverWriteRules(SERVERS)
      : wildcards.includes(rule) ? [] : [rule]);
    expect(claudeAsks(SERVERS, START)).toEqual({ rules: swapped, readGate: readGate(SERVERS) });
    expect(serverWriteRules(SERVERS)).toHaveLength((SERVERS.length + CLAUDE_AI_CONNECTOR_PATTERNS.length) * SERVER_WRITE_PATTERNS.length);
    expect(new Set(SERVER_WRITE_PATTERNS).size).toBe(SERVER_WRITE_PATTERNS.length);
  });

  it('keeps every Linear and GitHub tool asking where the gate does not go in', () => {
    for (const start of [
      { ...START, mode: 'bypassPermissions' }, { ...START, claudeVersion: '2.1.294' }, { ...START, claudeVersion: null },
      { ...START, mode: 'auto', hooksMayBeOff: true },
    ]) {
      const { rules, readGate: gate } = claudeAsks(SERVERS, start);
      expect({ rules, gate }, JSON.stringify(start)).toEqual({ rules: buildAskRules(SERVERS), gate: null });
      for (const server of [...SERVERS, ...CONNECTORS]) {
        for (const tool of [...WRITES, ...LINEAR_GITHUB_READ_TOOLS]) {
          expect(rules.some((rule) => mcpRuleMatches(rule, `mcp__${server}__${tool}`)), `${server} ${tool}`).toBe(true);
        }
      }
    }
  });
});
