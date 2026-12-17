/*
 * The `permissions.ask` list of a Claude Code agent's settings.json. Each rule
 * makes Claude Code ask before the tool or command runs, in every permission
 * mode and whatever the user's own allow rules say, since an ask rule wins
 * over allow rules and applies to any subcommand of a compound command.
 *
 * - Cowork's own MCP tools that write to GitHub or Linear.
 * - Every tool of each Linear or GitHub MCP server the user configured
 *   (permission-keys.ts finds them), and of claude.ai's Linear and GitHub
 *   connectors, reads included, for an agent that starts in any mode but
 *   auto. An ask rule takes a glob in its tool name, but no glob says "every
 *   tool but the reads", and a PreToolUse hook's allow doesn't lift an ask
 *   rule (code.claude.com/docs/en/permissions, "Precedence among rules,
 *   hooks, and mods"). So an agent that starts in auto mode gets no rule for
 *   those tools: the read gate below asks before each one that isn't a known
 *   read, and auto mode decides the reads (claudeAsks()). Where a settings
 *   file can turn hooks off, the rules stay, since the gate is a hook.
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

import { isOlderVersion } from '../../shared/factory-cli';
import { COWORK_MCP_SERVER, COWORK_WRITE_TOOLS } from '../../shared/factory-contract';
import type { CommandHook, HookMatcher } from './session-settings';

/* Cowork's MCP tools that write to GitHub or Linear. Every other Cowork tool
   runs under the session's `mcp__cowork__*` allow rule. */
export const COWORK_WRITE_TOOL_RULES: readonly string[] = COWORK_WRITE_TOOLS.map((tool) => `mcp__${COWORK_MCP_SERVER}__${tool}`);

/* claude.ai's Linear and GitHub connectors, which Claude Code names
   `claude.ai <connector>` and turns into `claude_ai_<connector>` in tool
   names. */
export const CLAUDE_AI_CONNECTOR_SERVERS: readonly string[] = ['claude_ai_Linear', 'claude_ai_GitHub'];
export const CLAUDE_AI_CONNECTOR_RULES: readonly string[] = CLAUDE_AI_CONNECTOR_SERVERS.map((server) => `mcp__${server}__*`);

/* The read tools of Linear's MCP server, which claude.ai's Linear connector
   serves too: its get_, list_ and search_ tools, extract_images and whoami,
   from the tool list it served on 17 Dec 2026
   (__fixtures__/linear-mcp-tools-2026-12-17.json). */
export const LINEAR_READ_TOOLS: readonly string[] = [
  'extract_images',
  'get_agent_skill', 'get_attachment', 'get_diff', 'get_diff_threads', 'get_document', 'get_initiative', 'get_issue',
  'get_issue_status', 'get_milestone', 'get_notifications', 'get_project', 'get_release', 'get_release_note',
  'get_status_updates', 'get_team', 'get_template', 'get_triage_responsibility', 'get_user', 'get_workspace',
  'list_agent_skills', 'list_comments', 'list_custom_views', 'list_customer_needs', 'list_customers', 'list_cycles',
  'list_diffs', 'list_documents', 'list_home_resources', 'list_initiative_labels', 'list_initiatives', 'list_issue_labels',
  'list_issue_statuses', 'list_issues', 'list_milestones', 'list_project_labels', 'list_projects', 'list_release_notes',
  'list_release_pipelines', 'list_releases', 'list_review_criteria', 'list_teams', 'list_templates', 'list_users',
  'search_documentation',
  'whoami',
];

/* The tools GitHub's MCP server v2.3.0 marks read-only by
   annotations.readOnlyHint (__fixtures__/github-mcp-server-v2.3.0-tools.json). */
