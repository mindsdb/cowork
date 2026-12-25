import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';
import {
  dialogHoldsSend, findInputBox, readBoxMessage, readBoxWords, readInputArea, readScreenVerdict, rowText, screenMessage, SCREEN_TERMINAL_OPTIONS,
  snapshotBoxFrame, snapshotOf, stoppedEntryIs, type BoxFrame, type ScreenMessage, type ScreenMessagePart,
} from './claude-screen';
import {
  createRestoreWatch, liveBoxReader, liveQueuedReader, liveRecallReader, RESTORE_WATCHES_MAX, type RestoreReportKind, type RestoreWatch,
} from './restore-watch';
import { promptHead } from './screen-skeleton';

/*
 * Replays the restore watch's live recordings through
 * the real watch on a headless terminal made as the pty host makes its
 * mirror.
 *
 * __fixtures__/restore-watch/ holds round 11's recordings of Claude Code
 * 2.1.337 in a hosted tab's environment (CLAUDE_CODE_DISABLE_AGENT_VIEW=1,
 * CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1, --setting-sources
 * project,local, --strict-mcp-config, Haiku), six sessions run side by side
 * at 120x32 and 100x24 with tray-shaped messages of 1, 3 and 5 notes, typed
 * and pasted in parts as Cowork types them. Each <session>.bin.gz holds every
 * output chunk tmux's pipe-pane got, each as its wall time in microseconds
 * (u64 LE), its length (u32 LE) and its bytes, with the recorder's folder
 * replaced by a path of the same length. recordings.json gives each
 * session's sends (the scenario, the send id, the parts, when Cowork's Enter
 * and the user's keys went in), the recorder's marks with each key, and each
 * hook's start and end as the hooks logged them: a relay hook that answers
 * at once, as Cowork's relay does, and the user's hooks that slept or
 * blocked as the scenario set them.
 *
 * recordings-r12.json and its r12-*.bin.gz add round 12's recordings, made
 * the same way: a hook that blocks the message twice, an Esc in the Enter's
 * write and 40 ms after it, a user hook that answers `{"continue": false}`
 * at an idle and a working writer, two queued messages one Up takes back at
 * 100x24 with 3 and 5 notes, an Up that recalls a tall delivered message
 * from history, the user's own paste, and rewind picks and blocking hooks on
 * a tab resized so the restored box fills the screen less one row, exactly,
 * or one row more. Their marks also carry each resize (`rows`, `cols`).
 *
 * recordings-r13.json and its r13-*.bin.gz add round 13's recordings, made
 * through node-pty or tmux with the same flags: plain submits of tall
 * messages at tabs that fit them less a row, exactly and with a row to
 * spare (npty to npty4, t100), a message a `{"continue": false}` hook
 * stops after another message of the same page that ends with the same
 * line, then the user's own long prompt (sh120), the user's Up or Ctrl+P
 * during a blocking hook, whose prompt Claude Code puts back after the
 * recalled one (c-blockhistc1, c-blockhist31), Cowork typing the next
 * message while a hook blocks the last one (c-blocktyping1,
 * c-blocktypingenter1), sends at an idle and a working writer whose hooks
 * sleep, pass or block (h120, h100), and the bypass permissions warning at
 * a launch that allows bypass, with Shift+Tab and Esc on it (dlg120,
 * dlgesc120). Their hooks stamp their start with a C stamper at the hook's
 * spawn, which the native hook client Cowork installs stamps about 12 ms
 * later behind its shim, so each session's `stamp_offset_ms` (12) is
 * already added to its hook times; npty4's stamper runs behind a shim like
 * the native client's (0). Round 11's and 12's relay hooks stamped later
 * than the native client does.
 *
 * recordings-ctrl-r.json adds Claude Code 2.1.337's screens around a Ctrl+R
 * history search whose match the user accepts, captured from a node-pty
 * mirror at 120x32 with no hooks: the session's own prompt accepted with Tab
 * (ctrlr-tab-same), a tray message from history accepted with Esc
 * (ctrlr-esc), and an earlier partial match left in the box under "no
 * matching prompt:" accepted with Tab (ctrlr-tab-stale). Each accepted box
 * holds the match as plain text, under a top rule with no "History" label
 * and with no search footer, and an accept renumbers the match's paste
 * placeholder (#1 to #2). These sessions hold the captured screens
 * (`frames`), not the pty's chunks: each replays as one chunk that draws the
 * whole screen, at the time it was captured. Their sends stand for an open
 * send whose message the match shows: the session's prompt, or a send
 * entered before the session whose message is the match's text before its
 * placeholder. The user's typing, as the recorder wrote it, is one key every
 * TYPED_KEY_MS.
 *
 * recordings-ctrl-r-ends.json adds screens captured the same way around the
 * keys that end a search or follow an accept, with the frames before the
 * first arm, which no watch reads, and the recorder's quit left out. At an
 * idle writer: Ctrl+C on a matching query, which closes the search and puts
 * back the empty box (ctrlr-cc) or the user's draft (ctrlr-cc-draft), an
 * Esc on a query that matches nothing, which closes it the same way
 * (ctrlr-esc-none), Backspace on an empty query, which leaves it open
 * (ctrlr-bs), and an Esc after a Tab accept, which leaves the match in the
 * box under "esc again to clear" (ctrlr-accept-esc). With a message queued
 * under a turn that runs a 20 s Bash command: Tab, then an Esc that stops
 * the turn, after which Claude Code sends the queued message as the next
 * turn and keeps the match in the box (ctrlr-q-tab-esc); Ctrl+C, which
 * closes only the search, then an Esc that sends the queued message the
 * same way (ctrlr-q-cc-esc); Ctrl+C, then Up, which puts the queued message
 * back in the box (ctrlr-q-cc-up); Tab, then Up, which puts it back over
 * the match (ctrlr-q-tab-up); and an Esc in the search, which only accepts
 * its match while the turn runs on (ctrlr-q-search-esc). Then Tab and Up on
 * a 33-line message queued under a 60 s Bash command, which puts it back
 * over the match in a box taller than the tab, with no top rule in sight
 * (ctrlr-q-tab-up-tall), and, at an idle writer after two prompts, Tab on
 * the newer one's match and Up, which recalls that prompt from history
 * under its "History" label (ctrlr-accept-up). Their sends stand for
 * Cowork's message: the session's own prompt, the queued message, or, in
 * ctrlr-cc-draft, a send entered before the session whose message is the
 * match.
 *
 * The replay arms each send's watch at the end of the scenario before it, as
 * Cowork's first write would arm it after the box was cleared, enters it at
 * the Enter's mark, hands the watch each key a mark names as the pty host
 * hands it the user's writes, resizes the mirror at each resize mark, and
 * hands the watch each relay UserPromptSubmit hook HOOK_DELIVERY_MS after
 * it started. Every watch stays armed for the rest of its session, as an
 * open send does until the sidecar closes it, returned or not.
 */

const DIR = join(__dirname, '__fixtures__', 'restore-watch');
/* How long a hook's start takes to reach the pty host through the relay,
   desktop main and the host's port. */
const HOOK_DELIVERY_MS = 5;

