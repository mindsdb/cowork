// EditableText: what it commits, and when it says an edit is still waiting.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import EditableText, { COMMIT_MS, TOGETHER_COMMIT_MS } from './EditableText';
import { PendingEdits } from './useSaveIndicator';
import { TogetherContext } from './coedit/TogetherContext';

afterEach(() => { vi.useRealTimers(); });

function typeInto(el, text) {
  el.focus();
  el.textContent = text;
  fireEvent.input(el);
}

describe('EditableText', () => {
  it('commits what was typed once the typing pauses', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    render(<EditableText value="Plan" plain ariaLabel="Name" onCommit={onCommit} />);
    typeInto(screen.getByRole('textbox', { name: 'Name' }), 'Plan B');
    act(() => { vi.advanceTimersByTime(COMMIT_MS - 1); });
    expect(onCommit).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onCommit).toHaveBeenCalledWith('Plan B');
  });

  it('says an edit is waiting from the first keystroke until it is committed', () => {
    vi.useFakeTimers();
    const onPendingChange = vi.fn();
    render(
      <PendingEdits.Provider value={onPendingChange}>
        <EditableText value="Plan" plain ariaLabel="Name" onCommit={() => {}} />
      </PendingEdits.Provider>,
    );
    const el = screen.getByRole('textbox', { name: 'Name' });
    typeInto(el, 'Plan B');
    typeInto(el, 'Plan BC');
    expect(onPendingChange.mock.calls.map((c) => c[1])).toEqual([true]);
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(onPendingChange.mock.calls.map((c) => c[1])).toEqual([true, false]);
    expect(onPendingChange.mock.calls[0][0]).toBe(onPendingChange.mock.calls[1][0]);
  });

  it('commits text typed just before it goes away', () => {
    // Found in review: unmounting cancelled the waiting commit, so closing a
    // doc from the keyboard (no blur) right after typing lost the words.
    vi.useFakeTimers();
    const onCommit = vi.fn();
    const onPendingChange = vi.fn();
    const { unmount } = render(
      <PendingEdits.Provider value={onPendingChange}>
        <EditableText value="Plan" plain ariaLabel="Name" onCommit={onCommit} />
      </PendingEdits.Provider>,
    );
    typeInto(screen.getByRole('textbox', { name: 'Name' }), 'Plan B');
    unmount();
    expect(onCommit).toHaveBeenCalledWith('Plan B');
    expect(onPendingChange).toHaveBeenLastCalledWith(expect.any(String), false);
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('forgets what it holds when told its text went elsewhere', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    const ref = { current: null };
    const { unmount } = render(<EditableText ref={ref} value="Two" ariaLabel="Name" onCommit={onCommit} />);
    typeInto(screen.getByRole('textbox', { name: 'Name' }), 'Two more');
    act(() => { ref.current.discard(); });
    unmount();
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('puts the last good value back when a commit is refused, once the person leaves', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn((v) => (v.trim() ? undefined : false));
    render(<EditableText value="Plan" plain ariaLabel="Name" onCommit={onCommit} />);
    const el = screen.getByRole('textbox', { name: 'Name' });
    typeInto(el, '');
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(onCommit).toHaveBeenCalledWith('');
    expect(el.textContent).toBe(''); // still theirs while they are in it
    fireEvent.blur(el);
    expect(el.textContent).toBe('Plan');
  });

  it('keeps what was typed when it comes back in the owner\'s own form, not when it changed', () => {
    vi.useFakeTimers();
    const same = (a, b) => Number(a) === Number(b);
    const field = (value) => <EditableText value={value} plain same={same} ariaLabel="Name" onCommit={() => {}} />;
    const { rerender } = render(field('12'));
    const el = screen.getByRole('textbox', { name: 'Name' });
    typeInto(el, '1.0');
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    rerender(field('1'));
    expect(el.textContent).toBe('1.0');
    rerender(field('12'));
    expect(el.textContent).toBe('12');
  });

  it('keeps one handle while its parent re-renders', () => {
    const ref = vi.fn();
    const { rerender } = render(<EditableText ref={ref} value="Plan" ariaLabel="Name" onCommit={() => {}} />);
    rerender(<EditableText ref={ref} value="Plan" ariaLabel="Name" onCommit={() => {}} />);
    expect(ref).toHaveBeenCalledTimes(1);
    expect(ref.mock.calls[0][0]).toMatchObject({ flush: expect.any(Function), set: expect.any(Function) });
  });

  it('commits through the latest onCommit it was given', () => {
    vi.useFakeTimers();
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<EditableText value="Plan" plain ariaLabel="Name" onCommit={first} />);
    rerender(<EditableText value="Plan" plain ariaLabel="Name" onCommit={second} />);
    typeInto(screen.getByRole('textbox', { name: 'Name' }), 'Plan B');
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith('Plan B');
  });

  it('escapes plain text it shows', () => {
    render(<EditableText value={'<b>"x" & y</b>'} plain ariaLabel="Name" />);
    expect(screen.getByRole('textbox', { name: 'Name' }).textContent).toBe('<b>"x" & y</b>');
  });

  it('reads a non-breaking space typed into plain text as a space', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    render(<EditableText value="" plain ariaLabel="Name" onCommit={onCommit} />);
    typeInto(screen.getByRole('textbox', { name: 'Name' }), 'a\u00a0b');
    act(() => { vi.advanceTimersByTime(COMMIT_MS); });
    expect(onCommit).toHaveBeenCalledWith('a b');
  });
});

