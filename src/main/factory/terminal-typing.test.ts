import { describe, expect, it } from 'vitest';

import type { TrayPart } from '../../shared/factory-contract';
import type { ClaudeHookSeen, HookRunEnd } from './cowork-hook';
import { createRedirectCounter } from './redirects';
import {
  ENTER_GAP_MS,
  ENTER_HOLD_POLL_MS,
  fromFirstKey,
  messageRefusal,
  PASTE_END,
  PASTE_START,
  pastedText,
  TYPED_WRITE_MAX_CHARS,
  typedKeys,
  typeMessage,
  withImagePathsPasted,
  writtenParts,
  type ScreenAnswer,
  type TerminalWriteReceipt,
  type TypingClock,
  type TypingHarness,
  type TypingStep,
  type TypeMessageInput,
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
  /* Runs after each sleep with the clock's reading, to land a hook while
     the typing holds. */
  afterSleep: (at: number) => void = () => {};
  /* How much of each sleep the clock really advances, as a timer that fires early would. */
  constructor(private readonly share = 1) {}
  now(): number { return this.at; }
  async sleep(ms: number): Promise<void> {
    this.sleeps.push(ms);
    this.at += Math.max(1, Math.floor(ms * this.share));
    this.afterSleep(this.at);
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
  /* Whether a tool of the writer's is pending, asked at each check. */
  pending: () => boolean = () => false;
  /* Whether a tool was pending as each write started. */
  readonly pendingAtWrite: boolean[] = [];
  private marks = 0;
  private lastKey = 0;
  private pendingNow = false;

  constructor(private readonly clock: FakeClock) {}

  write(data: string): Promise<TerminalWriteReceipt> {
    this.writes.push({ data, at: this.clock.at });
    this.pendingAtWrite.push(this.pendingNow);
    return (async () => {
      this.clock.at += this.writeTakesMs;
      this.afterWrite(this.writes.length);
      return this.receipts.shift() ?? RECEIPT;
    })();
  }
  toolPending(): boolean {
    this.pendingNow = this.pending();
    return this.pendingNow;
  }
  /* A PreToolUse the relay taps from here on marks a tool pending. */
  toolStarts(): void { this.pendingNow = true; }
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
  readonly answers: ScreenAnswer[] = [];
  /* Runs while the screen is read, to press a key during the read. */
  duringRead: () => void = () => {};
  constructor(private readonly target: FakeTerminal) {}
  readonly allows = async (step: TypingStep, written: readonly WrittenPart[]): Promise<ScreenAnswer> => {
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

/* How long after the typing began its Enter may hold, unless a test says. */
const HOLD_MS = 60_000;

function typing(parts: TrayPart[], harness: TypingHarness = 'claude_code', clock = new FakeClock(), mark?: number, holdMs = HOLD_MS) {
  const target = new FakeTerminal(clock);
  const screen = new FakeScreen(target);
  const wallClock = () => {
    clock.enterAt = clock.at;
    return wallAt(clock.at);
  };
  const holdEnterUntil = clock.at + holdMs;
  return {
    target, clock, screen,
    /* Types over a box that held `boxBefore`, an empty one unless a test says. */
    run: (extra: Partial<Pick<TypeMessageInput, 'boxBefore' | 'ownCommand'>> = {}) => typeMessage({
      parts, harness, boxBefore: 'empty', target, clock, screenAllows: screen.allows, wallClock, holdEnterUntil, ...(mark === undefined ? {} : { mark }), ...extra,
    }),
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
    /* Joined, the two halves in each of these rows would be the tag
       character U+E0041. */
    ['a control between a lone high and a lone low surrogate, as two U+FFFD', 'a\uDB40\x01\uDC41b', 'a\uFFFD\uFFFDb'],
    ['a bidi override (U+202E) between a lone high and a lone low surrogate, as two U+FFFD', 'a\uDB40\u202E\uDC41b', 'a\uFFFD\uFFFDb'],
  ])('%s', (_name, text, keys) => {
    expect(typedKeys(text)).toBe(keys);
  });

  it('goes as its own keys, then Enter as a write of its own', async () => {
    const { target, clock, run } = typing([typed('fix the intro\r\nand the outro')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['fix the intro\nand the outro', '\r']);
  });

  /* The parts a typing names as written, from the writes before its Enter. */
  function partsOf(writes: readonly string[]): WrittenPart[] {
    return writes.slice(0, -1).map((data): WrittenPart => (data.startsWith(PASTE_START)
      ? { kind: 'pasted', text: data.slice(PASTE_START.length, -PASTE_END.length) } : { kind: 'typed', text: data }));
  }

  /* Claude Code 2.1.348's focused task pill takes Enter, and the task view
     it opens takes Enter and space, so over an empty box the first write
     starts with a character that is neither white space nor a control
     character, or is a paste (module header): the message's leading white
     space, Unicode's included, goes nowhere, with the characters typedKeys
     drops among it, across typed parts, up to its first other character or
     its first paste, which keeps its own, and a later line break goes as
     Ctrl+J. A leading format character that typedKeys keeps, such as
     U+200B, or a private-use glyph such as Apple's logo (U+F8FF), goes in
     as the first key, with the blank after it. The parts the typing names
     as written hold what it wrote. */
  it.each<[string, TrayPart[], string[]]>([
    ['leading blanks', [typed('  x marks the spot')], ['x marks the spot', '\r']],
    ['leading line breaks', [typed('\r\n\nhello from cowork\nsecond line')], ['hello from cowork\nsecond line', '\r']],
    ['blanks and line breaks mixed', [typed(' \n\n hello')], ['hello', '\r']],
    ['a no-break space, an ideographic space and a line separator', [typed('\u00a0\u3000\u2028x marks the spot')], ['x marks the spot', '\r']],
    ['control and hiding characters among the blanks', [typed(' \x1b \u202e\thello')], ['hello', '\r']],
    ['a leading tag character, which takes two code units', [typed('\u{E0041} hello')], ['hello', '\r']],
    ['a leading zero-width space, which stays', [typed('\u200b hello')], ['\u200b hello', '\r']],
    ['a leading Mongolian vowel separator, which stays', [typed('\u180e hello')], ['\u180e hello', '\r']],
    ['a leading Hangul filler, which stays', [typed('\u3164 hello')], ['\u3164 hello', '\r']],
    ['a leading soft hyphen, which stays', [typed('\u00ad hello')], ['\u00ad hello', '\r']],
    ['a leading Apple logo, a private-use glyph, which stays', [typed('\uf8ff Notes on the launch')], ['\uf8ff Notes on the launch', '\r']],
    ['a typed part of only white space, then a paste, which writes first', [typed(' \n'), pasted('pasted line one\npasted line two')], [
      `${PASTE_START}pasted line one\npasted line two${PASTE_END}`, '\r',
    ]],
    ['a blank, then a paste that keeps its own leading white space', [typed(' '), pasted('\n  the page')], [
      `${PASTE_START}\n  the page${PASTE_END}`, '\r',
    ]],
    ['white space across typed parts, up to the first word', [typed(' '), typed('\r\n'), typed('  hello'), typed(' there')], ['hello', ' there', '\r']],
    ['white space after a paste, which stays', [typed('\n'), pasted('the page'), typed(' and\nmore')], [
      `${PASTE_START}the page${PASTE_END}`, ' and\nmore', '\r',
    ]],
    ['a paste that holds nothing, then leading blanks', [pasted('\x1b'), typed('  hello')], ['hello', '\r']],
    ['an @ token after leading blanks', [typed('  @notes')], ['@notes ', '\r']],
    ['a later line break, as Ctrl+J', [typed('hello'), typed('\nfrom cowork')], ['hello', '\nfrom cowork', '\r']],
  ])('never starts the first write over an empty box with white space: %s', async (_name, parts, writes) => {
    const { target, screen, clock, run } = typing(parts);
    expect(await run({ boxBefore: 'empty' })).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(writes);
    expect(screen.asked.at(-1)).toEqual({ step: 'enter', writes: partsOf(writes).length, written: partsOf(writes) });
    expect(writtenParts(parts, 'claude_code', 'empty')).toEqual(partsOf(writes));
  });

  /* The pill takes focus only from a Down at an empty box, so after the
     user's draft, where a Send anyway types, the message goes whole: its
     leading blanks as typed, and its leading line breaks as Ctrl+J, which
     the box takes as a new line. */
  it.each<[string, TrayPart[], string[]]>([
    ['leading blanks', [typed(' and the outro')], [' and the outro', '\r']],
    ['leading line breaks', [typed('\r\n\nhello from cowork')], ['\n\nhello from cowork', '\r']],
    ['a no-break space, an ideographic space and a line separator', [typed('\u00a0\u3000\u2028x')], ['\u00a0\u3000\u2028x', '\r']],
    ['a typed part of only white space, then a paste', [typed(' \n'), pasted('the page')], [' \n', `${PASTE_START}the page${PASTE_END}`, '\r']],
  ])('types the leading white space after a draft: %s', async (_name, parts, writes) => {
    const { target, screen, clock, run } = typing(parts);
    expect(await run({ boxBefore: 'draft' })).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(writes);
    expect(screen.asked.at(-1)).toEqual({ step: 'enter', writes: partsOf(writes).length, written: partsOf(writes) });
    expect(writtenParts(parts, 'claude_code', 'draft')).toEqual(partsOf(writes));
  });

  /* send-queue.ts records a text send's text from its first key, which the
     sidecar finds at the end of the prompt that carried it: typed alone
     after a draft, it writes what the whole text writes over an empty box,
     and the rest of the text stays as it is. A leading format character
     that typedKeys keeps, such as U+200B, or a private-use glyph is that
     first key, so the record starts with it. */
  it.each<[string, string, string]>([
    ['blanks and line breaks', ' \r\n\n hello from cowork', 'hello from cowork'],
    ['Unicode white space', '\u00a0\u3000\u2028x marks the spot', 'x marks the spot'],
    ['control and hiding characters among the blanks, and a tab after them', ' \x1b \u202e\thel\tlo', 'hel\tlo'],
    ['a leading tag character, which takes two code units', '\u{E0041} hello', 'hello'],
    ['a leading zero-width space, which stays', '\u200b hello', '\u200b hello'],
    ['a leading Mongolian vowel separator, which stays', '\u180e hello', '\u180e hello'],
    ['a leading Hangul filler, which stays', '\u3164 hello', '\u3164 hello'],
    ['a leading soft hyphen, which stays', '\u00ad hello', '\u00ad hello'],
    ['a leading Apple logo, a private-use glyph, which stays', '\uf8ff Notes on the launch', '\uf8ff Notes on the launch'],
    ['an @ token', '  @notes', '@notes'],
    ['nothing to trim', 'fix the intro\r\nand the outro', 'fix the intro\r\nand the outro'],
  ])('records a text from its first key over an empty box: %s', (_name, text, recorded) => {
    expect(fromFirstKey(text)).toBe(recorded);
    expect(writtenParts([typed(recorded)], 'claude_code', 'draft')).toEqual(writtenParts([typed(text)], 'claude_code', 'empty'));
  });

  /* A message of only white space types nothing, over an empty box or a
     draft. send-queue.ts's textRefusal refuses such a text with
     messageRefusal before it records it, for the type IPC and an edit alike
     (send-queue.test.ts, "a text of blanks"). */
  it('refuses a message of only white space as empty, writing nothing', async () => {
    for (const boxBefore of ['empty', 'draft'] as const) {
      const { target, run } = typing([typed(' \r\n\t '), typed('\u3000\n')]);
      expect(await run({ boxBefore })).toEqual({ kind: 'refused', reason: 'empty' });
      expect(target.writes).toEqual([]);
    }
    expect(messageRefusal(' \r\n\t \u3000\n')).toBe('empty');
    expect(fromFirstKey(' \r\n\t \u3000\n')).toBe('');
  });

  /* A Codex tab reads a paste as typed text only in its composer, so its
     one paste keeps the message whole. */
  it("keeps the leading white space inside a Codex tab's one paste", async () => {
    const { target, run } = typing([typed('\n  hello')], 'codex_tab');
    await run();
    expect(target.data).toEqual([`${PASTE_START}\n  hello${PASTE_END}`, '\r']);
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
    ['a control between a lone high and a lone low surrogate, as two U+FFFD', 'a\uDB40\x07\uDC41b', 'a\uFFFD\uFFFDb'],
  ])('%s', (_name, text, inside) => {
    expect(pastedText(text)).toBe(inside);
  });

  it('skips a part that holds nothing once its control characters are gone', async () => {
    const { target, run } = typing([typed('look'), pasted('\x1b\x07'), typed(' here')]);
    await run();
    expect(target.data).toEqual(['look', ' here', '\r']);
  });
});

describe("a Chat send's image paths", () => {
  const IMAGES = '/Users/me/.cowork/library/p1/images';
  const PATH = `'${IMAGES}/0b6c.png'`;

  it('splits each quoted path in a read folder out as a paste, in place', () => {
    expect(withImagePathsPasted([typed(`look at ${PATH} and ${PATH} now`)], [IMAGES])).toEqual([
      typed('look at '), pasted(PATH), typed(' and '), pasted(PATH), typed(' now'),
    ]);
    expect(withImagePathsPasted([typed(`${PATH} `)], [IMAGES])).toEqual([pasted(PATH), typed(' ')]);
  });

  it("takes a folder whose path holds a quote, as shellQuoted writes it, beside the user's apostrophes", () => {
    const folder = "/Users/me/it's here/images";
    const quoted = "'/Users/me/it'\\''s here/images/0b6c.png'";
    expect(withImagePathsPasted([typed(`don't miss ${quoted} it's late`)], [folder])).toEqual([
      typed("don't miss "), pasted(quoted), typed(" it's late"),
    ]);
  });

  it.each<[string, string]>([
    ['a file outside the read folders', "'/Users/me/Desktop/0b6c.png'"],
    ['a file in a folder below a read folder', `'${IMAGES}/deeper/0b6c.png'`],
    ['the read folder itself', `'${IMAGES}/'`],
    ['a path with no quotes', `${IMAGES}/0b6c.png`],
    ['a quoted word that is no path', "'images'"],
  ])('leaves %s typed', (_name, text) => {
    expect(withImagePathsPasted([typed(`see ${text}`)], [IMAGES])).toEqual([typed(`see ${text}`)]);
  });

  it('changes nothing with no read folders, and leaves a pasted part as it is', () => {
    expect(withImagePathsPasted([typed(`see ${PATH}`)], [])).toEqual([typed(`see ${PATH}`)]);
    expect(withImagePathsPasted([pasted(PATH)], [IMAGES])).toEqual([pasted(PATH)]);
  });

  it('types the path as one bracketed paste between the typed words, with Enter after it', async () => {
    const { target, run } = typing(withImagePathsPasted([typed(`look ${PATH} here`)], [IMAGES]));
    await run();
    expect(target.data).toEqual(['look ', `${PASTE_START}${PATH}${PASTE_END}`, ' here', '\r']);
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
    ['a zero-width space (U+200B)', '\u200B'],
    ['a soft hyphen (U+00AD)', '\u00AD'],
    ['a word joiner (U+2060)', '\u2060'],
    ['a combining grapheme joiner (U+034F)', '\u034F'],
    ['a Hangul filler (U+3164)', '\u3164'],
    ['a blank Braille pattern (U+2800)', '\u2800'],
    ['a Mongolian vowel separator (U+180E)', '\u180E'],
    ['a zero-width non-joiner (U+200C)', '\u200C'],
    ['a zero-width joiner (U+200D)', '\u200D'],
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
    const { target, run } = typing([typed('\u200B\u2060 '), pasted('\u00AD')]);
    expect(await run()).toEqual({ kind: 'refused', reason: 'empty' });
    expect(target.writes).toEqual([]);
  });

  /* Claude Code drops the character at submit, but Cowork types it as a
     key. It is the first key over an empty box (fromFirstKey), as after a
     draft. */
  it('types a message that starts with such a character before words', async () => {
    const { target, clock, run } = typing([typed('\u200BNotes on the intro')]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['\u200BNotes on the intro', '\r']);
    const drafted = typing([typed('\u200BNotes on the intro')]);
    expect(await drafted.run({ boxBefore: 'draft' })).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(drafted.clock) });
    expect(drafted.target.data).toEqual(['\u200BNotes on the intro', '\r']);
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
    ['a \\ inside the words', false, [typed('use \\n here')], 'claude_code'],
    ['words ending on \\ then a blank', false, [typed('end \\ ')], 'claude_code'],
  ])('%s: space before Enter is %s', async (_name, space, parts, harness) => {
    const { target, clock, run } = typing(parts, harness);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data.at(-2) === ' ').toBe(space);
    expect(target.data.at(-1)).toBe('\r');
  });
});

