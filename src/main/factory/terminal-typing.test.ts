import { describe, expect, it } from 'vitest';

import type { TrayPart } from '../../shared/factory-contract';
import {
  ENTER_GAP_MS,
  PASTE_END,
  PASTE_START,
  pastedText,
  typedKeys,
  typeMessage,
  type TerminalWriteReceipt,
  type TypingClock,
  type TypingHarness,
  type TypingStep,
  type TypingTarget,
  type WrittenPart,
} from './terminal-typing';

const RECEIPT = { writtenAt: '2026-12-05T15:00:00.000Z' } as const;

/* A clock that moves only when typing sleeps, or when a write takes time. */
class FakeClock implements TypingClock {
  at = 1_000;
  /* The reading when typing last read the wall clock. */
  enterAt = Number.NaN;
  readonly sleeps: number[] = [];
  /* How much of each sleep the clock really advances, as a timer that fires early would. */
  constructor(private readonly share = 1) {}
  now(): number { return this.at; }
  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.at += Math.max(1, Math.floor(ms * this.share));
  }
}

/* A terminal that records each write with the time it went out. */
class FakeTerminal implements TypingTarget {
  readonly writes: Array<{ readonly data: string; readonly at: number }> = [];
  /* Receipts to answer, in order; RECEIPT once they run out. */
  readonly receipts: TerminalWriteReceipt[] = [];
  /* Runs after each write with the count so far, to press a key mid-send. */
  afterWrite: (count: number) => void = () => {};
  writeTakesMs = 0;
  private marks = 0;
  private lastKey = 0;

  constructor(private readonly clock: FakeClock) {}

  async write(data: string): Promise<TerminalWriteReceipt> {
    this.writes.push({ data, at: this.clock.at });
    this.clock.at += this.writeTakesMs;
    this.afterWrite(this.writes.length);
    return this.receipts.shift() ?? RECEIPT;
  }
  inputMark(): number { return this.marks; }
  typedSince(mark: number): boolean { return this.lastKey > mark; }
  /* The user presses a key in the terminal. */
  userKey(): void { this.lastKey = ++this.marks; }
  get data(): string[] { return this.writes.map((write) => write.data); }
}

/* The screen's answers, in order, with each step it was asked about; true
   once they run out. */
class FakeScreen {
  readonly asked: Array<{ readonly step: TypingStep; readonly writes: number; readonly written: readonly WrittenPart[] }> = [];
  readonly answers: boolean[] = [];
  /* Runs while the screen is read, to press a key during the read. */
  duringRead: () => void = () => {};
  constructor(private readonly target: FakeTerminal) {}
  readonly allows = async (step: TypingStep, written: readonly WrittenPart[]): Promise<boolean> => {
    this.asked.push({ step, writes: this.target.writes.length, written });
    this.duringRead();
    return this.answers.shift() ?? true;
  };
}

/* The wall time for a fake clock's reading. */
const WALL_START = Date.parse('2026-12-05T15:00:00.000Z');
function wallAt(at: number): Date {
  return new Date(WALL_START + at);
}

/* The enteredAt a submitted message carries: the wall time of Enter's
   write, the last one the target took. */
function entered(clock: FakeClock): string {
  return wallAt(clock.enterAt).toISOString();
}

function typing(parts: TrayPart[], harness: TypingHarness = 'claude_code', clock = new FakeClock(), mark?: number) {
  const target = new FakeTerminal(clock);
  const screen = new FakeScreen(target);
  const wallClock = () => {
    clock.enterAt = clock.at;
    return wallAt(clock.at);
  };
  return {
    target, clock, screen,
    run: () => typeMessage({ parts, harness, target, clock, screenAllows: screen.allows, wallClock, ...(mark === undefined ? {} : { mark }) }),
  };
}

const typed = (text: string): TrayPart => ({ kind: 'typed', text });
const pasted = (text: string): TrayPart => ({ kind: 'pasted', text });

