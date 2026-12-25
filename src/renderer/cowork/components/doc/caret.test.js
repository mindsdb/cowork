// Caret and selection helpers over a real (happy-dom) contentEditable.
import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  applyInlineFormat, caretOffset, caretOnEdgeLine, caretState, holdRange, keepSelection, placeCaret, splitAtCaret, wrapSelection,
} from './caret';

function editable(html) {
  const el = document.createElement('div');
  el.contentEditable = 'true';
  el.innerHTML = html;
  document.body.appendChild(el);
  return el;
}

function select(startNode, start, endNode = startNode, end = start) {
  const range = document.createRange();
  range.setStart(startNode, start);
  range.setEnd(endNode, end);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

afterEach(() => {
  window.getSelection().removeAllRanges();
  document.body.innerHTML = '';
});

describe('splitAtCaret', () => {
  it('splits the inline Markdown at the caret, marks kept on both sides', () => {
    const el = editable('One <strong>bold</strong> two');
    select(el.querySelector('strong').firstChild, 2);
    expect(splitAtCaret(el)).toEqual({ before: 'One **bo**', after: '**ld** two' });
  });

  it('drops a selection before splitting', () => {
    const el = editable('Hello world');
    select(el.firstChild, 5, el.firstChild, 11);
    expect(splitAtCaret(el)).toEqual({ before: 'Hello', after: '' });
    expect(el.textContent).toBe('Hello');
  });

  it('keeps everything before when the caret is elsewhere', () => {
    const el = editable('*Hi*');
    const other = editable('x');
    select(other.firstChild, 0);
    expect(splitAtCaret(el)).toEqual({ before: '\\*Hi\\*', after: '' });
  });
});

describe('caretOffset and caretState', () => {
  it('count plain characters across marks', () => {
    const el = editable('ab<em>cd</em>ef');
    select(el.querySelector('em').firstChild, 1);
    expect(caretOffset(el)).toBe(3);
    expect(caretState(el)).toMatchObject({ has: true, collapsed: true, atStart: false, atEnd: false, start: 3, end: 3, len: 6 });
  });

  it('know the start, the end and a selection', () => {
    const el = editable('abc');
    select(el.firstChild, 0);
    expect(caretState(el)).toMatchObject({ atStart: true, atEnd: false });
    select(el.firstChild, 3);
    expect(caretState(el)).toMatchObject({ atStart: false, atEnd: true });
    select(el.firstChild, 0, el.firstChild, 3);
    expect(caretState(el)).toMatchObject({ collapsed: false, atStart: false, atEnd: false });
  });

  it('say so when the caret is not inside', () => {
    const el = editable('abc');
    window.getSelection().removeAllRanges();
    expect(caretOffset(el)).toBeNull();
    expect(caretState(el)).toEqual({ has: false, collapsed: true, atStart: false, atEnd: false });
  });
});

describe('caretOnEdgeLine', () => {
  it('falls back to the start and end when the browser gives no line boxes', () => {
    const el = editable('abc');
    select(el.firstChild, 0);
    expect(caretOnEdgeLine(el, 'top')).toBe(true);
    expect(caretOnEdgeLine(el, 'bottom')).toBe(false);
    select(el.firstChild, 3);
    expect(caretOnEdgeLine(el, 'bottom')).toBe(true);
  });

  it('is never on an edge with a selection or no caret', () => {
    const el = editable('abc');
    select(el.firstChild, 0, el.firstChild, 2);
    expect(caretOnEdgeLine(el, 'top')).toBe(false);
    window.getSelection().removeAllRanges();
    expect(caretOnEdgeLine(el, 'top')).toBe(false);
  });
});

describe('placeCaret', () => {
  it('goes to the start, the end, or a plain-text offset', () => {
    const el = editable('ab<strong>cd</strong>');
    placeCaret(el, 'start');
    expect(caretOffset(el)).toBe(0);
    placeCaret(el, 'end');
    expect(caretOffset(el)).toBe(4);
    placeCaret(el, 3);
    expect(caretOffset(el)).toBe(3);
    placeCaret(el, 99);
    expect(caretOffset(el)).toBe(4);
    expect(document.activeElement).toBe(el);
  });

  it('selects it all, to be typed over', () => {
    const el = editable('Un<strong>titled</strong>');
    placeCaret(el, 'all');
    expect(window.getSelection().toString()).toBe('Untitled');
    expect(document.activeElement).toBe(el);
  });

  it('does nothing without an element', () => {
    expect(() => placeCaret(null)).not.toThrow();
  });
});

describe('wrapSelection and applyInlineFormat', () => {
  it('wraps the selected words and keeps them selected', () => {
    const el = editable('Use npm test');
    select(el.firstChild, 4, el.firstChild, 12);
    expect(wrapSelection(el, 'a', { href: 'https://x.io' })).toBe(true);
    expect(el.innerHTML).toBe('Use <a href="https://x.io">npm test</a>');
    expect(window.getSelection().toString()).toBe('npm test');
  });

  it('wraps nothing for a bare caret', () => {
    const el = editable('abc');
    select(el.firstChild, 1);
    expect(wrapSelection(el, 'code')).toBe(false);
  });

  it('marks code by hand and says the text changed', () => {
    const el = editable('x = 1');
    const onInput = vi.fn();
    el.addEventListener('input', onInput);
    select(el.firstChild, 0, el.firstChild, 5);
    applyInlineFormat('code', el);
    expect(el.innerHTML).toBe('<code>x = 1</code>');
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it('leaves bold, italic and strike to the browser', () => {
    const exec = vi.fn();
    const had = document.execCommand;
    document.execCommand = exec;
    try {
      applyInlineFormat('bold', editable('a'));
      applyInlineFormat('strike', editable('a'));
      expect(exec.mock.calls).toEqual([['bold'], ['strikeThrough']]);
    } finally {
      document.execCommand = had;
    }
  });
});

describe('keepSelection', () => {
  const at = (n) => (n > 2 ? n + 3 : n);

  it('moves the caret with its words, into other marks if need be', () => {
    const el = editable('one two');
    el.focus();
    select(el.firstChild, 5);
    keepSelection(el, () => { el.innerHTML = 'on<b>xxxe</b> two'; }, at);
    expect(caretOffset(el)).toBe(8);
    expect(window.getSelection().anchorNode.nodeValue).toBe(' two');
  });

  it('keeps a selection as long as its words, and the end that is in another field', () => {
    const el = editable('one two');
    const other = editable('below');
    el.focus();
    select(el.firstChild, 1, other.firstChild, 3);
    const moved = vi.fn((n) => n + 2);
    keepSelection(el, () => { el.innerHTML = 'zzone two'; }, moved);
    expect(moved.mock.calls).toEqual([[1, true]]);
    const range = window.getSelection().getRangeAt(0);
    expect([range.startOffset, range.endContainer.parentElement, range.endOffset]).toEqual([3, other, 3]);
  });

  it('puts the caret in a field emptied by others', () => {
    const el = editable('one');
    el.focus();
    select(el.firstChild, 2);
    keepSelection(el, () => { el.innerHTML = ''; }, () => 0);
    expect(window.getSelection().anchorNode).toBe(el);
  });

  it('tells the start of a line from the end of the one above', () => {
    const el = editable('one<br>two');
    el.focus();
    select(el.lastChild, 0);
    keepSelection(el, () => { el.innerHTML = 'xone<br>two'; }, (n) => n + 1);
    expect([window.getSelection().anchorNode, window.getSelection().anchorOffset]).toEqual([el.lastChild, 0]);
    select(el.firstChild, 4);
    keepSelection(el, () => { el.innerHTML = 'one<br>two'; }, (n) => n - 1);
    expect([window.getSelection().anchorNode, window.getSelection().anchorOffset]).toEqual([el.firstChild, 3]);
  });

  it('moves a range held elsewhere with its words, until it is let go', () => {
    const el = editable('one two');
    const range = document.createRange();
    range.setStart(el.firstChild, 4);
    range.setEnd(el.firstChild, 7);
    const letGo = holdRange(range);
    keepSelection(el, () => { el.innerHTML = 'zz<b>one</b> two'; }, (n) => n + 2);
    expect([range.startContainer, range.startOffset, range.endOffset]).toEqual([el.lastChild, 1, 4]);
    letGo();
    const set = vi.spyOn(range, 'setStart');
    keepSelection(el, () => { el.innerHTML = 'one two'; }, (n) => n - 2);
    expect(set).not.toHaveBeenCalled();
  });

  it('takes no focus from a button', () => {
    const el = editable('one');
    const button = document.body.appendChild(document.createElement('button'));
    select(el.firstChild, 2);
    button.focus();
    const set = vi.spyOn(window.getSelection(), 'setBaseAndExtent');
    keepSelection(el, () => { el.innerHTML = 'xone'; }, (n) => n + 1);
    expect(el.textContent).toBe('xone');
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
  });

  it('leaves a selection elsewhere alone', () => {
    const el = editable('one');
    const other = editable('below');
    select(other.firstChild, 2);
    keepSelection(el, () => { el.innerHTML = 'two'; }, () => 0);
    expect(window.getSelection().anchorNode).toBe(other.firstChild);
    expect(window.getSelection().anchorOffset).toBe(2);
  });
});
