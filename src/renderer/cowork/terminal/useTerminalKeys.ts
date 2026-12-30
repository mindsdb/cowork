import { useEffect } from 'react';
import { factoryWorkspace, host } from '../../platform/host';
import { factoryChordKey, terminalOwnsCtrlKeys, terminalOwnsLetterChord } from '../factory/keys/factoryKeys';
import { usesMacShortcuts } from '../lib/shortcutLabel';

/*
 * Off a Mac, gives a focused terminal the Ctrl keys that also belong to the
 * window, in Cowork, Code and Factory alike.
 *
 * Desktop main learns when a terminal takes focus and loses it, so it leaves
 * the terminal Ctrl+W and makes Ctrl+Shift+V a full paste (bindWorkspaceClose).
 *
 * The app menu takes a chord the page leaves alone, and its Ctrl+W closes the
 * window. xterm cancels most chords itself, but not one pressed right after a
 * lone AltGr or a dead key, nor one pressed while focus is in the list it
 * draws for a screen reader. The window cancels every letter chord a terminal
 * owns, once the terminal has seen it. Zoom keeps its keys, as on a Mac, and
 * so does the browser's copy of text selected in the list, on Ctrl+C. F10,
 * which opens the menu on Linux, stays the terminal's too: xterm leaves it
 * alone for a screen reader.
 */
export function useTerminalKeys() {
  useEffect(() => {
    if (usesMacShortcuts()) return;
    let inTerminal = false;
    const follow = (focused: EventTarget | null) => {
      const next = terminalOwnsCtrlKeys(focused);
      if (next === inTerminal) return;
      inTerminal = next;
      void factoryWorkspace?.terminalFocused?.(next).catch(() => {});
    };
    const followFocus = (event: FocusEvent) => follow(event.type === 'focusout' ? event.relatedTarget : event.target);
    const keepFromMenu = (event: KeyboardEvent) => {
      if (event.key === 'F10' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
        && host.hasWindowButtonOverlay() && terminalOwnsCtrlKeys(event.target)) {
        event.preventDefault();
        return;
      }
      if (!terminalOwnsLetterChord(event)) return;
      const inList = event.target instanceof Element && event.target.closest('.xterm-accessibility') !== null;
      if (inList && factoryChordKey(event) === 'c') return;
      event.preventDefault();
    };
    follow(document.activeElement);
    document.addEventListener('focusin', followFocus);
    document.addEventListener('focusout', followFocus);
    window.addEventListener('keydown', keepFromMenu);
    return () => {
      document.removeEventListener('focusin', followFocus);
      document.removeEventListener('focusout', followFocus);
      window.removeEventListener('keydown', keepFromMenu);
      follow(null);
    };
  }, []);
}
