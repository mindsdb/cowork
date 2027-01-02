/* Shared by the desktop relay, the checkout CLI, and the packaged Factory hook. */
import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { type IncomingMessage, request } from 'node:http';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { type Readable } from 'node:stream';
import { MAX_HOOK_BYTES, SEND_GATE_PATH, SESSION_TOKENS_FILE, type SendGateAnswer, type SendGateQuestion } from '../../shared/factory-contract';
import { promptHead } from './screen-skeleton';
import type { SendGateFolders, SendVerdict } from './send-gate';

// Wire contract shared with the sidecar's private Factory listener.
const HOOK_ROUTE = '/api/v1/factory/hooks';
const HOOK_TOKEN_HEADER = 'X-Cowork-Hook-Token';
export { MAX_HOOK_BYTES };
const UNIX_PATH_LIMIT_BYTES = 104;

function privateDirectory(path: string): boolean {
  const dir = lstatSync(path);
  return dir.isDirectory() && dir.uid === process.getuid?.() && (dir.mode & 0o077) === 0;
}

// Read through the checked descriptor. In particular, opening a FIFO in place
// of the file must not leave the CLI waiting past the hook's deadline.
function privateFile(path: string, maxBytes: number): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 || stat.size > maxBytes) {
      throw new Error('Invalid hook configuration file');
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

export function factoryHookSocket(factory: string): string {
  if (!privateDirectory(factory)) throw new Error('Invalid Factory directory');
  let path = join(factory, 'cowork.sock');
  if (Buffer.byteLength(path) >= UNIX_PATH_LIMIT_BYTES) {
    const pointer = privateFile(join(factory, 'cowork.sock.path'), 4096);
    path = pointer.replace(/\n$/, '');
    if (!isAbsolute(path) || path.includes('\n') || Buffer.byteLength(path) >= UNIX_PATH_LIMIT_BYTES || !privateDirectory(dirname(path))) {
      throw new Error('Invalid Factory socket location');
    }
  }
  const socket = lstatSync(path);
  if (!socket.isSocket() || socket.uid !== process.getuid?.()) throw new Error('Invalid Factory socket');
  return path;
}

/* Reads `stream` up to MAX_HOOK_BYTES and throws past it. With `drain`, it
   first reads the rest to the end and keeps none of it: Codex writes a hook's
   whole input to its stdin, and a reader that stops early leaves that write
   to fail on a closed pipe, which Codex 0.175.0 reports as "failed to write
   hook stdin". The caller's stdin timer still ends the read. */
async function readBounded(stream: Readable, drain = false): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const piece of stream) {
    const chunk = Buffer.isBuffer(piece) ? piece : Buffer.from(piece);
    size += chunk.length;
    if (size <= MAX_HOOK_BYTES) chunks.push(chunk);
    else if (!drain) throw new Error('Hook exceeds size limit');
  }
  if (size > MAX_HOOK_BYTES) throw new Error('Hook exceeds size limit');
  return Buffer.concat(chunks, size);
}

interface HookInput {
  hook_event_name?: unknown;
  notification_type?: unknown;
  source?: unknown;
  reason?: unknown;
  via?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
  tool_use_id?: unknown;
  agent_id?: unknown;
  permission_mode?: unknown;
  prompt?: unknown;
}

/* What desktop main's relay hands its hook tap: the hook's event, a
   Notification's type, an Interrupt's source, reason and via (Claude Code
   2.1.337 sends `user`, `session` or `system`; `stop`, `permission_denied`,
   `rewind` or `other`; and `terminal` or `client`, or leaves via out), a
   SessionStart's source (`startup`, `resume`, `clear` or `compact`), the
   tool a PreToolUse or PermissionRequest names, the tool_use_id a
   PreToolUse, PermissionRequest, PostToolUse, PostToolUseFailure or
   PermissionDenied names (Claude Code 2.1.337's PermissionRequest names
   none), the tool call a PreToolUse, PermissionRequest, PostToolUse or
   PostToolUseFailure is about (toolCallOf), and the subagent or teammate
   whose hook it is (null for the main thread's). A UserPromptSubmit carries no source, so the tap
   reads none from it. Each is null when the hook's input doesn't carry it
   as a string, and toolUseId is null for an empty one too. */