interface RecordedSend {
  readonly scenario: string;
  readonly send: string;
  readonly parts: ReadonlyArray<readonly ['typed' | 'pasted', string]>;
  readonly enter_ms?: number;
  readonly key_ms?: number;
  readonly edit_ms?: number;
  readonly confirm_ms?: number;
  readonly back_ms?: number;
  /* The user's Enter on the restored message, in a scenario that blocks it again. */
  readonly resubmit_ms?: number;
  /* The parts Cowork wrote before its Stop, for a send whose typing stopped. */
  readonly written?: ReadonlyArray<readonly ['typed' | 'pasted', string]>;
}

interface RecordedHook {
  readonly t_ms: number;
  readonly phase: 'start' | 'end';
  readonly who: 'relay' | 'user';
  readonly event: string;
  readonly first?: string | null;
  readonly agent_id?: string | null;
}

interface RecordedMark {
  readonly label: string;
  readonly t_ms: number;
  readonly key?: readonly string[];
  /* The tab's size from this mark on, on a resize mark. */
  readonly rows?: number;
  readonly cols?: number;
  /* The text the user typed from this mark on, one key every TYPED_KEY_MS. */
  readonly typed?: string;
}

/* A screen captured from the mirror: when, each row's text, and each run of
   dim cells as its row and its columns [from, to). */
interface RecordedFrame {
  readonly t_ms: number;
  readonly cursor: readonly [number, number];
  readonly rows: readonly string[];
  readonly dim: ReadonlyArray<readonly [number, number, number]>;
}

interface RecordedSession {
  readonly name: string;
  readonly cols: number;
  readonly rows: number;
  readonly sends: readonly RecordedSend[];
  readonly hooks: readonly RecordedHook[];
  readonly marks: readonly RecordedMark[];
  /* The captured screens, for a session recorded as screens, not chunks. */
  readonly frames?: readonly RecordedFrame[];
}

interface Chunk {
  readonly at: number;
  readonly bytes: Uint8Array;
}

/* What the replay saw of one send. */
interface ReplayedSend {
  readonly session: string;
  readonly send: RecordedSend;
  readonly message: ScreenMessage;
  /* Each report the watch made: what it saw, when the mirror got the chunk
     that drew it, and when the watch could post it, which is later only
     when the hook that showed it came after the chunk. */
  readonly reports: Array<{ readonly kind: RestoreReportKind; readonly at: number; readonly postedAt: number }>;
  /* Each chunk after the Enter whose box held the message, by readBoxMessage
     on the replayed screen, with its time. */
  readonly heldFrames: number[];
  /* Each chunk after the Enter whose box shows the send's id. */
  readonly idFrames: number[];
  /* Each chunk after the Enter whose transcript showed the message's entry
     ended by Claude Code's "Operation stopped by hook" row. */
  readonly stopFrames: number[];
  /* Each chunk after the Enter whose box didn't hold the message. */
  readonly outFrames: number[];
  /* When the replay's frames cost the watch, in milliseconds each. */
  readonly frameCosts: number[];
}

function recordedSessions(): RecordedSession[] {
  return ['recordings.json', 'recordings-r12.json', 'recordings-r13.json', 'recordings-ctrl-r.json', 'recordings-ctrl-r-ends.json']
    .flatMap((file) => (JSON.parse(readFileSync(join(DIR, file), 'utf8')) as { sessions: RecordedSession[] }).sessions);
}

/* The bytes the terminal sends for each key a mark names by tmux's name. A
   paste is any write that is no history key. */
const KEY_BYTES: Readonly<Record<string, string>> = {
  Enter: '\r', Escape: '\x1b', Up: '\x1b[A', Down: '\x1b[B', 'C-c': '\x03', 'C-p': '\x10', 'C-n': '\x0e', 'C-u': '\x15', 'C-r': '\x12', Tab: '\t',
  BTab: '\x1b[Z', BSpace: '\x7f', x: 'x', paste: '\x1b[200~',
};
/* The pace of the user's typing in the screen recordings (RecordedMark.typed). */
const TYPED_KEY_MS = 40;

/* The chunk that draws a captured screen whole: each row from its first
   column, with its dim runs dim, then the cursor where it was. Each
   character of these screens takes one cell. */
function frameChunk(frame: RecordedFrame): Chunk {
  let bytes = '\x1b[0m\x1b[H\x1b[2J';
  frame.rows.forEach((text, y) => {
    bytes += `\x1b[${y + 1};1H`;
    let dim = false;
    [...text].forEach((char, x) => {
      const inDim = frame.dim.some(([row, from, to]) => row === y && x >= from && x < to);
      if (inDim !== dim) bytes += inDim ? '\x1b[2m' : '\x1b[22m';
      dim = inDim;
      bytes += char;
    });
    if (dim) bytes += '\x1b[22m';
  });
  bytes += `\x1b[${frame.cursor[1] + 1};${frame.cursor[0] + 1}H`;
  return { at: frame.t_ms, bytes: Buffer.from(bytes) };
}

function chunksOf(session: RecordedSession): Chunk[] {
  if (session.frames) return session.frames.map(frameChunk);
  const raw = gunzipSync(readFileSync(join(DIR, `${session.name}.bin.gz`)));
  const chunks: Chunk[] = [];
  for (let i = 0; i < raw.length;) {
    const at = Number(raw.readBigUInt64LE(i)) / 1_000;
    const length = raw.readUInt32LE(i + 8);
    chunks.push({ at, bytes: raw.subarray(i + 12, i + 12 + length) });
    i += 12 + length;
  }
  return chunks;
}

function messageOf(send: RecordedSend): ScreenMessage {
  const parts: ScreenMessagePart[] = send.parts.map(([kind, text]) => ({ kind, text }));
  return screenMessage(parts)!;
}

/* A prompt the user types into the box from `at` on, one key every
   PROMPT_KEY_MS, which the replay draws on the box's glyph row as Claude
   Code redraws it at each key, and then clears with Ctrl+U. */
interface UserPrompt {
  readonly at: number;
  readonly text: string;
}

const PROMPT_KEY_MS = 4;

type Event =
  | { readonly at: number; readonly kind: 'chunk'; readonly chunk: Chunk }
  | { readonly at: number; readonly kind: 'draw'; readonly key: string; readonly text: string }
  | { readonly at: number; readonly kind: 'arm'; readonly send: RecordedSend }
  | { readonly at: number; readonly kind: 'enter'; readonly send: RecordedSend }
  | { readonly at: number; readonly kind: 'key'; readonly bytes: string }
  | { readonly at: number; readonly kind: 'resize'; readonly cols: number; readonly rows: number }
  | { readonly at: number; readonly kind: 'hook'; readonly startedAt: number; readonly head: string };

/* The order of events at the same time: arms, keys, Enters and resizes go
   before the chunk the pty answers them with, and the key of Cowork's Enter
   before its enter, as the pty host hands them over. */
const ORDER: Record<Event['kind'], number> = { arm: 0, key: 1, enter: 2, resize: 3, hook: 4, chunk: 5, draw: 5 };

/* An older open send that shares the row's note lines, link lines and
   pasted line counts but not its first line, armed and entered at the
   session's start, for the rows where the box could hold either. */
function ghostOf(send: RecordedSend): RecordedSend {
  const [first, ...rest] = send.parts;
  return { ...send, send: `${send.send}_older`, parts: [['typed', first[1].replace(send.send, `${send.send}_older`)], ...rest] };
}