/* Codex 0.178.0 reads a typed letter as a key wherever its keys go, so one
   that reaches an approval can answer it, and ignores a paste there. Its file
   list (@) and skill list ($) take Enter. */
describe('a Codex tab', () => {
  const paste = (text: string) => `${PASTE_START}${text}${PASTE_END}`;
  it.each<[string, TrayPart[], string[]]>([
    ['typed words', [typed('fix the intro')], [paste('fix the intro'), '\r']],
    ['typed words and a paste, as one paste', [typed('see '), pasted('the\tpage')], [paste('see the\tpage'), '\r']],
    ['typed lines, their breaks kept', [typed('one\r\ntwo')], [paste('one\ntwo'), '\r']],
    ['typed words with controls, which go as typed keys drop them', [typed('a\tb\x1b[201~c')], [paste('ab[201~c'), '\r']],
    ['words that end on an @ token', [typed('see @src/ma')], [paste('see @src/ma '), '\r']],
    ['words that end on a bare @', [typed('ask @')], [paste('ask @ '), '\r']],
    ['a paste that ends on an address', [pasted('mail me@example.com')], [paste('mail me@example.com '), '\r']],
    ['words that end on a $ token', [typed('run $deploy')], [paste('run $deploy '), '\r']],
    ['words that end on a $ amount', [typed('raise it to $40')], [paste('raise it to $40 '), '\r']],
    ['words that end on \\', [typed('escape it with \\')], [paste('escape it with \\ '), '\r']],
    ['a $ token with a blank after it', [typed('run $deploy now')], [paste('run $deploy now'), '\r']],
    ['words that end on a # token, which opens no list', [typed('see #123')], [paste('see #123'), '\r']],
    ['words that end on a : token, which opens no list', [typed('at :smile')], [paste('at :smile'), '\r']],
  ])('types %s', async (_name, parts, writes) => {
    const { target, run } = typing(parts, 'codex_tab');
    expect(await run()).toEqual(expect.objectContaining({ kind: 'submitted' }));
    expect(target.data).toEqual(writes);
  });

  it('names the one paste as what went in when the typing stops before Enter', async () => {
    const { target, run } = typing([typed('see '), pasted('the page')], 'codex_tab');
    target.receipts.push(RECEIPT, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'enter_refused', wrote: true, written: [{ kind: 'pasted', text: 'see the page' }] });
  });

  it.each([['a /', '/model'], ['a !', '!rm -rf .'], ['a / after a zero-width space', '\u200b/model']])(
    'refuses a message that starts with %s, typing nothing', async (_name, text) => {
      const { target, run } = typing([typed(text)], 'codex_tab');
      expect(await run()).toEqual({ kind: 'refused', reason: 'command' });
      expect(target.data).toEqual([]);
    },
  );

  /* Only Cowork's own command (codex-args.ts's codexPermissionsCommand). */
  it('types its own command into a Codex tab as one paste, and still refuses a command anywhere else', async () => {
    const command = '/permissions :workspace --approval-policy=on-request --reviewer=user ';
    const codex = typing([typed(command)], 'codex_tab');
    expect(await codex.run({ ownCommand: true })).toEqual(expect.objectContaining({ kind: 'submitted' }));
    expect(codex.target.data).toEqual([`${PASTE_START}${command}${PASTE_END}`, '\r']);
    const claude = typing([typed(command)], 'claude_code');
    expect(await claude.run({ ownCommand: true })).toEqual({ kind: 'refused', reason: 'command' });
    expect(claude.target.data).toEqual([]);
    const empty = typing([typed('  ')], 'codex_tab');
    expect(await empty.run({ ownCommand: true })).toEqual({ kind: 'refused', reason: 'empty' });
  });
});

