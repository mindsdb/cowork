/*
 * The keys of a toolbar over selected text, on a page and in a Chat: one Tab
 * stop, which ArrowLeft, ArrowRight, Home and End move, and Esc to leave it.
 */
import { useLayoutEffect, useState, type KeyboardEvent, type RefObject } from 'react';

function buttonsOf(toolbar: HTMLElement | null): HTMLButtonElement[] {
  return toolbar ? Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')) : [];
}

/* The toolbar's onKeyDown. `onLeave` is null while Esc belongs to the page. */
export function useToolbarKeys(toolbar: RefObject<HTMLElement | null>, onLeave: (() => void) | null): (event: KeyboardEvent) => void {
  const [stop, setStop] = useState(0);
  useLayoutEffect(() => {
    const buttons = buttonsOf(toolbar.current);
    const current = Math.min(stop, buttons.length - 1);
    buttons.forEach((button, index) => { button.tabIndex = index === current ? 0 : -1; });
  });
  return event => {
    if (event.key === 'Escape' && onLeave) {
      event.preventDefault();
      event.stopPropagation();
      onLeave();
      return;
    }
    const buttons = buttonsOf(toolbar.current);
    const from = buttons.findIndex(button => button === event.target);
    if (from < 0) return;
    const to = { ArrowRight: from + 1, ArrowLeft: from - 1, Home: 0, End: buttons.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const index = (to + buttons.length) % buttons.length;
    setStop(index);
    buttons[index].focus();
  };
}
