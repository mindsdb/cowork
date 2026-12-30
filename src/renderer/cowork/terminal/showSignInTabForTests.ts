import { act } from '@testing-library/react';
import type { UserTerminalList, UserTerminalState, UserTerminalTab } from '../../../shared/user-terminal';
import { host } from '../../platform/host';

/* For tests: gives the host a Terminal bridge whose show event the test
   fires, as desktop main does when it opens a sign-in tab. `change` pushes
   the tab in a new state, or with none a list without it. `restore` takes the
   bridge away again. */
export function installShowSignInTab() {
  const listeners = new Set<(id: string) => void>();
  const changed = new Set<(list: UserTerminalList) => void>();
  const target = host as unknown as { userTerminal: unknown };
  const before = target.userTerminal;
  target.userTerminal = {
    onShowTab: (listener: (id: string) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    onChanged: (listener: (list: UserTerminalList) => void) => { changed.add(listener); return () => { changed.delete(listener); }; },
  };
  return {
    show: () => act(() => { for (const listener of [...listeners]) listener('s1'); }),
    change: (state: UserTerminalState | null) => act(() => {
      const tab: UserTerminalTab = {
        id: 's1', run: 1, folder: '/home/me', shell: '/usr/bin/claude', name: null, restored: false, signIn: 'claudeOwn', state: state ?? { kind: 'running' },
      };
      for (const listener of [...changed]) listener({ tabs: state ? [tab] : [], home: '/home/me' });
    }),
    restore: () => { target.userTerminal = before; },
  };
}