/* Claude Code 2.1.337 opens its file list for the @ token at the cursor, its
   emoji list for a : token and, with a Slack MCP server, its channel list for
   a # token, each at the line's start or after a blank, and the list takes
   the next write's line break or Enter. */
describe("Claude Code's file list", () => {
  it.each<[string, TrayPart[], TypingHarness, string[]]>([
    ['typed words that end on an @ token', [typed('see @src/ma')], 'claude_code', ['see @src/ma ', '\r']],
    ['typed words that end on a bare @', [typed('ask @')], 'claude_code', ['ask @ ', '\r']],
    ['typed words that end on an address', [typed('mail me@example.com')], 'claude_code', ['mail me@example.com ', '\r']],
    ['an @ token before a paste', [typed('see @notes'), pasted('the page')], 'claude_code', [
      'see @notes ', `${PASTE_START}the page${PASTE_END}`, '\r',
    ]],
    ['an @ token with a blank after it', [typed('see @notes now')], 'claude_code', ['see @notes now', '\r']],
    ['a paste that ends on an @ token', [typed('see '), pasted('mail @')], 'claude_code', ['see ', `${PASTE_START}mail @${PASTE_END}`, '\r']],
    ['typed words that end on a # token', [typed('see #123')], 'claude_code', ['see #123 ', '\r']],
    ['typed words that end on a : token', [typed('at :smile')], 'claude_code', ['at :smile ', '\r']],
    ['a part that is a # token', [typed('#general')], 'claude_code', ['#general ', '\r']],
    ['a : token on a later line', [typed('one\n:tada')], 'claude_code', ['one\n:tada ', '\r']],
    ['typed words that end on a time', [typed('meet at 10:30')], 'claude_code', ['meet at 10:30', '\r']],
    ['typed words that end on C#', [typed('written in C#')], 'claude_code', ['written in C#', '\r']],
    ['typed words that end on :), which no emoji name matches', [typed('thanks :)')], 'claude_code', ['thanks :)', '\r']],
    ['typed words that end on a # no channel name follows', [typed('item #!')], 'claude_code', ['item #!', '\r']],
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

  /* The pty host refuses Cowork's Enter while its mirror shows a dialog,
     once its mirror went, or from the Enter's deadline on, so the caller
     can take the words back out once the box shows again. */
  it('reports an Enter the pty host refused as enter_refused, with every part in the prompt', async () => {
    const { target, run } = typing([typed('one')]);
    target.receipts.push(RECEIPT, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'enter_refused', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one', '\r']);
  });

  it('counts an Enter whose receipt was lost as submitted, unconfirmed', async () => {
    const { target, clock, run } = typing([typed('one')]);
    target.receipts.push(RECEIPT, 'unknown');
    expect(await run()).toEqual({ kind: 'submitted', confirmed: false, enteredAt: entered(clock) });
    expect(target.data).toEqual(['one', '\r']);
  });
});

/* Words of the length the live check typed, as its driver made them: plain
   words, with `breaks` of them turned into line breaks. */
function liveNote(length: number, breaks = 0): string {
  const words = ['note', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india'];
  let text = '';
  for (let n = 0; text.length < length; n += 1) text += (text ? ' ' : '') + words[n % words.length] + n;
  const chars = text.slice(0, length).split('');
  for (let k = 1; k <= breaks; k += 1) chars[Math.floor((length * k) / (breaks + 1))] = '\n';
  return chars.join('');
}

/* Claude Code 2.1.337 draws a typed read of more than 800 characters as a
   "[Pasted text #N]" placeholder, and the macOS pty hands a long write over
   in reads of about 1 KB. */
describe('a long typed part', () => {
  it.each<[string, string]>([
    ['a 1,000-character note', liveNote(1_000)],
    ['a 4,000-character note with three line breaks', liveNote(4_000, 3)],
  ])('reaches the terminal as writes of at most 400 characters, each drawn before the next: %s', async (_name, note) => {
    const { target, screen, clock, run } = typing([typed(note)]);
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    const pieces = target.data.slice(0, -1);
    expect(target.data.at(-1)).toBe('\r');
    expect(pieces.length).toBe(Math.ceil(note.length / TYPED_WRITE_MAX_CHARS));
    expect(pieces.every((piece) => piece.length <= TYPED_WRITE_MAX_CHARS)).toBe(true);
    expect(pieces.join('')).toBe(note);
    expect(note.split('\n')).toHaveLength(note === liveNote(1_000) ? 1 : 4);
    /* After each sub-write but the last, the screen must show it drawn, with
       the part so far as one typed part. */
    expect(screen.asked).toEqual([
      ...pieces.slice(1).map((_piece, index) => ({
        step: 'drawn', writes: index + 1, written: [typed(pieces.slice(0, index + 1).join(''))],
      })),
      { step: 'enter', writes: pieces.length, written: [typed(note)] },
    ]);
  });

  it('splits on a code point, never inside a surrogate pair', async () => {
    const note = `${'a'.repeat(TYPED_WRITE_MAX_CHARS - 1)}😀${'b'.repeat(10)}`;
    const { target, run } = typing([typed(note)]);
    await run();
    expect(target.data).toEqual(['a'.repeat(TYPED_WRITE_MAX_CHARS - 1), `😀${'b'.repeat(10)}`, '\r']);
  });

  /* Claude Code 2.1.337 opens a picker for the token at the cursor that
     starts at an `@` (the file list), a `:` (the emoji list, on by default)
     or a `#` (a Slack channel list, with a Slack MCP server) at the line's
     start or after a blank. A sub-write that ended in one would leave the
     picker open for the `drawn` step, which reads it as a menu and stops. */
  it.each<[string, string, string]>([
    ['inside an @ token', `${'x'.repeat(395)} @src/main/factory/tray-send.ts please check`, '@src/main/factory/tray-send.ts please check'],
    ['right at the end of an @ token', `${'x'.repeat(385)} @src/main/a.ts and more`, '@src/main/a.ts and more'],
    ['inside a : token', `${'x'.repeat(397)} :smile at the end`, ':smile at the end'],
    ['inside a # token', `${'x'.repeat(397)} #general channel`, '#general channel'],
    ['inside an @ token at a line start', `${'x'.repeat(390)}\n@notes/today.md first`, '@notes/today.md first'],
  ])('cuts before a token that opens a picker rather than %s', async (_name, note, second) => {
    const { target, screen, run } = typing([typed(note)]);
    await run();
    expect(target.data).toEqual([note.slice(0, note.length - second.length), second, '\r']);
    expect(screen.asked[0]).toEqual({ step: 'drawn', writes: 1, written: [typed(note.slice(0, note.length - second.length))] });
  });

  it('cuts on a code point inside a token longer than a write, and anywhere in a token that opens no picker', async () => {
    const long = `see @${'a'.repeat(TYPED_WRITE_MAX_CHARS + 50)} end`;
    const longTyping = typing([typed(long)]);
    await longTyping.run();
    expect(longTyping.target.data).toEqual([long.slice(0, TYPED_WRITE_MAX_CHARS), long.slice(TYPED_WRITE_MAX_CHARS), '\r']);

    const address = `${'x'.repeat(395)} me@example.com wrote`;
    const addressTyping = typing([typed(address)]);
    await addressTyping.run();
    expect(addressTyping.target.data.slice(0, 2)).toEqual([address.slice(0, TYPED_WRITE_MAX_CHARS), address.slice(TYPED_WRITE_MAX_CHARS)]);
  });

  it('asks the screen as for any part before the next part, after a long part', async () => {
    const note = liveNote(500);
    const { screen, run } = typing([typed(note), pasted('the page')]);
    await run();
    expect(screen.asked.map(({ step, writes }) => [step, writes])).toEqual([['drawn', 1], ['write', 2], ['enter', 3]]);
  });

  it('stops between sub-writes when the screen never draws one, naming the part so far', async () => {
    const note = liveNote(1_000);
    const { target, screen, run } = typing([typed(note)]);
    screen.answers.push(false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'screen', wrote: true, written: [typed(note.slice(0, TYPED_WRITE_MAX_CHARS))] });
    expect(target.data).toEqual([note.slice(0, TYPED_WRITE_MAX_CHARS)]);
  });

  it("stops between sub-writes at the user's key, naming the part so far", async () => {
    const note = liveNote(1_000);
    const { target, run } = typing([pasted('the page'), typed(note)]);
    target.afterWrite = (count) => { if (count === 3) target.userKey(); };
    expect(await run()).toEqual({
      kind: 'stopped', cause: 'user_input', wrote: true, written: [pasted('the page'), typed(note.slice(0, 2 * TYPED_WRITE_MAX_CHARS))],
    });
  });

  it('counts a sub-write whose receipt was lost as written, and one the terminal refused as not', async () => {
    const note = liveNote(1_000);
    const lost = typing([typed(note)]);
    lost.target.receipts.push(RECEIPT, 'unknown');
    expect(await lost.run()).toEqual({ kind: 'stopped', cause: 'write_failed', wrote: true, written: [typed(note.slice(0, 800))] });

    const refused = typing([typed(note)]);
    refused.target.receipts.push(RECEIPT, false);
    expect(await refused.run()).toEqual({ kind: 'stopped', cause: 'write_failed', wrote: true, written: [typed(note.slice(0, 400))] });
  });
});

/* A lone Enter a permission dialog gets approves it, and Claude Code 2.1.337
   makes the dialog live up to about 36 ms before it draws, so the Enter
   follows the hooks Claude Code awaits before its permission check. */
describe('Enter while a tool of the writer is pending', () => {
  it('holds the Enter while a tool is pending and writes it once the tool ends', async () => {
    const { target, clock, screen, run } = typing([typed('one')]);
    let checks = 0;
    target.pending = () => ++checks <= 3;
    expect(await run()).toEqual({ kind: 'submitted', confirmed: true, enteredAt: entered(clock) });
    expect(target.data).toEqual(['one', '\r']);
    expect(checks).toBe(4);
    /* The screen is read again before each try. */
    expect(screen.asked.filter(({ step }) => step === 'enter')).toHaveLength(4);
    expect(clock.sleeps.filter((ms) => ms === ENTER_HOLD_POLL_MS)).toHaveLength(3);
  });

  it('writes the Enter in the same step as its check, so a tool that starts after it sees the Enter on its way', async () => {
    const { target, run } = typing([typed('one')]);
    target.pending = () => {
      queueMicrotask(() => target.toolStarts());
      return false;
    };
    await run();
    expect(target.data).toEqual(['one', '\r']);
    expect(target.pendingAtWrite.at(-1)).toBe(false);
  });

  it('holds the Enter while the screen asks it to', async () => {
    const { target, screen, run } = typing([typed('one')]);
    screen.answers.push('hold', 'hold');
    await run();
    expect(target.data).toEqual(['one', '\r']);
    expect(screen.asked.filter(({ step }) => step === 'enter')).toHaveLength(3);
  });

  it('stops with no Enter once the hold reaches its bound', async () => {
    const { target, clock, run } = typing([typed('one')], 'claude_code', new FakeClock(), undefined, 1_000);
    target.pending = () => true;
    expect(await run()).toEqual({ kind: 'stopped', cause: 'enter_held', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one']);
    expect(clock.at).toBeGreaterThanOrEqual(2_000);
  });

  it("stops at the user's key while it holds", async () => {
    const { target, run } = typing([typed('one')]);
    let checks = 0;
    target.pending = () => {
      if (++checks === 2) target.userKey();
      return true;
    };
    expect(await run()).toEqual({ kind: 'stopped', cause: 'user_input', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one']);
  });

  it('stops when the screen stops allowing the Enter while it holds', async () => {
    const { target, screen, run } = typing([typed('one')]);
    target.pending = () => true;
    screen.answers.push(true, false);
    expect(await run()).toEqual({ kind: 'stopped', cause: 'screen', wrote: true, written: [typed('one')] });
    expect(target.data).toEqual(['one']);
  });
});

/* The relay hands the counter each hook; the typing target asks it whether a
   tool is pending. */
describe("Enter against the counter's tool marks", () => {
  function hook(event: string, toolUseId: string | null, agentId: string | null = null): ClaudeHookSeen {
    return {
      event, notificationType: null, source: null, reason: null, via: null, toolName: 'Bash', toolUseId, toolCall: null, agentId,
      startedAt: 0, promptHead: null, permissionMode: null, peerPrompt: false,
    };
  }
  function counted() {
    const counter = createRedirectCounter({
      fetch: async () => new Response('{}'), origin: () => 'http://127.0.0.1', headers: () => ({}), now: () => new Date(), timeoutMs: 1_000,
    });
    const sending = typing([typed('one')]);
    sending.target.pending = () => counter.toolPending('s1');
    return { counter, ...sending };
  }

  /* Calls `land` once the Enter has held for five polls, and answers the
     clock's reading then. */
  function landWhileHeld(clock: FakeClock, target: FakeTerminal, land: () => void): () => number {
    let heldFrom: number | null = null;
    let landedAt = Number.NaN;
    clock.afterSleep = (at) => {
      if (target.data.length === 0 || clock.sleeps.at(-1) !== ENTER_HOLD_POLL_MS) return;
      heldFrom ??= at;
      if (Number.isNaN(landedAt) && at - heldFrom >= 5 * ENTER_HOLD_POLL_MS) {
        landedAt = at;
        land();
      }
    };
    return () => landedAt;
  }

  it('writes no Enter while a PreToolUse that landed before its check is pending, and writes it once its PostToolUse clears it', async () => {
    const { counter, target, clock, run } = counted();
    counter.claudeHook('s1', hook('PreToolUse', 'toolu_1'));
    const landed = landWhileHeld(clock, target, () => counter.claudeHook('s1', hook('PostToolUse', 'toolu_1')));
    expect(await run()).toMatchObject({ kind: 'submitted' });
    expect(target.data).toEqual(['one', '\r']);
    expect(target.writes[1].at).toBeGreaterThanOrEqual(landed());
  });

  it('keeps the Enter held after one of two parallel calls ends, until the second', async () => {
    const { counter, target, clock, run } = counted();
    counter.claudeHook('s1', hook('PreToolUse', 'toolu_1'));
    counter.claudeHook('s1', hook('PreToolUse', 'toolu_2', 'agent_a'));
    /* The hold's polls so far: the first call ends at the first, the
       second at the sixth. */
    let polls = 0;
    const heldAt: number[] = [];
    clock.afterSleep = () => {
      if (clock.sleeps.at(-1) !== ENTER_HOLD_POLL_MS) return;
      if (polls === 0) counter.claudeHook('s1', hook('PostToolUseFailure', 'toolu_1'));
      if (polls === 5) counter.claudeHook('s1', hook('PostToolUse', 'toolu_2', 'agent_a'));
      polls += 1;
      heldAt.push(target.data.length);
    };
    expect(await run()).toMatchObject({ kind: 'submitted' });
    expect(polls).toBe(6);
    expect(heldAt).toEqual([1, 1, 1, 1, 1, 1]);
    expect(target.data).toEqual(['one', '\r']);
  });

  /* A dialog the user denied in the tab fires no PostToolUseFailure or
     PermissionDenied, and Claude Code aborts its PermissionRequest hook,
     which the relay sees as the ask's cancel. */
  it("frees the Enter once a denied call's ask closes, with no PostToolUseFailure or PermissionDenied after it", async () => {
    const { counter, target, clock, run } = counted();
    counter.claudeHook('s1', { ...hook('PreToolUse', 'toolu_1'), toolCall: 'call-1' });
    let closeAsk: (end: HookRunEnd) => void = () => undefined;
    counter.claudeHook('s1', { ...hook('PermissionRequest', null), toolCall: 'call-1' }, new Promise<HookRunEnd>((resolve) => { closeAsk = resolve; }));
    const landed = landWhileHeld(clock, target, () => closeAsk('cancelled'));
    expect(await run()).toMatchObject({ kind: 'submitted' });
    expect(target.data).toEqual(['one', '\r']);
    expect(target.writes[1].at).toBeGreaterThanOrEqual(landed());
  });

  it("frees a Task call's mark at its SubagentStart, while the subagent's own tool still holds the Enter until it ends", async () => {
    const { counter, target, clock, run } = counted();
    counter.claudeHook('s1', { ...hook('PreToolUse', 'toolu_t'), toolName: 'Task' });
    let polls = 0;
    const heldAt: number[] = [];
    clock.afterSleep = () => {
      if (clock.sleeps.at(-1) !== ENTER_HOLD_POLL_MS) return;
      if (polls === 1) {
        counter.claudeHook('s1', hook('SubagentStart', null, 'sub_1'));
        counter.claudeHook('s1', hook('PreToolUse', 'toolu_b', 'sub_1'));
      }
      if (polls === 2) counter.claudeHook('s1', hook('SubagentStart', null, 'sub_1'));
      if (polls === 5) counter.claudeHook('s1', hook('PostToolUse', 'toolu_b', 'sub_1'));
      polls += 1;
      heldAt.push(target.data.length);
    };
    expect(await run()).toMatchObject({ kind: 'submitted' });
    /* The Task call never reports its end here: its SubagentStart freed it. */
    expect(polls).toBe(6);
    expect(heldAt).toEqual([1, 1, 1, 1, 1, 1]);
    expect(target.data).toEqual(['one', '\r']);
  });

  /* A background subagent goes on after the writer's turn ends, and its
     call can still open a dialog in the tab. */
  it("keeps the Enter held past the writer's turn end while an agent's call is pending, and writes it once that agent stops", async () => {
    const { counter, target, clock, run } = counted();
    counter.claudeHook('s1', hook('PreToolUse', 'toolu_1'));
    counter.claudeHook('s1', hook('PreToolUse', null, 'agent_a'));
    let polls = 0;
    const heldAt: number[] = [];
    clock.afterSleep = () => {
      if (clock.sleeps.at(-1) !== ENTER_HOLD_POLL_MS) return;
      if (polls === 0) counter.claudeHook('s1', hook('Stop', null));
      if (polls === 5) counter.claudeHook('s1', hook('SubagentStop', null, 'agent_a'));
      polls += 1;
      heldAt.push(target.data.length);
    };
    expect(await run()).toMatchObject({ kind: 'submitted' });
    expect(polls).toBe(6);
    expect(heldAt).toEqual([1, 1, 1, 1, 1, 1]);
    expect(target.data).toEqual(['one', '\r']);
  });
});
