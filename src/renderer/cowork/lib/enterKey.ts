// What Enter does in the composer (ENG-5266). On a phone or tablet the
// on-screen keyboard's return key is the only way to start a new line, and
// the composer has a send button, so there Enter makes a new line, as in the
// Claude and ChatGPT mobile apps. With a mouse or trackpad, Enter sends and
// Shift+Enter makes a new line, as before. Cmd/Ctrl+Enter sends everywhere,
// so a tablet with a hardware keyboard can still send from the keys.
//
// Judged by the primary pointer, not the window width: a narrow desktop
// window keeps Enter-to-send. Read at each key press, so a convertible that
// switches modes follows.

type MediaWindow = { matchMedia?: (query: string) => { matches: boolean } };

/** Whether this device types with a touch keyboard (a coarse primary pointer). */
export function typesOnTouchKeyboard(win: MediaWindow | undefined = typeof window !== 'undefined' ? window : undefined) {
  try {
    return !!win?.matchMedia?.('(pointer: coarse)')?.matches;
  } catch {
    return false;
  }
}

/** Whether a plain Enter (no modifier) sends the message rather than making a new line. */
export function plainEnterSends(win?: MediaWindow) {
  return !typesOnTouchKeyboard(win);
}
