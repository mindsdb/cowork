import { useCallback, useEffect, useEffectEvent, useState } from 'react';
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

/** Keeps Project settings, with its unsaved edits, from covering a sign-in
 * tab: it doesn't come back as Settings closes for the tab, and goes away when
 * Settings closed before the tab showed. A wait starts as each tab shows, with
 * or without something to keep away, and a later tab takes it over. It ends
 * once that login signs in, its tab closes, the Terminal panel hides or
 * Settings opens again. A login that fails keeps its tab in view, so the
 * person can read why. Answers null with no wait, and otherwise the call that
 * ends it at once, for a click that asks for a dialog. */
export function useWaitForSignInTab(settingsOpen: boolean): (() => void) | null {
  const [tabId, setTabId] = useState<string | null>(null);
  const [settingsWereOpen, setSettingsWereOpen] = useState(settingsOpen);
  if (settingsWereOpen !== settingsOpen) {
    setSettingsWereOpen(settingsOpen);
    if (settingsOpen) setTabId(null);
  }
  useEffect(() => {
    const bridge = host.userTerminal;
    if (!bridge?.onShowTab) return undefined;
    const stops = [
      bridge.onShowTab(setTabId),
      bridge.onChanged(({ tabs }) => setTabId((current) => {
        const tab = tabs.find(({ id }) => id === current);
        return tab && !signedIn(tab) ? current : null;
      })),
      terminalPanel.subscribe(() => { if (!terminalPanel.get().shown) setTabId(null); }),
    ];
    return () => { for (const stop of stops) stop(); };
  }, []);
  const endWait = useCallback(() => setTabId(null), []);
  return tabId === null ? null : endWait;
}
