// A connector whose form cannot be loaded falls back to a connect chat, except
// a custom connector in cloud: nothing in that chat can connect it, so the
// turn could only invite its key into the conversation.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({ fetchConnector: vi.fn(), picked: null }));

vi.mock('./api');

// The connections page stands in as the caller that picks a connector.
vi.mock('./views/CustomizeView', () => ({
  default: ({ onReconnect }) => (
    <button type="button" onClick={() => onReconnect(spies.picked, {})}>Pick</button>
  ),
}));

vi.mock('./views/ChatView', () => ({
  default: ({ task }) => (
    <div data-testid="task">
      {(task?.messages || []).map((m) => `${m.role}:${m.content}`).join('||')}
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { fetchProjects, fetchConnector } from './api';
import { setOrgMode } from '../lib/orgMode';

fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
fetchConnector.mockImplementation((...args) => spies.fetchConnector(...args));

beforeEach(() => {
  setOrgMode(true);
  spies.fetchConnector.mockReset().mockRejectedValue(new Error('database busy'));
  window.history.replaceState(null, '', '/connect');
});

afterEach(() => {
  setOrgMode(false);
});

async function pickWithoutAForm(connector) {
  spies.picked = connector;
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pick' }));
  const task = await screen.findByTestId('task');
  // A fallback send is queued on a microtask; let it run before reading.
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  return task.textContent;
}

describe('a connector whose form could not be loaded, in cloud', () => {
  it('shows a notice for a custom connector and sends nothing to the chat', async () => {
    const text = await pickWithoutAForm({ id: 'acme_crm', label: 'Acme CRM', custom: true });

    expect(text).toContain('Could not open Acme CRM. Try again from Connect Apps and Data.');
    expect(text).not.toContain('user:');
  });

  it('still falls back to a connect chat for any other connector', async () => {
    const text = await pickWithoutAForm({ id: 'gmail', label: 'Gmail' });

    expect(text).toContain('user:Connect Gmail');
  });
});
