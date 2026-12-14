/*
 * What the tray shows, worked out from its notes, its sends and the page the
 * reader rendered: where each note sits now, the words around its passage,
 * the counts on the Tray button and the tabs, and who Send reaches.
 */
import {
  TRAY_OPEN_STATES,
  type SessionState,
  type TrayAnchor,
  type TraySendRow,
  type TraySendState,
  type TrayWriter,
  type TrayWriterHarness,
} from '../../../../shared/factory-contract';
import { writesCode, type WorktreeAuthority, type WorktreeCall } from '../../../../shared/factory-worktree';
import { agentTitle } from '../agents/agentsLabels';
import { coordinatorOf } from '../agents/agentsModel';
import type { FactoryAsk } from '../asks/types';
import type { Translate } from '../inbox/inboxLabels';
import type { InboxAgent, InboxSnapshot, WatchCause } from '../inbox/inboxModel';
import { ANCHOR_CONTEXT_MAX, resolveAnchor, type RenderedText, type TextRange } from './anchorResolver';

/* Where a note's passage sits on the version the reader rendered. A found or
   moved passage carries the words of its block on either side of it, cut to
   CONTEXT_CHARS, and says where the cut fell inside the block. */
export type TrayPlacement =
  | {
    outcome: 'found' | 'moved';
    line: number;
    start: number;
    end: number;
    before: string;
    after: string;
    cutBefore: boolean;
    cutAfter: boolean;
  }
  | { outcome: 'changed' | 'removed' };

/* Every note's placement on one rendered version of one page. */
export interface TrayPlacements {
  pageId: string;
  version: number;
  byNote: ReadonlyMap<string, TrayPlacement>;
}

export const CONTEXT_CHARS = 48;

/* The innermost block that holds the whole span, or null for a span that
   crosses blocks with no block around both. */
function blockAround(rendered: RenderedText, span: TextRange): TextRange | null {
  let best: TextRange | null = null;
  for (const block of rendered.blocks) {
    if (block.start <= span.start && span.end <= block.end
      && (!best || block.end - block.start < best.end - best.start)) best = block;
  }
  return best;
}

/* Up to `limit` characters of `text` that end at `end` and start on a word,
   unless the cut falls at `from`. */
function wordsBefore(text: string, from: number, end: number, limit: number): { words: string; cut: boolean } {
  const start = Math.max(from, end - limit);
  let words = text.slice(start, end);
  const cut = start > from;
  if (cut && text[start - 1] !== ' ') {
    const space = words.indexOf(' ');
    words = space === -1 ? words : words.slice(space + 1);
  }
  return { words, cut };
}

function wordsAfter(text: string, start: number, to: number, limit: number): { words: string; cut: boolean } {
  const end = Math.min(to, start + limit);
  let words = text.slice(start, end);
  const cut = end < to;
  if (cut && text[end] !== ' ') {
    const space = words.lastIndexOf(' ');
    words = space === -1 ? words : words.slice(0, space);
  }
  return { words, cut };
}

/* Resolves a note's anchor on the rendered page and, for a passage still on
   it, reads the words of its block around it. */
export function placeNote(anchor: TrayAnchor, rendered: RenderedText): TrayPlacement {
  const found = resolveAnchor(anchor, rendered);
  if (!('start' in found)) return found;
  const block = blockAround(rendered, found) ?? { start: 0, end: rendered.text.length };
  const before = wordsBefore(rendered.text, block.start, found.start, CONTEXT_CHARS);
  const after = wordsAfter(rendered.text, found.end, block.end, CONTEXT_CHARS);
  return {
    ...found, before: before.words, after: after.words, cutBefore: before.cut, cutAfter: after.cut,
  };
}

/* The words a row shows around its quote. A passage the reader found keeps
   its block's words. A held one has only its anchor's context, which
   anchorFromRange cut at ANCHOR_CONTEXT_MAX code points unless the page's
   text began or ended first; a cut context loses its part word. */
export function quoteContext(anchor: TrayAnchor, placement: TrayPlacement | undefined): {
  before: string; after: string; cutBefore: boolean; cutAfter: boolean;
} {
  if (placement && (placement.outcome === 'found' || placement.outcome === 'moved')) {
    const { before, after, cutBefore, cutAfter } = placement;
    return { before, after, cutBefore, cutAfter };
  }
  const cutBefore = Array.from(anchor.prefix).length >= ANCHOR_CONTEXT_MAX;
  const cutAfter = Array.from(anchor.suffix).length >= ANCHOR_CONTEXT_MAX;
  const firstSpace = anchor.prefix.indexOf(' ');
  const lastSpace = anchor.suffix.lastIndexOf(' ');
  return {
    before: cutBefore && firstSpace !== -1 ? anchor.prefix.slice(firstSpace + 1) : anchor.prefix,
    after: cutAfter && lastSpace !== -1 ? anchor.suffix.slice(0, lastSpace) : anchor.suffix,
    cutBefore,
    cutAfter,
  };
}

