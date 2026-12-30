import { afterEach, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./api');
vi.mock('../platform/host');
// Keep the bridge-dependent coding workspace inactive in this App wiring test.
vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({ available: true, enabled: false, state: 'disabled', setEnabled: () => {} }),
}));
vi.mock('./code/CodeView', () => ({ default: () => null }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));
/* What App tells the Project settings that Settings can cover. */
vi.mock('./factory/projectSettings/FactoryProjectSettings', async (importOriginal) => ({
  ...(await importOriginal()),
  FactoryProjectSettingsProvider: ({ children, suspended }) => {
    const { projectSettingsSuspended } = useContext(UnifiedProjectsContext);
    return <>
      <output>Factory {suspended ? 'away' : 'back'}</output>
      <output>Cowork {projectSettingsSuspended ? 'away' : 'back'}</output>
      <button>Outside the Terminal</button>
      {children}
    </>;
  },
}));
vi.mock('./views/settings/SettingsView', () => ({ default: () => <button>Sign in to Claude</button> }));

import { useContext } from 'react';
import App from './App';
import { UnifiedProjectsContext } from './code/UnifiedProjectsContext';
import { resetTerminalPanel } from './terminal/panelStateForTests';
import { host } from '../platform/host';
import { fetchSettings } from './api';
import { installShowSignInTab } from './terminal/showSignInTabForTests';

const width = window.innerWidth;
let terminal;
afterEach(() => {
  terminal.restore();
  window.innerWidth = width;
});

it.each([['the Settings modal', 1280], ["a narrow window's Settings page", 500]])('closes %s as desktop main shows a sign-in tab, and leaves focus to its terminal', async (_name, innerWidth) => {
  host.isWeb = false;
  fetchSettings.mockResolvedValue({});
  window.innerWidth = innerWidth;
  terminal = installShowSignInTab();
  const user = userEvent.setup();
  render(<App />);
  if (innerWidth < 600) await user.click(await screen.findByRole('button', { name: /menu|sidebar/i }));
  else await screen.findByRole('button', { name: 'Display settings' });
  const opener = await screen.findByRole('button', { name: /^(Open )?Settings$/ });
  await user.click(opener);
  await user.click(await screen.findByRole('button', { name: 'Sign in to Claude' }));
  const focused = vi.fn();
  opener.addEventListener('focus', focused);
  terminal.show();
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign in to Claude', hidden: true })).toBeNull());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(focused).not.toHaveBeenCalled();
});

/* Each owner of a Project settings dialog hides it, and brings it back. */
const expectEach = (state) => { for (const owner of ['Factory', 'Cowork']) expect(screen.getByText(`${owner} ${state}`)).toBeInTheDocument(); };

it.each([['hidden', false], ['already open', true]])('keeps Project settings under Settings away from the sign-in tab of a Terminal panel that is %s', async (_name, shown) => {
  host.isWeb = false;
  fetchSettings.mockResolvedValue({});
  resetTerminalPanel({ shown });
  terminal = installShowSignInTab();
  const user = userEvent.setup();
  render(<App />);
  await screen.findByRole('button', { name: 'Display settings' });
  const signIn = async () => {
    await user.click(await screen.findByRole('button', { name: /^(Open )?Settings$/ }));
    await screen.findByRole('button', { name: 'Sign in to Claude' });
    terminal.show();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Sign in to Claude', hidden: true })).toBeNull());
    expectEach('away');
  };
  await signIn();
  terminal.change({ kind: 'exited', exitCode: 0 });
  expectEach('back');
  await signIn();
  await user.click(screen.getByRole('button', { name: 'Outside the Terminal' }));
  expectEach('back');
});
