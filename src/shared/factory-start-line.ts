/*
 * Every word claude 2.1.335 runs as something other than a session when it is
 * the first operand:
 * - the Commands of `claude --help`, with their aliases (plugin|plugins,
 *   stop|kill, update|upgrade);
 * - the hidden commands its bundle registers on the root program
 *   (`.command(name, {hidden: true})`) and the alias `rc`;
 * - `help`, the help command commander adds;
 * - the bundle's FAST_PATH_ONLY_VERBS (daemon, remote, sync, bridge,
 *   self-hosted-runner, self-hosted-agent-proxy), which its isCommandWord
 *   check counts as command words beside the registered ones.
 */
export const CLAUDE_COMMAND_WORDS: readonly string[] = [
  'agents', 'attach', 'auth', 'auto-mode', 'doctor', 'gateway', 'import', 'install', 'logs', 'mcp',
  'plugin', 'plugins', 'purge', 'respawn', 'rm', 'setup-token', 'stop', 'kill', 'ultrareview',
  'update', 'upgrade',
  'remote-control', 'rc', 'remote-control-only-plugins', 'sandbox', 'import-conversations', 'edit-hook',
  'project', 'workspace-trust', 'worktree-hook', 'edit-permission-rules', 'edit-memory-settings',
  'edit-skill-overrides', 'edit-sandbox-settings', 'edit-chrome-settings', 'design-login',
  'help',
  'daemon', 'remote', 'sync', 'bridge', 'self-hosted-runner', 'self-hosted-agent-proxy',
];

/* Flags claude 2.1.335 reads with process.argv.includes(), past `--` too,
   so a start line of exactly one of them changes the session: re-ask every
   folder's trust, turn logged errors fatal, or turn on agent teams. Other
   such scans in that build only gate telemetry or nothing, and
   --dangerously-skip-permissions there only refuses a runner feature, so a
   start line of that text stays a prompt. */
export const CLAUDE_ARGV_FLAG_WORDS: readonly string[] = ['--ignore-persisted-trust', '--hard-fail', '--agent-teams'];

const REFUSED_START_LINES: ReadonlySet<string> = new Set([...CLAUDE_COMMAND_WORDS, ...CLAUDE_ARGV_FLAG_WORDS]);

/* A lone surrogate can't be encoded as UTF-8, so the start line would not
   arrive as written. */
const LONE_SURROGATE = /\p{Cs}/u;

export function isRefusedStartLine(startLine: string): boolean {
  if (startLine.trim() === '') return true;
  if (startLine.includes('\0') || LONE_SURROGATE.test(startLine)) return true;
  return REFUSED_START_LINES.has(startLine) || REFUSED_START_LINES.has(startLine.trim());
}

/* The Engine create contract and the hand-off answer count Unicode code points. */
export function validHandoffStartLine(value: string, engine: boolean): boolean {
  if (!value.trim() || value.includes('\0') || LONE_SURROGATE.test(value)) return false;
  if (value.length > 200_000 && Array.from(value).length > 200_000) return false;
  return engine || !isRefusedStartLine(value);
}