export interface ClaudeHookSeen {
  readonly event: string;
  readonly notificationType: string | null;
  readonly source: string | null;
  readonly reason: string | null;
  readonly via: string | null;
  readonly toolName: string | null;
  readonly toolUseId: string | null;
  readonly toolCall: string | null;
  readonly agentId: string | null;
  /* The permission mode the hook names, or null for one that names none, as
     Claude Code's SessionStart does. */
  readonly permissionMode: string | null;
  /* When the hook's client started, in epoch milliseconds on the machine's
     wall clock: the same time its posted body's `started_at` names. */
  readonly startedAt: number;
  /* A UserPromptSubmit's prompt's first line as the restore watch matches
     it (screen-skeleton.ts's promptHead), and null for any other hook. It
     stays in desktop main's memory. */
  readonly promptHead: string | null;
  /* Whether a UserPromptSubmit's prompt starts as another session's message
     does (PEER_PROMPT_START), and false for any other hook. */
  readonly peerPrompt: boolean;
}

/* How a prompt starts that Claude Code 2.1.355 puts to the agent for another
   session's message, or for its own notice about one, after any leading
   whitespace. cowork-server's cowork/factory/peer_sends.py tells such a
   prompt from the user's by the same rule. */
const PEER_PROMPT_START = /^\s*(?:<cross-session-message[\s>]|\[Cross-session (?:delivery|idle) notice\])/u;

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The body posted for a hook: its input with `started_at`, the ISO time the
   relay started for it on the machine's wall clock, which desktop main's own
   times share, ahead of the input's own fields, which go as they came. An
   input that carries a `started_at` of its own goes re-serialized with the
   relay's in its place. A body the field would take over MAX_HOOK_BYTES, the
   sidecar's cap too, goes as it came, since the sidecar reads a hook with no
   `started_at`. The input is a JSON object with a `hook_event_name`, so the
   field always goes ahead of another. */
function postedBody(body: Buffer, input: HookInput, startedAt: string): Buffer {
  const stamped = 'started_at' in input
    ? Buffer.from(JSON.stringify({ ...input, started_at: startedAt }), 'utf8')
    : Buffer.concat([
      body.subarray(0, body.indexOf('{') + 1), Buffer.from(`"started_at":${JSON.stringify(startedAt)},`, 'utf8'),
      body.subarray(body.indexOf('{') + 1),
    ]);
  return stamped.length > MAX_HOOK_BYTES ? body : stamped;
}

/* The hooks that name one tool call by its tool and input. */
const TOOL_CALL_HOOKS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure']);
/* The hooks that may name one tool call by its tool_use_id. */
const TOOL_USE_HOOKS = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PostToolUseFailure', 'PermissionDenied']);
/* The hooks whose tool the tap reads: a PermissionRequest's for its dialog,
   and a PreToolUse's for its pending mark (redirects.ts). */
const TOOL_NAME_HOOKS = new Set(['PreToolUse', 'PermissionRequest']);
/* The tool gate's hooks run locally. PreToolUse can ask before a file read.
   Neither event goes to the sidecar. */
const LOCAL_TOOL_HOOKS = new Set(['PreToolUse', 'PermissionDenied']);

/* The Claude hooks whose answer from the sidecar Claude Code reads on the
   hook's stdout: a PermissionRequest's decision, and a PostToolUse's, which
   stops the agent with `continue: false` and a stopReason after a plan
   approval that restarts it (cowork-server's PostToolUse answer). The
   native relay client also prints the local PreToolUse ask. */
const ANSWERED_HOOKS = new Set(['PermissionRequest', 'PostToolUse']);

/* The tool whose PostToolUse answer may stop the agent for a restart. The
   sidecar answers it once the store has committed the closed ask, which can
   take longer than an observational hook's deadline, so it waits
   PLAN_STOP_DEADLINE_MS. Claude Code's own timeout for it is
   session-settings.ts's PLAN_STOP_HOOK_TIMEOUT_SECONDS, and
   scripts/factory-hook-relay-client.m's PlanStopMs mirrors the deadline. */
