/*
 * When an agent's Terminal takes the keyboard. Claude Code's permission
 * prompt takes Enter as Yes, so a key the user meant for the window must
 * never reach an agent. A page therefore opens with the keyboard off its
 * Terminal, and the Terminal takes it only
 * - from a click in it, which TerminalView handles;
 * - when the user presses the page's Terminal pill (press); or
 * - when its agent relaunches while the user types to it: the new launch
 *   draws in a new view, which gets the keyboard the old one held (replaced).
 *
 * A Terminal that hasn't loaded yet takes the keyboard once it has, unless
 * the user pressed a key, pressed the pointer or moved focus meanwhile. So a
 * press on the pill of an agent with no Terminal yet never moves the
 * keyboard into one that starts later.
 */
import { useEffect, useState } from 'react';

/* The events that show the user moved on. */
const MOVES = ['keydown', 'pointerdown', 'focusin'] as const;

export class TerminalKeyboard {
  /* The Terminal that takes the keyboard next: any the page shows, or a relaunched agent's alone. */
  private owed: { readonly sessionId: string | null } | null = null;
  private takers = new Set<() => void>();

  /** The user pressed the page's Terminal pill. */
  press(): void {
    this.owe(null);
    for (const take of this.takers) take();
  }

  /** The view of `sessionId` closed while it held the keyboard. */
  replaced(sessionId: string): void {
    this.owe(sessionId);
  }

  /** Whether the Terminal of `sessionId` takes the keyboard now. It answers yes once. */
  take(sessionId: string): boolean {
    if (!this.owed || (this.owed.sessionId !== null && this.owed.sessionId !== sessionId)) return false;
    this.drop();
    return true;
  }

  /** Calls `take` on each press of the pill, and returns its unsubscribe. */
  onPress(take: () => void): () => void {
    this.takers.add(take);
    return () => { this.takers.delete(take); };
  }

  /** Forgets what is owed, as when the page closes. */
  readonly drop = (): void => {
    this.owed = null;
    for (const type of MOVES) window.removeEventListener(type, this.movedOn, true);
  };

  private owe(sessionId: string | null): void {
    this.owed = { sessionId };
    for (const type of MOVES) window.addEventListener(type, this.movedOn, true);
  }

  /* While a relaunch loads, nothing holds focus, so a key the user goes on
     typing lands on the body and doesn't count as a move. */
  private readonly movedOn = (event: Event): void => {
    if (event.type === 'keydown' && event.target === document.body) return;
    this.drop();
  };
}

/** The keyboard of a page's Terminal, one for as long as the page is open. */
export function useTerminalKeyboard(): TerminalKeyboard {
  const [keyboard] = useState(() => new TerminalKeyboard());
  useEffect(() => keyboard.drop, [keyboard]);
  return keyboard;
}