describe('typed words', () => {
  it.each<[string, string, string]>([
    ['plain words', 'fix the intro', 'fix the intro'],
    ['LF, as Ctrl+J', 'one\ntwo', 'one\ntwo'],
    ['CRLF, as one Ctrl+J', 'one\r\ntwo', 'one\ntwo'],
    ['CR, as Ctrl+J and never Enter', 'one\rtwo', 'one\ntwo'],
    ['Tab, dropped', 'a\tb', 'ab'],
    ['ESC, dropped', 'a\x1b[31mb', 'a[31mb'],
    ['NUL and BS, dropped', 'a\x00b\x08c', 'abc'],
    ['Ctrl+C and Ctrl+U, dropped', 'a\x03b\x15c', 'abc'],
    ['DEL, dropped', 'a\x7fb', 'ab'],
    ['C1 CSI (U+009B), dropped', 'a\u009b2Jb', 'a2Jb'],
    ['C1 NEL (U+0085), dropped', 'a\u0085b', 'ab'],
    ['CJK, kept', '修正してください', '修正してください'],
    ['RTL, kept', 'תקן את זה', 'תקן את זה'],
    ['emoji, kept', 'fix 🐛', 'fix 🐛'],
    ['a bidi override (U+202E), dropped', 'abc\u202Edef', 'abcdef'],
    ['bidi embeddings and the pop (U+202A to U+202D, U+202C), dropped', '\u202Aa\u202Bb\u202Cc\u202Dd', 'abcd'],
    ['bidi isolates (U+2066 to U+2069), dropped', '\u2066a\u2067b\u2068c\u2069', 'abc'],
    ['direction marks (U+200E, U+200F, U+061C), dropped', 'a\u200Eb\u200Fc\u061Cd', 'abcd'],
    ['tag characters (U+E0000 to U+E007F), dropped', 'a\u{E0001}\u{E0068}\u{E0069}\u{E007F}b', 'ab'],
    ['the characters beside those ranges, kept', '\u2029\u2065\u206A\u200D\u061B\u{E0080}', '\u2029\u2065\u206A\u200D\u061B\u{E0080}'],
  ])('%s', (_name, text, keys) => {
    expect(typedKeys(text)).toBe(keys);
  });

  it('goes as its own keys, then Enter as a write of its own', async () => {
    const { target, clock, run } = typing([typed('fix the intro\r\nand the outro')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['fix the intro\nand the outro', '\r']);
  });
});

describe('pasted page text', () => {
  it('goes as one bracketed paste whose only ESC bytes are its markers', async () => {
    const page = 'before\x1b[201~after\x1b[200~\x1b]0;title\x07end';
    const { target, clock, run } = typing([typed('see '), pasted(page)]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    const [, paste] = target.data;
    expect(paste).toBe(`${PASTE_START}before[201~after[200~]0;titleend${PASTE_END}`);
    expect(paste.split('\x1b')).toHaveLength(3);
    expect(paste.indexOf(PASTE_END)).toBe(paste.length - PASTE_END.length);
  });

  it.each<[string, string, string]>([
    ['Tab and LF, kept', 'a\tb\nc', 'a\tb\nc'],
    ['CRLF and CR, as LF', 'a\r\nb\rc', 'a\nb\nc'],
    ['C1 CSI (U+009B), dropped', 'a\u009b201~b', 'a201~b'],
    ['DEL and BS, dropped', 'a\x7fb\x08c', 'abc'],
    ['CJK and RTL, kept', '漢字 שלום', '漢字 שלום'],
    ['a bidi override and isolate, dropped', 'a\u202Eb\u2066c', 'abc'],
    ['direction marks and tags, dropped', 'a\u200Fb\u061Cc\u{E0041}', 'abc'],
  ])('%s', (_name, text, inside) => {
    expect(pastedText(text)).toBe(inside);
  });

  it('skips a part that holds nothing once its control characters are gone', async () => {
    const { target, run } = typing([typed('look'), pasted('\x1b\x07'), typed(' here')]);
    await run();
    expect(target.data).toEqual(['look', ' here', '\r']);
  });
});

describe('a message Claude Code would read as a command', () => {
  it.each<[string, TrayPart[]]>([
    ['a typed !', [typed('!rm -rf build')]],
    ['a typed /', [typed('/clear')]],
    ['a / after blanks', [typed('   /model opus')]],
    ['a / after a line break', [typed('\n/clear')]],
    ['a pasted /', [pasted('/compact now')]],
    ['a pasted ! after a blank typed part', [typed('  '), pasted('!ls')]],
    ['a / after control characters that are dropped', [typed('\x1b\x03/clear')]],
  ])('refuses %s and writes nothing', async (_name, parts) => {
    const { target, run } = typing(parts);
    expect(await run()).toEqual({ kind: 'refused', reason: 'command' });
    expect(target.writes).toEqual([]);
  });

  /* Claude Code drops each of these at submit (claude-submit-text.ts's
     submittedText), so a `/` or `!` after one still starts the line it
     reads. */
  it.each<[string, string]>([
    ['a zero-width space (U+200B)', '​'],
    ['a soft hyphen (U+00AD)', '­'],
    ['a word joiner (U+2060)', '⁠'],
    ['a combining grapheme joiner (U+034F)', '͏'],
    ['a Hangul filler (U+3164)', 'ㅤ'],
    ['a blank Braille pattern (U+2800)', '⠀'],
    ['a Mongolian vowel separator (U+180E)', '᠎'],
    ['a zero-width non-joiner (U+200C)', '‌'],
    ['a zero-width joiner (U+200D)', '‍'],
  ])('refuses a / or ! after %s, which Claude Code drops at submit, and writes nothing', async (_name, lead) => {
    for (const parts of [[typed(`${lead}/model opus`)], [typed(lead), pasted('!rm -rf x')], [typed(` ${lead} /clear`)]]) {
      const { target, run } = typing(parts);
      expect(await run()).toEqual({ kind: 'refused', reason: 'command' });
      expect(target.writes).toEqual([]);
    }
  });

  it('refuses an empty message', async () => {
    const { target, run } = typing([typed(' \n '), pasted('\x1b')]);
    expect(await run()).toEqual({ kind: 'refused', reason: 'empty' });
    expect(target.writes).toEqual([]);
  });

  it('refuses a message of only characters Claude Code drops at submit as empty', async () => {
    const { target, run } = typing([typed('​⁠ '), pasted('­')]);
    expect(await run()).toEqual({ kind: 'refused', reason: 'empty' });
    expect(target.writes).toEqual([]);
  });

  it('types a message that starts with such a character before words', async () => {
    const { target, clock, run } = typing([typed('​Notes on the intro')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['​Notes on the intro', '\r']);
  });

  it('types a / or ! that is not the first character', async () => {
    const { target, clock, run } = typing([typed('use /tmp, not !important')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['use /tmp, not !important', '\r']);
  });
});

describe('Enter', () => {
  it(`waits more than ${ENTER_GAP_MS} ms after the last write`, async () => {
    const { target, run } = typing([typed('one'), pasted('two')]);
    await run();
    const [, last, enter] = target.writes;
    expect(enter.data).toBe('\r');
    expect(enter.at - last.at).toBeGreaterThan(ENTER_GAP_MS);
  });

  it('counts the gap from when the last write answered', async () => {
    const { target, run } = typing([typed('one')]);
    target.writeTakesMs = 500;
    await run();
    const [first, enter] = target.writes;
    expect(enter.at - (first.at + 500)).toBeGreaterThan(ENTER_GAP_MS);
  });

  it('keeps waiting when a timer fires early', async () => {
    const clock = new FakeClock(0.25);
    const { target, run } = typing([typed('one')], 'claude_code', clock);
    await run();
    const [first, enter] = target.writes;
    expect(enter.at - first.at).toBeGreaterThan(ENTER_GAP_MS);
    expect(clock.sleeps.length).toBeGreaterThan(1);
  });
});

describe('a message that ends on a backslash', () => {
  it.each<[string, boolean, TrayPart[], TypingHarness]>([
    ['typed words ending on \\', true, [typed('the path is C:\\temp\\')], 'claude_code'],
    ['a paste ending on \\', true, [typed('see '), pasted('line one \\')], 'claude_code'],
    ['a Codex tab whose words end on \\', true, [typed('escape it with \\')], 'codex_tab'],
    ['a \\ inside the words', false, [typed('use \\n here')], 'claude_code'],
    ['words ending on \\ then a blank', false, [typed('end \\ ')], 'claude_code'],
  ])('%s: space before Enter is %s', async (_name, space, parts, harness) => {
    const { target, clock, run } = typing(parts, harness);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data.at(-2) === ' ').toBe(space);
    expect(target.data.at(-1)).toBe('\r');
  });
});

describe('the Codex skill picker', () => {
  it.each<[string, boolean, TrayPart[], TypingHarness]>([
    ['a Codex tab whose words end on a $ token', true, [typed('run $deploy')], 'codex_tab'],
    ['a Codex tab whose words end on a bare $', true, [typed('it costs $')], 'codex_tab'],
    ['a Codex tab whose words end on a $ amount', true, [typed('raise it to $40')], 'codex_tab'],
    ['a Claude Code tab whose words end on a $ token', false, [typed('run $deploy')], 'claude_code'],
    ['a Codex tab whose $ token has a blank after it', false, [typed('run $deploy now')], 'codex_tab'],
    ['a Codex tab whose message ends on a paste', false, [typed('run $deploy'), pasted('the page')], 'codex_tab'],
    ['a Codex tab whose words end on no $', false, [typed('fix the intro')], 'codex_tab'],
  ])('%s: space before Enter is %s', async (_name, space, parts, harness) => {
    const { target, run } = typing(parts, harness);
    await run();
    expect(target.data.at(-2) === ' ').toBe(space);
    expect(target.data.at(-1)).toBe('\r');
  });
});

/* Claude Code 2.1.337 opens its file list for the @ token at the cursor, and
   the list takes the next write's line break or Enter. */
describe("Claude Code's file list", () => {
  it.each<[string, TrayPart[], TypingHarness, string[]]>([
    ['typed words that end on an @ token', [typed('see @src/ma')], 'claude_code', ['see @src/ma ', '\r']],
    ['typed words that end on a bare @', [typed('ask @')], 'claude_code', ['ask @ ', '\r']],
    ['typed words that end on an address', [typed('mail me@example.com')], 'claude_code', ['mail me@example.com ', '\r']],
    ['an @ token before a paste', [typed('see @notes'), pasted('the page')], 'claude_code', [
      'see @notes ', `${PASTE_START}the page${PASTE_END}`, '\r',
    ]],
    ['an @ token with a blank after it', [typed('see @notes now')], 'claude_code', ['see @notes now', '\r']],
    ['a Codex tab whose words end on an @ token', [typed('see @src/ma')], 'codex_tab', ['see @src/ma', '\r']],
    ['a paste that ends on an @ token', [typed('see '), pasted('mail @')], 'claude_code', ['see ', `${PASTE_START}mail @${PASTE_END}`, '\r']],
  ])('%s', async (_name, parts, harness, writes) => {
    const { target, run } = typing(parts, harness);
    await run();
    expect(target.data).toEqual(writes);
  });
});

describe("the caller's mark and Enter's time", () => {
  it("stops before the first write at a key since the caller's mark, taken before its own checks", async () => {
    const clock = new FakeClock();
    const probe = new FakeTerminal(clock);
    const mark = probe.inputMark();
    const { target, run } = typing([typed('one')], 'claude_code', clock, mark);
    target.userKey();
    expect(await run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: false, written: [] });
    expect(target.data).toEqual([]);
  });

  it("carries the wall time read just before Enter's write", async () => {
    const { target, clock, run } = typing([typed('one'), pasted('two')]);
    const result = await run();
    expect(result).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(clock.enterAt).toBe(target.writes.at(-1)?.at);
    expect(clock.enterAt).toBeGreaterThan(target.writes.at(-2)?.at ?? Infinity);
  });
});

describe('the user typing while the send types', () => {
  it('stops before the next write when the user pressed a key', async () => {
    const { target, run } = typing([typed('one '), pasted('two'), typed(' three')]);
    target.afterWrite = (count) => { if (count === 1) target.userKey(); };
    expect(await run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: true, written: [typed('one ')] });
    expect(target.data).toEqual(['one ']);
  });

  it('never presses Enter when the user pressed a key after the last write', async () => {
    const { target, run } = typing([typed('one')]);
    target.afterWrite = () => target.userKey();
    expect(await run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one']);
  });

  it('presses Enter when the user pressed nothing after typing began', async () => {
    const { target, clock, run } = typing([typed('one')]);
    target.userKey();
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['one', '\r']);
  });
});

describe('the screen while the send types', () => {
  it('asks before each write after the first and before Enter, never before the first write, with the parts written so far', async () => {
    const { screen, clock, run } = typing([typed('one '), pasted('two\r\n2'), typed(' three\\')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    const one = { kind: 'typed', text: 'one ' } as const;
    const two = { kind: 'pasted', text: 'two\n2' } as const;
    const three = { kind: 'typed', text: ' three\\' } as const;
    expect(screen.asked).toEqual([
      { step: 'write', writes: 1, written: [one] },
      { step: 'write', writes: 2, written: [one, two] },
      { step: 'write', writes: 3, written: [one, two, three] },
      { step: 'enter', writes: 4, written: [one, two, three, { kind: 'typed', text: ' ' }] },
    ]);
  });

  it('stops before the next write when the screen stops allowing it', async () => {
    const { target, screen, run } = typing([typed('one '), pasted('two'), typed(' three')]);
    screen.answers.push(true, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'screen', wrote: true, written: [typed('one '), pasted('two')] });
    expect(target.data).toEqual(['one ', `${PASTE_START}two${PASTE_END}`]);
  });

  /* The caller reads the box against these parts to take Cowork's words
     back out, so they hold the text as written: the space an `@` token got
     and a paste's line breaks as LF. */
  it('names the parts it wrote when it stops, as the terminal got them', async () => {
    const { screen, run } = typing([typed('see @notes'), pasted('one\r\ntwo'), typed(' three')]);
    screen.answers.push(true, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'screen', wrote: true, written: [typed('see @notes '), pasted('one\ntwo')] });
  });

  it('never presses Enter when the screen does not allow it', async () => {
    const { target, screen, run } = typing([typed('one')]);
    screen.answers.push(false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'screen', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one']);
  });

  it("asks about the user's keys again after the screen's answer, before a write and before Enter", async () => {
    const write = typing([typed('one '), typed('two')]);
    write.screen.duringRead = () => write.target.userKey();
    expect(await write.run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: true, written: [typed('one ')] });
    expect(write.target.data).toEqual(['one ']);

    const enter = typing([typed('one')]);
    enter.screen.duringRead = () => enter.target.userKey();
    expect(await enter.run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: true, written: [typed('one')] });
    expect(enter.target.data).toEqual(['one']);
  });
});

