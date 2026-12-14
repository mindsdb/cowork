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
 *   blocked, is a step with its name only. A step shows its tool's output as
 *   text (outputText), not as the JSON the sidecar stores of the hook's
 *   tool_response.
 * - A turn.ended with a reply is a reply. A phantom or restored end, or one
 *   with no reply, adds nothing, except that a Codex tab's Stop with no reply
 *   says replies show in its terminal, unless its turn already showed an
 *   end. An end with the same turn_index and reply as one the conversation
 *   already shows, as a Codex turn's second Stop, adds nothing.
 * - Claude Code submits a prompt typed while a turn runs, which opens the
 *   next turn, just before that turn's Stop. So an end goes before the
 *   prompts and Cowork lines of later turns that came in ahead of it, as
 *   the Terminal shows them; this is the one place the list leaves seq
 *   order.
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
  /* The text an open step shows of the tool's output (outputText); null for none. */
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

/* The tools whose response repeats the file text their input sent, which
   the open step shows from the input. */
const FILE_EDIT_TOOLS: ReadonlySet<string> = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

/* Claude Code's Bash response: `{"stdout": "…", "stderr": "", "interrupted": false, …}`. */
interface ShellResponse {
  readonly stdout: string;
  readonly stderr: string;
}

function isShellResponse(value: unknown): value is ShellResponse {
  return isRecord(value) && typeof value.stdout === 'string' && typeof value.stderr === 'string';
}

/* Claude Code's Read response for a text file: `{"type": "text", "file": {"filePath": "…", "content": "…", …}}`. */
interface ReadResponse {
  readonly type: 'text';
  readonly file: { readonly content: string };
}

function isReadResponse(value: unknown): value is ReadResponse {
  return isRecord(value) && value.type === 'text' && isRecord(value.file) && typeof value.file.content === 'string';
}

/* A shell's stdout, then its stderr when it holds any. */
function shellText(stdout: string, stderr: string): string {
  return [stdout, stderr].filter(Boolean).join('\n');
}

/* Where the text of a Bash response's stdout, the stderr after it, and a
   Read response's file content start, in the JSON the sidecar writes. */