/* The file name a row's `file:line` shows: the last part of the page's path. */
export function fileName(path: string): string {
  return path.split('/').filter(Boolean).at(-1) ?? path;
}

export function isOpenSend(send: Pick<TraySendRow, 'state'>): boolean {
  return (TRAY_OPEN_STATES as readonly TraySendState[]).includes(send.state);
}

/* What the Tray button counts: the page's notes while it has any, else its
   open sends, Answered ones included until each is resolved, else nothing. */
export type TrayCount = { kind: 'notes' | 'sent'; count: number } | { kind: 'none' };

export function trayCount(notes: number, openSends: number): TrayCount {
  if (notes > 0) return { kind: 'notes', count: notes };
  if (openSends > 0) return { kind: 'sent', count: openSends };
  return { kind: 'none' };
}

/* The harnesses whose writers take a tray send today. The sidecar refuses a
   writer on any other harness with harness_not_supported. */
export const TRAY_HARNESSES = ['claude_code'] as const satisfies readonly TrayWriterHarness[];

/* What the writer's Agents row answers a send by its state alone, as the
   sidecar's STATE_ANSWERS in cowork/factory/tray.py reads it. */
export type TrayRowAnswer = 'idle' | 'working' | 'needs_you' | 'stopped' | 'no_input_state' | 'tab_gone';

/* What Send does at the writer's state, which the Send menu's line says. At
   full watch it is the row's answer, as the sidecar's writer_answer in
   cowork/factory/tray.py decides it: type at once, type for the next step,
   or hold the notes with a reason. Below full watch the sidecar holds every
   send but one, so the line says the case the window can see
   (belowFullState): `restarted` is an idle or working writer that ran
   while Cowork restarted, which takes the send only once its own screen
   reads idle, and `unwatched` a writer whose hooks don't reach Cowork for
   a named cause. `unknown` is a writer the Inbox snapshot doesn't list, so
   the menu names it without a state. `paused` is a writer whose input
   factory-m0 holds for its branch's folder (folderPaused), so desktop main
   would hold the send with `writer_paused`. */
export type TrayWriterState = TrayRowAnswer | 'resume' | 'resumeWithCoordinator' | 'paused' | 'restarted' | 'unwatched' | 'unknown';

/* Who Send reaches: no writer, a writer on a harness the tray doesn't send to
   yet, or the writer with what its state does to a send. `name` is the name
   the sidecar gives the writer, its handle, such as build-3f9a1c2e, which a send's
   answer carries too; the tray shows trayAgentName. `row` is what its
   Agents row answers whatever the watch level (rowAnswer), `watchCause` is
   why Cowork watches the writer below full (writerWatchCause), and
   `openAsk` says the writer has an open ask the sidecar holds a send for
   (writerOpenAsk). */
export type TrayRecipient =
  | { kind: 'none' }
  | { kind: 'unsupported'; sessionId: string; name: string }
  | {
    kind: 'writer';
    sessionId: string;
    name: string;
    state: TrayWriterState;
    coordinatorId?: string;
    row: TrayRowAnswer | null;
    item: string | null;
    watchCause: WatchCause | null;
    openAsk: boolean;
  };

/* The sidecar's STATE_ANSWERS in cowork/factory/tray.py, by Agents state. The
   sidecar also holds a `working` writer whose ask is still open, which the
   snapshot's row doesn't show, so writerState reads the open ask beside it.
   A stopped row requires an explicit resume. Interrupted and failed rows
   keep their normal send queue behavior. */
export const STATE_ANSWERS: Readonly<Record<SessionState, TrayRowAnswer>> = {
  starting: 'no_input_state',
  waiting_on_trust: 'needs_you',
  waiting_on_approval: 'needs_you',
  working: 'working',
  needs_you: 'needs_you',
  waiting_outside: 'no_input_state',
  limit_reached: 'no_input_state',
  idle: 'idle',
  stopping: 'no_input_state',
  stopped: 'stopped',
  interrupted: 'stopped',
  failed: 'stopped',
  done: 'tab_gone',
};

/* The page's writer before its notes list answers, from the page record. */
export interface PageWriter {
  sessionId: string | null;
  /* The page's writer as its byline names it. */
  label: string | null;
  workItemTitle: string | null;
}

