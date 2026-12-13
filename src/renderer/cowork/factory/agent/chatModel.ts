/*
 * A hosted agent's Chat as one flat list in seq order, never grouped by
 * turn_index: queued prompts share a turn, a drained turn's end names the
 * newest prompt, a teammate's turn has no prompt, and a Codex turn can end
 * twice. The view (HostedAgentChat.tsx) draws each item as it comes.
 *
 * - A prompt is a turn.started with a prompt, opened by the user or the
 *   start line. A prompt whose spans hold a tray fence came from the Library
 *   tray. Each prompt is an outline entry.
 * - Every other turn.started is a Cowork line: Stop's wrap-up, a turn seen
 *   without its prompt, or the mail, message, task notification or resume
 *   that opened it, with its prompt text, if any.
 * - A tool.used is a step. An otel row is dropped when a hook row has the
 *   same tool_use_id, and an otel-only row, from a window when hooks were
 *   blocked, is a step with its name only.
 * - A turn.ended with a reply is a reply. A phantom or restored end, or one
 *   with no reply, adds nothing, except that a Codex tab's Stop with no reply
 *   says replies show in its terminal, unless its turn already showed an
 *   end. An end with the same turn_index and reply as one the conversation
 *   already shows, as a Codex turn's second Stop, adds nothing.
 * - A compacted event is a compaction mark, and a conversation.started a
 *   divider.
 */
import type { HostedHarness, SessionEvent, SessionEventCutField } from '../../../../shared/factory-contract';

/* A note under an item about what the Chat can't show, each with a way to
   the Terminal: a field the append cut, an answer stored as its length only,
   or a command stored as `[redacted]`. */
export type ChatNote = 'prompt_cut' | 'reply_cut' | 'input_cut' | 'output_cut' | 'answer_length' | 'command_not_stored';

/* What opened a turn that isn't the user's prompt. */
export type CoworkLineKind = 'wrap_up' | 'unseen_prompt' | 'mail' | 'peer_message' | 'task_notification' | 'resume';

interface ChatItemBase {
  /* The event's seq, which keys the item. */
  readonly seq: number;
  readonly at: string;
  /* The seq of the prompt whose turn holds the item, the span from one
     prompt to the next; null before the first prompt. */
  readonly turn: number | null;
  readonly notes: readonly ChatNote[];
}

export interface ChatPrompt extends ChatItemBase {
  readonly kind: 'prompt';
  readonly text: string;
  /* Sent from the Library tray. */
  readonly tray: boolean;
}

export interface ChatCoworkLine extends ChatItemBase {
  readonly kind: 'cowork_line';
  readonly line: CoworkLineKind;
  /* The prompt text under the line; null when the line shows none. */
  readonly text: string | null;
}

export interface ChatStep extends ChatItemBase {
  readonly kind: 'step';
  readonly tool: string;
  /* A short summary of the input for the closed step; empty when none reads well. */
  readonly summary: string;
  /* The folder a search ran in, which the closed step names after the
     pattern in its summary; null for any other step. */
  readonly scope: string | null;
  readonly input: unknown;
  /* The shell command the input names, which an open step shows as Code mode's shell step does. */
  readonly command: string | null;
  readonly output: string | null;
  readonly success: boolean;
  /* A subagent's or a teammate's step. */
  readonly subagent: boolean;
  /* An otel-only step, which shows its tool's name and nothing more. */
  readonly nameOnly: boolean;
}

export interface ChatReply extends ChatItemBase {
  readonly kind: 'reply';
  readonly text: string;
}

/* A Codex tab's Stop with no reply: its replies show in its terminal. */
export interface ChatTerminalReply extends ChatItemBase {
  readonly kind: 'terminal_reply';
}

export interface ChatMark extends ChatItemBase {
  readonly kind: 'compacted' | 'conversation';
}

export type ChatItem = ChatPrompt | ChatCoworkLine | ChatStep | ChatReply | ChatTerminalReply | ChatMark;

/* One prompt in the outline: its seq, its first line and its time. */
export interface OutlineEntry {
  readonly seq: number;
  readonly line: string;
  readonly at: string;
}

export interface ChatModel {
  readonly items: readonly ChatItem[];
  readonly outline: readonly OutlineEntry[];
}

/* The tools whose answer the sidecar stores as its length only. */
const ANSWER_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'mcp__cowork__ask_user', 'request_user_input']);

/* The value the sidecar stores for a command it didn't keep. */
const NOT_STORED = '[redacted]';

/* The input fields a closed step names, first match first. */
const SUMMARY_FIELDS = ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt', 'skill'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The first line of `text` that holds anything, trimmed. */
export function firstLine(text: string): string {
  return text.split(/\r?\n/).map(line => line.trim()).find(Boolean) ?? '';
}

