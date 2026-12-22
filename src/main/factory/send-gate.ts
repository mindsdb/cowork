/*
 * A Claude Code agent's send gate: what bin/cowork-send-gate answers before
 * each SendMessage and SendFile (session-settings.ts adds the hook,
 * hook-shim.ts installs the script, and cowork-hook.ts's runSendGateHook()
 * runs this). An agent may message its own subagents and the Claude Code
 * sessions its Project's settings list, and no other session.
 *
 * The gate finds the session that `to` names among the live ones on this
 * computer, and the sidecar decides on that session's name and ID, since it
 * holds the Project's list. The agent's own subagent by agent ID, and `main`
 * and `team-lead` from a subagent, go through with no call to the sidecar, so
 * they work while it is down. A live session that has such a name is judged as
 * the session.
 *
 * Claude Code 2.1.355 keeps one file per running session at
 * `<config folder>/sessions/<pid>.json` and names its socket there. The file
 * isn't documented, so liveSessions() checks each field it reads. A tab
 * launched through MindsHub has a config folder of its own, and its Claude
 * Code finds no session of another config folder by name, though it reaches one
 * by its socket's `uds:` address. So the gate reads the tab's folder and the
 * user's, and rewrites `to` to the address where the name alone might not reach
 * the session it judged. A name that the agent's own subagent has is
 * never rewritten, since the message may be meant for the subagent.
 */

import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { SendGateAnswer, SendGateQuestion } from '../../shared/factory-contract';

/* The refusals the gate gives on its own. The sidecar words the others. */
export const SEND_UNCHECKED = "Cowork couldn't check this message, so it wasn't sent. Try again in a moment.";
export const SEND_FILE_REFUSED = "Cowork agents can't send files to another session.";
export const OTHER_COMPUTER_REFUSED = 'Cowork refused this message: its address is on another computer. '
  + 'Agents can message only Claude Code sessions on this computer.';
export const NO_SUCH_ADDRESS_REFUSED = 'Cowork refused this message: it found no running Claude Code session on this computer with that name or address. '
  + 'To message your own subagent, use its agent ID.';

/* The lines the helper prints for bin/cowork-send-gate: the allow line alone,
   or SEND_GATE_ANSWER, the hook's JSON and SEND_GATE_ANSWER_END. The end
   starts with a tab, which JSON.stringify() always escapes, so no text in the
   JSON can stand for the end of a line cut short. */
export const SEND_GATE_ALLOW = 'cowork-send-gate allow';
export const SEND_GATE_ANSWER = 'cowork-send-gate answer ';
export const SEND_GATE_ANSWER_END = '\tend';

export interface SendGateFolders {
  /* The sending agent's session folder, which holds its hooks token. */
  readonly session: string;
  /* The Claude Code config folder the agent's tab runs with. */
  readonly tabConfig: string;
  /* The one the user's own sessions run with: the same folder, except for a
     tab launched through MindsHub or in another profile. */
  readonly personalConfig: string;
}

/* One SendMessage or SendFile call, from its PreToolUse input. */
export interface SendCall {
  readonly tool: 'SendMessage' | 'SendFile';
  readonly toolUseId: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly to: string;
  /* Whether a subagent or teammate sends, rather than the tab's own agent. */
  readonly fromSubagent: boolean;
}

export type SendVerdict =
  | { readonly kind: 'allow' }
  | { readonly kind: 'deny'; readonly reason: string }
  /* The send goes on with `input` in place of the tool's input. */
  | { readonly kind: 'rewrite'; readonly input: Readonly<Record<string, unknown>> };

const ALLOW: SendVerdict = { kind: 'allow' };

/* A PreToolUse deny as Claude Code reads it. */
export function sendDeny(reason: string) {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
}

/* A verdict as the one line bin/cowork-send-gate reads. A rewrite carries no
   permissionDecision, so Claude Code's own permission rules still apply. */
export function sendGateLine(verdict: SendVerdict): string {
  if (verdict.kind === 'allow') return SEND_GATE_ALLOW;
  const output = verdict.kind === 'deny' ? sendDeny(verdict.reason)
    : { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: verdict.input } };
  return SEND_GATE_ANSWER + JSON.stringify(output) + SEND_GATE_ANSWER_END;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* The call a PreToolUse input names. It throws on any other input, which the
   gate refuses. */
export function sendCall(hook: unknown): SendCall {
  if (!isRecord(hook) || hook.hook_event_name !== 'PreToolUse' || !isRecord(hook.tool_input)) throw new Error('Not a tool call');
  const { tool_name: tool, tool_use_id: toolUseId, tool_input: input, agent_id: agentId } = hook;
  if ((tool !== 'SendMessage' && tool !== 'SendFile') || typeof toolUseId !== 'string' || !toolUseId) throw new Error('Not a send');
  if (typeof input.to !== 'string' || !input.to) throw new Error('A send that names no receiver');
  return { tool, toolUseId, input, to: input.to, fromSubagent: typeof agentId === 'string' && agentId !== '' };
}