export function writerSession(snapshot: InboxSnapshot | null, sessionId: string | null): InboxAgent | null {
  if (!snapshot || !sessionId) return null;
  return snapshot.sessions.find(session => session.session_id === sessionId) ?? null;
}

/* What the writer's Agents row answers a send by its state alone, whatever
   the watch level: an open ask, a running turn or an idle writer, as the
   agent list keeps reading them below full. Null for a writer the snapshot
   doesn't list or a state this build doesn't name. */
export function rowAnswer(session: InboxAgent | null): TrayRowAnswer | null {
  return session?.state ? STATE_ANSWERS[session.state] : null;
}

/* The ask kinds whose open ask makes the sidecar hold a send to its writer:
   WAITING_ASK_KINDS in cowork-server's cowork/factory/session_state.py,
   which fill the blocking asks that writer_answer in cowork/factory/tray.py
   reads. A hand-off's next-agent card and an agent's own request to end
   wait on the user in the Inbox (BLOCKING_ASK_KINDS), but never hold a
   send. */
export const WAITING_ASK_KINDS: ReadonlySet<FactoryAsk['kind']> = new Set([
  'permission', 'question', 'plan_review', 'sign_off', 'reaches_people',
]);

/* Whether the writer has an open ask the sidecar holds a send for, as the
   Inbox snapshot lists it: one of WAITING_ASK_KINDS that carries no page_id
   and no proposal, as session_state's _ask skips a Library page's question
   and a proposal's card. Its Agents row may still read working. */
export function writerOpenAsk(snapshot: InboxSnapshot | null, sessionId: string): boolean {
  return Boolean(snapshot?.open_asks.some(ask => ask.state === 'open' && ask.session_id === sessionId
    && WAITING_ASK_KINDS.has(ask.kind) && !ask.page_id && !ask.proposal));
}

/* What a send to a writer Cowork watches below full does, by what the window
   can see. The sidecar holds every such send with no_input_state, except
   after a sidecar restart at an idle or working row with no open ask, when
   it types once the writer's own screen reads idle (writer_answer in
   cowork-server's cowork/factory/tray.py). A writer whose process ended
   says so, since a restart of it is the step. After a sidecar restart, an
   open ask says the writer waits for an answer, which brings its watch back
   to full. */
function belowFullState(session: InboxAgent, openAsk: boolean): TrayWriterState {
  const row = rowAnswer(session);
  if (row === 'stopped' || row === 'tab_gone') return row;
  if (session.watch_cause === 'sidecar_restarted') {
    if (openAsk || row === 'needs_you') return 'needs_you';
    return row === 'idle' || row === 'working' ? 'restarted' : 'no_input_state';
  }
  return session.watch_cause === null ? 'no_input_state' : 'unwatched';
}

/* What a send to the writer's session does now. Below the `full` watch level
   the sidecar can't trust the writer's state, so it holds every send but a
   restarted writer's (belowFullState). At full watch a working writer with
   an open ask (writerOpenAsk) reads as needing the user, since
   writer_answer holds its send with needs_you. */
export function writerState(session: InboxAgent | null, openAsk = false): TrayWriterState {
  if (!session) return 'unknown';
  if (session.state === 'stopped') {
    if (openAsk) return 'needs_you';
    if (session.watch_level !== 'full' && session.watch_cause !== 'sidecar_restarted') {
      return session.watch_cause ? 'unwatched' : 'no_input_state';
    }
  }
  if (session.watch_level !== 'full') return belowFullState(session, openAsk);
  const row = rowAnswer(session) ?? 'no_input_state';
  return row === 'working' && openAsk ? 'needs_you' : row;
}

/* The rows of a writer whose process runs, which factory-m0 can pause:
   every row but an interrupted, failed or ended one, at any watch level. A
   Stopped writer may still own the process waiting at its prompt. */
const RUNNING_ROWS: ReadonlySet<TrayRowAnswer> = new Set<TrayRowAnswer>(['idle', 'working', 'needs_you', 'no_input_state']);

/* The writer whose branch's folder the tray reads the authority of: a
   writer that writes code (build, debug or review) and whose Agents row
   says its process runs, whose input factory-m0 holds while another
   agent's Start has its folder. It keys on the row, not on what Send does,
   which reads no_input_state for any writer below full watch. Null for any
   other writer, whose input factory-m0 never holds for a folder. */
export function folderWriter(recipient: TrayRecipient, snapshot: InboxSnapshot | null): string | null {
  if (recipient.kind !== 'writer' || recipient.row === null) return null;
  const session = writerSession(snapshot, recipient.sessionId);
  if (session?.state !== 'stopped' && !RUNNING_ROWS.has(recipient.row)) return null;
  return session && writesCode(session.flow_agent) ? recipient.sessionId : null;
}

