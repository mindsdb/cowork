/*
 * The repaired copy of a saved Claude Code transcript, which a relaunch on the
 * user's own sign-in resumes in place of the transcript itself.
 *
 * Earlier builds ran a task's claude against MindsHub, and Claude Code saved
 * the tool call ids that MindsHub passed on from each provider as they came.
 * Two kinds of id break a resume on Anthropic's API:
 *
 * - An id outside ^[a-zA-Z0-9_-]+$, such as MindsHub's Gemini ids
 *   ("gsig.<hex>.<signature>"), Kimi's ("functions.Bash:0") or an empty one.
 *   Anthropic refuses the whole request with a 400. Claude Code 2.1.119 to
 *   2.1.334 sends the saved id as it is, so every turn and every later
 *   relaunch fails the same way.
 * - An id that an earlier call in the file already holds, since Kimi's ids
 *   restart in each response. Claude Code 2.1.334 drops the later call and
 *   its result before it sends the history, without an error, so the model
 *   loses that step.
 *
 * The copy gives each such call a new id from its line and place on the line,
 * and gives each result the new id of the call it answers. The new ids are
 * valid and unique, so the copy itself needs no repair. Only the
 * conversation's own lines, user and assistant, count. Claude Code 2.1.322 and
 * later also save the requests they sent, as api-request-blob lines that repeat
 * a request's calls and results, and leave those lines out of every later
 * request, so they stay as written. Every other line keeps its text as
 * written, which for the valid UTF-8 Claude Code writes is byte for byte.
 * Stray invalid bytes, which only a cut write leaves, come out as U+FFFD, as
 * Claude Code reads them, and every line of the copy ends with a newline. The
 * copy keeps the session id and the `<session id>.jsonl` name, so Claude Code
 * writes the new turns into the copy.
 *
 * The transcript is opened once, without following a link, and read a block
 * at a time, so a long transcript never sits in memory whole. A stop is
 * checked before each block, so a stopped relaunch stops reading and writing
 * within one block.
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { StringDecoder } from 'string_decoder';

/* The pattern Anthropic's Messages API holds each tool_use id to. */
const TOOL_USE_ID = /^[a-zA-Z0-9_-]+$/;
const READ_BLOCK_BYTES = 64 * 1024;
/* How much of the copy the write holds before it hands it to the file. */
const WRITE_BATCH_CHARS = 1024 * 1024;
const NO_FOLLOW = fs.constants.O_NOFOLLOW ?? 0;
const NON_BLOCK = fs.constants.O_NONBLOCK ?? 0;

/* One content block of a transcript line, as far as the repair reads it. */
interface ContentBlock {
  type?: unknown;
  id?: unknown;
  tool_use_id?: unknown;
}

/* One transcript line, as far as the repair reads it. Claude Code 2.1.322
   writes each content block of a reply on its own line, names the line of a
   result's call in sourceToolAssistantUUID, and keys wireToolInputs by the
   ids of the calls on the line. Older versions wrote several blocks to a line
   and no sourceToolAssistantUUID. */
interface TranscriptLine {
  type?: unknown;
  uuid?: unknown;
  sourceToolAssistantUUID?: unknown;
  message?: { content?: unknown } | null;
  wireToolInputs?: unknown;
}

/* A call the scan has passed. */
interface OpenCall {
  /* The id the copy gives the call: the saved id when it was kept. */
  readonly id: string;
  /* Whether a result answered it. */
  answered: boolean;
}

/* Open calls in the order the scan met them. take() hands out the oldest one
   no result answered yet, here or through another queue that holds it. */
class CallQueue {
  private readonly calls: OpenCall[] = [];
  private next = 0;

  add(call: OpenCall): void {
    this.calls.push(call);
  }

