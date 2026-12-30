import { useEffect, useEffectEvent, useState } from 'react';
import { host } from '../../platform/host';
import { dialogOwnsFactoryKeys } from '../factory/keys/factoryKeys';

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
  return !dialogOwnsFactoryKeys(document.activeElement, '[data-closes-for-sign-in-tab]');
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