/* A running Claude Code session on this computer. */
export interface LiveSession {
  readonly name: string;
  readonly sessionId: string;
  readonly socket: string;
  /* Whether it is registered in the tab's own config folder, where the tab's
     Claude Code finds it by name. */
  readonly inTabConfig: boolean;
}

const SESSION_FILE = /^([1-9]\d{0,9})\.json$/;
/* The most running sessions one folder may list, and the largest file one may
   have. A file held under 1 KB on Claude Code 2.1.355. */
const LIVE_SESSIONS_MAX = 512;
const SESSION_FILE_MAX_BYTES = 256 * 1024;
/* Claude Code 2.1.355 writes a session's file in place, so a read can meet
   half of one. */
const SESSION_FILE_READS = 3;
const SESSION_FILE_RETRY_MS = 20;

/* The errors that say no session is registered at a path: nothing is there,
   or what is there isn't a file. Any other error, such as EMFILE or EACCES,
   raises, so a failed read never passes as a session that isn't running. */
const NOT_REGISTERED: ReadonlySet<string | undefined> = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'ENXIO', 'EOPNOTSUPP']);

/* What `read` answers, or null when no session is registered there. */
function registryRead<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (NOT_REGISTERED.has((error as NodeJS.ErrnoException).code)) return null;
    throw error;
  }
}

/* Whether a process of this user has the ID `pid`. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/* The text of a session's file, or null when it isn't a regular file of this
   user's within the size bound. */
function sessionFileText(path: string): string | null {
  return registryRead(() => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      return stat.isFile() && stat.uid === process.getuid?.() && stat.size <= SESSION_FILE_MAX_BYTES ? readFileSync(fd, 'utf8') : null;
    } finally {
      closeSync(fd);
    }
  });
}

/* Whether a session's socket is there. A computer that restarts loses its
   sockets but keeps its session files, and another program can then have the
   process ID a file names. */
function hasSocket(path: string): boolean {
  const stat = registryRead(() => lstatSync(path));
  return stat !== null && stat.isSocket() && stat.uid === process.getuid?.();
}

/* The session of the running process `pid`, null when its file is gone or names
   no session, or 'unread' for a file that is no JSON at every read. */
async function registeredSession(path: string, pid: number): Promise<Omit<LiveSession, 'inTabConfig'> | 'unread' | null> {
  for (let read = 1; ; read += 1) {
    const text = sessionFileText(path);
    if (text === null) return null;
    let entry: unknown;
    try {
      entry = JSON.parse(text);
    } catch {
      if (read === SESSION_FILE_READS) return 'unread';
      await delay(SESSION_FILE_RETRY_MS);
      continue;
    }
    if (!isRecord(entry) || entry.pid !== pid) return null;
    const { name, sessionId, messagingSocketPath: socket } = entry;
    if (typeof name !== 'string' || !name || typeof sessionId !== 'string' || !sessionId) return null;
    if (typeof socket !== 'string' || !isAbsolute(socket) || basename(socket) !== `${pid}.sock` || !hasSocket(socket)) return null;
    return { name, sessionId, socket };
  }
}

export interface LiveSessions {
  readonly sessions: readonly LiveSession[];
  /* Whether a running process's file held no whole entry, as one cut short by
     a crash does. A session may then be missing from `sessions`. */
  readonly unread: boolean;
}

/* The running sessions registered in the tab's config folder and the user's.
   Two paths to one folder are read once, so its sessions don't count twice. */
export async function liveSessions(folders: Pick<SendGateFolders, 'tabConfig' | 'personalConfig'>): Promise<LiveSessions> {
  const registry = (config: string) => registryRead(() => realpathSync.native(join(config, 'sessions')));
  const tab = registry(folders.tabConfig);
  const personal = registry(folders.personalConfig);
  const sessions: LiveSession[] = [];
  let unread = false;
  for (const folder of new Set([tab, personal])) {
    if (folder === null) continue;
    const pids = (registryRead(() => readdirSync(folder)) ?? [])
      .flatMap((name) => SESSION_FILE.exec(name)?.[1] ?? []).map(Number).filter(isRunning);
    if (pids.length > LIVE_SESSIONS_MAX) throw new Error('Too many running sessions to check');
    for (const pid of pids) {
      const session = await registeredSession(join(folder, `${pid}.json`), pid);
      if (session === 'unread') unread = true;
      else if (session !== null) sessions.push({ ...session, inTabConfig: folder === tab });
    }
  }
  return { sessions, unread };
}

/* A name as names compare: without regard to case or to how its accents are
   composed, as the sidecar compares one with the Project's list. */