const SHELL_START = /^\{\s*"stdout"\s*:\s*"/;
const STDERR_NEXT = /^\s*,\s*"stderr"\s*:\s*"/;
const READ_START = /^\{\s*"type"\s*:\s*"text"\s*,\s*"file"\s*:\s*\{\s*"filePath"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*"content"\s*:\s*"/;

const JSON_ESCAPES: ReadonlyMap<string, string> = new Map([
  ['"', '"'], ['\\', '\\'], ['/', '/'], ['b', '\b'], ['f', '\f'], ['n', '\n'], ['r', '\r'], ['t', '\t'],
]);

interface LeadingString {
  readonly value: string;
  /* The index after its closing quote; null when the text ends first. */
  readonly end: number | null;
}

/* The JSON string whose text starts at `start` of `text`, read up to its
   closing quote, or as far as the text holds whole characters of it. */
function leadingJsonString(text: string, start: number): LeadingString {
  let value = '';
  let at = start;
  while (at < text.length) {
    const char = text[at];
    if (char === '"') return { value, end: at + 1 };
    if (char !== '\\') {
      value += char;
      at += 1;
      continue;
    }
    const escape = text[at + 1];
    const hex = text.slice(at + 2, at + 6);
    if (escape === 'u' && /^[\da-fA-F]{4}$/.test(hex)) {
      value += String.fromCharCode(parseInt(hex, 16));
      at += 6;
    } else if (escape !== undefined && JSON_ESCAPES.has(escape)) {
      value += JSON_ESCAPES.get(escape);
      at += 2;
    } else {
      /* An escape the cut split. */
      break;
    }
  }
  return { value, end: null };
}

/* As much of a Bash or Read response's text as a JSON that doesn't parse
   holds: the append's 8 KiB cut ends it early, and a redacted credential
   can take a closing quote with it. Null for any other text. */
function partialResponseText(output: string): string | null {
  const shell = SHELL_START.exec(output);
  if (shell) {
    const stdout = leadingJsonString(output, shell[0].length);
    if (stdout.end === null) return stdout.value;
    const next = STDERR_NEXT.exec(output.slice(stdout.end));
    return shellText(stdout.value, next ? leadingJsonString(output, stdout.end + next[0].length).value : '');
  }
  const read = READ_START.exec(output);
  return read ? leadingJsonString(output, read[0].length).value : null;
}

/* The text of a JSON Bash or Read response; null for any other JSON. */
function responseText(output: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(output);
  } catch {
    return partialResponseText(output);
  }
  if (isShellResponse(value)) return shellText(value.stdout, value.stderr);
  if (isReadResponse(value)) return value.file.content;
  return null;
}

/**
 * The text an open step shows of `output`, which the sidecar stores as the
 * JSON text of a Claude Code hook's tool_response, or as the tool's text
 * when it answered text: a shell's stdout, then its stderr when it holds
 * any, or the content of a file Read read. A Write or an edit that
 * succeeded shows none, since its response repeats the text the step shows
 * from its input. Any other output shows as it is. Null when nothing shows.
 */
export function outputText(tool: string, output: string | null, success: boolean): string | null {
  if (output === null || (success && FILE_EDIT_TOOLS.has(tool))) return null;
  const text = output.startsWith('{') ? responseText(output) ?? output : output;
  return text || null;
}

function cut(event: SessionEvent, field: SessionEventCutField): boolean {
  return event.partial_fields.includes(field);
}

/* A step's notes. A cut output gets its note only when the step shows it. */
function stepNotes(event: Extract<SessionEvent, { kind: 'tool.used' }>, outputShown: boolean): ChatNote[] {
  const { tool_name: tool, input } = event.data;
  const notes: ChatNote[] = [];
  if (isRecord(input) && input.command === NOT_STORED) notes.push('command_not_stored');
  if (ANSWER_TOOLS.has(tool) && isRecord(input) && 'answer_chars' in input) notes.push('answer_length');
  if (cut(event, 'input')) notes.push('input_cut');
  if (cut(event, 'output') && outputShown) notes.push('output_cut');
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
  /* The turn_index each prompt and Cowork line opened, by seq. */
  const opened = new Map<number, number>();
  /* An end of turn `index`, placed before the trailing prompts and lines of
     later turns, with the outline turn of the item it follows. */
  const pushEnd = (item: Extract<ChatItem, { kind: 'reply' | 'terminal_reply' }>, index: number) => {
    let at = items.length;
    while (at > 0 && (opened.get(items[at - 1].seq) ?? index) > index) at -= 1;
    items.splice(at, 0, at === items.length ? item : { ...item, turn: at > 0 ? items[at - 1].turn : null });
  };
  for (const event of events) {
    const base = { seq: event.seq, at: event.at, turn };
    switch (event.kind) {
      case 'turn.started': {
        const { opened_by: opener, prompt, spans, command } = event.data;
        if (command === 'compact') break;
        opened.set(event.seq, event.data.turn_index);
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
        const shown = otel ? null : outputText(tool, output, success);
        items.push({
          ...base, kind: 'step', tool, success, subagent, nameOnly: otel,
          summary: otel ? '' : stepSummary(input), scope: otel ? null : searchScope(input),
          input: otel ? null : input, output: shown,
          command: !otel && isRecord(input) && typeof input.command === 'string' ? input.command : null,
          notes: otel ? [] : stepNotes(event, shown !== null),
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
          pushEnd({ ...base, kind: 'reply', text: reply, notes: cut(event, 'reply') ? ['reply_cut'] : [] }, index);
        } else if (harness === 'codex_tab' && reason === 'stop' && !endedTurns.has(index)) {
          endedTurns.add(index);
          pushEnd({ ...base, kind: 'terminal_reply', notes: [] }, index);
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