export const GITHUB_READ_TOOLS: readonly string[] = [
  'actions_get', 'actions_list', 'custom_properties_read', 'find_duplicate',
  'get_automation', 'get_automation_revision', 'get_automations_configuration_for_repository', 'get_code_quality_finding',
  'get_code_scanning_alert', 'get_commit', 'get_dependabot_alert', 'get_discussion', 'get_discussion_comments',
  'get_file_blame', 'get_file_contents', 'get_gist', 'get_global_security_advisory', 'get_job_logs', 'get_label',
  'get_latest_release', 'get_me', 'get_notification_details', 'get_release_by_tag', 'get_repository_tree',
  'get_secret_scanning_alert', 'get_tag', 'get_team_members', 'get_teams',
  'issue_artifact_read', 'issue_dependency_read', 'issue_read',
  'list_automation_revisions', 'list_automations', 'list_available_automation_tools', 'list_available_automation_triggers',
  'list_branches', 'list_code_scanning_alerts', 'list_commits', 'list_dependabot_alerts', 'list_discussion_categories',
  'list_discussions', 'list_gists', 'list_global_security_advisories', 'list_issue_fields', 'list_issue_types',
  'list_issues', 'list_label', 'list_notifications', 'list_org_repository_security_advisories', 'list_pull_requests',
  'list_releases', 'list_repository_collaborators', 'list_repository_security_advisories', 'list_secret_scanning_alerts',
  'list_starred_repositories', 'list_tags',
  'projects_get', 'projects_list', 'pull_request_artifact_read', 'pull_request_read', 'repository_ruleset_read',
  'search_code', 'search_commits', 'search_issues', 'search_orgs', 'search_pull_requests', 'search_repositories',
  'search_users',
  'ui_get',
];

/* Every Linear or GitHub read, which the read gate leaves to auto mode. A
   server's read that this list doesn't name asks until the list names it. */
export const LINEAR_GITHUB_READ_TOOLS: readonly string[] = [...new Set([...LINEAR_READ_TOOLS, ...GITHUB_READ_TOOLS])].sort();

/* The oldest Claude Code that takes a hook's onFailure, which the read gate
   needs so that a gate that fails or times out blocks the call
   (code.claude.com/docs/en/hooks, "Block the action when a hook fails"). An
   agent on an older or unread version gets the rules of every other start
   mode. */
export const READ_GATE_CLAUDE_VERSION = '2.1.295';

/* The read gate's own command does no work beyond printing its answer. */
export const READ_GATE_HOOK_TIMEOUT_SECONDS = 10;

export const READ_GATE_REASON = 'Cowork asks before each Linear or GitHub tool that is not a known read.';

/* The gate's answer, an ask with its reason, which the Terminal's dialog
   shows. The command prints it inside single quotes, which bash and
   PowerShell both print as written, so it holds no single quote. */
const READ_GATE_ANSWER = JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: READ_GATE_REASON },
});
export const READ_GATE_COMMAND = `echo '${READ_GATE_ANSWER}'`;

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

/* The Linear or GitHub MCP servers, each given by its name in tool names
   (McpServerKey.toolServer in permission-keys.ts), sorted and once. */
function toolServers(linearOrGitHubToolServers: readonly string[]): string[] {
  for (const server of linearOrGitHubToolServers) {
    if (!TOOL_SERVER_NAME.test(server)) throw new Error('An MCP server name in a rule must be its tool-name form');
  }
  return [...new Set(linearOrGitHubToolServers)].sort();
}

/* The ask list for a session whose user configured these Linear or GitHub
   MCP servers, in every start mode but auto: every tool of those servers
   and of claude.ai's connectors asks, reads included. */
export function buildAskRules(linearOrGitHubToolServers: readonly string[]): string[] {
  const servers = toolServers(linearOrGitHubToolServers).map((server) => `mcp__${server}__*`);
  const rules = [...COWORK_WRITE_TOOL_RULES, ...CLAUDE_AI_CONNECTOR_RULES, ...servers, ...commandRules('git', ['push']), ...ghAskRules()];
  return [...new Set(rules)];
}

