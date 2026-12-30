import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  fetchConnector: vi.fn(),
  fetchTeamsBotConnection: vi.fn(),
}));

vi.mock('./api');

/* The Connections page is a stub whose button hands App a picked connector the
   way the picker does, through the same handleConnectorPicked. */
vi.mock('./views/CustomizeView', () => ({
  default: ({ onReconnect }) => (
    <button
      type="button"
      onClick={() => onReconnect({ id: 'microsoft_teams_bot', label: 'Microsoft Teams (Bot)', bot: true })}
    >
      Pick Microsoft Teams (Bot)
    </button>
  ),
}));

vi.mock('./components/datavault/formStore', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, setForm: vi.fn(actual.setForm) };
});

vi.mock('./views/ChatView', () => ({
  default: () => <div>Chat</div>,
}));

vi.mock('../platform/host');

import App from './App';
import { fetchProjects, fetchConnector, fetchTeamsBotConnection } from './api';
import { setOrgMode } from '../lib/orgMode';
import { setForm } from './components/datavault/formStore';

fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
fetchConnector.mockImplementation((...args) => spies.fetchConnector(...args));
fetchTeamsBotConnection.mockImplementation((...args) => spies.fetchTeamsBotConnection(...args));

beforeEach(() => {
  vi.mocked(setForm).mockClear();
  spies.fetchConnector.mockReset();
  spies.fetchTeamsBotConnection.mockReset().mockResolvedValue({ state: 'not_connected', teams_name: null });
  window.history.replaceState(null, '', '/connect');
  setOrgMode(false);
});

describe('Picking Microsoft Teams (Bot)', () => {
  it('opens its own panel, reads the connection, and starts no connect chat or form', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Pick Microsoft Teams (Bot)' }));

    expect(await screen.findByRole('dialog', { name: 'Microsoft Teams (Bot)' })).toBeInTheDocument();
    await waitFor(() => expect(spies.fetchTeamsBotConnection).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: 'Connect' })).toBeInTheDocument();
    expect(spies.fetchConnector).not.toHaveBeenCalled();
    expect(vi.mocked(setForm).mock.calls.filter(([id]) => String(id).startsWith('tmp-connect-'))).toEqual([]);
  });
});