describe('a write the terminal did not take', () => {
  it('stops at a refused first write, with nothing in the prompt', async () => {
    const { target, run } = typing([typed('one'), pasted('two')]);
    target.receipts.push(false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'write_failed', wrote: false, written: [] });
    expect(target.data).toEqual(['one']);
  });

  it('stops at a lost receipt and never writes the chunk again', async () => {
    const { target, run } = typing([typed('one'), pasted('two')]);
    target.receipts.push(RECEIPT, 'unknown');
    expect(await run()).toEqual({ kind: 'stopped', cause: 'write_failed', wrote: true, written: [typed('one'), pasted('two')] });
    expect(target.data).toEqual(['one', `${PASTE_START}two${PASTE_END}`]);
  });

  it('reports a refused Enter as stopped', async () => {
    const { target, run } = typing([typed('one')]);
    target.receipts.push(RECEIPT, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'write_failed', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one', '\r']);
  });

  it('counts an Enter whose receipt was lost as submitted, unconfirmed', async () => {
    const { target, clock, run } = typing([typed('one')]);
    target.receipts.push(RECEIPT, 'unknown');
    expect(await run()).toEqual({ kind: 'submitted', confirmed: false, enteredAt: entered(clock) });
    expect(target.data).toEqual(['one', '\r']);
  });
});
