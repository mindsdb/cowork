import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  fetchConnector: vi.fn(),
}));

vi.mock('./api');

/* The Connections page is a stub whose button hands App a picked connector the
   way the picker does, through the same handleConnectorPicked. */
vi.mock('./views/CustomizeView', () => ({
  default: ({ onReconnect }) => (
    <button type="button" onClick={() => onReconnect({ id: 'sharepoint', label: 'SharePoint' })}>
      Pick SharePoint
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
import { fetchProjects, fetchConnector } from './api';
import { setOrgMode } from '../lib/orgMode';
import { setForm } from './components/datavault/formStore';

fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
fetchConnector.mockImplementation((...args) => spies.fetchConnector(...args));

beforeEach(() => {
  vi.mocked(setForm).mockClear();
  spies.fetchConnector.mockReset().mockResolvedValue({
    id: 'sharepoint', label: 'SharePoint', form: { methods: [{ id: 'app-key', label: 'App key', fields: [] }] },
  });
  window.history.replaceState(null, '', '/connect');
  setOrgMode(false);
});

describe('Picking SharePoint', () => {
  it('opens the SharePoint setup form and starts no connect chat', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Pick SharePoint' }));

    expect(await screen.findByRole('dialog', { name: 'Connect SharePoint' })).toBeInTheDocument();
    expect(screen.getByLabelText(/client secret/i)).toBeInTheDocument();
    expect(vi.mocked(setForm).mock.calls.filter(([id]) => String(id).startsWith('tmp-connect-'))).toEqual([]);
  });

  it('in org mode offers the desktop app instead of a key form', async () => {
    setOrgMode(true);
    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Pick SharePoint' }));

    expect(await screen.findByText('SharePoint runs in the Desktop app today. Download it to connect SharePoint there.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Connect SharePoint' })).toBeNull();
    expect(screen.queryByLabelText(/client secret/i)).toBeNull();
  });
});
