// App reports each switch into Code to the visit tracker, and never while Code
// Mode is off; the tracker keeps the first per launch (analytics.test.js). The
// unit tests cover the tracker and the sidebar callback separately; only a
// mount proves App wires the effect to the effective workspace mode.
//
// Mounting pattern copied from App.deleteTask.test.jsx.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  codeModeEnabled: true,
  trackCodeViewOpened: vi.fn(),
}));

vi.mock('./api');

vi.mock('../platform/host');

vi.mock('./code/codeModeAccess', async (importOriginal) => ({
  ...(await importOriginal()),
  useCodeModeAccess: () => ({
    available: true,
    enabled: spies.codeModeEnabled,
    state: spies.codeModeEnabled ? 'enabled' : 'disabled',
    setEnabled: () => {},
  }),
}));
// The coding workspace and its lifecycle reach for the desktop bridge; the
// visit count only depends on App's mode state.
vi.mock('./code/CodeView', () => ({ default: () => <div>Code workspace</div> }));
vi.mock('./code/useCodeModeLifecycle', () => ({ useCodeModeLifecycle: () => {} }));

vi.mock('./lib/analytics', async (importOriginal) => ({
  ...(await importOriginal()),
  trackCodeViewOpened: spies.trackCodeViewOpened,
}));

import App from './App';
import { host } from '../platform/host';
import { __resetDraftsForTests } from './lib/draftStore';
import { FIRST_TASK_KEY } from './lib/firstRun';

// The Cowork/Code switch is the icon toggle beside the titlebar wordmark.
const switchTo = async (user, name) => {
  const toggle = await screen.findByRole('group', { name: 'Workspace' });
  await user.click(within(toggle).getByRole('button', { name }));
};

beforeEach(() => {
  // The workspace switch only renders off the web.
  host.isWeb = false;
  // An existing user: past the first visit's short sidebar and Home (ENG-5349).
  localStorage.setItem(FIRST_TASK_KEY, '1');
  __resetDraftsForTests();
  spies.codeModeEnabled = true;
  spies.trackCodeViewOpened.mockReset();
});

describe('counting Code visits', () => {
  it('reports one visit per switch into Code, not per navigation inside it', async () => {
    const user = userEvent.setup();
    render(<App />);

    await switchTo(user, 'Code');
    await waitFor(() => expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1));

    await user.click(await screen.findByRole('button', { name: /New code task/ }));
    await switchTo(user, 'Code');
    expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1);

    await switchTo(user, 'Cowork');
    expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(1);

    await switchTo(user, 'Code');
    await waitFor(() => expect(spies.trackCodeViewOpened).toHaveBeenCalledTimes(2));
  });

  it('does not count a visit while Code Mode is off', async () => {
    spies.codeModeEnabled = false;
    render(<App />);

    await screen.findByRole('button', { name: /New task/ });
    // The switch may still offer Compare, but not Code.
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
    expect(spies.trackCodeViewOpened).not.toHaveBeenCalled();
  });
});