function comparable(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

/* `to` as Claude Code's `<name> [<ref>]` form, whose six hex digits tell two
   sessions of one name apart. */
const NAME_WITH_REF = /^(.+) \[([0-9a-f]{6})\]$/isu;

/* The ref Claude Code 2.1.355 prints for a session of this computer. */
function refOf({ socket }: LiveSession): string {
  return createHash('sha256').update(`session:${socket}`).digest('hex').slice(0, 6);
}

/* The live sessions `to` names. The whole text always wins, since a session's
   own name can end like a ref. */
function sessionsNamed(sessions: readonly LiveSession[], to: string): readonly LiveSession[] {
  const named = (name: string) => sessions.filter((session) => comparable(session.name) === comparable(name));
  const whole = named(to);
  if (whole.length > 0) return whole;
  const [, name, ref] = NAME_WITH_REF.exec(to) ?? [];
  return name === undefined ? [] : named(name).filter((session) => refOf(session) === ref.toLowerCase());
}

const SOCKET_ADDRESS = /^uds:/i;
/* A session reached through Anthropic's servers, wherever it runs. */
const BRIDGE_ADDRESS = /^bridge:/i;
/* The form of any other address with a scheme, which could reach a session
   nobody judged. A session's own name may have it too, so it counts only when
   no live session has the name. */
const SCHEME_ADDRESS = /^[a-z][a-z0-9+.-]*:\S/i;

/* A raw agent ID of Claude Code's: a subagent's, such as a8fa8eb7ae2fcad2e, or
   a teammate's, which holds its name, such as ascout-f22619e725af6097. The
   input's `recipient_kind` doesn't count, since a call can carry its own. */
const AGENT_ID = /^a(?:.+-)?[0-9a-f]{16}$/u;

/* The names a subagent or teammate has for the conversation it works for. */
const PARENT_NAMES: ReadonlySet<string> = new Set(['main', 'team-lead']);

/* The most of a receiver's name one refusal repeats. */
const REASON_NAME_MAX_CHARS = 100;

function severalRefused(to: string): string {
  const name = [...to.replace(/\p{C}/gu, ' ')].slice(0, REASON_NAME_MAX_CHARS).join('');
  return `Cowork refused this message: more than one running session is named ${name}. Ask the user to rename one. If you meant your own subagent, use its agent ID.`;
}

/* The fields Claude Code 2.1.355 adds to a send's input for its hooks, from
   `to` and `message`. A rewritten input leaves them out, since they would
   still name the old receiver. */
const DERIVED_INPUT_KEYS: ReadonlySet<string> = new Set(['type', 'recipient', 'recipient_kind', 'content']);

function addressedTo(input: SendCall['input'], socket: string): SendCall['input'] {
  return { ...Object.fromEntries(Object.entries(input).filter(([key]) => !DERIVED_INPUT_KEYS.has(key))), to: `uds:${socket}` };
}

/* The gate's verdict on one call. `ask` answers the sidecar's decision. It
   throws when the sessions can't be read or `ask` gives no decision, and the
   caller refuses the send. */
export async function judgeSend(
  call: SendCall,
  folders: Pick<SendGateFolders, 'tabConfig' | 'personalConfig'>,
  ask: (question: SendGateQuestion) => Promise<SendGateAnswer>,
): Promise<SendVerdict> {
  /* Claude Code itself gives no file to the agent's own subagents, so a file
     could only reach another session. */
  if (call.tool === 'SendFile') return { kind: 'deny', reason: SEND_FILE_REFUSED };
  const { to } = call;
  const address = to.trim();
  const bySocket = SOCKET_ADDRESS.test(address);
  if (BRIDGE_ADDRESS.test(address)) return { kind: 'deny', reason: OTHER_COMPUTER_REFUSED };
  const { sessions, unread } = await liveSessions(folders);
  const found = bySocket ? sessions.filter(({ socket }) => socket === address.slice('uds:'.length)) : sessionsNamed(sessions, to);
  /* An address reaches a session, not a subagent. */
  const isAddress = bySocket || (found.length === 0 && SCHEME_ADDRESS.test(address));
  if (found.length === 0 && !isAddress && AGENT_ID.test(to)) return ALLOW;
  if (found.length > 1) return { kind: 'deny', reason: severalRefused(to) };

  /* With an unread file, the session may be running after all, so a refusal
     doesn't say that it isn't. */
  const notFound = (reason: string): SendVerdict => ({ kind: 'deny', reason: unread ? SEND_UNCHECKED : reason || SEND_UNCHECKED });
  if (found.length === 0) {
    if (isAddress) return notFound(NO_SUCH_ADDRESS_REFUSED);
    if (call.fromSubagent && PARENT_NAMES.has(to)) return ALLOW;
    const answer = await ask({ tool_use_id: call.toolUseId, to, target: null });
    return answer.decision === 'allow' ? ALLOW : notFound(answer.reason);
  }
  const [session] = found;
  const answer = await ask({ tool_use_id: call.toolUseId, to, target: { name: session.name, session_id: session.sessionId, socket: session.socket } });
  if (answer.decision === 'deny') return { kind: 'deny', reason: answer.reason || SEND_UNCHECKED };
  /* In auto mode, Claude Code can refuse a call whose input a hook changed, so
     a recipient that already reaches the judged session stays as it is. An
     unread file can hold a second session of the name, which the name alone
     could reach. */
  if (to === `uds:${session.socket}`) return ALLOW;
  if (answer.own_agent) return unread ? { kind: 'deny', reason: SEND_UNCHECKED } : ALLOW;
  if (to === session.name && session.inTabConfig && !unread) return ALLOW;
  return { kind: 'rewrite', input: addressedTo(call.input, session.socket) };
}