  take(): OpenCall | undefined {
    while (this.next < this.calls.length) {
      const call = this.calls[this.next++];
      if (!call.answered) {
        call.answered = true;
        return call;
      }
    }
    return undefined;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/* Repairs one transcript line after another, in file order. */
class TranscriptRepair {
  /* Every id the copy gave a call so far. */
  private readonly ids = new Set<string>();
  /* The calls by their saved id, and by their saved id and line. */
  private readonly bySavedId = new Map<string, CallQueue>();
  private readonly bySavedIdOnLine = new Map<string, CallQueue>();
  /* Whether any line so far changed. */
  changed = false;

  /* The line as the copy writes it: `text` itself when nothing on it changes. */
  line(text: string, index: number): string {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return text;
    }
    if (!isObject(parsed)) return text;
    const line = parsed as TranscriptLine;
    if (line.type !== 'user' && line.type !== 'assistant') return text;
    const content = isObject(line.message) ? line.message.content : undefined;
    if (!Array.isArray(content)) return text;

    const lineUuid = typeof line.uuid === 'string' ? line.uuid : null;
    const renamed = new Map<string, string>();
    let changed = false;
    content.forEach((block: unknown, place: number) => {
      if (!isObject(block)) return;
      const contentBlock = block as ContentBlock;
      if (contentBlock.type === 'tool_use') changed = this.call(contentBlock, lineUuid, lineUuid ?? `line ${index}`, place, renamed) || changed;
      else if (contentBlock.type === 'tool_result') changed = this.result(contentBlock, line) || changed;
    });
    if (!changed) return text;
    renameWireInputs(line, content, renamed);
    this.changed = true;
    return JSON.stringify(parsed);
  }

  /* Keeps a call's saved id when it is valid and new, and gives it a new id
     otherwise. Returns whether the call changed. */
  private call(block: ContentBlock, lineUuid: string | null, lineName: string, place: number, renamed: Map<string, string>): boolean {
    const saved = block.id;
    const keep = typeof saved === 'string' && TOOL_USE_ID.test(saved) && !this.ids.has(saved);
    const id = keep ? saved : this.newId(`${lineName}:${place}`);
    this.ids.add(id);
    const open: OpenCall = { id, answered: false };
    queue(this.bySavedId, JSON.stringify(saved ?? null)).add(open);
    if (lineUuid !== null) queue(this.bySavedIdOnLine, JSON.stringify([saved ?? null, lineUuid])).add(open);
    if (keep) return false;
    block.id = id;
    if (typeof saved === 'string') renamed.set(id, saved);
    return true;
  }

  /* A valid id from the call's line and place that no call holds yet. Two
     lines that share a uuid would otherwise give their calls the same id. */
  private newId(name: string): string {
    for (let attempt = 0; ; attempt += 1) {
      const id = `toolu_${createHash('sha256').update(attempt ? `${name}:${attempt}` : name).digest('hex').slice(0, 24)}`;
      if (!this.ids.has(id)) return id;
    }
  }

  /* Gives a result the id of the call it answers: the oldest open call with
     its saved id on the line its sourceToolAssistantUUID names, or else the
     oldest open call with that id. A result that answers no open call stays
     as written. Returns whether the result changed. */
  private result(block: ContentBlock, line: TranscriptLine): boolean {
    const saved = block.tool_use_id ?? null;
    const source = typeof line.sourceToolAssistantUUID === 'string' ? line.sourceToolAssistantUUID : null;
    const call = (source === null ? undefined : this.bySavedIdOnLine.get(JSON.stringify([saved, source]))?.take())
      ?? this.bySavedId.get(JSON.stringify(saved))?.take();
    if (!call || call.id === block.tool_use_id) return false;
    block.tool_use_id = call.id;
    return true;
  }
}

/* The queue `queues` holds under `key`, made on first use. */
function queue(queues: Map<string, CallQueue>, key: string): CallQueue {
  let found = queues.get(key);
  if (!found) {
    found = new CallQueue();
    queues.set(key, found);
  }
  return found;
}

/* Moves each renamed call's wireToolInputs entry to its new id. `renamed`
   maps each new id to the saved one. A saved id that another call on the line
   still holds keeps its entry too. */
function renameWireInputs(line: TranscriptLine, content: unknown[], renamed: ReadonlyMap<string, string>): void {
  const inputs = line.wireToolInputs;
  if (!isObject(inputs)) return;
  const has = (key: string) => Object.prototype.hasOwnProperty.call(inputs, key);
  for (const [id, saved] of renamed) {
    if (has(saved)) inputs[id] = inputs[saved];
  }
  const held = new Set(content.filter(isObject).filter((block) => block.type === 'tool_use').map((block) => block.id));
  for (const saved of new Set(renamed.values())) {
    if (!held.has(saved) && has(saved)) delete inputs[saved];
  }
}

/* `file` opened for reading. The open follows no link at the last step and
   doesn't wait on a FIFO, and anything but a regular file is refused, so a
   file swapped after the relaunch checked its path can't stall the read. */
async function openTranscript(file: string): Promise<fs.promises.FileHandle> {
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | NO_FOLLOW | NON_BLOCK);
  try {
    if (!(await handle.stat()).isFile()) {
      throw Object.assign(new Error(`${file} is not a regular file.`), { code: 'EINVAL' });
    }
    return handle;
  } catch (err) {
    await handle.close();
    throw err;
  }
}