/* The chunk that draws `text` as the input on the box's glyph row, from
   its third column, with the rest of the row cleared. */
function promptChunk(terminal: Terminal, at: number, text: string): Chunk {
  const screen = snapshotOf(terminal);
  const box = findInputBox(screen.rows.map((row) => rowText(row.map((run) => run.text).join(''))), screen.cols);
  if (!box || box.glyph === null) throw new Error(`no input box to type into at ${at}`);
  return { at, bytes: Buffer.from(`\x1b[${box.first + 1};3H\x1b[0m${text}\x1b[K`) };
}

/* Replays a session's chunks through the watch, with the sends it typed,
   an older ghost (ghostOf) of each send `ghosts` names, and the user's own
   `prompts`. */
async function replaySession(
  session: RecordedSession, ghosts: ReadonlySet<string> = new Set(), prompts: readonly UserPrompt[] = [],
): Promise<ReplayedSend[]> {
  const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
  const watch: RestoreWatch = createRestoreWatch();
  const read = liveBoxReader(terminal);
  const recalls = liveRecallReader(terminal);
  const takesQueued = liveQueuedReader(terminal);
  const ends = session.marks.filter((mark) => mark.label === 'idle-start' || mark.label.endsWith('-end'));
  const startedAt = Math.min(...ends.map((mark) => mark.t_ms));
  const events: Event[] = chunksOf(session).map((chunk) => ({ at: chunk.at, kind: 'chunk', chunk }));
  for (const mark of session.marks) {
    for (const key of mark.key ?? []) events.push({ at: mark.t_ms, kind: 'key', bytes: KEY_BYTES[key] });
    [...mark.typed ?? ''].forEach((key, index) => events.push({ at: mark.t_ms + index * TYPED_KEY_MS, kind: 'key', bytes: key }));
    if (mark.label === 'resize' && mark.rows !== undefined) events.push({ at: mark.t_ms, kind: 'resize', cols: mark.cols ?? session.cols, rows: mark.rows });
  }
  const replayed = new Map<string, ReplayedSend>();
  const track = (send: RecordedSend) => replayed.set(send.send, {
    session: session.name, send, message: messageOf(send), reports: [], heldFrames: [], idFrames: [], stopFrames: [], outFrames: [], frameCosts: [],
  });
  session.sends.forEach((send, index) => {
    /* Cowork's first write, which round 13's recorders mark; else the
       scenario starts at the end of the one before it. */
    const armAt = session.marks.find((mark) => mark.label === `${send.scenario}-arm`)?.t_ms
      ?? Math.max(...ends.filter((mark) => mark.t_ms < (send.enter_ms ?? ends[index + 1]?.t_ms ?? Infinity)).map((mark) => mark.t_ms));
    events.push({ at: armAt, kind: 'arm', send });
    if (send.enter_ms !== undefined) events.push({ at: send.enter_ms, kind: 'enter', send });
    track(send);
    if (ghosts.has(send.send)) {
      const ghost = ghostOf(send);
      const ghostAt = startedAt - 1;
      events.push({ at: ghostAt, kind: 'arm', send: ghost }, { at: ghostAt, kind: 'enter', send: { ...ghost, enter_ms: ghostAt } });
      track({ ...ghost, enter_ms: ghostAt });
    }
  });
  for (const hook of session.hooks) {
    if (hook.who !== 'relay' || hook.phase !== 'start' || hook.event !== 'UserPromptSubmit' || hook.agent_id) continue;
    events.push({ at: hook.t_ms + HOOK_DELIVERY_MS, kind: 'hook', startedAt: hook.t_ms, head: promptHead(hook.first ?? '') });
  }
  for (const prompt of prompts) {
    const keys = [...prompt.text];
    keys.forEach((key, index) => events.push({ at: prompt.at + index * PROMPT_KEY_MS, kind: 'draw', key, text: keys.slice(0, index + 1).join('') }));
    events.push({ at: prompt.at + keys.length * PROMPT_KEY_MS, kind: 'draw', key: KEY_BYTES['C-u'], text: '' });
  }
  events.sort((a, b) => a.at - b.at || ORDER[a.kind] - ORDER[b.kind]);
  const entered = new Set<string>();
  const take = (reports: ReadonlyArray<{ id: string; kind: RestoreReportKind; at: number }>, postedAt: number) => {
    for (const report of reports) replayed.get(report.id)!.reports.push({ kind: report.kind, at: report.at, postedAt: Math.max(postedAt, report.at) });
  };
  /* The pty host's settle read (pty-host-screen.ts's settleLater): a read
     of the box when the watch's settleAt is due, again while one waits. */
  let settleAt: number | null = null;
  const settleBefore = (at: number) => {
    while (settleAt !== null && settleAt <= at) {
      const due = settleAt;
      take(watch.frame(read, due), due);
      settleAt = watch.settleAt();
      if (settleAt !== null && settleAt <= due) settleAt = null;
    }
  };
  for (const event of events) {
    settleBefore(event.at);
    if (event.kind === 'arm') {
      watch.arm({ id: event.send.send, message: messageOf(event.send) });
    } else if (event.kind === 'enter') {
      watch.enter(event.at);
      entered.add(event.send.send);
    } else if (event.kind === 'key') {
      watch.key(event.bytes, recalls, takesQueued);
    } else if (event.kind === 'resize') {
      terminal.resize(event.cols, event.rows);
    } else if (event.kind === 'hook') {
      take(watch.promptHook(event.startedAt, event.head), event.at);
    } else {
      if (event.kind === 'draw') watch.key(event.key, recalls, takesQueued);
      const chunk = event.kind === 'draw' ? promptChunk(terminal, event.at, event.text) : event.chunk;
      await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
      const started = performance.now();
      const reports = watch.frame(read, event.at);
      const cost = performance.now() - started;
      take(reports, event.at);
      const screen = snapshotOf(terminal);
      const stopped = snapshotBoxFrame(screen)?.stopped ?? [];
      for (const id of entered) {
        const send = replayed.get(id)!;
        send.frameCosts.push(cost);
        const held = readBoxMessage(screen, send.message);
        if (held === 'held' || held === 'held_tall') send.heldFrames.push(event.at);
        else if (held === 'not_held') send.outFrames.push(event.at);
        if (readInputArea(screen)?.text.includes(send.send.send)) send.idFrames.push(event.at);
        if (stopped.some((entry) => stoppedEntryIs(entry, send.message))) send.stopFrames.push(event.at);
      }
    }
    if (settleAt === null && (event.kind === 'chunk' || event.kind === 'draw' || event.kind === 'hook')) settleAt = watch.settleAt();
  }
  settleBefore(Infinity);
  terminal.dispose();
  return [...replayed.values()];
}

/* Each row of the restore table by its scenario: what the scenario did, and
   whether the input box newly held the message, or Claude Code drew its
   stop row under it (`kind` `stopped`), by the recorder's tmux captures and
   its hooks (the truth), how many times (`reports`, 1 unless given), and
   what caused the restore when it wasn't the row's key (`fromEnter`).
   Ctrl+P came after the queue drained in d120x32n3-s3, so Claude Code
   recalled the delivered message from history under its label there, and
   the row is a no-restore control. In d100x24n5-s4's Esc then Ctrl+C,
   Claude Code drew the message back in a box that filled the screen
   exactly, its glyph row on the screen's first row with no rule over it,
   for about 100 ms before the Ctrl+C emptied it. `unseen` names the
   sessions where the box newly held the message but the screen never showed
   its own text (restore-watch.ts's module header), and why: the watch
   reports nothing there, by C11. */
