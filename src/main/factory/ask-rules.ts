/*
 * The `permissions.ask` list of a Claude Code agent's settings.json. Each rule
 * makes Claude Code ask before the tool or command runs, in every permission
 * mode and whatever the user's own allow rules say, since an ask rule wins
 * over allow rules and applies to any subcommand of a compound command.
 *
 * - Cowork's own MCP tools that write to GitHub or Linear.
 * - The writes of each Linear or GitHub MCP server the user configured
 *   (permission-keys.ts finds them), and of claude.ai's Linear and GitHub
 *   connectors. An ask rule takes a glob in its tool name, but no glob says
 *   "every tool but the reads", and an ask rule beats the user's "don't ask
 *   again" (code.claude.com/docs/en/permissions, "Precedence among rules,
 *   hooks, and mods"). So each known write gets a rule, and the read gate
 *   below asks before each other tool that isn't a known read. The agent's
 *   mode and the user's own rules then decide the reads, also after a switch
 *   of mode (claudeAsks()). The write rules hold where a policy Cowork can't
 *   read turns hooks off. Where anything Cowork reads says that hooks may be
 *   off (launchHooksMayBeOff() in permission-keys.ts), and for an agent that
 *   starts in bypassPermissions, a wildcard asks before every tool of those
 *   servers instead, reads included, since the gate is a hook. A claude.ai
 *   connector named for neither service gets rules only for the writes in
 *   ANY_CONNECTOR_WRITE_TOOLS.
 * - `git push`.
 * - gh's writes, while gh's reads keep running. Whole groups ask
 *   (GH_ASK_GROUPS), and in the groups agents read, only the write
 *   subcommands do (GH_WRITE_COMMANDS). The lists follow gh 2.108.0's
 *   `gh help reference`, aliases included; ask-rules.test.ts checks them
 *   against that text. cowork-server mirrors `git push` and both lists in
 *   cowork/factory/contract.py, so its permission card offers no "Don't
 *   ask again" on a command these rules ask before.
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
 * other than `gh stack` aren't matched (the same page, "What a Bash rule
 * doesn't match").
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

/* The same connectors whatever name the user gave them, such as `Linear work`
   or `github`, since Cowork can't read claude.ai's connector list: as the
   server part of an ask rule, whose `*` also matches nothing, and as the read
   gate's regular expression, which stops at the `__` before the tool's name.
   Rules match upper and lower case apart, so each pattern leaves out the
   letters people write either way. Under a name in some other mix of
   capitals, such as `LiNear`, only the gate and ANY_CONNECTOR_WRITE_RULES
   ask. The gate's `linear` matches only where no `b` on its own follows,
   since LinearB is another product. A rule can't say that, so the rules
   match LinearB's tools too. */
export const CLAUDE_AI_CONNECTOR_PATTERNS: readonly string[] = [
  'claude_ai_*inear*', 'claude_ai_*INEAR*', 'claude_ai_*itHub*', 'claude_ai_*ithub*', 'claude_ai_*ITHUB*',
];
const CLAUDE_AI_CONNECTOR_NAME = 'claude_ai_(?:(?!__)[A-Za-z0-9_-])*(?:[Ll][Ii][Nn][Ee][Aa][Rr](?![Bb](?![A-Za-z]))|[Gg][Ii][Tt][Hh][Uu][Bb])(?:(?!__)[A-Za-z0-9_-])*';

/* Every tool of those connectors. The exact names stay beside the patterns:
   a Claude Code older than 2.1.295 gets these rules too, and a `*` inside a
   server's name was tried only on 2.1.295, 2.1.310, 2.1.337, 2.1.353 and
   2.1.358, where it works. */
export const CLAUDE_AI_CONNECTOR_RULES: readonly string[] = [...CLAUDE_AI_CONNECTOR_SERVERS, ...CLAUDE_AI_CONNECTOR_PATTERNS]
  .map((server) => `mcp__${server}__*`);

/* The writes that ask on every claude.ai connector, since a user can name
   one to Linear or GitHub anything, such as `Tickets`. Each is named as
   Linear's or GitHub's server names it. A connector with neither
   service's name in it is covered for these writes only: no rule and no gate
   asks before its other tools. */
