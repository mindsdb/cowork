// Disconnecting from a connect task asks in the app's own dialog first, and a
// failed delete keeps that dialog open with the reason, because the connection
// is still there and the next step is to try again or cancel.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({
  deleteDatasource: vi.fn(),
  fetchSessions: vi.fn(),
  customMcpDisconnect: vi.fn(),
}));
// The connection the stub chat asks to disconnect.
const target = vi.hoisted(() => ({ engine: 'postgres', name: 'prod-db' }));

vi.mock('./api');

// The chat is a stub that calls onDisconnectModify with the arguments the real
// ChatView passes (task id, engine, name); see ChatView.connectIntro.test.jsx.
vi.mock('./views/ChatView', () => ({
  default: ({ task, onDisconnectModify }) => (
    <div>
      <div>Chat task: {task?.title || 'none'}</div>
      <button type="button" onClick={() => onDisconnectModify(task.id, target.engine, target.name)}>
        Disconnect from task
      </button>
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { fetchSessions, fetchSession, fetchSessionResult, fetchOlderMessages, fetchProjects, deleteDatasource } from './api';
import { host } from '../platform/host';

fetchSessions.mockImplementation((...args) => spies.fetchSessions(...args));
fetchSession.mockImplementation(async (id) => ({ id, messages: [] }));
fetchSessionResult.mockImplementation(async (id) => ({ status: 'ok', task: { id, messages: [] } }));
fetchOlderMessages.mockImplementation(async () => null);
fetchProjects.mockImplementation(async () => []);
deleteDatasource.mockImplementation((...args) => spies.deleteDatasource(...args));

host.customMcpDisconnect = spies.customMcpDisconnect;

const task = { id: 'conv-connect', title: 'Connect task', messages: [], status: 'idle' };

beforeEach(() => {
  window.history.replaceState(null, '', `/c/${task.id}`);
  spies.deleteDatasource.mockReset().mockResolvedValue({});
  spies.customMcpDisconnect.mockReset().mockResolvedValue({ ok: true, revoked: true });
  target.engine = 'postgres';
  target.name = 'prod-db';
  spies.fetchSessions.mockReset().mockResolvedValue([{ ...task }]);
});

const askToDisconnect = async (user) => {
  await screen.findByText(`Chat task: ${task.title}`);
  await user.click(screen.getByRole('button', { name: 'Disconnect from task' }));
  return screen.findByRole('dialog', { name: /^Disconnect .+\?$/ });
};

describe('disconnecting from a connect task', () => {
  it('asks in the app dialog before deleting the connection', async () => {
    const user = userEvent.setup();
    render(<App />);

    const dialog = await askToDisconnect(user);
    expect(dialog).toHaveAccessibleName('Disconnect Postgres?');
    expect(dialog).toHaveTextContent('prod-db');
    expect(spies.deleteDatasource).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(spies.deleteDatasource).toHaveBeenCalledWith('postgres', 'prod-db'));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Disconnect Postgres?' })).not.toBeInTheDocument());
  });

  it('removes a custom MCP server through main, never the generic delete', async () => {
    target.engine = 'custom_mcp';
    target.name = `cm-${'a'.repeat(32)}`;
    const user = userEvent.setup();
    render(<App />);

    const dialog = await askToDisconnect(user);
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(spies.customMcpDisconnect).toHaveBeenCalledWith(target.name));
    expect(spies.deleteDatasource).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with main\'s reason when a custom MCP server cannot be removed', async () => {
    target.engine = 'custom_mcp';
    target.name = `cm-${'a'.repeat(32)}`;
    spies.customMcpDisconnect.mockResolvedValue({ ok: false, code: 'keychain_unavailable', reason: 'the keychain could not delete an entry' });
    const user = userEvent.setup();
    render(<App />);

    const dialog = await askToDisconnect(user);
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    expect(await within(dialog).findByText(/the keychain could not delete an entry/)).toBeInTheDocument();
  });

  it('keeps the dialog open with the reason when the delete fails', async () => {
    spies.deleteDatasource.mockRejectedValue(new Error('auth is unreachable'));
    const user = userEvent.setup();
    render(<App />);

    const dialog = await askToDisconnect(user);
    await user.click(within(dialog).getByRole('button', { name: 'Disconnect' }));

    expect(await within(dialog).findByText(/auth is unreachable/)).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Disconnect Postgres?' })).toBeInTheDocument();
  });
});