export const PLAN_STOP_TOOL = 'ExitPlanMode';
export const PLAN_STOP_DEADLINE_MS = 55_000;
/* Every other observational hook's deadline, under its 3 s timeout
   (session-settings.ts's OBSERVATIONAL_HOOK_TIMEOUT_SECONDS). */
export const OBSERVATION_DEADLINE_MS = 2_500;

/* What a hook's observer may answer: a wait the hook's answer follows, as
   for a PreToolUse while Cowork's Enter is on its way to the pty
   (hook-relay.ts), or nothing. */
export type HookObserver = (hook: ClaudeHookSeen) => Promise<void> | null | void;

/* How a hook's run through the relay ended, which tells whether a
   PermissionRequest's ask closed: `answered` with a decision Claude Code
   applies, which closes the dialog at once from Claude Code 2.1.350 on
   (redirects.ts); `cancelled` when Claude Code left
   before any answer, as it aborts the turn's hooks when the user denies the
   dialog in the tab; or `no_decision` when the run ended with no decision,
   which leaves any dialog to the user. */
export type HookRunEnd = 'answered' | 'cancelled' | 'no_decision';

/* JSON with every object's keys in code unit order, so two hooks that carry
   the same input give the same text. */
function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => (isRecord(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : item));
}

/* A SHA-256 of the tool's name and input that a PreToolUse, its
   PermissionRequest and the PostToolUse or PostToolUseFailure of the same
   call share, or null for another hook or one without them. Claude Code 2.1.337 adds the user's
   `answers` and `annotations` to an AskUserQuestion's input after its
   PermissionRequest, so a question's call is named by its `questions`
   alone. The digest keeps none of the input's text. */
function toolCallOf(input: HookInput): string | null {
  if (typeof input.hook_event_name !== 'string' || !TOOL_CALL_HOOKS.has(input.hook_event_name)) return null;
  if (typeof input.tool_name !== 'string' || !isRecord(input.tool_input)) return null;
  const fields = input.tool_name === 'AskUserQuestion' ? { questions: input.tool_input.questions } : input.tool_input;
  return createHash('sha256').update(sortedJson([input.tool_name, fields])).digest('hex');
}

/* Hands the tap what it sees of a hook, and answers the wait it gives, if
   any. The tap only observes otherwise, so its error never reaches the
   hook's answer, and neither does its wait's. */
function tapHook(observe: HookObserver | undefined, input: HookInput, startedAt: number): Promise<void> | null {
  if (!observe || typeof input.hook_event_name !== 'string') return null;
  const event = input.hook_event_name;
  const interrupt = event === 'Interrupt';
  const prompt = event === 'UserPromptSubmit' ? stringOrNull(input.prompt) : null;
  try {
    const wait = observe({
      event,
      notificationType: stringOrNull(input.notification_type),
      source: interrupt || event === 'SessionStart' ? stringOrNull(input.source) : null,
      reason: interrupt ? stringOrNull(input.reason) : null,
      via: interrupt ? stringOrNull(input.via) : null,
      toolName: TOOL_NAME_HOOKS.has(event) ? stringOrNull(input.tool_name) : null,
      toolUseId: TOOL_USE_HOOKS.has(event) ? stringOrNull(input.tool_use_id) || null : null,
      toolCall: toolCallOf(input),
      agentId: stringOrNull(input.agent_id),
      permissionMode: stringOrNull(input.permission_mode),
      startedAt,
      promptHead: prompt === null ? null : promptHead(prompt),
      peerPrompt: prompt !== null && PEER_PROMPT_START.test(prompt),
    });
    return wait ? wait.catch(() => undefined) : null;
  } catch {
    // An observer's failure leaves the hook as it is.
    return null;
  }
}

interface SessionTokens {
  hooks?: unknown;
}

/* How long a hook's run may take from its start, by its event and, for a
   PostToolUse, its tool. */