export const ANY_CONNECTOR_WRITE_TOOLS: readonly string[] = [
  'CreateIssue', 'UpdateIssue', 'BulkUpdateIssue', 'PostComment', 'save_issue', 'save_comment',
  'issue_write', 'push_files', 'create_or_update_file', 'merge_pull_request', 'create_pull_request', 'pull_request_review_write',
  'add_issue_comment',
];
export const ANY_CONNECTOR_WRITE_RULES: readonly string[] = ANY_CONNECTOR_WRITE_TOOLS.map((tool) => `mcp__claude_ai_*__${tool}`);

/* The read tools of Linear's MCP server, which claude.ai's Linear connector
   serves too, under both sets of names it has used: the snake_case ones of 17
   Dec 2026 (its get_, list_ and search_ tools, extract_images and whoami,
   __fixtures__/linear-mcp-tools-2026-12-17.json) and the ones of 29 Dec 2026
   (__fixtures__/linear-mcp-tools-2026-12-29.json). A server's name says
   neither which it serves, so the list holds both. */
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
  'AggregateCustomerRequests', 'AggregateInitiatives', 'AggregateProjects', 'CheckTriageResponsibility', 'DescribeEntityTypes',
  'ExtractImages', 'GetCurrentUser', 'GetProjectUpdateDraft', 'GetPullRequestCheckLogs', 'GetPullRequestDiff',
  'GetPullRequestFile', 'GetRiskAssessment', 'ListAutomationRepositories', 'ListAutomations', 'ListCodingSessions',
  'ListCustomerRequests', 'ListCustomers', 'ListCycles', 'ListDocumentTemplates', 'ListDocuments',
  'ListEligibleTeamsForSkillSharing', 'ListInboxNotifications', 'ListInitiativeLabels', 'ListInitiativeUpdates',
  'ListInitiativeViews', 'ListInitiativesInView', 'ListIssueLabels', 'ListIssueTemplates', 'ListIssueViews', 'ListIssues',
  'ListProjectLabels', 'ListProjectTemplates', 'ListProjectUpdates', 'ListProjectViews', 'ListProjects', 'ListPullRequests',
  'ListReleaseNotes', 'ListReleasePipelines', 'ListReleases', 'ListReviewCriteria', 'ListTeamMembers', 'ListTeamResources',
  'ListTeams', 'ListUserSkills', 'ListUsers', 'ListWorkspaceResources', 'QueryInitiativeActivity', 'QueryIssueActivity',
  'QueryProjectActivity', 'ReadCodingSessionTrace', 'ReadFile', 'ReadSkillGuide', 'RetrieveEntities', 'SearchDocumentation',
  'SearchEntities', 'SuggestCustomerProperties', 'SuggestCustomerRequestProperties', 'SuggestDocumentProperties',
  'SuggestIconProperties', 'SuggestInitiativeProperties', 'SuggestIssueProperties', 'SuggestProjectProperties',
  'SuggestReleaseProperties', 'ViewImage',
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

/* Every Linear or GitHub read, which the read gate leaves to the agent's mode
   and the user's rules. A server's read that this list doesn't name asks until
   the list names it. */
export const LINEAR_GITHUB_READ_TOOLS: readonly string[] = [...new Set([...LINEAR_READ_TOOLS, ...GITHUB_READ_TOOLS])].sort();

/* Every other snake_case tool of Linear's MCP server, from the 17 Dec 2026
   list. SERVER_WRITE_PATTERNS covers the names it has used since. */
export const LINEAR_WRITE_TOOLS: readonly string[] = [
  'create_attachment', 'create_attachment_from_upload', 'create_initiative_label', 'create_issue_label', 'delete_attachment',
  'delete_comment', 'delete_customer', 'delete_customer_need', 'delete_diff_comment', 'delete_home_resource', 'delete_review_criterion',
  'delete_status_update', 'mark_notification', 'merge_diff', 'prepare_attachment_upload', 'prepare_file_upload', 'request_linear_review',
  'resolve_diff_thread', 'restore_initiative_label', 'restore_issue_label', 'restore_project_label', 'retire_initiative_label',
  'retire_issue_label', 'retire_project_label', 'save_comment', 'save_customer', 'save_customer_need', 'save_diff_comment',
  'save_document', 'save_home_pin', 'save_home_section', 'save_initiative', 'save_initiative_label', 'save_issue', 'save_issue_label',
  'save_milestone', 'save_project', 'save_project_label', 'save_release', 'save_release_note', 'save_review_criterion',
  'save_status_update', 'share_document', 'share_issue', 'submit_diff_review', 'unshare_document', 'unshare_issue', 'update_diff',
  'update_diff_finding',
];

