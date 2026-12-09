import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { writeRepairedTranscript } from './coding-transcript-repair';

/* The lines below follow what Claude Code 2.1.322 writes, which no package
   here can produce: each content block of a reply on its own line, a result's
   line naming its call's line in sourceToolAssistantUUID, and wireToolInputs
   keyed by the ids of the line's calls. The ids are the shapes MindsHub's
   inference service passed on: "gsig.<hex>.<signature>" from Gemini models,
   "functions.Bash:0" from Kimi on the Moonshot lane, and "call_<hex>" from
   OpenAI models. */
const SESSION = '11111111-1111-4111-8111-111111111111';
const GEMINI_ID = 'gsig.1a2b3c4d.EnMKcQEBcm9vdF9zaWduYXR1cmVfYnl0ZXM';
const KIMI_ID = 'functions.Bash:0';
const ANTHROPIC_PATTERN = /^[a-zA-Z0-9_-]+$/;

interface Line {
  readonly [key: string]: unknown;
}

function userPrompt(uuid: string, text: string): Line {
  return { parentUuid: null, isSidechain: false, type: 'user', uuid, sessionId: SESSION, message: { role: 'user', content: text } };
}

function call(uuid: string, parentUuid: string, id: unknown, opts: { messageId?: string; wire?: boolean } = {}): Line {
  const block: Record<string, unknown> = { type: 'tool_use', name: 'Bash', input: { command: `cat ${uuid}` } };
  if (id !== undefined) block.id = id;
  const line: Record<string, unknown> = {
    parentUuid,
    isSidechain: false,
    type: 'assistant',
    uuid,
    sessionId: SESSION,
    message: { id: opts.messageId ?? `msg_${uuid}`, type: 'message', role: 'assistant', model: 'gemini-flash', content: [block] },
  };
  if (opts.wire !== false && typeof id === 'string') line.wireToolInputs = { [id]: { command: `cat ${uuid}` } };
  return line;
}

function result(uuid: string, parentUuid: string, toolUseId: unknown, output: string, source?: string): Line {
  const line: Record<string, unknown> = {
    parentUuid,
    isSidechain: false,
    type: 'user',
    uuid,
    sessionId: SESSION,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: output }] },
  };
  if (source) line.sourceToolAssistantUUID = source;
  return line;
}

/* An api-request-blob line, which Claude Code 2.1.322 and later append to
   save a message as it sent it: no uuid, and calls and results that repeat
   those of the conversation's own lines. */
function requestRecord(hash: string, role: string, content: unknown[]): Line {
  return { type: 'api-request-blob', sessionId: SESSION, hash, message: { role, content } };
}

function reply(uuid: string, parentUuid: string, text: string): Line {
  return { parentUuid, isSidechain: false, type: 'assistant', uuid, sessionId: SESSION, message: { id: `msg_${uuid}`, type: 'message', role: 'assistant', model: 'gemini-flash', content: [{ type: 'text', text }] } };
}

let root: string;
let source: string;
let copy: string;

function writeTranscript(file: string, lines: readonly (Line | string)[]): string {
  const text = lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n';
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return text;
}

/* A content block of the copy, as the checks below read it back. */
interface Block {
  readonly type: string;
  readonly id?: string;
  readonly tool_use_id?: string;
  readonly input?: { readonly command: string };
  readonly content?: unknown;
}

/* A line of the copy, as the checks below read it back. A prompt's content
   is text rather than blocks. */
interface WrittenLine {
  readonly uuid?: string;
  readonly message?: { readonly content?: string | Block[] };
  readonly wireToolInputs?: Readonly<Record<string, unknown>>;
}

function readLines(file: string): WrittenLine[] {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((text) => JSON.parse(text) as WrittenLine);
}

/* The content blocks of `line`, or none when its content is text. */
function blocks(line: WrittenLine): Block[] {
  const content = line.message?.content;
  return Array.isArray(content) ? content : [];
}