function deadlineMs(event: string, toolName?: unknown): number {
  // Leave time for the shim, process startup and exit before Claude's deadline.
  if (event === 'SessionEnd') return 1_200;
  if (event === 'PermissionRequest') return 86_399_500;
  if (event === 'PostToolUse' && toolName === PLAN_STOP_TOOL) return PLAN_STOP_DEADLINE_MS;
  return OBSERVATION_DEADLINE_MS;
}

function postHook(socketPath: string, token: string, body: Buffer, signal: AbortSignal, route = HOOK_ROUTE): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const post = request({
      method: 'POST', socketPath, path: route, agent: false, signal,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': body.length,
        [HOOK_TOKEN_HEADER]: token,
      },
    }, resolve);
    post.on('error', reject);
    post.end(body);
  });
}

/* The account's Factory folder, which holds the session folder
   `sessionFolder`, or null for a folder of another form. */
function factoryFolderOf(sessionFolder: string): string | null {
  const sessions = dirname(sessionFolder);
  const factory = dirname(sessions);
  return isAbsolute(sessionFolder) && basename(sessions) === 'sessions' && basename(factory) === 'factory' ? factory : null;
}

/* The sidecar's private socket and the hooks token of the session whose
   folder is `sessionFolder`, or null for a folder of another form or a token
   file with no such token. */
function sessionListener(sessionFolder: string): { readonly socketPath: string; readonly token: string } | null {
  const factory = factoryFolderOf(sessionFolder);
  if (factory === null) return null;
  const socketPath = factoryHookSocket(factory);
  const tokens: SessionTokens | null = JSON.parse(privateFile(join(sessionFolder, SESSION_TOKENS_FILE), 16 * 1024));
  const token = tokens?.hooks;
  return typeof token === 'string' && token ? { socketPath, token } : null;
}

export async function runClaudeHook(
  sessionFolder: string,
  input: Readable,
  startedAt = performance.now(),
  disconnect?: AbortSignal,
  observe?: HookObserver,
): Promise<string | undefined> {
  /* The wall time of `startedAt`, which is on performance.now()'s clock. */
  const startedWallMs = Date.now() - (performance.now() - startedAt);
  const startedWall = new Date(startedWallMs).toISOString();
  /* Until stdin identifies the event, respect the shortest possible
     deadline. The timer counts from this call, as runCodexHook's does: it
     bounds a read that stalls, and the cold form's `startedAt` is the
     process's start, so from there an Electron that took 1.2 s to start
     would destroy stdin before its first read. The post's budget still
     counts from `startedAt`. */
  const stdinTimer = setTimeout(() => input.destroy(), deadlineMs('SessionEnd'));
  try {
    const body = await readBounded(input);
    clearTimeout(stdinTimer);
    const event: HookInput | null = JSON.parse(body.toString('utf8'));
    if (typeof event?.hook_event_name !== 'string') return;
    const wait = tapHook(observe, event, startedWallMs);
    if (LOCAL_TOOL_HOOKS.has(event.hook_event_name)) {
      await wait;
      if (event.hook_event_name === 'PreToolUse' && typeof event.tool_name === 'string') {
        const { secretFileReadPath } = await import('./secret-file-reads');
        const path = secretFileReadPath(event.tool_name, event.tool_input);
        if (path !== null) return JSON.stringify({ hookSpecificOutput: {
          hookEventName: 'PreToolUse', permissionDecision: 'ask',
          permissionDecisionReason: `Allow this read of ${JSON.stringify(path)}? This file may contain secrets.`,
        } });
      }
      return;
    }
    const posted = postedBody(body, event, startedWall);
    const listener = sessionListener(sessionFolder);
    if (listener === null) return;

    const remaining = Math.floor(deadlineMs(event.hook_event_name, event.tool_name) - (performance.now() - startedAt));
    if (remaining <= 0) return;
    const timeout = AbortSignal.timeout(remaining);
    const response = await postHook(listener.socketPath, listener.token, posted, disconnect ? AbortSignal.any([timeout, disconnect]) : timeout);
    if (response.statusCode !== 200 || !ANSWERED_HOOKS.has(event.hook_event_name)) {
      response.destroy();
      return;
    }
    const answer = (await readBounded(response)).toString('utf8');
    const parsed: unknown = JSON.parse(answer);
    /* A PostToolUse the sidecar has nothing to say to answers {}, which
       prints nothing, so Claude Code's transcript shows no hook output. */
    if (!isRecord(parsed) || (event.hook_event_name === 'PostToolUse' && Object.keys(parsed).length === 0)) return;
    return answer;
  } catch {
    // The Claude hook is observational. A missing or unresponsive sidecar must
    // let the CLI carry on, including its native dialog for a permission ask.
  } finally {
    clearTimeout(stdinTimer);
  }
}