/* The ask list beside the read gate: the writes that ask in every mode. */
export function writeAskRules(): string[] {
  return [...new Set([...COWORK_WRITE_TOOL_RULES, ...commandRules('git', ['push']), ...ghAskRules()])];
}

/* The read gate, a PreToolUse entry that asks before every tool of
   claude.ai's Linear and GitHub connectors and of these servers, except the
   reads in LINEAR_GITHUB_READ_TOOLS. The matcher holds the whole decision,
   so the command only prints the ask and needs neither the sidecar nor the
   hook shim. Claude Code reads a matcher with any character but letters,
   digits, `_` and `|` as a JavaScript regular expression, and the server
   and tool names hold no character a regular expression reads as special.
   On Claude Code 2.1.351 in auto mode, a hook's ask showed the Terminal's
   dialog and fired PermissionRequest, so the Inbox shows it too; an allow
   rule for the tool didn't lift it; and with onFailure "block", a command
   that failed blocked the call. */
export function readGate(linearOrGitHubToolServers: readonly string[]): HookMatcher {
  const servers = [...new Set([...CLAUDE_AI_CONNECTOR_SERVERS, ...toolServers(linearOrGitHubToolServers)])].sort();
  const hook: CommandHook = { type: 'command', command: READ_GATE_COMMAND, timeout: READ_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block' };
  return {
    matcher: `^mcp__(?:${servers.join('|')})__(?!(?:${LINEAR_GITHUB_READ_TOOLS.join('|')})$).+$`,
    hooks: [hook],
  };
}

/* How a Claude Code agent starts: the mode the launcher works out for it
   (the go's or the relaunch's, else the user's defaultMode), null for Claude
   Code's built-in mode; the `claude --version` read at the go, or null when
   it gave none; and whether a settings file can keep the launch's hooks from
   running (hooksMayBeOff() in permission-keys.ts). */
export interface ClaudeStart {
  readonly mode: string | null;
  readonly claudeVersion: string | null;
  readonly hooksMayBeOff: boolean;
}

/* Whether the read gate takes the place of the Linear and GitHub servers'
   rules: the agent starts in auto mode, on a Claude Code that takes the
   gate's onFailure, and no settings file can turn the gate off, since a
   gate that never runs would leave those servers' writes to auto mode.
   effectiveClaudeMode() in factory-permission.ts answers null for the
   built-in mode only where that mode is auto, from
   CLAUDE_CODE_AUTO_BUILTIN_VERSION on with auto mode not disabled, or where
   it read no version, which this check refuses. */
export function readGateApplies(start: ClaudeStart): boolean {
  if (start.hooksMayBeOff) return false;
  /* isOlderVersion() comes from the shared module, as claudeCodeAtLeast()'s
     module would bring Electron into the Codex shell check, which imports
     this file. */
  if (start.claudeVersion === null || isOlderVersion(start.claudeVersion, READ_GATE_CLAUDE_VERSION)) return false;
  return start.mode === 'auto' || start.mode === null;
}

/* The Linear and GitHub asks of a Claude Code agent's settings.json. */
export interface ClaudeAsks {
  /* settings.json's permissions.ask. */
  readonly rules: readonly string[];
  /* The read gate's PreToolUse entry, present exactly when `rules` leaves
     out the Linear and GitHub servers' rules. */
  readonly readGate: HookMatcher | null;
}

/* The asks for an agent whose user configured these Linear or GitHub
   servers. Where readGateApplies(), the read gate takes the place of those
   servers' rules; otherwise each of their tools asks, as buildAskRules()
   says. A switch of mode after the start keeps the start's asks. */
export function claudeAsks(linearOrGitHubToolServers: readonly string[], start: ClaudeStart): ClaudeAsks {
  if (!readGateApplies(start)) return { rules: buildAskRules(linearOrGitHubToolServers), readGate: null };
  return { rules: writeAskRules(), readGate: readGate(linearOrGitHubToolServers) };
}