/* Whether factory-m0 holds the writer's input for its branch's folder, by
   the folder authority read: the sidecar answers that the writer doesn't
   hold its folder, as while another agent's Start has it frozen, or
   refuses the read. HostedAgentTerminal makes the writer's own tab
   read-only then, with Resume. Unlike that tab, the tray reads a read that
   hasn't answered, or couldn't reach Cowork, as no pause: desktop main asks
   again before it types and holds the send with `writer_paused`
   (TypingTerminal.inputHeld in src/main/factory/launcher.ts). */
export function folderPaused(call: WorktreeCall<WorktreeAuthority> | undefined): boolean {
  return call !== undefined && call.kind !== 'unreachable' && !(call.kind === 'ok' && call.value.authorized);
}

/* The recipient with its folder authority read: a writer factory-m0 holds
   reads as `paused`. The read is folderWriter's, and only its writer can
   be paused. */
export function withFolder(recipient: TrayRecipient, snapshot: InboxSnapshot | null,
  call: WorktreeCall<WorktreeAuthority> | undefined): TrayRecipient {
  return recipient.kind === 'writer' && folderWriter(recipient, snapshot) !== null && folderPaused(call)
    ? { ...recipient, state: 'paused' } : recipient;
}

/* Why Cowork watches the writer's session below full, which holds every
   send with no_input_state until the cause ends: null at full watch, for a
   writer the snapshot doesn't list, and below full with no cause, as for a
   writer whose first hook hasn't come yet. */
export function writerWatchCause(session: InboxAgent | null): WatchCause | null {
  return session && session.watch_level !== 'full' ? session.watch_cause : null;
}

/* The writer the Send menu names. Its name and harness come from the notes
   list (`listed`, undefined until the list first answers), and its state from
   the Inbox snapshot. */
export function trayRecipient(page: PageWriter, listed: TrayWriter | null | undefined, snapshot: InboxSnapshot | null): TrayRecipient {
  const sessionId = listed === undefined ? page.sessionId : listed?.session_id ?? null;
  if (!sessionId) return { kind: 'none' };
  const session = writerSession(snapshot, sessionId);
  const name = listed?.agent_name || session?.name || page.label || sessionId;
  if (listed && !(TRAY_HARNESSES as readonly string[]).includes(listed.harness)) return { kind: 'unsupported', sessionId, name };
  const itemTitle = session?.work_item_id
    ? snapshot?.work_items.find(item => item.id === session.work_item_id)?.title ?? null : null;
  const openAsk = writerOpenAsk(snapshot, sessionId);
  let state = writerState(session, openAsk);
  let coordinatorId: string | undefined;
  if (session?.state === 'stopped' && state === 'stopped') {
    const coordinator = snapshot && session.flow_agent !== 'coordinator' ? coordinatorOf(snapshot.sessions, session.project_id) : null;
    if (coordinator && (coordinator.state === 'stopped' || coordinator.state === 'done')) coordinatorId = coordinator.session_id;
    state = coordinatorId ? 'resumeWithCoordinator' : 'resume';
  }
  return {
    kind: 'writer', sessionId, name, state, row: rowAnswer(session), ...(coordinatorId && { coordinatorId }),
    item: page.workItemTitle || itemTitle || null, watchCause: writerWatchCause(session), openAsk,
  };
}

/* The name the tray gives an agent: its title, as its tab, its Agents row
   and End agent's confirm name it (agentTitle), such as "Build", while the
   Inbox snapshot lists `sessionId`, and else `handle`, the name the sidecar
   gives it, such as build-3f9a1c2e. The title alone doesn't tell two agents of one
   kind apart: a tab adds its work item's title ("Build · Fix the flaky
   login test"), and so does the Send menu's line ("The agent on Fix the
   flaky login test that wrote this page"). A page keeps the writer that
   made it (writer_session_id in cowork-server's cowork/factory/library.py),
   so every send from a page goes to that one agent. */
export function trayAgentName(t: Translate, snapshot: InboxSnapshot | null, sessionId: string | null, handle: string): string {
  const session = writerSession(snapshot, sessionId);
  return session ? agentTitle(t, session) : handle;
}

/* The session of the agent that a send's answer or a return the notes list
   names by its handle alone: the page's writer's, when the handle is its,
   and else null. */
export function handleSession(recipient: TrayRecipient, handle: string): string | null {
  return recipient.kind !== 'none' && recipient.name === handle ? recipient.sessionId : null;
}
