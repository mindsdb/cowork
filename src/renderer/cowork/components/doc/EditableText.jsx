// EditableText — an uncontrolled contentEditable over inline Markdown.
//
// React never owns the DOM inside it: the HTML is written on mount and again
// only when `value` changes from outside while the person is not mid-edit, so
// the caret never jumps under their fingers. Edits are serialised back to
// inline Markdown and committed on a short debounce, on blur, and whenever the
// parent asks (`flush` through the handle). Typed text not yet committed is
// reported as pending to the editor's save indicator (PendingEdits).
// `onCommit` may return false to refuse a value (an emptied name): the field
// keeps it while the person is in it and shows the last good value after.
// `same(a, b)` says two values are one to the owner, which may store what was
// typed in its own form ("1.0" as 1): that form coming back is not a change
// from outside, so the text stays as typed.
// `leaf` names the doc field it edits ('text', 'title') when it sits in the
// canvas's editable root (editRoot.js): the root then hands it its keys, input
// and paste, and says when the caret comes in and goes.
// In a doc edited together (TogetherContext) a leaf also takes what others type
// in the same text: what is typed here goes out first, then the merged text
// comes in under the caret. `onCommit(next, was)` then says what the text was
// typed on, as `shown` in the handle does: the owner may have a newer one.
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useReducer, useRef } from 'react';
import { escapeHtml, htmlToInline, inlineToHtml } from './docModel';
import { caretOffset, keepSelection, linesOf, placeCaret } from './caret';
import { useFlushOnUnmount, usePendingEdit } from './useSaveIndicator';
import { useEditRoot } from './editRoot';
import { oneLine } from './canvasOps';
import { useTogether } from './coedit/TogetherContext';
import { diffText, lengthOf, movedBy, sliceOf } from './coedit/textEdit';

export const COMMIT_MS = 450;
// While others are here typing goes out this often, not only once it pauses.
export const TOGETHER_COMMIT_MS = 200;

/** What a parent holds of a field through its ref.
 * @typedef {{
 *   el: () => HTMLElement | null, flush: (leaving?: boolean) => void, read: () => string,
 *   shown: () => string, set: (v: string) => void, discard: () => void, focus: (where?: string | number) => void,
 * }} EditableHandle */

