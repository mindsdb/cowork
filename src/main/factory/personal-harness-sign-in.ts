import { execFile } from 'child_process';
import { homedir } from 'os';
import type { HarnessSignInState, PersonalHarness } from '../../shared/factory-cli';
import { findOnTabPath } from './claude-cli';
import { buildTabEnv } from './launch-env';
import { readLoginShellEnv } from './login-shell-env';
import { runHarnessLoginInTerminal, showHarnessLoginTerminal } from './harness-login-terminal';

const STATUS_TIMEOUT_MS = 3000;
const STATUS_BYTES = 64 * 1024;

type PersonalCli = { file: string; env: Readonly<Record<string, string>> };

/* Normal shell reads already coalesce in readLoginShellEnv. A fresh read
   bypasses its cache, so share the one in flight when both CLIs need it. */
let refreshingShell: ReturnType<typeof readLoginShellEnv> | undefined;
function freshPersonalShell(): ReturnType<typeof readLoginShellEnv> {
  refreshingShell ??= readLoginShellEnv({ fresh: true }).finally(() => { refreshingShell = undefined; });
  return refreshingShell;
}

/* A failed shell read permits a fallback for an agent launch. It cannot
   establish the user's personal CLI profile for an account check or sign-in. */
async function personalCli(harness: PersonalHarness, fresh: boolean): Promise<PersonalCli | null> {
  const shell = fresh ? await freshPersonalShell() : await readLoginShellEnv({ fresh: false });
  if (!shell.ok) return null;
  const { env } = buildTabEnv(shell);
  const file = findOnTabPath(harness === 'claudeOwn' ? 'claude' : 'codex', env);
  if (file) return { file, env };
  return fresh ? null : personalCli(harness, true);
}

/* Claude prints JSON; an unsupported command or failed config read can exit
   1 too. Only its explicit negative answer is a reason to offer Sign in. */
function claudeState(code: number, stdout: string): HarnessSignInState {
  try {
    const status: unknown = JSON.parse(stdout);
    if (!status || typeof status !== 'object' || !('authMethod' in status)) return 'unknown';
    if (code === 1 && status.authMethod === 'none' && (!('loggedIn' in status) || status.loggedIn === false)) {
      return 'signed_out';
    }
    if (code === 0 && typeof status.authMethod === 'string' &&
      ['claude.ai', 'oauth_token', 'api_key', 'api_key_helper', 'third_party'].includes(status.authMethod) &&
      (!('loggedIn' in status) || status.loggedIn === true)) return 'signed_in';
  } catch { /* A partial or unrecognized reply gives no sign-in state. */ }
  return 'unknown';
}

const CODEX_LOGIN_METHODS = new Set([
  'Logged in using ChatGPT', 'Logged in using access token', 'Logged in using personal access token',
  'Logged in using Amazon Bedrock API key', 'Logged in using Amazon Bedrock AWS access keys',
]);

/* Codex 0.173 through 0.179 prints its login status on stderr. The API-key
   response masks all but eight leading and five trailing characters. A
   workload identity may also carry private names and IDs. Inspect their
   shapes only; nothing from these responses is interpolated into a result. */
const CODEX_API_KEY_REPLY = /^API key configured - (?:\*\*\*|\S{8}\*\*\*\S{5})\nAuthentication is checked when you send a request\.$/;
// Earlier releases print the masked key on a single line.
const CODEX_LEGACY_API_KEY_REPLY = /^Logged in using an API key - (?:\*\*\*|\S{8}\*\*\*\S{5})$/;
const CODEX_WORKLOAD_REPLY = /^Logged in using workload identity(?:\n(?:ChatGPT principal ID: [^\n]+\nWorkspace ID: [^\n]+(?:\nAccount email: [^\n]+)?|API service account ID: [^\n]+\nAPI project ID: [^\n]+))?$/;

function codexState(code: number, stderr: string): HarnessSignInState {
  // Arg0 can warn before a valid status if the CLI cannot create its PATH aliases.
  const reply = stderr.trim().replace(/\r\n/g, '\n').replace(/^WARNING: proceeding, even though we could not (?:create PATH aliases|update PATH): [^\n]+\n/, '');
  if (code === 1 && reply === 'Not logged in') return 'signed_out';
  if (code !== 0) return 'unknown';
  const recognized = CODEX_LOGIN_METHODS.has(reply) || CODEX_API_KEY_REPLY.test(reply)
    || CODEX_LEGACY_API_KEY_REPLY.test(reply) || CODEX_WORKLOAD_REPLY.test(reply);
  return recognized ? 'signed_in' : 'unknown';
}

function readStatus(harness: PersonalHarness, cli: PersonalCli): Promise<HarnessSignInState> {
  return new Promise((resolve) => {
    const claude = harness === 'claudeOwn';
    const child = execFile(
      cli.file, claude ? ['auth', 'status'] : ['login', 'status'],
      { cwd: homedir(), env: cli.env, timeout: STATUS_TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: STATUS_BYTES, encoding: 'utf8' },
      (error, stdout, stderr) => {
        if (error && (error.killed || error.signal || error.code !== 1)) return resolve('unknown');
        const code = error ? 1 : 0;
        resolve(claude ? claudeState(code, stdout) : codexState(code, stderr));
      },
    );
    child.stdin?.end();
  });
}

export async function readPersonalHarnessSignIn(harness: PersonalHarness): Promise<HarnessSignInState> {
  try {
    const cli = await personalCli(harness, false);
    return cli ? await readStatus(harness, cli) : 'unknown';
  } catch {
    // execFile errors can include both streams. Nothing from them crosses IPC or goes to logs.
    return 'unknown';
  }
}

const signingIn = new Map<PersonalHarness, Promise<boolean>>();

async function signIn(harness: PersonalHarness): Promise<boolean> {
  const cli = await personalCli(harness, true);
  if (!cli) return false;
  const state = await readStatus(harness, cli);
  // Codex can clear an existing login before it opens its browser.
  if (state !== 'signed_out') return state === 'signed_in';
  const args = harness === 'claudeOwn' ? ['auth', 'login'] : ['login'];
  return runHarnessLoginInTerminal(harness, cli.file, args, cli.env);
}

/* Several windows may open the menu. Keep one attempt per CLI until the
   interactive vendor process finishes (including cancellation or failure).
   Its window or tab can sit behind others, so a repeat click brings it
   forward. */
export function openPersonalHarnessSignIn(harness: PersonalHarness): Promise<boolean> {
  const pending = signingIn.get(harness);
  if (pending) {
    void showHarnessLoginTerminal(harness).catch(() => { /* The pending login goes on without the nudge. */ });
    return pending;
  }
  const attempt = signIn(harness).catch(() => false).finally(() => signingIn.delete(harness));
  signingIn.set(harness, attempt);
  return attempt;
}