interface Row {
  readonly what: string;
  readonly truth: boolean | Record<string, boolean>;
  readonly unseen?: Record<string, string>;
  readonly fromEnter?: true;
  /* How long the scenario's blocking hook sleeps: the restore comes no
     sooner after the Enter, and it is the first frame whose box shows the
     send's id, since the next message Cowork types meanwhile shows the
     message's shared lines. */
  readonly afterMs?: number;
  readonly kind?: RestoreReportKind;
  readonly reports?: number;
}
const ROWS: Record<string, Row> = {
  esc: { what: 'a lone Esc 250 ms after Enter, before output', truth: true },
  escesc: { what: 'Esc Esc 100 ms apart, 250 ms after Enter', truth: true },
  earlyesc0: { what: 'Esc in the same write as Enter', truth: true },
  earlyesc40: { what: 'Esc 40 ms after Enter', truth: true },
  earlyesc: { what: "Esc in Enter's write while a 0.6 s user prompt hook runs", truth: true },
  hookesc: { what: 'Esc 1.2 s into a 3 s user prompt hook', truth: true },
  escctrlc: { what: 'Esc 250 ms after Enter, then Ctrl+C 120 ms later (tall box)', truth: true },
  block2: { what: 'a user prompt hook that exits 2', truth: true },
  blockjson: { what: 'a user prompt hook that answers decision "block"', truth: true },
  blockslow: { what: 'a 1.5 s user prompt hook that exits 2', truth: true },
  fastblock: { what: 'a /bin/sh user prompt hook that exits 2 at once', truth: true },
  block2cc: { what: 'a user prompt hook that exits 2, then Ctrl+C 120 ms after the restore', truth: true, fromEnter: true },
  blockq: { what: 'a user prompt hook that exits 2 on a message queued at a working writer', truth: true },
  sysmsg: { what: "Esc after a fast hook's systemMessage row", truth: true },
  atmention: { what: 'Esc after an "@path" Read row', truth: true },
  rewind: { what: "Esc Esc, Up and Enter on the message's rewind row, then its confirm", truth: true },
  upq: { what: 'Up on the message queued at a working writer', truth: true },
  ctrlpq: { what: 'Ctrl+P on the message queued at a working writer', truth: { 'd120x32n3-s3': false } },
  uphistedit: { what: 'Up on the delivered message, under its History label, then one key', truth: true },
  esctext: { what: 'Esc after the reply streamed text', truth: false },
  uphistory: { what: 'Up on the delivered message, under its History label', truth: false },
  reblock: { what: "a user prompt hook that exits 2, then the user's Enter on the restored message, which it blocks again", truth: true, reports: 2 },
  stopidle: { what: 'a user prompt hook that answers {"continue": false} with a stopReason, at an idle writer', truth: true, kind: 'stopped' },
  stopbare: { what: 'a user prompt hook that answers {"continue": false} with no stopReason', truth: true, kind: 'stopped' },
  stopwork: { what: 'a user prompt hook that answers {"continue": false} on a message queued at a working writer', truth: true, kind: 'stopped' },
  upq2: {
    what: 'one Up on two messages queued at a working writer: the first',
    truth: true,
    unseen: {
      'r12-d100x24n5-s3': "the two messages fill more than the screen, which shows only the second's notes, the first's too, and the second's last line, and the second claims them",
    },
  },
  upq2b: { what: 'one Up on two messages queued at a working writer: the second', truth: true },
  tallhist: { what: 'Up on an empty box after the turn, which recalls the tall delivered message with its History label out of sight', truth: false },
  userpaste: { what: "the user's own paste of as many lines as the message's into an empty box", truth: false },
  rewindfill0: { what: 'a rewind pick on a tab one row shorter than the restored box and its footer', truth: true },
  rewindfill1: { what: 'a rewind pick on a tab exactly as tall as the restored box and its footer', truth: true },
  rewindfill2: { what: 'a rewind pick on a tab one row taller than the restored box and its footer', truth: true },
  shrinkhook0: { what: 'a 2 s user prompt hook that exits 2 while the tab shrinks to the restored box less one row', truth: true, fromEnter: true },
  shrinkhook1: { what: 'a 2 s user prompt hook that exits 2 while the tab shrinks to the restored box exactly', truth: true, fromEnter: true },
  shrinkhook2: { what: 'a 2 s user prompt hook that exits 2 while the tab shrinks to the restored box and one row', truth: true, fromEnter: true },
  ...Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((i) => [`np${i}`, {
    what: 'a plain submit of a message at an idle writer through node-pty, the tab fitting it less a row, exactly or with a row to spare', truth: false,
  }])),
  ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`ts${i}`, { what: 'a plain submit of a tall 5-note message at an idle writer at 100x22 to 100x24', truth: false }])),
  shareA: { what: 'a delivered message whose last line the next message of the same page ends with', truth: false },
  shareB: { what: 'the next message of the same page, stopped by a {"continue": false} hook, then the user\'s own long prompt', truth: true, kind: 'stopped' },
  hA: { what: "a 3 s user prompt hook that exits 2, and the user's Up or Ctrl+P at 1.2 s, which recalls an earlier message: Claude Code puts the message back after it", truth: true, fromEnter: true },
  tA: { what: 'a 3 s user prompt hook that exits 2 while Cowork types the next message, which Claude Code puts the message back after', truth: true, afterMs: 3000 },
  eA: { what: 'a 3 s user prompt hook that exits 2 while Cowork types the next message and presses its Enter', truth: true, afterMs: 3000 },
  eB: { what: 'the next message, whose Enter submits it with the blocked message put back after it', truth: false },
  idlepass: { what: 'a 1.5 s user prompt hook that passes, at an idle writer', truth: false },
  idleblock: { what: 'a 1.5 s user prompt hook that exits 2, at an idle writer', truth: true, fromEnter: true },
  queuedpass: { what: 'a 2 s user prompt hook that passes on a message queued at a working writer', truth: false },
  queuedlong: { what: 'a 7 s user prompt hook that passes on a message queued at a working writer, whose turn ends first', truth: false },
  ctrlrsame: { what: "Ctrl+R on the delivered message's own words, its match accepted with Tab", truth: false },
  ctrlresc: { what: 'Ctrl+R on a tray message in history, its match accepted with Esc, which renumbers its paste placeholder', truth: false },
  ctrlrstale: { what: 'Ctrl+R with no matching prompt, the earlier partial match left in the box accepted with Tab', truth: false },
  ctrlrcc: { what: "Ctrl+R on the delivered message's own words, then Ctrl+C, which closes the search and empties the box", truth: false },
  ctrlrccdraft: { what: "Ctrl+R over the user's draft on an earlier prompt in history, then Ctrl+C, which puts the draft back", truth: false },
  ctrlrescnone: { what: 'Ctrl+R on a query that matches nothing, then Esc, which closes the search and empties the box', truth: false },
  ctrlrbs: { what: 'Ctrl+R, then Backspace on the empty query, which leaves the search open', truth: false },
  ctrlracceptesc: { what: "Ctrl+R on the delivered message's own words, its match accepted with Tab, then Esc at the idle writer", truth: false },
  ctrlrqtabesc: {
    what: 'a message queued at a working writer, Ctrl+R, its match accepted with Tab, then Esc, which sends the queued message as the next turn',
    truth: false,
  },
  ctrlrqccesc: { what: 'a message queued at a working writer, Ctrl+R, Ctrl+C, then Esc, which sends the queued message as the next turn', truth: false },
  ctrlrqccup: { what: 'a message queued at a working writer, Ctrl+R, Ctrl+C, then Up on the queued message', truth: true },
  ctrlrqtabup: { what: 'a message queued at a working writer, Ctrl+R, its match accepted with Tab, then Up, which puts the message back over the match', truth: true },
  ctrlrqsearchesc: { what: 'a message queued at a working writer, Ctrl+R, then Esc in the search, which accepts its match while the turn runs on', truth: false },
  ctrlrqtabuptall: {
    what: 'a 33-line message queued at a working writer, Ctrl+R, its match accepted with Tab, then Up, which puts the message back over the match in a box taller than the tab',
    truth: true,
  },
  ctrlracceptup: { what: "Ctrl+R on the delivered message's own words, its match accepted with Tab, then Up, which recalls it from history", truth: false },
};

