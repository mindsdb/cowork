// An email step with no email connected opens Connect Gmail, but only while
// the person is still in the chat that asked: the connect reads Gmail's setup
// first, and a person who left meanwhile must not find it open over another
// chat.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const spies = vi.hoisted(() => ({ here: true, gmailSpec: null }));

vi.mock('./api');

// The connections page stands in for how the first chat gets opened.
vi.mock('./views/CustomizeView', () => ({
  default: ({ onReconnect }) => (
    <button type="button" onClick={() => onReconnect({ id: 'notion', label: 'Notion' }, {})}>Pick</button>
  ),
}));

vi.mock('./views/ChatView', () => ({
  default: ({ task, onConnectEmail }) => (
    <div>
      <div data-testid="task">{(task?.messages || []).map((m) => `${m.role}:${m.content}`).join('||')}</div>
      <button type="button" onClick={() => onConnectEmail?.({ isCurrent: () => spies.here })}>Save drafts</button>
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { fetchProjects, fetchConnector, fetchDatasources } from './api';

fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
fetchDatasources.mockImplementation(async () => ({ connections: [] }));

beforeEach(() => {
  spies.here = true;
  fetchConnector.mockReset();
  window.history.replaceState(null, '', '/connect');
});

async function fromAChatClickSaveDrafts() {
  let gmailSpec;
  fetchConnector.mockImplementation(async (id) => {
    if (id === 'gmail') return new Promise((_, reject) => { gmailSpec = reject; });
    throw new Error('no form');
  });
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pick' }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
  expect(screen.getByTestId('task').textContent).toContain('Notion');
  await userEvent.click(screen.getByRole('button', { name: 'Save drafts' }));
  await vi.waitFor(() => expect(fetchConnector).toHaveBeenCalledWith('gmail'));
  return () => gmailSpec(new Error('slow server'));
}

describe('Connect Gmail from an email step', () => {
  it('opens once Gmail\'s setup has loaded, while the person is still there', async () => {
    const loadSpec = await fromAChatClickSaveDrafts();
    await act(async () => { loadSpec(); await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(screen.getByTestId('task').textContent).toContain('Gmail');
  });

  it('opens nothing over the chat the person moved to while it loaded', async () => {
    const loadSpec = await fromAChatClickSaveDrafts();
    spies.here = false;
    await act(async () => { loadSpec(); await new Promise((resolve) => setTimeout(resolve, 300)); });
    const shown = screen.getByTestId('task').textContent;
    expect(shown).toContain('Notion');
    expect(shown).not.toContain('Gmail');
  });
});