describe('EditableText in a doc edited together', () => {
  const shared = (over) => {
    const fields = new Set();
    return {
      add: (f) => { fields.add(f); return () => fields.delete(f); },
      composing: () => false, together: () => false, waiting: () => false, fields, ...over,
    };
  };
  const field = (value, onCommit, together, props) => (
    <TogetherContext.Provider value={together}>
      <EditableText value={value} leaf="text" ariaLabel="Text" onCommit={onCommit} {...props} />
    </TogetherContext.Provider>
  );
  const box = () => screen.getByRole('textbox', { name: 'Text' });
  const caret = (offset) => window.getSelection().collapse(box().firstChild, offset);

  it('takes others\' words in under the caret', () => {
    const { rerender } = render(field('one two', vi.fn(), shared()));
    box().focus();
    caret(5);
    rerender(field('one and two', vi.fn(), shared()));
    expect(box().textContent).toBe('one and two');
    expect(window.getSelection().anchorOffset).toBe(9);
  });

  it('keeps a line just begun, which the doc knows nothing of yet', () => {
    const { rerender } = render(field('one', vi.fn(), shared()));
    box().focus();
    box().innerHTML = 'one<br><br>';
    window.getSelection().collapse(box(), 2);
    for (const value of ['so one', 'and so one']) rerender(field(value, vi.fn(), shared()));
    expect(box().innerHTML).toBe('and so one<br><br>');
    expect([window.getSelection().anchorNode, window.getSelection().anchorOffset]).toEqual([box(), 2]);
  });

  it('adds no line to a text that ends in a break itself', () => {
    const { rerender } = render(field('a\n', vi.fn(), shared(), { plain: true }));
    rerender(field('ba\n', vi.fn(), shared(), { plain: true }));
    expect(box().textContent).toBe('ba\n');
    expect(box().querySelector('br')).toBe(null);
  });

  it('sends what is typed before others\' words come in, and says what it was typed on', () => {
    const onCommit = vi.fn();
    const together = shared();
    const { rerender } = render(field('one', onCommit, together));
    typeInto(box(), 'one two');
    rerender(field('so one', onCommit, together));
    expect(onCommit).toHaveBeenCalledWith('one two', 'one');
    expect(box().textContent).toBe('so one'); // the merged text comes with its owner's next render
    rerender(field('so one two', onCommit, together));
    expect(box().textContent).toBe('so one two');
  });

  it('commits with every other field when asked to, once', () => {
    const onCommit = vi.fn();
    const together = shared();
    render(field('one', onCommit, together));
    typeInto(box(), 'one two');
    together.fields.forEach((f) => f.commit());
    together.fields.forEach((f) => f.commit());
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('is not written over while an input method composes in it', () => {
    let composing = true;
    const together = shared({ composing: () => composing });
    const { rerender } = render(field('one', vi.fn(), together));
    box().focus();
    rerender(field('so one', vi.fn(), together));
    expect(box().textContent).toBe('one');
    composing = false;
    act(() => { together.fields.forEach((f) => f.settle()); });
    expect(box().textContent).toBe('so one');
  });

  it('sends more often while others are here, but not behind an edit on its way', () => {
    vi.useFakeTimers();
    const onCommit = vi.fn();
    let waiting = true;
    render(field('', onCommit, shared({ together: () => true, waiting: () => waiting })));
    typeInto(box(), 'a');
    act(() => { vi.advanceTimersByTime(150); });
    typeInto(box(), 'ab');
    act(() => { vi.advanceTimersByTime(60); });
    expect(onCommit).not.toHaveBeenCalled();
    waiting = false;
    act(() => { vi.advanceTimersByTime(TOGETHER_COMMIT_MS); });
    expect(onCommit).toHaveBeenCalledWith('ab', '');
  });

  it('a text that reads the same is left alone, selection and all', () => {
    const { rerender } = render(field('__one__ two', vi.fn(), shared()));
    const node = box().firstChild;
    rerender(field('**one** two', vi.fn(), shared()));
    expect(box().firstChild).toBe(node);
  });

  it('a field outside the text (a tab\'s name) keeps the edit in it', () => {
    const { rerender } = render(field('one', vi.fn(), shared(), { leaf: undefined }));
    typeInto(box(), 'mine');
    rerender(field('theirs', vi.fn(), shared(), { leaf: undefined }));
    expect(box().textContent).toBe('mine');
  });
});