/* The first word of each write in Linear's 29 Dec 2026 list. */
export const LINEAR_WRITE_VERBS: readonly string[] = [
  'Add', 'Bulk', 'Create', 'Delete', 'Edit', 'Enable', 'Generate', 'Merge', 'Pin', 'Post', 'Prepare', 'Prompt', 'Remove', 'Rerun',
  'Resolve', 'Restore', 'Retire', 'Retry', 'Run', 'Save', 'Set', 'Share', 'Stop', 'Submit', 'Update', 'Upsert',
];

/* Every tool GitHub's MCP server v2.3.0 doesn't mark read-only. */
export const GITHUB_WRITE_TOOLS: readonly string[] = [
  'actions_run_trigger', 'add_comment_to_pending_review', 'add_issue_comment', 'add_issue_comment_reaction', 'add_issue_reaction',
  'add_pull_request_review_comment', 'add_pull_request_review_comment_reaction', 'add_reply_to_pull_request_comment', 'add_sub_issue',
  'assign_copilot_to_issue', 'assign_copilot_to_issue_with_intent', 'create_automation', 'create_branch', 'create_gist', 'create_issue',
  'create_or_update_file', 'create_pull_request', 'create_pull_request_review', 'create_repository', 'create_repository_ruleset',
  'custom_properties_write', 'delete_automation', 'delete_file', 'delete_pending_pull_request_review', 'delete_repository',
  'discussion_comment_write', 'dismiss_notification', 'fork_repository', 'hide_issue_comment', 'hide_pull_request_review',
  'hide_pull_request_review_comment', 'issue_artifact_write', 'issue_dependency_write', 'issue_write', 'label_write',
  'manage_notification_subscription', 'manage_repository_notification_subscription', 'mark_all_notifications_read', 'merge_pull_request',
  'projects_write', 'pull_request_artifact_write', 'pull_request_review_write', 'push_files', 'remove_issue_comment_reaction',
  'remove_issue_reaction', 'remove_pull_request_review_comment_reaction', 'remove_sub_issue', 'reprioritize_sub_issue',
  'request_copilot_review', 'request_pull_request_reviewers', 'resolve_review_thread', 'run_automation', 'set_issue_fields',
  'star_repository', 'sub_issue_write', 'submit_pending_pull_request_review', 'unhide_issue_comment', 'unhide_pull_request_review',
  'unhide_pull_request_review_comment', 'unresolve_review_thread', 'unstar_repository', 'update_automation', 'update_code_scanning_alert',
  'update_dependabot_alert', 'update_gist', 'update_issue_assignees', 'update_issue_body', 'update_issue_comment', 'update_issue_labels',
  'update_issue_milestone', 'update_issue_state', 'update_issue_title', 'update_issue_type', 'update_pull_request',
  'update_pull_request_body', 'update_pull_request_branch', 'update_pull_request_draft_state', 'update_pull_request_state',
  'update_pull_request_title', 'update_secret_scanning_alert',
];

/* Every known Linear or GitHub write. A server's name says neither which
   server it is nor which version it runs, so each server gets the rule for
   every name. */
export const LINEAR_GITHUB_WRITE_TOOLS: readonly string[] = [...new Set([...LINEAR_WRITE_TOOLS, ...GITHUB_WRITE_TOOLS])].sort();

/* The oldest Claude Code that takes a hook's onFailure, which the read gate
   and the send gate need so that a gate that fails or times out blocks the
   call (code.claude.com/docs/en/hooks, "Block the action when a hook
   fails"). An agent on an older or unread version gets a rule for every tool
   of those servers, as a bypassPermissions start does, in place of the read
   gate, and a deny rule in place of the send gate. */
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
   each as the words after `gh`. `gh stack` is GitHub's own extension for
   stacked pull requests (github/gh-stack 0.3.0), whose other commands change
   only this machine. So does `gh stack alias`, but it asks, since it
   installs a `gs` command that forwards to `gh stack`, which no rule sees.
   `gh event listen` isn't here: it also makes a subscription, but the user's
   own, which reaches nobody else and ends after 24 hours, so an agent that
   waits on a pull request doesn't ask. */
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
  ['event', 'subscription', 'create'], ['event', 'subscription', 'delete'],
  ['stack', 'submit'], ['stack', 'push'], ['stack', 'sync'], ['stack', 'merge'], ['stack', 'link'], ['stack', 'unstack'], ['stack', 'delete'],
  ['stack', 'alias'],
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

