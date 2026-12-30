import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../../platform/host', () => ({ host: { userTerminal: null } }));

import { terminalPanel } from './panelState';
import { resetTerminalPanel } from './panelStateForTests';
import { installShowSignInTab } from './showSignInTabForTests';
import { useWaitForSignInTab } from './signInTab';

let terminal: ReturnType<typeof installShowSignInTab>;
beforeEach(() => {
  resetTerminalPanel({ shown: true });
  terminal = installShowSignInTab();
});
afterEach(() => terminal.restore());

/* Settings open as desktop main shows a sign-in tab, which closes Settings. */
function waiting() {
  const view = renderHook(({ settingsOpen }) => useWaitForSignInTab(settingsOpen), { initialProps: { settingsOpen: true } });
  expect(view.result.current).toBeNull();
  terminal.show();
  view.rerender({ settingsOpen: false });
  terminal.change({ kind: 'running' });
  expect(view.result.current).not.toBeNull();
  return view;
}

it.each<[string, () => void]>([
  ['the login signs in', () => terminal.change({ kind: 'exited', exitCode: 0 })],
  ['its tab closes', () => terminal.change(null)],
  ['the Terminal panel hides', () => act(() => terminalPanel.hide())],
])('waits for the sign-in tab Settings closed for until %s', (_name, end) => {
  const { result } = waiting();
  end();
  expect(result.current).toBeNull();
});

it.each([
  { kind: 'exited', exitCode: 1 }, { kind: 'exited', exitCode: 0, signal: 2 }, { kind: 'failed', exitCode: 127 },
] as const)('keeps waiting over a login that ends as %j, so its output can be read', (state) => {
  const { result } = waiting();
  terminal.change(state);
  expect(result.current).not.toBeNull();
  act(() => result.current?.());
  expect(result.current).toBeNull();
});

it('ends as Settings opens again', () => {
  const { result, rerender } = waiting();
  rerender({ settingsOpen: true });
  expect(result.current).toBeNull();
  rerender({ settingsOpen: false });
  expect(result.current).toBeNull();
});

it('waits as well when Settings was closed before the tab shows', () => {
  const { result } = renderHook(() => useWaitForSignInTab(false));
  terminal.show();
  terminal.change({ kind: 'running' });
  expect(result.current).not.toBeNull();
  terminal.change({ kind: 'exited', exitCode: 0 });
  expect(result.current).toBeNull();
});
