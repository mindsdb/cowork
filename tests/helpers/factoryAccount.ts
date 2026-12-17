/* Desktop main's Factory account state, as a test plays it. Put `host`'s two
   functions on the host a test renders with (Object.assign on the host
   object, or a vi.mock factory's host). The read answers the state the test
   names, or none as on the web, and `push` sends a change the way main does
   after a sign-in or sign-out; wrap it in act() while something is mounted. */
import { vi } from 'vitest';
import type { FactoryAccountState } from '../../src/shared/factory-account';

export interface FakeFactoryAccount {
  host: {
    getFactoryAccountState: () => Promise<FactoryAccountState | null>;
    onFactoryAccountChanged: (cb: (state: FactoryAccountState) => void) => () => void;
  };
  push: (state: FactoryAccountState) => void;
}

export function fakeFactoryAccount(initial: FactoryAccountState | null): FakeFactoryAccount {
  let current = initial;
  const listeners = new Set<(state: FactoryAccountState) => void>();
  return {
    host: {
      getFactoryAccountState: vi.fn(async () => current),
      onFactoryAccountChanged: (cb) => {
        listeners.add(cb);
        return () => { listeners.delete(cb); };
      },
    },
    push: (state) => {
      current = state;
      for (const listener of [...listeners]) listener(state);
    },
  };
}