/* The one answer a Codex hook prints: a SessionStart's additionalContext. */
interface CodexSessionStartOutput {
  readonly hookSpecificOutput: { readonly hookEventName: 'SessionStart'; readonly additionalContext: string };
}

/* The sidecar's answer to a SessionStart as the output Codex reads, or null
   for an answer that isn't JSON or names no SessionStart additionalContext.
   Nothing else the answer carries reaches Codex. */
function codexSessionStartOutput(answer: string): CodexSessionStartOutput | null {
  let value: unknown;
  try {
    value = JSON.parse(answer);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isRecord(value.hookSpecificOutput)) return null;
  const { hookEventName, additionalContext } = value.hookSpecificOutput;
  if (hookEventName !== 'SessionStart' || typeof additionalContext !== 'string') return null;
  return { hookSpecificOutput: { hookEventName, additionalContext } };
}

/* The form of a Codex hook's credential the hook's run takes. Desktop main
   mints each as 43 base64url characters (session-files.ts's
   mintCapabilityTokens). cowork-hook's shim and the relay's native client
   check the same form (hook-shim.ts, scripts/factory-hook-relay-client.m's
   read_credential), and the relay checks it on each Codex frame. */
export const CODEX_HOOK_CREDENTIAL = /^[A-Za-z0-9_-]{1,128}$/;

/* The Codex hook's credential, which cowork-hook's shim pipes to fd 3, or ''
   when fd 3 can't be read. It closes fd 3 either way. */
function codexHookCredential(): string {
  const credential = Buffer.alloc(129);
  try {
    return credential.toString('utf8', 0, readSync(3, credential));
  } catch {
    return '';
  } finally {
    try {
      closeSync(3);
    } catch {
      // fd 3 was never open.
    }
  }
}

/* Observational Codex hooks share Claude's private listener. Codex may
   put stdout directly into model context, so only SessionStart can deliver
   an explicit additionalContext response. An unavailable sidecar is quiet.
   `startedAt` is on performance.now()'s clock: by default the process's
   own start, as the Claude hook's cold form counts, so the time Electron
   takes to start counts against Codex's timeout too. Desktop main's relay
   runs it with the native client's start (hook-relay.ts). The post's
   budget counts from `startedAt`. The stdin timer counts from this call,
   since it bounds a read that stalls, and a read that hasn't started can't
   stall: from `startedAt`, an Electron that took the timer's 1.2 s to start
   would drop its input unread, though the post's 2.5 s still had room. */
export async function runCodexHook(factory: string, token: string, input: Readable, startedAt = 0): Promise<string | undefined> {
  const elapsed = () => performance.now() - startedAt;
  const startedWall = new Date(Date.now() - elapsed()).toISOString();
  // Until stdin identifies the event, respect the shortest possible deadline.
  const timer = setTimeout(() => input.destroy(), deadlineMs('SessionEnd'));
  try {
    const body = await readBounded(input, true);
    clearTimeout(timer);
    if (!CODEX_HOOK_CREDENTIAL.test(token) || !isAbsolute(factory)) return;
    const event: HookInput | null = JSON.parse(body.toString('utf8'));
    if (typeof event?.hook_event_name !== 'string') return;
    const remaining = Math.floor(Math.min(OBSERVATION_DEADLINE_MS, deadlineMs(event.hook_event_name)) - elapsed());
    if (remaining <= 0) return;
    const response = await postHook(factoryHookSocket(factory), token, postedBody(body, event, startedWall), AbortSignal.timeout(remaining));
    if (event.hook_event_name !== 'SessionStart' || response.statusCode !== 200) {
      response.destroy();
      return;
    }
    const output = codexSessionStartOutput((await readBounded(response)).toString('utf8'));
    return output === null ? undefined : JSON.stringify(output);
  } catch {
    // Hook trust, CLI progress and the user's terminal do not depend on Cowork being available.
  } finally {
    clearTimeout(timer);
  }
}

