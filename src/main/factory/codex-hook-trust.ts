/*
 * Whether the user's Codex trusts Cowork's hooks, as Codex itself answers
 * it. Codex 0.175.0 runs no hook the user hasn't trusted, and its "Hooks
 * need review" prompt at each start lets the user go on without the trust.
 * A Codex tab whose hooks Codex doesn't trust runs no shell check
 * (codex-shell-check.ts), so a git push or gh write the prefix rules can't
 * see runs with no ask. So before each Codex start, Cowork asks: a go opens
 * the trust step when the hooks aren't trusted, the trust step's Start or
 * Resume waits for the trust, and a restore, Resume or reopen opens the
 * trust step first (relaunchAgent() in launcher.ts).
 *
 * It asks `codex app-server`'s `hooks/list`, passing the launch's hook
 * definitions (codexHookDefinitions() in codex-args.ts) as the same `-c`
 * overrides, in the tab's environment. Codex lists each hook with the
 * trust it works out from the hook's hash and the `hooks.state` table the
 * user's config.toml keeps: trusted, untrusted or modified. Cowork's hooks
 * are the ones from the session flags, since only Cowork passes hooks with
 * `-c`. They are trusted when each is trusted and enabled, and the shell
 * check is among them. An answer that lists no shell check of Cowork's is
 * `not_listed`: Codex's hooks are turned off (`[features] hooks = false`)
 * or Codex didn't load the session flags' hooks, and no trust turns them
 * on.
 *
 * A read that fails, times out, or gets an answer of another shape is
 * `unread`. The caller treats each answer but `trusted` as untrusted: it
 * never starts an agent whose shell check it can't vouch for.
 */

import { spawn } from 'node:child_process';
import { codexHookDefinitions, codexShellHookCommand } from './codex-args';
import { CODEX_SHELL_TOOL } from './codex-shell-check';

export type CodexHookTrust = 'trusted' | 'untrusted' | 'not_listed' | 'unread';

export interface CodexHookTrustRequest {
  /* The tab's `codex`. */
  readonly codexPath: string;
  /* The tab's environment, so the read takes the Codex home the tab does. */
  readonly env: Readonly<Record<string, string>>;
  readonly accountHome: string;
}

const HOOK_TRUST_TIMEOUT_MS = 15_000;
/* The answer lists every hook of every layer; a few KB each. */
const HOOK_TRUST_OUTPUT_BYTES = 4 * 1024 * 1024;
const INITIALIZE_ID = 1;
const HOOKS_LIST_ID = 2;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The fields of a `hooks/list` hook (HookMetadata in Codex 0.175.0's
   app-server schema) the trust reads. */
interface ListedHook {
  readonly source: string;
  readonly eventName: string;
  readonly matcher: string | null;
  readonly handlerType: string;
  readonly command: string | null;
  readonly trustStatus: string;
  readonly enabled: boolean;
}

function listedHook(value: unknown): ListedHook | null {
  if (!isRecord(value)) return null;
  const { source, eventName, matcher, handlerType, command, trustStatus, enabled } = value;
  if (typeof source !== 'string' || typeof eventName !== 'string' || typeof handlerType !== 'string'
    || typeof trustStatus !== 'string' || typeof enabled !== 'boolean') return null;
  return {
    source, eventName, handlerType, trustStatus, enabled,
    matcher: typeof matcher === 'string' ? matcher : null,
    command: typeof command === 'string' ? command : null,
  };
}

/* The trust a `hooks/list` result gives Cowork's hooks, with
   `shellCommand` the shell check's hook command. */
export function hookTrustFromList(result: unknown, shellCommand: string): CodexHookTrust {
  if (!isRecord(result) || !Array.isArray(result.data)) return 'unread';
  const hooks: ListedHook[] = [];
  for (const entry of result.data) {
    if (!isRecord(entry) || !Array.isArray(entry.hooks)) return 'unread';
    for (const value of entry.hooks) {
      const hook = listedHook(value);
      if (hook === null) return 'unread';
      if (hook.source === 'sessionFlags') hooks.push(hook);
    }
  }
  const shellCheck = hooks.some((hook) => hook.eventName === 'preToolUse' && hook.matcher === `^${CODEX_SHELL_TOOL}$`
    && hook.handlerType === 'command' && hook.command === shellCommand);
  if (!shellCheck) return 'not_listed';
  return hooks.every((hook) => hook.trustStatus === 'trusted' && hook.enabled) ? 'trusted' : 'untrusted';
}

/* Asks the tab's Codex whether it trusts Cowork's hooks. */
export async function readCodexHookTrust(request: CodexHookTrustRequest, timeoutMs = HOOK_TRUST_TIMEOUT_MS): Promise<CodexHookTrust> {
  const listed = await listCodexHooks(request, timeoutMs);
  return listed === null ? 'unread' : hookTrustFromList(listed, codexShellHookCommand(request.accountHome));
}

/* The `hooks/list` result the tab's Codex gives with the launch's hook
   definitions, or null when it gives none in time. It runs in the Cowork
   home, a folder Cowork owns: the session flags' hooks and their trust
   don't depend on the folder. The live test passes a launch's whole set of
   `-c` overrides as `overrides`, to check that the rest leave each hook's
   hash as the definitions alone give it. */
export function listCodexHooks(request: CodexHookTrustRequest, timeoutMs = HOOK_TRUST_TIMEOUT_MS,
  overrides: readonly string[] = codexHookDefinitions(request.accountHome)): Promise<unknown> {
  const folder = request.accountHome;
  return new Promise((resolve) => {
    const child = spawn(request.codexPath, ['app-server', ...overrides], {
      cwd: folder, env: { ...request.env }, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let settled = false;
    const finish = (result: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdin.destroy();
      child.kill('SIGKILL');
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const send = (message: Record<string, unknown>): void => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
    };
    /* A spawn that fails, a pipe that breaks, or an exit before the answer. */
    child.on('error', () => finish(null));
    child.on('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    let buffered = '';
    let read = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      read += chunk.length;
      if (read > HOOK_TRUST_OUTPUT_BYTES) {
        finish(null);
        return;
      }
      buffered += chunk;
      let newline = buffered.indexOf('\n');
      while (newline >= 0 && !settled) {
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf('\n');
        let message: unknown;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(message)) continue;
        if (message.id === INITIALIZE_ID) {
          if (message.error !== undefined) finish(null);
          else {
            send({ method: 'initialized' });
            send({ id: HOOKS_LIST_ID, method: 'hooks/list', params: { cwds: [folder] } });
          }
        } else if (message.id === HOOKS_LIST_ID) {
          finish(message.error === undefined && message.result !== undefined ? message.result : null);
        }
      }
    });
    send({ id: INITIALIZE_ID, method: 'initialize', params: { clientInfo: { name: 'cowork', version: '1' } } });
  });
}