/* The ask list where the read gate doesn't go in (readGateApplies()): every
   tool of the user's Linear or GitHub MCP servers and of claude.ai's Linear
   and GitHub connectors asks, reads included, and so does each of
   ANY_CONNECTOR_WRITE_TOOLS on every other connector. */
export function buildAskRules(linearOrGitHubToolServers: readonly string[]): string[] {
  const servers = toolServers(linearOrGitHubToolServers).map((server) => `mcp__${server}__*`);
  const rules = [
    ...COWORK_WRITE_TOOL_RULES, ...CLAUDE_AI_CONNECTOR_RULES, ...ANY_CONNECTOR_WRITE_RULES, ...servers,
    ...commandRules('git', ['push']), ...ghAskRules(),
  ];
  return [...new Set(rules)];
}

/* The first words a write may start with that no write in Linear's 29 Dec
   2026 list does. Some of GitHub's writes start with one, such as Hide, Push
   and Star. */
const OTHER_WRITE_VERBS: readonly string[] = [
  'Approve', 'Archive', 'Assign', 'Attach', 'Cancel', 'Close', 'Comment', 'Contact', 'Convert', 'Copy', 'Disable', 'Dismiss',
  'Duplicate', 'Fork', 'Hide', 'Import', 'Invite', 'Link', 'Lock', 'Manage', 'Mark', 'Move', 'Publish', 'Push', 'Rename', 'Reopen',
  'Replace', 'Report', 'Reprioritize', 'Request', 'Revert', 'Revoke', 'Send', 'Star', 'Start', 'Subscribe', 'Sync', 'Transfer',
  'Trigger', 'Unarchive', 'Unassign', 'Unhide', 'Unlink', 'Unlock', 'Unpin', 'Unresolve', 'Unshare', 'Unstar', 'Unsubscribe',
  'Upload', 'Write',
];
const WRITE_VERBS: readonly string[] = [...LINEAR_WRITE_VERBS, ...OTHER_WRITE_VERBS];

/* The tools the write rules name on each server: every tool that starts with
   a write verb, in either way of naming (`CreateIssue`, `create_issue`),
   every tool that ends in `_write`, as many of GitHub's do, and each known
   write that does neither. So a write a server adds or renames asks by a
   rule too, not by the read gate alone, when it starts with one of these
   verbs or ends in `_write`. No known read matches one. */
export const SERVER_WRITE_PATTERNS: readonly string[] = [
  ...WRITE_VERBS.flatMap((verb) => [`${verb}*`, `${verb.toLowerCase()}_*`]),
  '*_write',
  ...LINEAR_GITHUB_WRITE_TOOLS.filter((tool) => !tool.endsWith('_write')
    && !WRITE_VERBS.some((verb) => tool.startsWith(`${verb.toLowerCase()}_`))),
];

/* A rule for each of SERVER_WRITE_PATTERNS, on claude.ai's Linear and GitHub
   connectors and on these servers. */
export function serverWriteRules(linearOrGitHubToolServers: readonly string[]): string[] {
  const servers = [...CLAUDE_AI_CONNECTOR_PATTERNS, ...toolServers(linearOrGitHubToolServers)];
  return servers.flatMap((server) => SERVER_WRITE_PATTERNS.map((tool) => `mcp__${server}__${tool}`));
}

/* The ask list beside the read gate: Cowork's writes, each known write of
   the Linear and GitHub servers and connectors, ANY_CONNECTOR_WRITE_TOOLS on
   every other connector, `git push` and gh's writes. Each holds in every
   mode, and the server and connector rules hold where a managed policy keeps
   the gate from running. */
export function writeAskRules(linearOrGitHubToolServers: readonly string[]): string[] {
  const rules = [
    ...COWORK_WRITE_TOOL_RULES, ...serverWriteRules(linearOrGitHubToolServers), ...ANY_CONNECTOR_WRITE_RULES,
    ...commandRules('git', ['push']), ...ghAskRules(),
  ];
  return [...new Set(rules)];
}