function truthOf(row: ReplayedSend): boolean | undefined {
  const truth = ROWS[row.send.scenario]?.truth;
  return typeof truth === 'object' ? truth[row.session] ?? true : truth;
}

/* A restore's first frame after an Enter at `enter`: the first frame
   holding the message, from `cause` on, that comes after a frame showed it
   out, or for a box that never read out, the first from the message's next
   prompt hook's start. */
function firstRestore(row: ReplayedSend, session: RecordedSession, enter: number, cause: number): number | undefined {
  if (ROWS[row.send.scenario]?.afterMs !== undefined) return row.idFrames.find((at) => at >= cause);
  const hook = session.hooks.find((h) => h.who === 'relay' && h.phase === 'start' && h.event === 'UserPromptSubmit' && h.t_ms >= enter
    && (h.first ?? '').startsWith(row.send.send))?.t_ms;
  const firstOut = row.outFrames.find((at) => at >= enter);
  return row.heldFrames.find((at) => at >= cause && firstOut !== undefined && firstOut < at)
    ?? (hook === undefined ? undefined : row.heldFrames.find((at) => at >= hook));
}

/* What the table says of a row: its reports inside the scenario (from its
   Enter to its end mark), and the first frame of each restore it should
   report (firstRestore), one more after a resubmit, or of a stopped row the
   first frame that shows the stop row under the message. */
function rowOf(row: ReplayedSend, session: RecordedSession) {
  const enter = row.send.enter_ms!;
  const end = session.marks.find((mark) => mark.label === `${row.send.scenario}-end` && mark.t_ms > enter)?.t_ms ?? Infinity;
  const spec = ROWS[row.send.scenario];
  const cause = spec?.afterMs !== undefined ? enter + spec.afterMs
    : spec?.fromEnter ? enter : row.send.confirm_ms ?? row.send.edit_ms ?? row.send.key_ms ?? enter;
  const resubmit = row.send.resubmit_ms;
  const expected = spec?.kind === 'stopped'
    ? [row.stopFrames.find((at) => at >= enter)]
    : [firstRestore(row, session, enter, cause), ...resubmit === undefined ? [] : [firstRestore(row, session, resubmit, resubmit)]];
  const inScenario = row.reports.filter((report) => report.at >= enter && report.at <= end);
  return {
    enter, end, cause, expected, restoredAt: expected[0],
    reports: inScenario.filter((report) => !HOOKS_KINDS.has(report.kind)),
    hooks: inScenario.filter((report) => HOOKS_KINDS.has(report.kind)),
    later: row.reports.filter((report) => report.at > end),
  };
}

const HOOKS_KINDS: ReadonlySet<RestoreReportKind> = new Set(['hooks_running', 'hooks_done']);
const SESSIONS = recordedSessions();
/* The tall rows where an older open send shares the placeholder's line count
   and the note lines: only the newest may report. */
const GHOSTS = new Set(['snd_d11s40upq', 'snd_d11s41ctrlpq']);