/* Whether the relaunch that asked for the copy was stopped. */
type Stopped = () => boolean;

/* Each line of the file `handle` reads, from its start, without its "\n". It
   reads a block at a time and joins a line's pieces only once its end comes,
   so neither the file nor a long line is copied over and over. It throws
   before a block once `stopped` says so. */
async function* transcriptLines(handle: fs.promises.FileHandle, stopped: Stopped): AsyncGenerator<string> {
  const decoder = new StringDecoder('utf8');
  const buffer = Buffer.alloc(READ_BLOCK_BYTES);
  let pieces: string[] = [];
  for (let position = 0; ;) {
    if (stopped()) throw Object.assign(new Error('The relaunch stopped the repair.'), { code: 'ABORT_ERR' });
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    const text = decoder.write(buffer.subarray(0, bytesRead));
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      pieces.push(text.slice(start, end));
      yield pieces.join('');
      pieces = [];
      start = end + 1;
    }
    if (start < text.length) pieces.push(text.slice(start));
  }
  pieces.push(decoder.end());
  const last = pieces.join('');
  if (last) yield last;
}

/* Whether the transcript holds a call id the copy would change, read without
   writing anything. */
async function needsRepair(handle: fs.promises.FileHandle, stopped: Stopped): Promise<boolean> {
  const repair = new TranscriptRepair();
  let index = 0;
  for await (const text of transcriptLines(handle, stopped)) {
    repair.line(text, index++);
    if (repair.changed) return true;
  }
  return false;
}

/* Writes the repaired lines of the transcript to `out`. Each batch goes out
   through writeFile, which writes until every byte is written or raises: a
   single write can take only part of a batch on a full disk and report no
   error. */
async function writeRepaired(handle: fs.promises.FileHandle, out: fs.promises.FileHandle, stopped: Stopped): Promise<void> {
  const repair = new TranscriptRepair();
  let index = 0;
  let batch: string[] = [];
  let size = 0;
  for await (const text of transcriptLines(handle, stopped)) {
    const repaired = repair.line(text, index++);
    batch.push(repaired, '\n');
    size += repaired.length + 1;
    if (size >= WRITE_BATCH_CHARS) {
      await out.writeFile(batch.join(''));
      batch = [];
      size = 0;
    }
  }
  if (batch.length) await out.writeFile(batch.join(''));
}

/* A new, empty file at `tmp`, made only for this write. Whatever sits at
   `tmp` is removed first, and the open refuses anything that appears there
   in between, so the write never goes through a link into another file.
   Another task's delete can remove the empty folder between the mkdir and
   the open, so a missing folder is made once more. */
async function createTemporaryFile(tmp: string): Promise<fs.promises.FileHandle> {
  for (let attempt = 0; ; attempt += 1) {
    await fs.promises.mkdir(path.dirname(tmp), { recursive: true, mode: 0o700 });
    await fs.promises.rm(tmp, { force: true });
    try {
      return await fs.promises.open(tmp, 'wx', 0o600);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
      if (attempt > 0 || (code !== 'ENOENT' && code !== 'EINVAL')) throw err;
    }
  }
}

/* Writes the repaired copy of `source` to `target` when `source` holds a call
   id Anthropic refuses or a repeated one, and returns whether it wrote. The
   copy goes to a temporary file beside `target` first and replaces `target`
   whole, so a reader never sees half a copy, and a failed or stopped write
   leaves `target` as it was. Once `stopped` says so, the repair raises an
   ABORT_ERR within one read block. `target` may be `source` itself, as when
   a repaired copy gains a refused id in a later turn: the source is closed
   before the copy replaces it, so the rename never meets an open file. An
   import into the user's own config needs a copy even when no ids change. */
export async function writeRepairedTranscript(
  source: string, target: string, stopped: Stopped = () => false, copyUnchanged = false,
): Promise<boolean> {
  const tmp = `${target}.${process.pid}.tmp`;
  const discard = () => fs.promises.rm(tmp, { force: true }).catch(() => undefined);
  const handle = await openTranscript(source);
  try {
    if (!copyUnchanged && !(await needsRepair(handle, stopped))) return false;
    try {
      const out = await createTemporaryFile(tmp);
      try {
        await writeRepaired(handle, out, stopped);
      } finally {
        await out.close();
      }
    } catch (err) {
      await discard();
      throw err;
    }
  } finally {
    await handle.close();
  }
  try {
    await fs.promises.rename(tmp, target);
  } catch (err) {
    await discard();
    throw err;
  }
  return true;
}
