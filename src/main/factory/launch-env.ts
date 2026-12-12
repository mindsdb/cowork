/*
 * The environment of a Claude Code agent's tab: what `claude` runs with in
 * its pty, and what the CLI check and `claude --version` run with before it.
 *
 * On a good read of the login shell (readLoginShellEnv() in
 * login-shell-env.ts), it is that shell's whole environment. The read starts
 * the shell from a few of macOS's own variables, so everything else in it
 * comes from the user's startup files, a provider key the user exports there
 * included, and nothing comes from what this app was launched with.
 *
 * On a failed read, it is this app's own environment with ~/.local/bin first
 * on PATH, where Claude Code's installer puts `claude`. That environment
 * holds whatever launched the app, so its ANTHROPIC_ and OPENAI_ variables go:
 * a parent process, such as another Cowork's Claude Code tab, can have set
 * them, and none of them is a startup file's. UV_TOOL_DIR and UV_TOOL_BIN_DIR
 * go too, since applyChannelUvIsolation() in uv-paths.ts sets them in this
 * app for its own uv.
 *
 * Either way, Cowork's own variables then go, as for every Claude Code launch
 * (sanitizedParentEnv() with forClaudeCode in agent-env.ts): the COWORK_ and
 * MINDSHUB_ families, a factory dev run's launch values, what a parent Claude
 * Code session sets on its children, and any value that carries a MindsHub
 * credential. So do PWD, OLDPWD, SHLVL and `_`, which describe the shell that
 * did the read, not the tab, which runs in the agent's worktree.
 *
 * Three variables are added: CLAUDE_CODE_DISABLE_AGENT_VIEW=1, which turns
 * off ←, /background and "Move to background and exit", so the session can't
 * outlive its pty; CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1, which
 * loads the CLAUDE.md files of each folder passed with --add-dir: the other
 * repositories' worktrees and the Project's extra folders; and
 * CLAUDE_CODE_FORCE_SYNC_OUTPUT=1, which has Claude Code open and close
 * each frame it draws with synchronized output's start and end, so the pty
 * host reads its mirror only between frames (pty-host-screen.ts). Claude
 * Code 2.1.337 frames its draws on its own only for a terminal it knows by
 * TERM_PROGRAM, TERM or a terminal's own variable, and a tab's environment
 * names none: the login shell starts without them, and the tab's TERM is
 * xterm-256color. It ignores the switch while TMUX is set.
 *
 * The result holds the user's own credentials. It stays in desktop main's
 * memory: nothing here logs it, stores it or sends it to the window.
 */

import { delimiter, isAbsolute, normalize } from 'path';
import { sanitizedParentEnv } from '../agent-env';
import { getLocalBin } from '../uv-paths';
import type { LoginShellFailure, LoginShellRead } from './login-shell-env';
import { RESERVED_PORT_NAMES } from '../../shared/factory-worktree';

/* The switch the tab sets, and the agent-list poll (agent-list.ts) leaves out. */
export const DISABLE_AGENT_VIEW = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';

export const TAB_ENV_ADDED: Readonly<Record<string, string>> = {
  [DISABLE_AGENT_VIEW]: '1',
  CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
  CLAUDE_CODE_FORCE_SYNC_OUTPUT: '1',
};

/*
 * Claude Code's classic renderer, which keeps the conversation in the
 * terminal's scrollback, where the Terminal's find and prompt jumps reach
 * it. Claude Code starts fullscreen by default for some accounts, and its
 * fullscreen renderer draws on the alternate screen, which keeps no
 * scrollback. A user who sets either renderer variable keeps their pick.
 */
export const CLASSIC_RENDERER: Readonly<Record<string, string>> = { CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN: '1' };
const RENDERER_NAMES = ['CLAUDE_CODE_NO_FLICKER', 'CLAUDE_CODE_DISABLE_ALTERNATE_SCREEN'];

/* The families a fallback environment drops, since only a startup file's
   value is the user's own. */
