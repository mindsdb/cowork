/*
 * The environment desktop main hands a process that runs an agent's or a
 * repository's commands: the embedded Claude Code CLI (coding-terminal.ts),
 * and the git calls in a task's repository (coding-workspace.ts), whose hooks
 * the agent can write. It is this app's own environment minus the families
 * Cowork sets or reads, so whatever the app was launched with for itself
 * stays out of them:
 *
 * - COWORK_*, MINDSHUB_*: this app's and its server's configuration. Dropped
 *   for every such process.
 * - For the Claude Code CLI only (`forClaudeCode`): the names a parent Claude
 *   Code session sets on the processes it starts, so a dev running this app
 *   from inside one doesn't make the embedded CLI a child session, and the
 *   few that would turn off its transcript saving or skip its trust prompt.
 *   Every other CLAUDE_CODE_* name is the user's own setting, such as a
 *   provider, a sign-in token, a gateway workaround or a limit, and reaches
 *   the CLI, since the relaunch runs on the user's own setup.
 *
 * Desktop main sets no OPENAI_* or ANTHROPIC_* variable, so those are the
 * user's own, such as a provider key or a gateway URL, and stay in every
 * process, the Claude Code CLI included. On Windows, variable names are
 * case-insensitive, so every name here matches there whatever the case.
 */

const APP_PREFIXES = ['COWORK_', 'MINDSHUB_'];

/* What the Claude Code launch drops, as Claude Code 2.1.322 reads them:
   - The names its child-environment builder sets on every Bash, PowerShell
     and Monitor tool process, hook and status line: CLAUDECODE through
     TRACEPARENT. An inherited CLAUDE_CODE_CHILD_SESSION turns off transcript
     saving, which the next relaunch resumes from.
   - CLAUDE_CODE_CHROME_MCP_ORG_DENIED, which it sets on the MCP servers it
     starts, and which turns off the Chrome tools in a session that inherits it.
   - CLAUDE_CODE_ENTRYPOINT, which the IDE extensions, the desktop app and the
     Agent SDK set on the claude they start, so the relaunch would report and
     behave as that client; and CLAUDE_CODE_SSE_PORT, which an IDE's terminal
     sets, so the relaunch would connect to that IDE.
   - Every *_FILE_DESCRIPTOR name, such as CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR:
     a descriptor number names a file open in the process that was given it,
     and the relaunched claude inherits no such descriptor.
   - CLAUDE_CODE_SANDBOXED, which trusts every folder without asking, and
     the two a background session's launcher sets: CLAUDE_CODE_SESSION_KIND,
     which runs claude as a background session that never shows the trust
     prompt, and CLAUDE_BG_WORKSPACE_TRUSTED, which then trusts the home
     folder without asking. */
const CLAUDE_CODE_DROPPED = new Set([
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'AI_AGENT',
  'TRACEPARENT',
  'CLAUDE_CODE_CHROME_MCP_ORG_DENIED',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_SSE_PORT',
  'CLAUDE_CODE_SANDBOXED',
  'CLAUDE_CODE_SESSION_KIND',
  'CLAUDE_BG_WORKSPACE_TRUSTED',
]);

const FILE_DESCRIPTOR_SUFFIX = '_FILE_DESCRIPTOR';

export interface AgentEnvOptions {
  /* For the embedded Claude Code CLI: also drop what a parent Claude Code
     session sets on its children, and what would turn off transcript saving
     or skip the trust prompt. */
  readonly forClaudeCode?: boolean;
}

export function sanitizedParentEnv(parent: NodeJS.ProcessEnv = process.env, options: AgentEnvOptions = {}): NodeJS.ProcessEnv {
  const forClaudeCode = options.forClaudeCode === true;
  const caseInsensitive = process.platform === 'win32';
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(parent)) {
    const name = caseInsensitive ? key.toUpperCase() : key;
    if (APP_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (forClaudeCode && (CLAUDE_CODE_DROPPED.has(name) || name.endsWith(FILE_DESCRIPTOR_SUFFIX))) continue;
    clean[key] = value;
  }
  return clean;
}