describe('the restore watch on the live recordings', async () => {
  const replayed = await Promise.all(SESSIONS.map((session) => replaySession(session, GHOSTS)));
  const rows = SESSIONS.flatMap((session, index) => replayed[index]
    .filter((row) => row.send.enter_ms !== undefined && ROWS[row.send.scenario] && !row.send.send.endsWith('_older'))
    .map((row) => ({ session, row, table: rowOf(row, session), truth: truthOf(row) })));

  it('covers every row of the table at 120x32 and 100x24, with 1, 3 and 5 notes, and the resized tab', () => {
    expect(new Set(rows.map(({ row }) => row.send.scenario))).toEqual(new Set(Object.keys(ROWS)));
    expect(new Set(SESSIONS.map((session) => `${session.cols}x${session.rows}`))).toEqual(new Set(['120x32', '100x24', '100x70', '100x23']));
    expect(new Set(SESSIONS.filter((session) => session.sends.length > 0 && !session.frames)
      .map((session) => session.sends[0].parts.filter(([kind]) => kind === 'pasted').length))).toEqual(new Set([1, 3, 5]));
  });

  it('draws each captured screen of the Ctrl+R recordings as it was captured', async () => {
    const recorded = SESSIONS.filter((session) => session.frames);
    expect(recorded.map((session) => session.name)).toEqual([
      'ctrlr-tab-same', 'ctrlr-esc', 'ctrlr-tab-stale', 'ctrlr-cc', 'ctrlr-cc-draft', 'ctrlr-esc-none', 'ctrlr-bs', 'ctrlr-accept-esc',
      'ctrlr-q-tab-esc', 'ctrlr-q-cc-esc', 'ctrlr-q-cc-up', 'ctrlr-q-tab-up', 'ctrlr-q-search-esc', 'ctrlr-q-tab-up-tall', 'ctrlr-accept-up',
    ]);
    for (const session of recorded) {
      const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
      for (const frame of session.frames!) {
        await new Promise<void>((resolve) => terminal.write(frameChunk(frame).bytes, resolve));
        const screen = snapshotOf(terminal);
        const label = `${session.name} at ${frame.t_ms}`;
        expect(screen.rows.map((row) => row.map((run) => run.text).join('').trimEnd()), label).toEqual(frame.rows.map((row) => row.trimEnd()));
        /* Each character's cell as dim (d) or plain (.), blanks left blank. */
        const drawn = screen.rows.map((row) => row.map((run) => run.text.replace(/[^ ]/gu, run.dim ? 'd' : '.')).join('').trimEnd());
        const captured = frame.rows.map((row, y) => [...row].map((char, x) => (char === ' ' ? ' '
          : frame.dim.some(([dimRow, from, to]) => dimRow === y && x >= from && x < to) ? 'd' : '.')).join('').trimEnd());
        expect(drawn, label).toEqual(captured);
      }
      terminal.dispose();
    }
  });

  it("reports every true restore and stop row at its first frame, with its kind, before any later key", () => {
    const wrong: string[] = [];
    for (const { session, row, table, truth } of rows) {
      if (!truth || ROWS[row.send.scenario].unseen?.[session.name]) continue;
      const label = `${session.name} ${row.send.scenario}`;
      const kind = ROWS[row.send.scenario].kind ?? 'restored';
      const rel = (at: number | undefined) => (at === undefined ? 'none' : Math.round(at - table.enter));
      const want = table.expected.map((at) => `${kind}@${rel(at)}`).join(' ');
      const got = table.reports.map((report) => `${report.kind}@${rel(report.at)}`).join(' ');
      if (table.expected.length !== (ROWS[row.send.scenario].reports ?? 1) || got !== want) wrong.push(`${label}: want ${want} got ${got}`);
      for (const report of table.reports) {
        const nextKey = session.marks.find((mark) => mark.key && mark.t_ms > report.at)?.t_ms ?? Infinity;
        if (report.postedAt >= nextKey) wrong.push(`${label}: posted at ${rel(report.postedAt)}, after the key at ${rel(nextKey)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('keeps every watch after its report, so a later restore of the same send reports too', () => {
    const reblocked = rows.filter(({ row }) => row.send.scenario === 'reblock');
    expect(reblocked.length).toBeGreaterThan(0);
    for (const { table } of reblocked) expect(table.reports.map((report) => report.kind)).toEqual(['restored', 'restored']);
  });

  it("reports nothing on the rows where the screen never showed the restored message's own text", () => {
    const unseen = rows.filter(({ session, row }) => ROWS[row.send.scenario].unseen?.[session.name]);
    expect(unseen.length).toBeGreaterThan(0);
    for (const { session, row, table } of unseen) expect(table.reports, `${session.name} ${row.send.scenario}`).toEqual([]);
  });

  it('reports nothing on the rows where the box never newly held the message', () => {
    const wrong = rows.filter(({ table, truth }) => truth === false && table.reports.length > 0)
      .map(({ session, row, table }) => `${session.name} ${row.send.scenario}: ${table.reports.map((report) => `${report.kind}@${Math.round(report.at - table.enter)}`).join(' ')}`);
    expect(wrong).toEqual([]);
  });

  it("reports after a scenario's end only what the screen shows: a box that newly holds the message after it read out, and no stop or hooks row", () => {
    const wrong: string[] = [];
    for (const { session, row, table } of rows) {
      for (const report of table.later) {
        const last = row.reports.filter((earlier) => earlier.at < report.at && !HOOKS_KINDS.has(earlier.kind)).at(-1)?.at ?? table.enter;
        const newlyHeld = row.heldFrames.includes(report.at) && row.outFrames.some((at) => at > last && at < report.at);
        if (report.kind !== 'restored' || !newlyHeld) wrong.push(`${session.name} ${row.send.scenario}: ${report.kind}@${Math.round(report.at - table.enter)}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('reports the hooks row of each message whose submit drew it, from its first frame after the Enter until it cleared', () => {
    const wrong: string[] = [];
    for (const { session, row, table } of rows.filter(({ session }) => session.name.startsWith('r13-'))) {
      const kinds = table.hooks.map((report) => report.kind);
      const label = `${session.name} ${row.send.scenario}: ${table.hooks.map((report) => `${report.kind}@${Math.round(report.at - table.enter)}`).join(' ')}`;
      if (kinds.length === 0) continue;
      if (kinds.join(' ') !== 'hooks_running hooks_done') wrong.push(label);
      else if (table.hooks[0].at - table.enter > 100) wrong.push(`${label}: the row drew late`);
    }
    /* The hooks of the messages of the user's sleeping and blocking hooks
       end 18 to 42 ms before the row clears (restore-watch.ts's header). */
    for (const session of SESSIONS.filter((recorded) => recorded.name === 'r13-h120' || recorded.name === 'r13-h100')) {
      for (const scenario of ['idlepass', 'idleblock', 'queuedpass']) {
        const found = rows.find((candidate) => candidate.session === session && candidate.row.send.scenario === scenario)!;
        const end = session.hooks.find((hook) => hook.who === 'user' && hook.phase === 'end' && hook.t_ms > found.table.enter)!.t_ms;
        const done = found.table.hooks.find((report) => report.kind === 'hooks_done')!.at;
        if (done - end < 0 || done - end > 60) wrong.push(`${session.name} ${scenario}: hooks_done ${Math.round(done - end)} ms after the hook's end`);
      }
    }
    expect(wrong).toEqual([]);
  });

  /* r13-h120 and r13-h100 show no chunk for 1 s after idlepass's end, its
     message delivered and the box empty. There the user types a prompt that
     holds the message's note line, then one that holds its link line, its
     last line. Neither shows the message's first line, so neither is the
     message put back. Then the user types the first line itself, which the
     watch reports, so the typing reaches it. */
  it("reports nothing for the user's own prompts that hold the delivered message's note line or link line", async () => {
    for (const name of ['r13-h120', 'r13-h100']) {
      const session = SESSIONS.find((recorded) => recorded.name === name)!;
      const send = session.sends.find((recorded) => recorded.scenario === 'idlepass')!;
      const from = session.marks.find((mark) => mark.label === 'idlepass-end')!.t_ms + 50;
      const until = session.marks.find((mark) => mark.label === 'idleblock-arm')!.t_ms;
      const lines = messageOf(send);
      const note = 'My note: reply with the single word ok. Then do the same for the intro.';
      const link = 'Open [page.md:7](library:pg_dlive13#L7) and quote it again';
      const first = 'snd_dl13ip: notes from the Library tray on page.md.';
      expect(lines.marks).toEqual(expect.arrayContaining(['Mynotereplywiththesinglewordok', lines.last]));
      expect(lines.last).toBe('pagemd7librarypgdlive13L7');
      const gap = 300;
      const prompts = [{ at: from, text: note }, { at: from + gap, text: link }, { at: from + 2 * gap, text: first }];
      for (const prompt of prompts) expect((prompt.text.length + 1) * PROMPT_KEY_MS).toBeLessThan(gap);
      expect(from + 3 * gap).toBeLessThan(until);
      const replayedSends = await replaySession(session, new Set(), prompts);
      const row = replayedSends.find((replayedSend) => replayedSend.send.send === send.send)!;
      const restores = row.reports.filter((report) => report.kind === 'restored' && report.at >= from && report.at < until);
      /* The first line's last letter is the key before its full stop. */
      expect(restores.map((report) => Math.round(report.at - from)), name).toEqual([2 * gap + (first.length - 2) * PROMPT_KEY_MS]);
      /* readBoxMessage, which messageLeft reads, reads each frame of the
         first two prompts, and the Ctrl+U after each, as not holding it. */
      expect(row.outFrames.filter((at) => at >= from && at < from + 2 * gap).length, name).toBe(note.length + link.length + 2);
    }
  });

  it('lets only the newest of two open sends report a tall box they could both hold', () => {
    const ghosts = replayed.flat().filter((row) => row.send.send.endsWith('_older'));
    expect(ghosts.length).toBe(GHOSTS.size);
    for (const ghost of ghosts) expect(ghost.reports, ghost.send.send).toEqual([]);
  });

  it('prints the table', () => {
    if (!process.env.RESTORE_TABLE) return;
    for (const { session, row, table, truth } of rows) {
      const rel = (at: number | undefined) => (at === undefined ? null : Math.round(at - table.enter));
      appendFileSync(process.env.RESTORE_TABLE, `${JSON.stringify({
        session: session.name, scenario: row.send.scenario, what: ROWS[row.send.scenario].what, truth, unseen: ROWS[row.send.scenario].unseen?.[session.name] ?? null,
        cause: rel(table.cause), firstFrames: table.expected.map(rel),
        reports: table.reports.map((report, i) => ({
          kind: report.kind, at: rel(report.at), toReport: Math.round(report.postedAt - (table.expected[i] ?? report.at)),
        })),
        hooks: table.hooks.map((report) => `${report.kind}@${rel(report.at)}`),
        afterEnd: table.later.map((report) => `${report.kind}@${rel(report.at)}`),
        frameCostMedianMs: median(row.frameCosts),
      })}\n`);
    }
  });
});

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : Number(sorted[Math.floor(sorted.length / 2)].toFixed(4));
}

/* A session's "write about 300 words" turns, from the user's Enter to the
   turn's Stop hook. */
function streamingTurns(session: RecordedSession): Array<{ readonly from: number; readonly to: number }> {
  return session.marks.filter((mark) => mark.label === 'user-enter').map((mark) => {
    const stop = session.hooks.find((hook) => hook.who === 'relay' && hook.event === 'Stop' && hook.phase === 'start' && hook.t_ms > mark.t_ms);
    return stop ? { from: mark.t_ms, to: stop.t_ms } : null;
  }).filter((turn): turn is { from: number; to: number } => turn !== null);
}

/* Arms `count` open sends' watches, each the session's first send under
   its own id, so every one has the same note lines, and enters them. */
function armSameNotes(watch: RestoreWatch, session: RecordedSession, count: number): void {
  const template = session.sends[0];
  for (let i = 0; i < count; i += 1) {
    const send = { ...template, send: `snd_cost${i}`, parts: [['typed', template.parts[0][1].replace(template.send, `snd_cost${i}`)], ...template.parts.slice(1)] } as RecordedSend;
    watch.arm({ id: send.send, message: messageOf(send) });
  }
  watch.enter(0);
}

/* The watch's cost while a turn streams: each session's streaming turns
   (streamingTurns) replayed with no watch and with 1, 5, 20, 50 and 100
   open sends' watches armed, entered and out before the turn, every one
   with the same note lines, so each frame's claim count is at its most.
   The median added cost per parsed write must stay under 0.2 ms up to
   RESTORE_WATCHES_MAX, which is at least 20. Measured only when
   RESTORE_COST names a file to append the numbers to, since a timing
   depends on the machine's load; the scan count below guards the same cost
   in every run. */
describe.skipIf(!process.env.RESTORE_COST)("the restore watch's cost while a turn streams", () => {
  it('measures the box read per parsed write and the replay CPU, against no watch', async () => {
    const results: Array<Record<string, unknown>> = [];
    for (const watches of [0, 1, 5, 20, 50, 100]) {
      const perWrite: number[] = [];
      let cpuMicros = 0;
      let writes = 0;
      for (const session of SESSIONS) {
        const turns = streamingTurns(session);
        if (turns.length === 0) continue;
        const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
        const watch = createRestoreWatch(Math.max(watches, 1));
        const read = liveBoxReader(terminal);
        armSameNotes(watch, session, watches);
        for (const chunk of chunksOf(session)) {
          const streaming = turns.some((turn) => chunk.at >= turn.from && chunk.at <= turn.to);
          const cpu = streaming ? process.cpuUsage() : null;
          await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
          if (watches > 0) {
            const started = performance.now();
            watch.frame(read, chunk.at);
            if (streaming) perWrite.push(performance.now() - started);
          }
          if (cpu) {
            const used = process.cpuUsage(cpu);
            cpuMicros += used.user + used.system;
            writes += 1;
          }
        }
        terminal.dispose();
      }
      const sorted = [...perWrite].sort((a, b) => a - b);
      results.push({
        watches, writes, cpuMsPerWrite: Number((cpuMicros / 1_000 / writes).toFixed(4)),
        medianAddedMs: Number((sorted[Math.floor(sorted.length / 2)] ?? 0).toFixed(4)),
        p95AddedMs: Number((sorted[Math.floor(sorted.length * 0.95)] ?? 0).toFixed(4)),
        maxAddedMs: Number((sorted.at(-1) ?? 0).toFixed(4)),
      });
    }
    appendFileSync(process.env.RESTORE_COST!, `${JSON.stringify(results)}\n`);
    expect(RESTORE_WATCHES_MAX).toBeGreaterThanOrEqual(20);
    for (const result of results) {
      if ((result.watches as number) <= RESTORE_WATCHES_MAX) expect(result.medianAddedMs as number).toBeLessThan(0.2);
    }
  }, 120_000);
});

/* A reader whose frames count the watch's scans of their text: each scan
   of a mark (BoxFrame.skeleton's indexOf or includes) adds one. It gives
   the same counting frame for the same frame the live reader reuses, and
   says whether its last read gave the frame the read before it gave. */
interface ScanCountingReader {
  scans(): number;
  repeated(): boolean;
  read(): BoxFrame | null;
}

function scanCountingReader(read: () => BoxFrame | null): ScanCountingReader {
  let scans = 0;
  let last: BoxFrame | null = null;
  let repeated = false;
  const counting = new WeakMap<BoxFrame, BoxFrame>();
  const countingText = (text: string) => Object.assign(new String(text), {
    indexOf: (search: string, from?: number) => { scans += 1; return text.indexOf(search, from); },
    includes: (search: string, from?: number) => { scans += 1; return text.includes(search, from); },
  });
  return {
    scans: () => scans,
    repeated: () => repeated,
    read: (): BoxFrame | null => {
      const frame = read();
      repeated = frame !== null && frame === last;
      last = frame;
      if (!frame) return null;
      let counted = counting.get(frame);
      if (!counted) {
        counted = { ...frame, skeleton: countingText(frame.skeleton) as unknown as string };
        counting.set(frame, counted);
      }
      return counted;
    },
  };
}

/* The same cost, by a count a machine's load can't move: with
   RESTORE_WATCHES_MAX watches of the same note lines armed, a frame the
   live reader gives again while a turn streams over an unchanged box costs
   the watch no scan of a mark, however many such frames come. */
describe("the restore watch's mark scans while a turn streams", () => {
  it(`scans no mark for a frame the live reader gives again, with ${RESTORE_WATCHES_MAX} watches armed`, async () => {
    let repeats = 0;
    let changedScans = 0;
    const wrong: string[] = [];
    for (const name of ['d120x32n3-s3', 'd100x24n5-s4']) {
      const session = SESSIONS.find((recorded) => recorded.name === name)!;
      const turns = streamingTurns(session);
      const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
      const watch = createRestoreWatch();
      const reader = scanCountingReader(liveBoxReader(terminal));
      armSameNotes(watch, session, RESTORE_WATCHES_MAX);
      expect(watch.size()).toBe(RESTORE_WATCHES_MAX);
      for (const chunk of chunksOf(session)) {
        await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
        const before = reader.scans();
        watch.frame(reader.read, chunk.at);
        if (!turns.some((turn) => chunk.at >= turn.from && chunk.at <= turn.to)) continue;
        const scans = reader.scans() - before;
        if (!reader.repeated()) changedScans += scans;
        else if (scans > 0) wrong.push(`${name} at ${Math.round(chunk.at - turns[0].from)}: ${scans} scans`);
        else repeats += 1;
      }
      terminal.dispose();
    }
    expect(wrong).toEqual([]);
    expect(repeats).toBeGreaterThan(100);
    expect(changedScans).toBeGreaterThan(0);
  });
});

/* Shift+Tab through the permission modes in r12-d120x32n1-s5, a launch at
   high effort with no bypassPermissions: six on an empty box at an idle
   writer, then six with the dialogs scenario's message queued under a
   working turn. Claude Code 2.1.337 cycled accept edits, plan, auto and
   manual, drew none of HOOKLESS_DIALOGS (the auto mode offer included), and
   left the user's settings file as it was. */
describe('the Shift+Tab mode cycle of a launch with no bypassPermissions', () => {
  it('draws no dialog that holds a send, and reads each mode in the footer', async () => {
    const session = SESSIONS.find((recorded) => recorded.name === 'r12-d120x32n1-s5')!;
    const send = session.sends.find((recorded) => recorded.scenario === 'dialogs')!;
    const message = messageOf(send);
    const samples = session.marks.filter((mark) => /^dlgq?-shifttab\d$/u.test(mark.label)).map((mark) => mark.t_ms + 550);
    const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
    const modes: string[] = [];
    const dialogs: number[] = [];
    let frames = 0;
    for (const chunk of chunksOf(session)) {
      while (samples.length > 0 && samples[0] <= chunk.at) {
        samples.shift();
        const below = readInputArea(snapshotOf(terminal))?.below.join(' ') ?? '';
        modes.push(/(?:⏵⏵|⏸) (.+?)(?: mode)? on\b/u.exec(below)?.[1] ?? '?');
      }
      await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
      const screen = snapshotOf(terminal);
      frames += 1;
      const verdict = readScreenVerdict(screen, 'normal');
      if ((verdict.kind === 'blocked' && verdict.blocker === 'dialog') || dialogHoldsSend(screen, message)) dialogs.push(Math.round(chunk.at - send.enter_ms!));
    }
    terminal.dispose();
    expect(frames).toBeGreaterThan(100);
    expect(dialogs).toEqual([]);
    expect(modes).toEqual([
      'accept edits', 'plan', 'auto', 'manual', 'accept edits', 'plan',
      'auto', 'manual', 'accept edits', 'plan', 'auto', 'manual',
    ]);
  });
});

/* Cowork's Stop while it typed into a working writer whose turn showed
   nothing (d100x24n5-s4's stoptyping): the user's Enter started a turn,
   Cowork wrote two parts of its message, and its stop key (Esc) went in.
   Claude Code put the user's prompt back in front of Cowork's words, so
   the box holds both. readBoxWords then reads `other`, so the send's Ctrl+U
   presses never start (tray-send.ts's clearCoworkWords): the send returns
   input_not_clear with the leftover named, and none of the user's words go. */
describe("Cowork's Stop during its typing at a working writer whose turn showed nothing", () => {
  it("reads the box as holding more than Cowork's words, so the Stop clears none of it", async () => {
    const session = SESSIONS.find((recorded) => recorded.name === 'd100x24n5-s4')!;
    const send = session.sends.find((recorded) => recorded.scenario === 'stoptyping')!;
    const written: ScreenMessagePart[] = send.written!.map(([kind, text]) => ({ kind, text }));
    const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
    /* The screen the send reads STOP_REDRAW_MS (300 ms) after its stop key. */
    for (const chunk of chunksOf(session).filter((recorded) => recorded.at <= send.key_ms! + 300)) {
      await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
    }
    const screen = snapshotOf(terminal);
    terminal.dispose();
    const box = readInputArea(screen)?.text ?? '';
    expect(box).toContain('snd_d11s43stoptyping: notes from the Library tray on page.md.');
    expect(box).toMatch(/Probe11/);
    expect(readBoxWords(screen, written)).toBe('other');
  });
});

/* Round 13's h120 and h100, 300 ms after Cowork's Enter on a message queued
   at a working writer: its hooks run, Claude Code shows the queued entry
   with no "Queued" row yet, and the box shows only the dim hint "Press up
   to edit queued messages". An Up there takes the message back, so the
   watch must not read it as a recall from history (claude-screen.ts's
   historyKeyRecalls and its QUEUED_HINT). */
describe('the queued hint in a live mirror', () => {
  it('reads a history key on a box that shows only the dim queued hint as no recall', async () => {
    for (const name of ['r13-h120', 'r13-h100']) {
      const session = SESSIONS.find((recorded) => recorded.name === name)!;
      const send = session.sends.find((recorded) => recorded.scenario === 'queuedpass')!;
      const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
      for (const chunk of chunksOf(session).filter((recorded) => recorded.at <= send.enter_ms! + 300)) {
        await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
      }
      const screen = snapshotOf(terminal);
      const rows = screen.rows.map((row) => row.map((run) => run.text).join(''));
      expect(readInputArea(screen)?.text, name).toBe('');
      const dim = screen.rows.map((row) => row.filter((run) => run.dim).map((run) => run.text).join(''));
      expect(dim.some((row) => /Press\s*up\s*to\s*edit\s*queued\s*messages/u.test(row)), name).toBe(true);
      expect(rows.some((row) => /Queued ·/u.test(row)), name).toBe(false);
      expect(liveRecallReader(terminal)(), name).toBe(false);
      terminal.dispose();
    }
  });
});

/* The bypass permissions warning a launch that allows bypass draws before
   its first prompt (r13-dlg120: six Shift+Tab presses on it, which change
   nothing; r13-dlgesc120: Esc, which picks "No, exit" and ends Claude
   Code). Neither recording picks an option that writes the user's
   settings. Every frame that shows the warning holds a send. A launch
   that allows bypass reaches its Shift+Tab "Switch to bypass permissions?"
   offer only past this warning's "Yes, I accept", which records the
   acceptance in the user's settings, so round 13 recorded no such offer. */
describe('the bypass permissions warning at launch', () => {
  it('holds a send at every frame that shows it, by the screen verdict', async () => {
    for (const name of ['r13-dlg120', 'r13-dlgesc120']) {
      const session = SESSIONS.find((recorded) => recorded.name === name)!;
      const terminal = new Terminal({ ...SCREEN_TERMINAL_OPTIONS, cols: session.cols, rows: session.rows });
      const verdicts = new Set<string>();
      let shown = 0;
      for (const chunk of chunksOf(session)) {
        await new Promise<void>((resolve) => terminal.write(chunk.bytes, resolve));
        const screen = snapshotOf(terminal);
        if (!screen.rows.some((row) => row.map((run) => run.text).join('').includes('WARNING: Claude Code running in Bypass Permissions mode'))) continue;
        shown += 1;
        const verdict = readScreenVerdict(screen, 'normal');
        verdicts.add(verdict.kind === 'blocked' ? `blocked:${verdict.blocker}` : verdict.kind);
      }
      terminal.dispose();
      expect(shown, name).toBeGreaterThan(0);
      /* No input box shows, so the rows-below rule and dialogHoldsSend have
         no box to read, and the verdict holds the send as unrecognized. */
      expect([...verdicts], name).toEqual(['blocked:unrecognized']);
    }
  });
});