/* The read gate, a PreToolUse entry that asks before every tool of
   claude.ai's Linear and GitHub connectors and of these servers, except the
   reads in LINEAR_GITHUB_READ_TOOLS. The matcher holds the whole decision,
   so the command only prints the ask and needs neither the sidecar nor the
   hook shim. Claude Code reads a matcher with any character but letters,
   digits, `_` and `|` as a JavaScript regular expression, and the server
   and tool names hold no character a regular expression reads as special.
   On Claude Code 2.1.351 in auto mode, a hook's ask showed the Terminal's
   dialog and fired PermissionRequest, so the Inbox shows it too; and with
   onFailure "block", a command that failed blocked the call. On 2.1.358 an
   allow rule for the tool didn't lift the ask, while the listed reads ran
   under one, in a default, acceptEdits, dontAsk and auto start alike. */
export function readGate(linearOrGitHubToolServers: readonly string[]): HookMatcher {
  const servers = [CLAUDE_AI_CONNECTOR_NAME, ...toolServers(linearOrGitHubToolServers)];
  const hook: CommandHook = { type: 'command', command: READ_GATE_COMMAND, timeout: READ_GATE_HOOK_TIMEOUT_SECONDS, onFailure: 'block' };
  return {
    matcher: `^mcp__(?:${servers.join('|')})__(?!(?:${LINEAR_GITHUB_READ_TOOLS.join('|')})$).+$`,
    hooks: [hook],
  };
}

/* How a Claude Code agent starts: the mode the launcher works out for it
   (the go's or the relaunch's, else the user's defaultMode), null for Claude
   Code's built-in mode; the `claude --version` read at the go, or null when
   it gave none; and whether anything Cowork can see may keep the launch's
   hooks from running (launchHooksMayBeOff() in permission-keys.ts). */
export interface ClaudeStart {
  readonly mode: string | null;
  readonly claudeVersion: string | null;
  readonly hooksMayBeOff: boolean;
}

/* Whether a PreToolUse gate in the launch's settings.json can hold: the
   Claude Code takes the gate's onFailure, and nothing Cowork can see may turn
   its hooks off. isOlderVersion() comes from the shared module, as
   claudeCodeAtLeast()'s module would bring Electron into the Codex shell
   check, which imports this file. */
export function gateHolds({ claudeVersion, hooksMayBeOff }: Pick<ClaudeStart, 'claudeVersion' | 'hooksMayBeOff'>): boolean {
  return !hooksMayBeOff && claudeVersion !== null && !isOlderVersion(claudeVersion, READ_GATE_CLAUDE_VERSION);
}

/* Whether the read gate takes the place of the Linear and GitHub servers'
   wildcards: the gate can hold (gateHolds()), and the agent doesn't start in
   bypassPermissions, where nothing but these asks would stop a write the
   gate missed. */
export function readGateApplies(start: ClaudeStart): boolean {
  return start.mode !== 'bypassPermissions' && gateHolds(start);
}

/* The Linear and GitHub asks of a Claude Code agent's settings.json. */
export interface ClaudeAsks {
  /* settings.json's permissions.ask. */
  readonly rules: readonly string[];
  /* The read gate's PreToolUse entry, present exactly when `rules` holds the
     Linear and GitHub servers' write rules in place of a rule for every tool
     of theirs. */
  readonly readGate: HookMatcher | null;
}

/* The asks for an agent whose user configured these Linear or GitHub
   servers. Where readGateApplies(), a rule for each known write and the read
   gate. So a read the user allowed with "don't ask again" runs in every mode
   but plan, where Claude Code asks before a tool its server doesn't mark
   read-only, as Linear's doesn't. Auto mode decides the reads after a switch
   to it too, since a running agent keeps its start's asks. Otherwise each of
   their tools asks, as buildAskRules() says. The gate's ask held under every
   mode on Claude Code 2.1.358, bypassPermissions included. */
export function claudeAsks(linearOrGitHubToolServers: readonly string[], start: ClaudeStart): ClaudeAsks {
  if (!readGateApplies(start)) return { rules: buildAskRules(linearOrGitHubToolServers), readGate: null };
  return { rules: writeAskRules(linearOrGitHubToolServers), readGate: readGate(linearOrGitHubToolServers) };
}
