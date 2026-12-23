// Put the caret in a block once the render that creates or changes it has
// committed: a split, merge or conversion asks for the caret before the block
// it names exists in the DOM.
import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';

type Position = string | number;
type Focusable = { focus: (where: Position) => void };

/** `focusBlock(id, where, after?)`; `after(handle)` runs once the caret is in. */
export function useFocusAfterCommit<T extends Focusable>(handles: RefObject<ReadonlyMap<string, T>>) {
  type AfterFocus = ((handle: T) => void) | null;
  const pending = useRef<{ id: string; where: Position; after: AfterFocus } | null>(null);
  useLayoutEffect(() => {
    const want = pending.current;
    const h = want && handles.current.get(want.id);
    if (!h) return; // not rendered yet: the next commit tries again
    pending.current = null;
    h.focus(want.where);
    want.after?.(h);
  });
  return useCallback((id: string, where: Position = 'end', after: AfterFocus = null) => {
    pending.current = { id, where, after };
  }, []);
}