/* Each call id in `lines` with the output of the result that answers it,
   paired as the API pairs them: by id. */
function pairs(lines: WrittenLine[]): Record<string, unknown> {
  const calls = lines.flatMap((line) => blocks(line).filter((block) => block.type === 'tool_use'));
  const results = lines.flatMap((line) => blocks(line).filter((block) => block.type === 'tool_result'));
  return Object.fromEntries(calls.map((block) => [block.input?.command ?? '', results.find((r) => r.tool_use_id === block.id)?.content ?? null]));
}

/* The id of each call in `lines`, with '' for a call that has none, which no
   id check accepts. */
function callIds(lines: WrittenLine[]): string[] {
  return lines.flatMap((line) => blocks(line).filter((block) => block.type === 'tool_use').map((block) => block.id ?? ''));
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-repair-')));
  source = path.join(root, 'project', '.claude-mindshub', 'config', 'projects', 'task', `${SESSION}.jsonl`);
  copy = path.join(root, 'cowork', 'claude-code', 'projects', 'task', `${SESSION}.jsonl`);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("the repaired copy of a saved Claude Code transcript", () => {
  it('is not written when every call id is valid and unique, as Anthropic and OpenAI ids are', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', 'toolu_01LMyVod8Mduk5YfJiXxk573'),
      result('r1', 'a1', 'toolu_01LMyVod8Mduk5YfJiXxk573', 'OSPREY', 'a1'),
      call('a2', 'r1', 'call_Xy12AbCdEf34GhIj56KlMn78'),
      result('r2', 'a2', 'call_Xy12AbCdEf34GhIj56KlMn78', 'HERON', 'a2'),
    ]);

    expect(await writeRepairedTranscript(source, copy)).toBe(false);
    expect(fs.existsSync(path.dirname(copy))).toBe(false);
  });

  it("gives a Gemini call id a valid one, gives its result the same id, moves its wireToolInputs entry, and leaves every other line and the transcript as written", async () => {
    const lines: (Line | string)[] = [
      '{"type":"session-owner","sessionId":"11111111-1111-4111-8111-111111111111"}',
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
      reply('a2', 'r1', 'The file says OSPREY.'),
    ];
    const original = writeTranscript(source, lines);

    expect(await writeRepairedTranscript(source, copy)).toBe(true);

    const repaired = readLines(copy);
    const [newId] = callIds(repaired);
    expect(newId).toMatch(/^toolu_[0-9a-f]{24}$/);
    expect(blocks(repaired[3])[0].tool_use_id).toBe(newId);
    expect(repaired[2].wireToolInputs).toEqual({ [newId]: { command: 'cat a1' } });
    const copyText = fs.readFileSync(copy, 'utf8').split('\n');
    const originalText = original.split('\n');
    for (const at of [0, 1, 4]) expect(copyText[at]).toBe(originalText[at]);
    expect(repaired.map((line) => line.uuid)).toEqual(readLines(source).map((line) => line.uuid));
    expect(fs.readFileSync(source, 'utf8')).toBe(original);
    expect(fs.statSync(copy).mode & 0o777).toBe(0o600);
  });

  it('gives each call of a repeated Kimi id its own valid id, and each result the id of the call it answers', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', KIMI_ID),
      result('r1', 'a1', KIMI_ID, 'OSPREY', 'a1'),
      call('a2', 'r1', KIMI_ID),
      result('r2', 'a2', KIMI_ID, 'HERON', 'a2'),
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(ids.every((id) => ANTHROPIC_PATTERN.test(id))).toBe(true);
    expect(new Set(ids).size).toBe(2);
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a2': 'HERON' });
  });

  it('keeps the first call of a valid id that repeats, and gives the later call a new id, which Claude Code would otherwise drop with its result', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', 'functions_Bash_0'),
      result('r1', 'a1', 'functions_Bash_0', 'OSPREY', 'a1'),
      call('a2', 'r1', 'functions_Bash_0'),
      result('r2', 'a2', 'functions_Bash_0', 'HERON', 'a2'),
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(ids[0]).toBe('functions_Bash_0');
    expect(ids[1]).not.toBe('functions_Bash_0');
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a2': 'HERON' });
  });

  it('pairs results by the call line they name, when one reply holds two calls with the same id and the results come back in the other order', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID, { messageId: 'msg_parallel' }),
      call('a2', 'a1', GEMINI_ID, { messageId: 'msg_parallel' }),
      result('r2', 'a2', GEMINI_ID, 'HERON', 'a2'),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    expect(new Set(callIds(repaired)).size).toBe(2);
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a2': 'HERON' });
  });

  it('pairs results in order in the older layout, which puts both calls on one line and names no call line', async () => {
    const both = call('a1', 'u1', KIMI_ID);
    const content = (both.message as { content: unknown[] }).content;
    content.push({ type: 'tool_use', id: KIMI_ID, name: 'Bash', input: { command: 'cat a1-second' } });
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      both,
      { ...result('r1', 'a1', KIMI_ID, 'OSPREY'), message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: KIMI_ID, content: 'OSPREY' },
        { type: 'tool_result', tool_use_id: KIMI_ID, content: 'HERON' },
      ] } },
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(new Set(ids).size).toBe(2);
    expect(ids.every((id) => ANTHROPIC_PATTERN.test(id))).toBe(true);
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a1-second': 'HERON' });
    expect(Object.keys(repaired[1].wireToolInputs ?? {}).sort()).toEqual([...ids].sort());
  });

  it('gives an empty id and a missing one valid ids', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', ''),
      result('r1', 'a1', '', 'OSPREY', 'a1'),
      call('a2', 'r1', undefined),
      result('r2', 'a2', undefined, 'HERON', 'a2'),
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(ids.every((id) => ANTHROPIC_PATTERN.test(id))).toBe(true);
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a2': 'HERON' });
  });

  it('leaves a result that answers no call as written, since Claude Code drops it itself', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', 'gsig.ffffffff.nothing', 'OSPREY', 'a1'),
    ]);

    await writeRepairedTranscript(source, copy);

    expect(blocks(readLines(copy)[2])[0].tool_use_id).toBe('gsig.ffffffff.nothing');
  });

  it('keeps a line that is not JSON, and a last line without a newline, as written', async () => {
    const text = [
      JSON.stringify(userPrompt('u1', 'Remember PELICAN.')),
      'not json {',
      JSON.stringify(call('a1', 'u1', GEMINI_ID)),
      JSON.stringify(result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')),
    ].join('\n');
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, text);

    await writeRepairedTranscript(source, copy);

    const copyLines = fs.readFileSync(copy, 'utf8').split('\n');
    expect(copyLines[1]).toBe('not json {');
    expect(copyLines).toHaveLength(5);
    expect(copyLines[4]).toBe('');
    const parsed = copyLines.filter((text) => text.startsWith('{')).map((text) => JSON.parse(text));
    expect(pairs(parsed)).toEqual({ 'cat a1': 'OSPREY' });
    expect(callIds(parsed)[0]).toMatch(ANTHROPIC_PATTERN);
  });

  it('keeps a line longer than a read block as written', async () => {
    const long = reply('a2', 'r1', `${'x'.repeat(64 * 1024 - 300)}é漢${'y'.repeat(70 * 1024)}🐦`);
    const original = writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
      long,
    ]);

    await writeRepairedTranscript(source, copy);

    expect(fs.readFileSync(copy, 'utf8').split('\n')[3]).toBe(original.split('\n')[3]);
  });

  it.each([
    ['é', 1],
    ['漢', 1],
    ['漢', 2],
    ['🐦', 1],
    ['🐦', 2],
    ['🐦', 3],
  ])('keeps %s as written when a read block ends %i byte(s) into it', async (char, into) => {
    const lines = (pad: number) => [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
      reply('a2', 'r1', `${'x'.repeat(pad)}${char}${'y'.repeat(100)}`),
    ];
    const at = (text: string) => Buffer.from(text).indexOf(Buffer.from(char));
    const unpadded = lines(0).map((line) => JSON.stringify(line)).join('\n');
    const original = writeTranscript(source, lines(64 * 1024 - into - at(unpadded)));
    expect(at(original)).toBe(64 * 1024 - into);

    await writeRepairedTranscript(source, copy);

    expect(fs.readFileSync(copy, 'utf8').split('\n')[3]).toBe(original.split('\n')[3]);
  });

  it('gives a later result the next open call once an earlier result took its call by line', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', KIMI_ID),
      call('a2', 'a1', KIMI_ID),
      result('r1', 'a2', KIMI_ID, 'OSPREY', 'a1'),
      result('r2', 'r1', KIMI_ID, 'HERON'),
    ]);

    await writeRepairedTranscript(source, copy);

    expect(pairs(readLines(copy))).toEqual({ 'cat a1': 'OSPREY', 'cat a2': 'HERON' });
  });

  it('keeps the wireToolInputs entry of a call that keeps its id, beside the entry of a call on its line that gets a new one', async () => {
    const id = 'functions_Bash_0';
    const both = call('a1', 'u1', id);
    (both.message as { content: unknown[] }).content.push({ type: 'tool_use', id, name: 'Bash', input: { command: 'cat a1-second' } });
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      both,
      { ...result('r1', 'a1', id, 'OSPREY'), message: { role: 'user', content: [
        { type: 'tool_result', tool_use_id: id, content: 'OSPREY' },
        { type: 'tool_result', tool_use_id: id, content: 'HERON' },
      ] } },
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(ids[0]).toBe(id);
    expect(ids[1]).toMatch(/^toolu_[0-9a-f]{24}$/);
    expect(Object.keys(repaired[1].wireToolInputs ?? {}).sort()).toEqual([...ids].sort());
    expect(pairs(repaired)).toEqual({ 'cat a1': 'OSPREY', 'cat a1-second': 'HERON' });
  });

  it('gives distinct ids to the calls of two lines that share a uuid', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
      call('a1', 'r1', GEMINI_ID),
      result('r2', 'a1', GEMINI_ID, 'HERON', 'a1'),
    ]);

    await writeRepairedTranscript(source, copy);

    const repaired = readLines(copy);
    const ids = callIds(repaired);
    expect(new Set(ids).size).toBe(2);
    expect([repaired[2], repaired[4]].map((line) => blocks(line)[0].tool_use_id)).toEqual(ids);
  });

  it('stops within one read block, and leaves no temporary file, once the relaunch that asked for it is stopped', async () => {
    writeTranscript(source, [userPrompt('u1', 'Remember PELICAN.'), call('a1', 'u1', GEMINI_ID), result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')]);
    let checks = 0;

    await expect(writeRepairedTranscript(source, copy, () => ++checks > 1)).rejects.toMatchObject({ code: 'ABORT_ERR' });

    expect(fs.readdirSync(path.dirname(copy))).toEqual([]);
  });

  it('writes the whole copy though the file system takes each single write only in part', async () => {
    const original = writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
      reply('a2', 'r1', 'z'.repeat(3 * 1024 * 1024)),
      reply('a3', 'a2', 'The last batch holds this line.'),
    ]);
    const open = fs.promises.open;
    vi.spyOn(fs.promises, 'open').mockImplementation(async (file, ...rest) => {
      const handle = await open(file, ...rest);
      if (String(file).endsWith('.tmp')) {
        /* As on a full disk: a write takes half of a string and reports no error. */
        const write = handle.write.bind(handle) as (data: unknown, ...more: unknown[]) => ReturnType<typeof handle.write>;
        const halfWrite = (data: unknown, ...more: unknown[]) => write(typeof data === 'string' ? data.slice(0, Math.ceil(data.length / 2)) : data, ...more);
        handle.write = halfWrite as typeof handle.write;
      }
      return handle;
    });

    await writeRepairedTranscript(source, copy);

    const copyLines = fs.readFileSync(copy, 'utf8').split('\n');
    const originalLines = original.split('\n');
    expect(copyLines).toHaveLength(originalLines.length);
    expect(copyLines[3]).toBe(originalLines[3]);
    expect(copyLines[4]).toBe(originalLines[4]);
  });

  it("makes the copy's folder again when another task's delete removes it before the write opens its file", async () => {
    writeTranscript(source, [userPrompt('u1', 'Remember PELICAN.'), call('a1', 'u1', GEMINI_ID), result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')]);
    const open = fs.promises.open;
    let removed = false;
    vi.spyOn(fs.promises, 'open').mockImplementation(async (file, ...rest) => {
      if (String(file).endsWith('.tmp') && !removed) {
        removed = true;
        fs.rmSync(path.dirname(String(file)), { recursive: true, force: true });
      }
      return open(file, ...rest);
    });

    expect(await writeRepairedTranscript(source, copy)).toBe(true);

    expect(removed).toBe(true);
    expect(pairs(readLines(copy))).toEqual({ 'cat a1': 'OSPREY' });
  });

  it.skipIf(process.platform === 'win32').each(['symbolic', 'hard'])('writes through no %s link that sits where its temporary file goes', async (kind) => {
    writeTranscript(source, [userPrompt('u1', 'Remember PELICAN.'), call('a1', 'u1', GEMINI_ID), result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')]);
    const other = path.join(root, 'other.txt');
    fs.writeFileSync(other, 'not a transcript');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    (kind === 'symbolic' ? fs.symlinkSync : fs.linkSync)(other, `${copy}.${process.pid}.tmp`);

    expect(await writeRepairedTranscript(source, copy)).toBe(true);

    expect(fs.readFileSync(other, 'utf8')).toBe('not a transcript');
    expect(fs.lstatSync(copy).isFile()).toBe(true);
    expect(fs.statSync(copy).nlink).toBe(1);
    expect(pairs(readLines(copy))).toEqual({ 'cat a1': 'OSPREY' });
  });

  it('needs no repair itself: a second repair of the copy changes nothing', async () => {
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', KIMI_ID),
      result('r1', 'a1', KIMI_ID, 'OSPREY', 'a1'),
      call('a2', 'r1', KIMI_ID),
      result('r2', 'a2', KIMI_ID, 'HERON', 'a2'),
    ]);
    await writeRepairedTranscript(source, copy);
    const first = fs.readFileSync(copy, 'utf8');

    expect(await writeRepairedTranscript(copy, copy)).toBe(false);
    expect(fs.readFileSync(copy, 'utf8')).toBe(first);
  });

  it("is not written for Claude Code's request records, which repeat the ids of calls and results already in the conversation", async () => {
    const id = 'toolu_01LMyVod8Mduk5YfJiXxk573';
    writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', id),
      result('r1', 'a1', id, 'OSPREY', 'a1'),
      requestRecord('h1', 'assistant', [{ type: 'tool_use', id, name: 'Bash', input: { command: 'cat a1' } }]),
      requestRecord('h2', 'user', [{ type: 'tool_result', tool_use_id: id, content: 'OSPREY' }]),
    ]);

    expect(await writeRepairedTranscript(source, copy)).toBe(false);
    expect(fs.existsSync(path.dirname(copy))).toBe(false);
  });

  it("gives a result the id of its call when a request record's copy of the result comes between them, and leaves the record as written", async () => {
    const original = writeTranscript(source, [
      userPrompt('u1', 'Remember PELICAN.'),
      call('a1', 'u1', GEMINI_ID),
      requestRecord('h1', 'user', [{ type: 'tool_result', tool_use_id: GEMINI_ID, content: 'OSPREY' }]),
      result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1'),
    ]);

    expect(await writeRepairedTranscript(source, copy)).toBe(true);

    const repaired = readLines(copy);
    const newId = blocks(repaired[1])[0].id;
    expect(newId).toMatch(ANTHROPIC_PATTERN);
    expect(blocks(repaired[3])[0].tool_use_id).toBe(newId);
    expect(fs.readFileSync(copy, 'utf8').split('\n')[2]).toBe(original.split('\n')[2]);
  });

  it('pairs tens of thousands of calls that share one id about as fast as as many calls whose ids differ', async () => {
    const count = 40_000;
    /* Repairs `count` calls and their results, with the call ids `idAt`
       gives, and returns how long the repair took. */
    const repairTime = async (idAt: (at: number) => string) => {
      const calls = Array.from({ length: count }, (_, at) => ({ type: 'tool_use', id: idAt(at), name: 'Bash', input: { command: `cat ${at}` } }));
      const results = Array.from({ length: count }, (_, at) => ({ type: 'tool_result', tool_use_id: idAt(at), content: `output ${at}` }));
      writeTranscript(source, [
        userPrompt('u1', 'Run them all.'),
        { parentUuid: 'u1', isSidechain: false, type: 'assistant', uuid: 'a1', sessionId: SESSION, message: { role: 'assistant', content: calls } },
        { parentUuid: 'a1', isSidechain: false, type: 'user', uuid: 'r1', sessionId: SESSION, sourceToolAssistantUUID: 'not-a-call-line', message: { role: 'user', content: results } },
      ]);
      fs.rmSync(copy, { force: true });
      const started = performance.now();
      expect(await writeRepairedTranscript(source, copy)).toBe(true);
      return performance.now() - started;
    };

    const distinct = await repairTime((at) => `functions.Bash:${at}`);
    const shared = await repairTime(() => KIMI_ID);

    /* Both runs share the machine's load, so their ratio holds where a fixed
       time would not. Pairing that copies the open calls on each call took
       about 40 times as long here. */
    expect(shared).toBeLessThan(5 * distinct + 250);
    const [, callLine, resultLine] = readLines(copy);
    expect(new Set(blocks(callLine).map((block) => block.id)).size).toBe(count);
    expect(blocks(resultLine).map((block) => block.tool_use_id)).toEqual(blocks(callLine).map((block) => block.id));
  }, 60_000);

  it.skipIf(process.platform === 'win32')('refuses a transcript that is a link, and writes nothing', async () => {
    const target = path.join(root, 'elsewhere.jsonl');
    writeTranscript(target, [userPrompt('u1', 'Remember PELICAN.'), call('a1', 'u1', GEMINI_ID), result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')]);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.symlinkSync(target, source);

    await expect(writeRepairedTranscript(source, copy)).rejects.toMatchObject({ code: 'ELOOP' });
    expect(fs.existsSync(path.dirname(copy))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('refuses a transcript that is a FIFO at once, without waiting for a writer', async () => {
    fs.mkdirSync(path.dirname(source), { recursive: true });
    execFileSync('mkfifo', [source]);

    await expect(writeRepairedTranscript(source, copy)).rejects.toMatchObject({ code: 'EINVAL' });
    expect(fs.existsSync(path.dirname(copy))).toBe(false);
  });

  it("raises when the transcript can't be read, instead of resuming it unrepaired", async () => {
    await expect(writeRepairedTranscript(source, copy)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(fs.existsSync(copy)).toBe(false);
  });

  it('leaves the copy as it was and no temporary file when the copy cannot replace it', async () => {
    writeTranscript(source, [userPrompt('u1', 'Remember PELICAN.'), call('a1', 'u1', GEMINI_ID), result('r1', 'a1', GEMINI_ID, 'OSPREY', 'a1')]);
    const before = writeTranscript(copy, [userPrompt('u1', 'An older copy.')]);
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }));

    await expect(writeRepairedTranscript(source, copy)).rejects.toMatchObject({ code: 'EBUSY' });

    expect(fs.readFileSync(copy, 'utf8')).toBe(before);
    expect(fs.readdirSync(path.dirname(copy))).toEqual([`${SESSION}.jsonl`]);
  });
});
