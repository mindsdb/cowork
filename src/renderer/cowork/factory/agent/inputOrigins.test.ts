import { describe, expect, it } from 'vitest';
import { MAX_INPUT_SPANS } from '../../../../shared/factory-input';
import { isQueryAnswer, PromptDraft, TerminalDraft } from './inputOrigins';

function key(draft: TerminalDraft, value: string) {
  draft.keyboard(value, true);
  return draft.write(value);
}

describe('submitted input origins', () => {
  it('keeps Unicode code-point offsets when trusted typing surrounds a paste', () => {
    const terminal = new TerminalDraft();
    for (const text of ['🍃', ' ', 'a']) key(terminal, text);
    terminal.clipboard('word');
    terminal.write('\x1b[200~word\x1b[201~');
    key(terminal, '!');
    expect(key(terminal, '\r')).toEqual({ prompt: '🍃 aword!', spans: [
      { start: 0, end: 3, origin: 'typed' }, { start: 3, end: 7, origin: 'pasted' }, { start: 7, end: 8, origin: 'typed' },
    ] });
  });

  it.each(['\x1b[A', '\x1b[B', 'generated', 'x\ry\r', '\x1b[1;2D'])('drops uncertain input %j until a new line begins', data => {
    const terminal = new TerminalDraft();
    key(terminal, 'a');
    terminal.write(data);
    key(terminal, 'b');
    expect(key(terminal, '\r')).toBeNull();
    key(terminal, 'c');
    expect(key(terminal, '\r')?.spans).toEqual([{ start: 0, end: 1, origin: 'typed' }]);
  });

  it.each([
    ['focus in', '\x1b[I'], ['focus out', '\x1b[O'], ['an SGR mouse report', '\x1b[<0;12;5M'],
    ['a normal mouse report', '\x1b[M #!'], ['device attributes', '\x1b[?1;2c'], ['secondary device attributes', '\x1b[>0;276;0c'],
    ['a cursor position', '\x1b[12;40R'], ['device status', '\x1b[0n'], ['a mode report', '\x1b[?2004;1$y'],
    ['a window size', '\x1b[8;24;80t'], ['an OSC color reply', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\'],
    ['an OSC reply ended by BEL', '\x1b]10;rgb:ffff/ffff/ffff\x07'], ['a DCS reply', '\x1bP1$r0m\x1b\\'],
  ])('keeps the typed marks across %s, which xterm sends on its own', (_name, report) => {
    const terminal = new TerminalDraft();
    // Before the first key, as when the terminal gains focus, and mid-line.
    expect(terminal.write(report)).toBeNull();
    key(terminal, 'a');
    terminal.keyboard('b', true);
    terminal.write(report);
    terminal.write('b');
    expect(key(terminal, '\r')).toEqual({ prompt: 'ab', spans: [{ start: 0, end: 2, origin: 'typed' }] });
  });

  /* A Terminal that takes none of the user's input passes these on alone. */
  it.each([
    ['device attributes', '\x1b[?1;2c', true], ['secondary device attributes', '\x1b[>0;276;0c', true],
    ['a cursor position', '\x1b[12;40R', true], ['device status', '\x1b[0n', true], ['a mode report', '\x1b[?2004;1$y', true],
    ['a window size', '\x1b[8;24;80t', true], ['an OSC color reply', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\', true],
    ['a DCS reply', '\x1bP1$r0m\x1b\\', true],
    ['focus in', '\x1b[I', false], ['an SGR mouse report', '\x1b[<0;12;5M', false], ['a normal mouse report', '\x1b[M #!', false],
    ['a key', 'y', false], ['Enter', '\r', false], ['an arrow', '\x1b[A', false], ['a bracketed paste', '\x1b[200~go\x1b[201~', false],
  ])("reads %s as an answer to the program's query: %s", (_name, data, answer) => {
    expect(isQueryAnswer(data)).toBe(answer);
  });

  it('a paste of one character remains pasted, and an untrusted keyboard event supplies no marks', () => {
    const terminal = new TerminalDraft();
    terminal.clipboard('a');
    terminal.write('a');
    expect(key(terminal, '\r')?.spans).toEqual([{ start: 0, end: 1, origin: 'pasted' }]);
    terminal.keyboard('a', false);
    terminal.write('a');
    expect(key(terminal, '\r')).toBeNull();
    key(terminal, 'a');
    expect(terminal.write('\r')).toBeNull();
  });

  it('keeps the exact selection when replacing repeated text, trimming and deleting', () => {
    const draft = new PromptDraft();
    draft.reset('  restored ');
    draft.replace(2, 10, '🌎 ab', 'typed');
    draft.replace(5, 5, 'ab', 'pasted');
    expect(draft.value.trim()).toBe('🌎 abab');
    expect(draft.spans(true)).toEqual([{ start: 0, end: 2, origin: 'typed' },
      { start: 2, end: 4, origin: 'pasted' }, { start: 4, end: 6, origin: 'typed' }]);
    draft.replace(5, 7, '', null);
    expect(draft.spans(true)).toEqual([{ start: 0, end: 4, origin: 'typed' }]);
    draft.reset(draft.value);
    expect(draft.spans()).toEqual([]);
  });

  it('preserves every supported origin span and drops an over-limit receipt as a whole', () => {
    const draft = new PromptDraft();
    for (let i = 0; i < MAX_INPUT_SPANS; i++) {
      draft.replace(i, i, 'x', i % 2 ? 'pasted' : 'typed');
    }
    expect(draft.spans()).toHaveLength(MAX_INPUT_SPANS);
    draft.replace(MAX_INPUT_SPANS, MAX_INPUT_SPANS, 'x', MAX_INPUT_SPANS % 2 ? 'pasted' : 'typed');
    expect(draft.spans()).toEqual([]);
  });

  it('keeps cursor edits on code-point boundaries and preserves the source of surviving text', () => {
    const terminal = new TerminalDraft();
    for (const value of ['a', '🌎', 'b']) key(terminal, value);
    key(terminal, '\x1bOD');
    key(terminal, '\x7f');
    terminal.clipboard('📄c');
    terminal.write('📄c');
    key(terminal, '\x1b[D');
    key(terminal, '\x1b[3~');
    key(terminal, '\x1bOC');
    key(terminal, '!');
    expect(key(terminal, '\r')).toEqual({ prompt: 'a📄b!', spans: [
      { start: 0, end: 1, origin: 'typed' }, { start: 1, end: 2, origin: 'pasted' },
      { start: 2, end: 4, origin: 'typed' },
    ] });
  });

  /* An image's path that Cowork pastes is never the user's typed words. */
  it("marks the path Cowork pastes as pasted, and the user's own keys around it as typed", () => {
    const terminal = new TerminalDraft();
    key(terminal, 'a');
    const path = "'/Users/me/alpha/images/0b6c.png' ";
    terminal.expectPaste(path);
    terminal.write('\x1b[200~' + path + '\x1b[201~');
    terminal.forgetDispatch();
    key(terminal, 'b');
    const submitted = key(terminal, '\r');
    expect(submitted).toEqual({ prompt: 'a' + path + 'b', spans: [
      { start: 0, end: 1, origin: 'typed' }, { start: 1, end: 1 + path.length, origin: 'pasted' },
      { start: 1 + path.length, end: 2 + path.length, origin: 'typed' },
    ] });
    const typed = submitted!.spans.filter(span => span.origin === 'typed').map(span => submitted!.prompt.slice(span.start, span.end));
    expect(typed.join('')).toBe('ab');
    /* The same bytes with no paste expected leave the line unmarked. */
    terminal.write('\x1b[200~' + path + '\x1b[201~');
    expect(key(terminal, '\r')).toBeNull();
  });

  it('accepts only xterm data matching the pending IME commit', () => {
    const terminal = new TerminalDraft();
    terminal.composition('仮名');
    terminal.write('かな');
    expect(key(terminal, '\r')).toBeNull();
    terminal.composition('仮名');
    terminal.forgetDispatch();
    terminal.write('仮名');
    expect(key(terminal, '\r')).toBeNull();
  });

  it('leaves the line unmarked when compound-grapheme cursor semantics are uncertain', () => {
    const terminal = new TerminalDraft();
    for (const value of ['e', '\u0301', '!']) key(terminal, value);
    key(terminal, '\x1b[D');
    key(terminal, '\x1b[D');
    expect(key(terminal, '\r')).toBeNull();
  });
});
