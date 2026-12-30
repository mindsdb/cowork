import { useEffect, useEffectEvent, useState } from 'react';
import type { UserTerminalTab } from '../../../shared/user-terminal';
import { host } from '../../platform/host';
import { dialogOwnsFactoryKeys } from '../factory/keys/factoryKeys';
import { terminalPanel } from './panelState';

/*
 * Off a Mac, a harness's Sign in runs in a tab of the Terminal panel, and the
 * person may have to type in it. Each surface that can show the harness rows
 * closes as desktop main shows that tab, as macOS's Terminal comes in front
 * on a Mac, and the tab's terminal takes the focus.
 */

/** The attribute of a dialog that closes for a sign-in tab, spread on its popup. */
export const CLOSES_FOR_SIGN_IN_TAB = { 'data-closes-for-sign-in-tab': '' } as const;

/** Whether the sign-in tab's terminal takes the focus. A dialog that stays
 * open keeps it. */
export function signInTabTakesFocus(): boolean {
  return !dialogOwnsFactoryKeys(document.activeElement, 'data-closes-for-sign-in-tab');
}

/** Closes an open surface as desktop main shows a sign-in tab. Answers the
 * popup's `finalFocus`: false once it closed that way, which leaves the focus
 * to the terminal, and otherwise undefined, for the popup's own. */
export function useCloseForSignInTab(open: boolean, close: () => void): false | undefined {
  const [leavesFocus, setLeavesFocus] = useState(false);
  if (open && leavesFocus) setLeavesFocus(false);
  const onShowTab = useEffectEvent(() => {
    setLeavesFocus(signInTabTakesFocus());
    close();
  });
  useEffect(() => {
    if (!open) return undefined;
    return host.userTerminal?.onShowTab?.(() => onShowTab());
  }, [open]);
  return leavesFocus ? false : undefined;
}

function signedIn({ state }: UserTerminalTab): boolean {
  return state.kind === 'exited' && state.exitCode === 0 && state.signal === undefined;
}

/* The dialogs that are open in the workspace on screen and keep their draft
   while a sign-in tab needs the Terminal. */
let held = 0;

/** Counts a dialog that useWaitForSignInTab hides, for as long as it is open. */
export function useHeldForSignInTab(open: boolean): void {
  useEffect(() => {
    if (!open) return undefined;
    held += 1;
    return () => { held -= 1; };
  }, [open]);
}

/* Whether a press or a focus is in the Terminal panel, on the handle that
   resizes it, or in a menu or dialog drawn over the window, such as the
   panel's own. */
function isInTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.user-terminal, .factory-workspace__terminal-divider, [data-base-ui-portal]') !== null;
}

const PRESSES = ['pointerdown', 'mousedown', 'click', 'contextmenu'] as const;

/** Whether Project settings, with its unsaved edits, waits out of sight while
 * a sign-in tab needs the Terminal. The wait ends once that login signs in,
 * its tab closes, the Terminal panel hides, Settings opens, or the person
 * leaves the panel, as the window under macOS's Terminal comes back on a
 * click. A login that fails keeps its tab in view, so the person can read why.
 * With a dialog waiting, the click that leaves only brings it back, as a click
 * behind an open dialog reaches nothing. */
export function useWaitForSignInTab(settingsOpen: boolean): boolean {
  const [tabId, setTabId] = useState<string | null>(null);
  const [settingsWereOpen, setSettingsWereOpen] = useState(settingsOpen);
  if (settingsWereOpen !== settingsOpen) {
    setSettingsWereOpen(settingsOpen);
    if (settingsOpen) setTabId(null);
  }
  useEffect(() => host.userTerminal?.onShowTab?.(setTabId), []);
  useEffect(() => {
    if (tabId === null) return undefined;
    const end = () => setTabId(null);
    const onPress = (event: Event) => {
      if (isInTerminal(event.target)) return;
      if (held > 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        /* The dialog returns only as the press ends, so none of it lands there. */
        if (event.type !== 'click') return;
      }
      end();
    };
    /* The tab's terminal takes the focus after the tab shows, so a focus
       elsewhere before that is no one leaving it. */
    let entered = isInTerminal(document.activeElement);
    const onFocus = (event: FocusEvent) => {
      if (isInTerminal(event.target)) entered = true;
      else if (entered) end();
    };
    for (const press of PRESSES) window.addEventListener(press, onPress, true);
    window.addEventListener('focusin', onFocus, true);
    const stopChanged = host.userTerminal?.onChanged(({ tabs }) => {
      const tab = tabs.find(({ id }) => id === tabId);
      if (!tab || signedIn(tab)) end();
    });
    const stopPanel = terminalPanel.subscribe(() => { if (!terminalPanel.get().shown) end(); });
    return () => {
      for (const press of PRESSES) window.removeEventListener(press, onPress, true);
      window.removeEventListener('focusin', onFocus, true);
      stopChanged?.();
      stopPanel();
    };
  }, [tabId]);
  return tabId !== null;
}