const FALLBACK_DROPPED_PREFIXES = ['ANTHROPIC_', 'OPENAI_'];
const FALLBACK_DROPPED_NAMES = new Set(['UV_TOOL_DIR', 'UV_TOOL_BIN_DIR']);
const READING_SHELL_NAMES = new Set(['PWD', 'OLDPWD', 'SHLVL', '_']);

export type TabEnv =
  | { readonly source: 'login_shell'; readonly env: Readonly<Record<string, string>> }
  | {
    readonly source: 'fallback';
    readonly env: Readonly<Record<string, string>>;
    readonly failure: LoginShellFailure;
    /* The startup filename and line number, for the warning's Show the error. */
    readonly stderr: string | null;
  };

export interface TabEnvOptions {
  /* This app's own environment, for a failed read. */
  readonly parentEnv?: NodeJS.ProcessEnv;
  /* The folder a failed read puts first on PATH. */
  readonly localBin?: string;
}

/* Windows names ignore case, as in agent-env.ts; factory agents run on macOS,
   where Claude Code reads each name exactly. */
function foldName(name: string): string {
  return process.platform === 'win32' ? name.toUpperCase() : name;
}

function fallbackBase(parent: NodeJS.ProcessEnv, localBin: string): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {};
  let pathKey = 'PATH';
  for (const [key, value] of Object.entries(parent)) {
    const name = foldName(key);
    if (FALLBACK_DROPPED_NAMES.has(name) || FALLBACK_DROPPED_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
    if (name === 'PATH') pathKey = key;
    base[key] = value;
  }
  const inherited = base[pathKey];
  base[pathKey] = inherited ? localBin + delimiter + inherited : localBin;
  return base;
}

function tabValues(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(sanitizedParentEnv(base, { forClaudeCode: true }))) {
    if (value === undefined || READING_SHELL_NAMES.has(foldName(key))) continue;
    if (['HOME', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_PLUGIN_CACHE_DIR'].includes(foldName(key))) {
      if (isAbsolute(value)) env[key] = normalize(value);
    } else {
      env[key] = value;
    }
  }
  const picksRenderer = Object.keys(env).some((key) => RENDERER_NAMES.includes(foldName(key)));
  return { ...env, ...TAB_ENV_ADDED, ...(picksRenderer ? {} : CLASSIC_RENDERER) };
}

/* The terminal claude draws for, as Code mode's terminal sets it. */
export const TERMINAL_ENV: Readonly<Record<string, string>> = { TERM: 'xterm-256color', COLORTERM: 'truecolor' };

export type PortEnv =
  | { readonly ok: true; readonly env: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly name: string };

/* The tab's environment with the agent's ports. A port replaces a value of
   the same name from the user's shell, such as PORT. It never replaces a
   name the agent needs (RESERVED_PORT_NAMES, compared ignoring case as the
   sidecar compares them) or one this module sets, folded as this module
   folds names. */
export function withWorktreePorts(env: Readonly<Record<string, string>>, ports: Readonly<Record<string, number>>): PortEnv {
  const reserved = new Set(RESERVED_PORT_NAMES.map((name) => name.toLowerCase()));
  const ours = new Set([...Object.keys(TAB_ENV_ADDED), ...Object.keys(CLASSIC_RENDERER), ...Object.keys(TERMINAL_ENV)].map(foldName));
  const result: Record<string, string> = { ...env };
  for (const [name, port] of Object.entries(ports)) {
    const folded = foldName(name);
    if (reserved.has(name.toLowerCase()) || ours.has(folded)) return { ok: false, name };
    for (const key of Object.keys(result)) if (foldName(key) === folded) delete result[key];
    result[name] = String(port);
  }
  return { ok: true, env: result };
}

export function buildTabEnv(read: LoginShellRead, options: TabEnvOptions = {}): TabEnv {
  if (read.ok) return { source: 'login_shell', env: tabValues(read.env) };
  const { reason, shell, detail, stderr } = read;
  const base = fallbackBase(options.parentEnv ?? process.env, options.localBin ?? getLocalBin());
  return { source: 'fallback', env: tabValues(base), failure: { reason, shell, detail }, stderr };
}
