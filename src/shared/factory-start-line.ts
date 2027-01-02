import { TRAY_CODEX_TAB_PROMPT_MAX_BYTES, type StartHarness } from './factory-contract';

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
export const LONE_SURROGATE = /\p{Cs}/u;

/* A terminal tab's start line is one argument of its CLI, so it takes the
   limit a Codex reopen's prompt has. */
export function isLongStartLine(startLine: string): boolean {
  return new TextEncoder().encode(startLine).length > TRAY_CODEX_TAB_PROMPT_MAX_BYTES;
}

export function isRefusedStartLine(startLine: string): boolean {
  if (startLine.trim() === '') return true;
  if (startLine.includes('\0') || LONE_SURROGATE.test(startLine) || isLongStartLine(startLine)) return true;
  return REFUSED_START_LINES.has(startLine) || REFUSED_START_LINES.has(startLine.trim());
}

/* Codex 0.175.0's TUI runs a first prompt that starts with `!` as a shell
   command, so the model never gets it and the go is spent. A line whose
   first character past any whitespace is `!` is refused, and cowork-server
   refuses the same hand-off answer with 422 codex_start_line_shell. */
export function isRefusedCodexStartLine(startLine: string): boolean {
  return startLine.trim() === '' || startLine.includes('\0') || LONE_SURROGATE.test(startLine)
    || isLongStartLine(startLine) || startLine.trimStart().startsWith('!');
}

/* The Engine create contract and the hand-off answer count Unicode code
   points. Each hosted harness refuses its own lines: Claude Code its command
   and flag words, a Codex tab a leading `!`, and both a line too long for
   one argument. */
export function validHandoffStartLine(value: string, harness: StartHarness): boolean {
  if (!value.trim() || value.includes('\0') || LONE_SURROGATE.test(value)) return false;
  if (value.length > 200_000 && Array.from(value).length > 200_000) return false;
  if (harness === 'codex_tab') return !isRefusedCodexStartLine(value);
  return harness !== 'claude_code' || !isRefusedStartLine(value);
}

/* The sidecar's own opening words of a proposal's start line on each harness
   its card can pick (Proposal.start_line_heads in cowork-server's
   cowork/factory/ask_records.py). They name the agent's skills only where
   they reach, so a Codex tab's words name none. */
export type StartLineHeads = Readonly<Partial<Record<StartHarness, string>>>;

/* `line`, shown for harness `from`, as the line for harness `to`: when it
   still opens with the sidecar's words for `from`, those words give way to
   the words for `to`, and the rest, a note or the user's edit, stays. A line
   whose opening the user rewrote stays as written. cowork-server's
   start_line_for_harness (cowork/factory/handoffs.py) applies the same rule
   to a line sent for the proposal's harness, so the line the card sends is
   the line the go records. */
export function startLineForHarness(line: string, heads: StartLineHeads | undefined, from: StartHarness, to: StartHarness): string {
  const shown = heads?.[from];
  const picked = heads?.[to];
  if (shown === undefined || picked === undefined || !line.startsWith(shown)) return line;
  return picked + line.slice(shown.length);
}
