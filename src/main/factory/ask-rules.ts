/*
 * The `permissions.ask` list of a Claude Code agent's settings.json. Each rule
 * makes Claude Code ask before the tool or command runs, in every permission
 * mode and whatever the user's own allow rules say, since an ask rule wins
 * over allow rules and applies to any subcommand of a compound command.
 *
 * - Cowork's own MCP tools that write to GitHub or Linear.
 * - Every tool of each Linear or GitHub MCP server the user configured
 *   (permission-keys.ts finds them), and of claude.ai's Linear and GitHub
 *   connectors, reads included: a rule can't except a read tool it can't name.
 * - `git push`.
 * - gh's writes, while gh's reads keep running. Whole groups ask
 *   (GH_ASK_GROUPS), and in the groups agents read, only the write
 *   subcommands do (GH_WRITE_COMMANDS). The lists follow gh 2.103.0's
 *   `gh help reference`, aliases included; ask-rules.test.ts checks them
 *   against that text. cowork-server mirrors `git push` and both lists in
 *   cowork/factory/contract.py, so its permission card offers no "Allow and
 *   remember" on a command these rules ask before.
 *
 * gh also takes a flag before the group or between the group and its
 * subcommand, as in `gh -R owner/repo pr merge` or `gh pr --repo=o/r merge`,
 * and a prefix rule like `Bash(gh pr merge:*)` doesn't match those. A `*` in
 * a Claude Code Bash rule can sit anywhere and matches any text, spaces
 * included (code.claude.com/docs/en/permissions, "Wildcard patterns"), so
 * each write gets rules with `-*` at each place a flag can go:
 * `Bash(gh -* pr merge)` and `Bash(gh -* pr merge *)`. The second form is
 * needed because a trailing ` *` matches the bare command only when it is the
 * rule's only wildcard. These still match only commands that name the write,
 * so `gh -R owner/repo pr view` runs with no ask.
 *
 * Bash rules match the command text, so `/usr/bin/gh pr merge`,
 * `sh -c 'gh pr merge'`, a user's own gh alias or an installed gh extension
 * aren't matched (the same page, "What a Bash rule doesn't match").
 */

import { COWORK_MCP_SERVER, COWORK_WRITE_TOOLS } from '../../shared/factory-contract';

/* Cowork's MCP tools that write to GitHub or Linear. Every other Cowork tool
   runs under the session's `mcp__cowork__*` allow rule. */
export const COWORK_WRITE_TOOL_RULES: readonly string[] = COWORK_WRITE_TOOLS.map((tool) => `mcp__${COWORK_MCP_SERVER}__${tool}`);

/* The tools of claude.ai's Linear and GitHub connectors, which Claude Code
   names `claude.ai <connector>` and turns into `claude_ai_<connector>` in
   tool names. */
export const CLAUDE_AI_CONNECTOR_RULES: readonly string[] = ['mcp__claude_ai_Linear__*', 'mcp__claude_ai_GitHub__*'];

export const GIT_PUSH_RULE = 'Bash(git push:*)';

/* gh groups where every command asks, each with its aliases. */
export const GH_ASK_GROUPS: readonly string[] = [
  'api',
  'repo',
  'release',
  'label',
  'secret',
  'variable',
  'gist',
  'project',
  'codespace', 'cs',
  'ssh-key',
  'gpg-key',
  'cache',
  'extension', 'extensions', 'ext',
  /* `gh auth token` prints the GitHub token, and `gh copilot` hands work to
     another agent. */
  'discussion',
  'agent-task', 'agent-tasks', 'agent', 'agents',
  'skill', 'skills',
  'alias',
  'copilot',
  'auth',
];

/* The write subcommands of the gh groups agents read, aliases included,
   each as the words after `gh`. */
export const GH_WRITE_COMMANDS: readonly (readonly string[])[] = [
  ['pr', 'close'], ['pr', 'comment'], ['pr', 'create'], ['pr', 'new'], ['pr', 'edit'], ['pr', 'lock'],
  ['pr', 'merge'], ['pr', 'ready'], ['pr', 'reopen'], ['pr', 'revert'], ['pr', 'review'], ['pr', 'unlock'],
  ['pr', 'update-branch'],
  ['issue', 'close'], ['issue', 'comment'], ['issue', 'create'], ['issue', 'new'], ['issue', 'delete'],
  ['issue', 'develop'], ['issue', 'edit'], ['issue', 'lock'], ['issue', 'pin'], ['issue', 'reopen'],
  ['issue', 'transfer'], ['issue', 'unlock'], ['issue', 'unpin'],
  ['issue', 'artifact', 'create'], ['issue', 'artifact', 'new'], ['issue', 'artifact', 'delete'],
  ['issue', 'artifact', 'edit'],
  ['workflow', 'disable'], ['workflow', 'enable'], ['workflow', 'run'],
  ['run', 'cancel'], ['run', 'delete'], ['run', 'rerun'],
];

/* A server's name as Claude Code writes it in tool names, which holds only
   these characters. */
const TOOL_SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/* A global option can precede each fixed word, including several places
   within a single invocation. Keep the bare and trailing-argument forms. */
function commandRules(binary: string, words: readonly string[]): string[] {
  let prefixes = [binary];
  for (const word of words) {
    prefixes = prefixes.flatMap(prefix => [`${prefix} ${word}`, `${prefix} -* ${word}`]);
  }
  const [plain, ...flagged] = prefixes;
  return [`Bash(${plain}:*)`, ...flagged.flatMap(command => [`Bash(${command})`, `Bash(${command} *)`])];
}

export function ghAskRules(): string[] {
  return [
    ...GH_ASK_GROUPS.flatMap((group) => commandRules('gh', [group])),
    ...GH_WRITE_COMMANDS.flatMap((words) => commandRules('gh', words)),
  ];
}

/* The ask list for a session whose user configured these Linear or GitHub
   MCP servers, each given by its name in tool names (McpServerKey.toolServer
   in permission-keys.ts). */
export function buildAskRules(linearOrGitHubToolServers: readonly string[]): string[] {
  for (const server of linearOrGitHubToolServers) {
    if (!TOOL_SERVER_NAME.test(server)) throw new Error('An MCP server name in a rule must be its tool-name form');
  }
  const servers = [...new Set(linearOrGitHubToolServers)].sort().map((server) => `mcp__${server}__*`);
  const rules = [...COWORK_WRITE_TOOL_RULES, ...CLAUDE_AI_CONNECTOR_RULES, ...servers, ...commandRules('git', ['push']), ...ghAskRules()];
  return [...new Set(rules)];
}