/** The folder a search ran in: the path an input names beside its pattern; null for any other input. */
export function searchScope(input: unknown): string | null {
  if (!isRecord(input) || typeof input.pattern !== 'string' || !input.pattern.trim()) return null;
  return typeof input.path === 'string' && input.path.trim() ? firstLine(input.path) : null;
}

/** What a closed step names of its input: a command, a path, a pattern or a description. A search names its pattern, and searchScope the folder. */
export function stepSummary(input: unknown): string {
  if (typeof input === 'string') return firstLine(input);
  if (!isRecord(input)) return '';
  const { pattern } = input;
  if (typeof pattern === 'string' && searchScope(input) !== null) return firstLine(pattern);
  for (const field of SUMMARY_FIELDS) {
    const value = input[field];
    if (typeof value === 'string' && value.trim()) return firstLine(value);
  }
  return '';
}

function cut(event: SessionEvent, field: SessionEventCutField): boolean {
  return event.partial_fields.includes(field);
}

function stepNotes(event: Extract<SessionEvent, { kind: 'tool.used' }>): ChatNote[] {
  const { tool_name: tool, input } = event.data;
  const notes: ChatNote[] = [];
  if (isRecord(input) && input.command === NOT_STORED) notes.push('command_not_stored');
  if (ANSWER_TOOLS.has(tool) && isRecord(input) && 'answer_chars' in input) notes.push('answer_length');
  if (cut(event, 'input')) notes.push('input_cut');
  if (cut(event, 'output')) notes.push('output_cut');
  return notes;
}

/** `events`, in seq order, as the Chat's items and outline. */
export function chatModel(events: readonly SessionEvent[], harness: HostedHarness): ChatModel {
  const hookToolUses = new Set(events.flatMap(event => (event.kind === 'tool.used' && event.source === 'hook'
    && event.data.tool_use_id !== null ? [event.data.tool_use_id] : [])));
  const items: ChatItem[] = [];
  const outline: OutlineEntry[] = [];
  /* This conversation's turn indexes that showed an end, and the replies
     each showed, so a turn that ends twice shows its end once. */
  let endedTurns = new Set<number>();
  let replies = new Set<string>();
  let turn: number | null = null;
  for (const event of events) {
    const base = { seq: event.seq, at: event.at, turn };
    switch (event.kind) {
      case 'turn.started': {
        const { opened_by: opener, prompt, spans, command } = event.data;
        if (command === 'compact') break;
        const promptNotes: ChatNote[] = cut(event, 'prompt') ? ['prompt_cut'] : [];
        if (opener === 'wrap_up') {
          items.push({ ...base, kind: 'cowork_line', line: 'wrap_up', text: null, notes: [] });
        } else if (opener === 'mail' || opener === 'peer_message' || opener === 'task_notification' || opener === 'resume') {
          items.push({ ...base, kind: 'cowork_line', line: opener, text: prompt, notes: promptNotes });
        } else if (prompt === null) {
          items.push({ ...base, kind: 'cowork_line', line: 'unseen_prompt', text: null, notes: [] });
        } else {
          turn = event.seq;
          items.push({ ...base, turn, kind: 'prompt', text: prompt, tray: spans.some(span => span.origin === 'tray_fence'), notes: promptNotes });
          outline.push({ seq: event.seq, line: firstLine(prompt), at: event.at });
        }
        break;
      }
      case 'tool.used': {
        const { tool_name: tool, tool_use_id: id, input, output, success, from_agent: subagent } = event.data;
        const otel = event.source === 'otel';
        if (otel && id !== null && hookToolUses.has(id)) break;
        items.push({
          ...base, kind: 'step', tool, success, subagent, nameOnly: otel,
          summary: otel ? '' : stepSummary(input), scope: otel ? null : searchScope(input),
          input: otel ? null : input, output: otel ? null : output,
          command: !otel && isRecord(input) && typeof input.command === 'string' ? input.command : null,
          notes: otel ? [] : stepNotes(event),
        });
        break;
      }
      case 'turn.ended': {
        const { turn_index: index, reply, reason, phantom, restored } = event.data;
        if (phantom || restored) break;
        if (reply?.trim()) {
          const key = `${index}\u0000${reply}`;
          if (replies.has(key)) break;
          replies.add(key);
          endedTurns.add(index);
          items.push({ ...base, kind: 'reply', text: reply, notes: cut(event, 'reply') ? ['reply_cut'] : [] });
        } else if (harness === 'codex_tab' && reason === 'stop' && !endedTurns.has(index)) {
          endedTurns.add(index);
          items.push({ ...base, kind: 'terminal_reply', notes: [] });
        }
        break;
      }
      case 'compacted':
        items.push({ ...base, kind: 'compacted', notes: [] });
        break;
      case 'conversation.started':
        endedTurns = new Set();
        replies = new Set();
        items.push({ ...base, kind: 'conversation', notes: [] });
        break;
    }
  }
  return { items, outline };
}