/* How long the shell check waits for its input: half of Codex's timeout
   for the hook (CODEX_SHELL_HOOK_TIMEOUT_SECONDS), so that a stalled input
   gets a deny before Codex gives up on the hook and runs the command. */
const CODEX_SHELL_INPUT_MS = 5_000;

/* The argument cowork-hook takes for the shell check. */
export const CODEX_SHELL_HOOK_ARG = 'codex-shell';

/* The shell check's answer to the PreToolUse input on `input`, as the JSON
   Codex reads, or undefined to let the command run. It reads no file and
   no socket. An input it can't read in time is denied, since Codex runs the
   command when a hook fails. */
export async function runCodexShellHook(input: Readable, waitMs = CODEX_SHELL_INPUT_MS): Promise<string | undefined> {
  /* A cold observational hook has no need for Codex's shell check. */
  const { codexShellHookAnswer, UNCHECKED_DENY } = await import('./codex-shell-check');
  const timer = setTimeout(() => input.destroy(), waitMs);
  let body: string;
  try {
    body = (await readBounded(input, true)).toString('utf8');
  } catch {
    return JSON.stringify(UNCHECKED_DENY);
  } finally {
    clearTimeout(timer);
  }
  const answer = codexShellHookAnswer(body);
  return answer === null ? undefined : JSON.stringify(answer);
}

/* The argument cowork-hook takes for the send gate, before the three folders
   of sendGateFolders(). */
export const SEND_GATE_HOOK_ARG = 'send-gate';

/* The most time the send gate waits for its input and the sidecar's decision,
   from its process's start: half of Claude Code's timeout for the hook
   (SEND_GATE_HOOK_TIMEOUT_SECONDS in session-settings.ts), so the agent reads
   the gate's own refusal. */
export const SEND_GATE_BUDGET_MS = 5_000;

/* The least time the send gate gives its input, from its call. An Electron
   that took the whole budget to start would otherwise destroy stdin before
   its first read, and a refusal whose input wasn't read names no call to
   report (reportRefusedCall). */
export const SEND_GATE_INPUT_MS = 500;

/* The send gate's folders from its command's arguments, or null when one is
   missing or isn't an absolute, normalized path. */
export function sendGateFolders(args: readonly string[]): SendGateFolders | null {
  const [harness, session, tabConfig, personalConfig] = args;
  if (harness !== SEND_GATE_HOOK_ARG || args.length !== 4) return null;
  if ([session, tabConfig, personalConfig].some((path) => !isAbsolute(path) || normalize(path) !== path)) return null;
  return { session, tabConfig, personalConfig };
}

/* The sidecar's decision on one send. It throws when the sidecar gives none,
   so an outage never reads as a decision. */
async function askSendGate(sessionFolder: string, question: SendGateQuestion, signal: AbortSignal): Promise<SendGateAnswer> {
  const listener = sessionListener(sessionFolder);
  if (listener === null) throw new Error('No hook listener for the session');
  const response = await postHook(listener.socketPath, listener.token, Buffer.from(JSON.stringify(question), 'utf8'), signal, SEND_GATE_PATH);
  if (response.statusCode !== 200) {
    response.destroy();
    throw new Error('The sidecar did not decide the send');
  }
  const answer: unknown = JSON.parse((await readBounded(response)).toString('utf8'));
  if (!isRecord(answer) || (answer.decision !== 'allow' && answer.decision !== 'deny')
    || typeof answer.reason !== 'string' || typeof answer.own_agent !== 'boolean') {
    throw new Error('Not a send decision');
  }
  return { decision: answer.decision, reason: answer.reason, own_agent: answer.own_agent };
}

/* The most time a refusal waits for its report's process to take its input
   (reportRefusedCall), past SEND_GATE_BUDGET_MS or SEND_GATE_INPUT_MS and well
   inside Claude Code's timeout for the hook. */
