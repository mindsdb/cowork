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
  default: ({ task, onConnectEmail, onSend }) => (
    <div>
      <div data-testid="task" data-task-id={task?.id}>{(task?.messages || []).map((m) => `${m.role}:${m.content}`).join('||')}</div>
      <button type="button" onClick={() => onConnectEmail?.({ isCurrent: () => spies.here })}>Save drafts</button>
      <button type="button" onClick={() => onSend?.('Connected Gmail — saved to the data vault.')}>Continue</button>
    </div>
  ),
}));

vi.mock('../platform/host');

import App from './App';
import { fetchProjects, fetchConnector, fetchDatasources, fetchHealth, streamMessage } from './api';
import { getForm, patchForm } from './components/datavault/formStore';

// Both connectors load a form, so each opens its connect form and no chat
// turn is sent (a turn's dropped stream would outlive the test).
const spec = (id, label) => ({ id, label, form: { fields: [], methods: [{ id: 'oauth', fields: [] }] } });

fetchProjects.mockImplementation(async () => [{ id: 'general-id', name: 'general', path: '/projects/general' }]);
beforeEach(() => {
  spies.here = true;
  fetchDatasources.mockReset().mockImplementation(async () => ({ connections: [] }));
  fetchHealth.mockImplementation(async () => ({ status: 'ok', config_ready: true }));
  streamMessage.mockReset();
  fetchConnector.mockReset();
  window.history.replaceState(null, '', '/connect');
});

async function fromAChatClickSaveDrafts() {
  let gmailSpec;
  fetchConnector.mockImplementation(async (id) => {
    if (id === 'gmail') return new Promise((resolve) => { gmailSpec = resolve; });
    return spec('notion', 'Notion');
  });
  render(<App />);
  await userEvent.click(await screen.findByRole('button', { name: 'Pick' }));
  const first = await screen.findByTestId('task');
  await vi.waitFor(() => expect(first.textContent).toContain('Notion'));
  const chat = first.dataset.taskId;
  await userEvent.click(screen.getByRole('button', { name: 'Save drafts' }));
  await vi.waitFor(() => expect(fetchConnector).toHaveBeenCalledWith('gmail'));
  return { chat, loadSpec: () => gmailSpec(spec('gmail', 'Gmail')) };
}

describe('Connect Gmail from an email step', () => {
  it("opens Gmail's connect form once its setup has loaded, set to return to the chat", async () => {
    const { chat, loadSpec } = await fromAChatClickSaveDrafts();
    await act(async () => { loadSpec(); });
    await vi.waitFor(() => expect(screen.getByTestId('task').textContent).toContain('Gmail'));
    const connect = screen.getByTestId('task').dataset.taskId;
    expect(connect).not.toBe(chat);
    expect(getForm(connect)?._return_to_connectors).toEqual({ chat });
  });

  it('opens nothing over the chat the person moved to while it loaded', async () => {
    const { chat, loadSpec } = await fromAChatClickSaveDrafts();
    spies.here = false;
    await act(async () => { loadSpec(); await new Promise((resolve) => setTimeout(resolve, 100)); });
    const shown = screen.getByTestId('task');
    expect(shown.dataset.taskId).toBe(chat);
    expect(shown.textContent).not.toContain('Gmail');
  });

  it('leaves someone who moved elsewhere while the new Gmail was being fetched where they went', async () => {
    const { chat, loadSpec } = await fromAChatClickSaveDrafts();
    await act(async () => { loadSpec(); });
    await vi.waitFor(() => expect(screen.getByTestId('task').textContent).toContain('Gmail'));
    const connect = screen.getByTestId('task').dataset.taskId;
    let fetched;
    fetchDatasources.mockImplementation(() => new Promise((resolve) => { fetched = () => resolve({ connections: [] }); }));
    // The sign-in succeeds, and the return to the chat waits on the fetch.
    await act(async () => { patchForm(connect, { form_id: getForm(connect).form_id, _is_success: true }); });
    await vi.waitFor(() => expect(fetched).toBeTypeOf('function'));
    // Starts a new task, which leaves the connect task for Home.
    await userEvent.keyboard('{Control>}n{/Control}');
    await vi.waitFor(() => expect(screen.queryByTestId('task')).toBeNull());
    await act(async () => { fetched(); await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(screen.queryByTestId('task')).toBeNull();
    expect(chat).toBeTruthy();
  });

  it('takes someone who stayed back to the chat once it is fetched', async () => {
    const { chat, loadSpec } = await fromAChatClickSaveDrafts();
    await act(async () => { loadSpec(); });
    await vi.waitFor(() => expect(screen.getByTestId('task').textContent).toContain('Gmail'));
    const connect = screen.getByTestId('task').dataset.taskId;
    await act(async () => { patchForm(connect, { form_id: getForm(connect).form_id, _is_success: true }); });
    await vi.waitFor(() => expect(screen.getByTestId('task').dataset.taskId).toBe(chat));
  });

  // As the connect panel does on success: mark it, then send "Connected …",
  // whose reply gives the connect task its server id. `renameFirst` says
  // whether that lands before the connections fetch finishes.
  async function succeedWithTheRealSend({ renameFirst, leave }) {
    const { chat, loadSpec } = await fromAChatClickSaveDrafts();
    await act(async () => { loadSpec(); });
    await vi.waitFor(() => expect(screen.getByTestId('task').textContent).toContain('Gmail'));
    const connect = screen.getByTestId('task').dataset.taskId;
    let fetched;
    fetchDatasources.mockImplementation(() => new Promise((resolve) => { fetched = () => resolve({ connections: [] }); }));
    let rename;
    streamMessage.mockImplementation((id, text, opts) => {
      rename = () => opts.onEvent?.({ type: 'response.created', response: { conversation_id: 'conv-server-1' } });
      return { abort: () => {}, done: new Promise(() => {}) };
    });
    await act(async () => {
      patchForm(connect, { form_id: getForm(connect).form_id, _is_success: true });
      screen.getByRole('button', { name: 'Continue' }).click();
    });
    await vi.waitFor(() => expect(rename).toBeTypeOf('function'));
    await vi.waitFor(() => expect(fetched).toBeTypeOf('function'));
    if (renameFirst) {
      await act(async () => { rename(); });
      await vi.waitFor(() => expect(screen.getByTestId('task').dataset.taskId).toBe('conv-server-1'));
    }
    if (leave) {
      await userEvent.keyboard('{Control>}n{/Control}');
      await vi.waitFor(() => expect(screen.queryByTestId('task')).toBeNull());
    }
    await act(async () => { fetched(); await new Promise((resolve) => setTimeout(resolve, 50)); });
    if (!renameFirst) await act(async () => { rename(); await new Promise((resolve) => setTimeout(resolve, 50)); });
    return { chat };
  }

  it.each([true, false])('takes someone who stayed back to the chat, the connect task renamed first: %s', async (renameFirst) => {
    const { chat } = await succeedWithTheRealSend({ renameFirst, leave: false });
    expect(screen.getByTestId('task').dataset.taskId).toBe(chat);
  });

  it.each([true, false])('leaves someone who went Home there, the connect task renamed first: %s', async (renameFirst) => {
    await succeedWithTheRealSend({ renameFirst, leave: true });
    expect(screen.queryByTestId('task')).toBeNull();
  });
});