const EditableText = forwardRef(function EditableText(
  {
    value,
    onCommit,
    onKeyDown,
    onInput,
    onPaste,
    onPasteImages,
    onFocus,
    onBlur,
    placeholder = '',
    editable = true,
    className = '',
    plain = false,
    as: Tag = 'div',
    ariaLabel,
    singleLine = false,
    same,
    dataBlock,
    leaf,
    aria,
  },
  ref,
) {
  const el = useRef(/** @type {HTMLElement | null} */ (null));
  const editRoot = useEditRoot();
  const inRoot = !!(editRoot && leaf && editable);
  /** Whether the person is in this field: in a root, the caret is; else the focus. */
  const hasCaret = useCallback(
    () => !!el.current && (inRoot ? editRoot.hasCaret(el.current) : document.activeElement === el.current),
    [inRoot, editRoot],
  );
  const timer = useRef(/** @type {ReturnType<typeof setTimeout> | null} */ (null));
  const lastValue = useRef(value);
  const refused = useRef(false);
  const { dirty, setDirty } = usePendingEdit();
  const shared = useTogether();
  const together = leaf ? shared : null;
  // Counts the times the field has to look at `value` again.
  const [looks, lookAgain] = useReducer((n) => n + 1, 0);

  const read = useCallback(() => {
    if (!el.current) return '';
    return plain ? (el.current.textContent || '').replace(/\u00a0/g, ' ') : htmlToInline(el.current);
  }, [plain]);

  const markEmpty = useCallback(() => {
    if (!el.current) return;
    const empty = !(el.current.textContent || '').length && !el.current.querySelector('[data-chip],img,br + *');
    el.current.dataset.empty = empty ? 'true' : 'false';
  }, []);

  const write = useCallback((v) => {
    if (!el.current) return;
    el.current.innerHTML = plain ? escapeHtml(v) : inlineToHtml(v);
    markEmpty();
  }, [plain, markEmpty]);

  const cancelCommit = () => {
    clearTimeout(timer.current);
    timer.current = null;
  };

  // The latest onCommit, read when a commit fires: parents pass a new one each
  // render, and flush (so the handle) should not change with it.
  const commit = useRef(onCommit);
  useLayoutEffect(() => { commit.current = onCommit; });

  /** Commit what was typed; `leaving` (blur) also undoes a refused value. */
  const flush = useCallback((leaving = false) => {
    cancelCommit();
    if (dirty.current) {
      setDirty(false);
      const next = read();
      refused.current = next !== lastValue.current
        && (together ? commit.current?.(next, lastValue.current) : commit.current?.(next)) === false;
      if (!refused.current) lastValue.current = next;
    }
    if (leaving && refused.current) {
      refused.current = false;
      write(lastValue.current);
    }
  }, [read, dirty, setDirty, write, together]);

  useLayoutEffect(() => {
    write(value);
    lastValue.current = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The merged text in, under a caret that stays where it was in the words. */
  const merge = useCallback((v) => {
    const html = (text) => (plain ? escapeHtml(text) : inlineToHtml(text));
    if (html(v) !== html(lastValue.current)) {
      const breaks = () => /\n*$/.exec(linesOf(el.current))[0].length;
      const before = linesOf(el.current);
      const had = breaks();
      const rewrite = () => {
        write(v);
        // A line begun at the end is on the page only: the doc's text ends with its last words.
        for (let n = breaks(); n < had; n++) el.current.append(document.createElement('br'));
        markEmpty();
      };
      keepSelection(el.current, rewrite, (at, late) => {
        const after = linesOf(el.current);
        const moved = movedBy(diffText(before, after), lengthOf(before.slice(0, at)), late);
        return sliceOf(after, 0, moved).length;
      });
    }
    lastValue.current = v;
  }, [plain, write, markEmpty]);

  // Before paint, and before the canvas puts the caret into the text written here.
  useLayoutEffect(() => {
    if (value === lastValue.current || same?.(value, lastValue.current)) return;
    const focused = hasCaret();
    if (together) {
      // An input method holds the text it composes in: written over, it breaks.
      if (focused && together.composing()) return;
      if (dirty.current) {
        flush();
        lookAgain(); // `value` is from before what was just sent
        return;
      }
      refused.current = false;
      merge(value);
      return;
    }
    if (dirty.current && focused) return; // their edit wins
    const offset = focused ? caretOffset(el.current) : null;
    write(value);
    lastValue.current = value;
    if (focused && offset != null) placeCaret(el.current, Math.min(offset, (el.current.textContent || '').length));
  }, [value, looks, same, write, merge, flush, hasCaret, dirty, together]);

  useLayoutEffect(() => together?.add({ commit: flush, settle: lookAgain }), [together, flush]);

  useFlushOnUnmount(flush);

  useImperativeHandle(ref, () => ({
    el: () => el.current,
    flush,
    read,
    shown: () => lastValue.current,
    /** Replace the content now (structural edits: split, merge, type change). */
    set: (v) => {
      cancelCommit();
      setDirty(false);
      refused.current = false;
      lastValue.current = v;
      write(v);
    },
    /** Drop typed text not yet committed: a structural edit has taken it elsewhere. */
    discard: () => {
      cancelCommit();
      setDirty(false);
      refused.current = false;
    },
    focus: (where = 'end') => placeCaret(el.current, where),
  }), [flush, read, write, setDirty]);

  const schedule = () => {
    if (!together?.together()) {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => flush(), COMMIT_MS);
      return;
    }
    // Sent behind an edit still on its way, it would only wait there: better that it gathers more.
    const send = () => {
      if (together.waiting()) timer.current = setTimeout(send, TOGETHER_COMMIT_MS);
      else flush();
    };
    timer.current ??= setTimeout(send, TOGETHER_COMMIT_MS);
  };

  const handleInput = (e) => {
    setDirty(true);
    markEmpty();
    schedule();
    onInput?.(e, { read, el: el.current });
  };

  const handlePaste = (e) => {
    const images = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (images.length && onPasteImages) {
      e.preventDefault();
      onPasteImages(images);
      return;
    }
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (onPaste && onPaste(e, text)) return;
    e.preventDefault();
    const clean = singleLine ? oneLine(text) : text;
    document.execCommand('insertText', false, clean);
  };

  // One set of handlers: the root calls them through the ref, a field on its own takes them as props.
  const own = {
    keyDown: (e) => onKeyDown?.(e, { flush, read, el: el.current }),
    input: handleInput,
    paste: handlePaste,
    focus: (e) => onFocus?.(e),
    blur: (e) => {
      flush(true);
      onBlur?.(e);
    },
    singleLine,
  };
  const handlers = useRef(own);
  useLayoutEffect(() => { handlers.current = own; });
  // Registered as the field mounts: a key typed before passive effects ran would reach no field.
  // `Tag`: another tag is another element, which must register in its turn.
  useLayoutEffect(() => (inRoot && el.current ? editRoot.register(el.current, handlers) : undefined), [inRoot, editRoot, Tag]);

  return (
    <Tag
      ref={el}
      className={`doc-editable ${className}`}
      contentEditable={editable ? 'true' : 'false'}
      suppressContentEditableWarning
      spellCheck={editable}
      role={editable ? 'textbox' : undefined}
      aria-multiline={editable && !singleLine ? 'true' : undefined}
      aria-label={ariaLabel}
      {...aria}
      data-placeholder={placeholder}
      data-block={dataBlock}
      data-doc-leaf={leaf}
      data-plain={plain || undefined}
      {...(inRoot ? {} : {
        onInput: editable ? own.input : undefined,
        onKeyDown: editable ? own.keyDown : undefined,
        onPaste: editable ? own.paste : undefined,
        onFocus: own.focus,
        onBlur: own.blur,
      })}
    />
  );
});

export default EditableText;