export const SEND_GATE_REPORT_MS = 500;

/* Tells desktop main that the call of the PreToolUse input `hook` ended.
   Claude Code runs no hook after a PreToolUse hook's deny, so without it the
   counter would hold Cowork's Enter for that call until the turn's end
   (redirects.ts's trackToolCall). It runs the account's own cowork-hook with a
   PermissionDenied for the call, which desktop main's relay taps and never
   posts (LOCAL_TOOL_HOOKS). That process runs on its own once it has its
   input, and no failure reaches the refusal. An input that couldn't be read
   names no call, so nothing reports it. */
async function reportRefusedCall(sessionFolder: string, hook: unknown): Promise<void> {
  const factory = factoryFolderOf(sessionFolder);
  if (factory === null || !isRecord(hook)) return;
  try {
    const [{ spawn }, { coworkHookPath }] = await Promise.all([import('node:child_process'), import('./session-files')]);
    const ended = JSON.stringify({ hook_event_name: 'PermissionDenied', tool_use_id: hook.tool_use_id, agent_id: hook.agent_id });
    const report = spawn(coworkHookPath(dirname(factory)), ['claude', sessionFolder], {
      env: {}, detached: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, SEND_GATE_REPORT_MS);
      const done = () => {
        clearTimeout(timer);
        resolve();
      };
      report.on('error', done);
      report.stdin.on('error', done).end(ended, done);
    });
    report.stdin.destroy();
    report.unref();
  } catch {
    // The refusal stands without its report.
  }
}

/* The send gate's verdict on the PreToolUse input on `input`, as the line
   bin/cowork-send-gate reads (sendGateLine() in send-gate.ts). Every failure
   is a refusal, a sidecar with no decision by the budget's end included, and
   each refusal whose input it read first reports its call's end to desktop
   main. FACTORY-DEV.md names the refusals that nothing reports. `startedAt` is
   on performance.now()'s clock, by default the process's own start. */
export async function runSendGateHook(
  folders: SendGateFolders, input: Readable, startedAt = 0, budgetMs = SEND_GATE_BUDGET_MS,
): Promise<string> {
  const { judgeSend, sendCall, sendGateLine, SEND_UNCHECKED } = await import('./send-gate');
  let hook: unknown;
  let verdict: SendVerdict;
  const left = budgetMs - (performance.now() - startedAt);
  const ended = new AbortController();
  const timer = setTimeout(() => ended.abort(), Math.max(0, left));
  const stdinTimer = setTimeout(() => input.destroy(), Math.max(SEND_GATE_INPUT_MS, left));
  try {
    hook = JSON.parse((await readBounded(input, true)).toString('utf8'));
    verdict = await judgeSend(sendCall(hook), folders, (question) => askSendGate(folders.session, question, ended.signal));
  } catch {
    verdict = { kind: 'deny', reason: SEND_UNCHECKED };
  } finally {
    clearTimeout(timer);
    clearTimeout(stdinTimer);
  }
  if (verdict.kind === 'deny') await reportRefusedCall(folders.session, hook);
  return sendGateLine(verdict);
}

export async function runHookCommand(args: readonly string[]): Promise<string | undefined> {
  const [harness, folder] = args;
  const launchTime = Number(process.env.COWORK_HOOK_START_MS);
  const startedAt = launchTime > 0 ? Math.min(0, performance.now() - (Date.now() - launchTime)) : 0;
  if (harness === CODEX_SHELL_HOOK_ARG && args.length === 1) return runCodexShellHook(process.stdin);
  if (harness === SEND_GATE_HOOK_ARG) {
    const folders = sendGateFolders(args);
    return folders === null ? undefined : runSendGateHook(folders, process.stdin);
  }
  if (!folder || args.length !== 2) return;
  if (harness === 'codex') return runCodexHook(folder, codexHookCredential(), process.stdin, startedAt);
  if (harness === 'claude') return runClaudeHook(folder, process.stdin, startedAt);
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  process.stdout.on('error', () => { /* The waiting harness disconnected. */ });
  void runHookCommand(process.argv.slice(2)).then(body => {
    if (body !== undefined) process.stdout.write(body);
  });
}
