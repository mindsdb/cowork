import { act } from '@testing-library/react';
import { host } from '../../platform/host';

/* For tests: gives the host a Terminal bridge whose show event the test
   fires, as desktop main does when it opens a sign-in tab. `restore` takes
   the bridge away again. */
export function installShowSignInTab() {
  const listeners = new Set<(id: string) => void>();
  const target = host as unknown as { userTerminal: unknown };
  const before = target.userTerminal;
  target.userTerminal = {
    onShowTab: (listener: (id: string) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
  return {
    show: () => act(() => { for (const listener of [...listeners]) listener('s1'); }),
    restore: () => { target.userTerminal = before; },
  };
}
