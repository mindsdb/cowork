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
 * - AGENT_DROPPED_FACTORY_ENV_NAMES (factory-env.ts): a factory dev run's own
 *   launch values. Dropped for every such process.
 * - For the Claude Code CLI only (`forClaudeCode`): the names a parent Claude
 *   Code session sets on the processes it starts, so a dev running this app
 *   from inside one doesn't make the embedded CLI a child session, and the
 *   few that would turn off its transcript saving or skip its trust prompt.
 *   Every other CLAUDE_CODE_* name is the user's own setting, such as a
 *   provider, a sign-in token, a gateway workaround or a limit, and reaches
 *   the CLI, since the relaunch runs on the user's own setup.
 *
 * For the Claude Code CLI only, every variable whose value carries a MindsHub
 * account credential, an mdb_ API key or a MindsDB sign-in token, goes as a
 * whole, even when the credential sits inside a structured value such as a
 * JSON object or a header. A git call keeps such values. On the user's
 * sign-in, Claude keeps the user's own provider settings, and
 * coding-terminal.ts supplies explicit provider settings for MindsHub-backed
 * sessions. Windows variable names ignore case.
 */

import { decodeJwtPayload } from './jwt';
import { AGENT_DROPPED_FACTORY_ENV_NAMES, withoutEnvNames } from './factory-env';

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
     folder without asking.
   - What Claude Code 2.1.336 also sets on its children about itself: the
     parent session's message socket and the token that speaks as it
     (CLAUDE_CODE_MESSAGING_SOCKET and CLAUDE_CODE_MESSAGING_TOKEN), its own
     binary (CLAUDE_CODE_EXECPATH) and its children's notes folder
     (CLAUDE_CODE_CHILD_NOTES_DIR). */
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
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_CHILD_NOTES_DIR',
]);

const FILE_DESCRIPTOR_SUFFIX = '_FILE_DESCRIPTOR';

/* An API key as auth issues it through rest_framework_api_key's default
   KeyGenerator: "mdb_", an 8-character prefix, a dot and a 32-character
   secret. The match asks for at least 16 secret characters, and no letter or
   digit right before "mdb_", so a path such as ~/tools/cmdb_cli or a name
   such as imdb_reviews or mdb_analytics keeps its variable. */
const MINDSHUB_API_KEY_SHAPE = /(?<![A-Za-z0-9])mdb_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16,}/;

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
    if (forClaudeCode && value) {
      // Shell launchers may embed a bearer in a JSON variable or a header.
      if (MINDSHUB_API_KEY_SHAPE.test(value)) continue;
      const jwts = value.match(/eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g);
      if (jwts?.some((token) => {
        const issuer = decodeJwtPayload(token)?.iss;
        return typeof issuer === 'string' && issuer.endsWith('/realms/mindsdb');
      })) continue;
    }
    clean[key] = value;
  }
  return withoutEnvNames(clean, AGENT_DROPPED_FACTORY_ENV_NAMES);
}
