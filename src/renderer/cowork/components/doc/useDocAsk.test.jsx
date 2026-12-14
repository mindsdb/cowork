// The doc preview's "Ask for a change" bar sends every message to the doc's
// chat, the way "Edit with agent" does, and follows the chat the host names.
import { useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useDocAsk } from './useDocAsk';
import { QuickEditBar } from '../artifact/quickEdit/QuickEditBar';
import { ConversationTranscriptsContext, transcriptLookup } from '../../lib/chatTranscriptContext';

const artifact = { id: 'a1', slug: 'q3-plan', title: 'Q3 plan' };

function Harness({ tabId = null, onAskAgent, askRef }) {
  const bar = useDocAsk({ artifact, enabled: true, tabId, onAskAgent });
  useEffect(() => { if (askRef) askRef.current = bar.ask; }, [askRef, bar.ask]);
  return <QuickEditBar controller={bar.controller} chatMessages={bar.chatMessages} />;
}

function renderBar({ tasks = [], ...props }) {
  const view = (list) => (
    <ConversationTranscriptsContext.Provider value={transcriptLookup(list)}>
      <Harness {...props} />
    </ConversationTranscriptsContext.Provider>
  );
  const result = render(view(tasks));
  return { ...result, setTasks: (list) => result.rerender(view(list)) };
}

function send(text) {
  const input = screen.getByRole('textbox', { name: 'Ask for a change' });
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('useDocAsk', () => {
  it("sends the person's words with the tab on screen, without the artifact suffix", async () => {
    const onAskAgent = vi.fn(async () => true);
    renderBar({ tabId: 't2', onAskAgent });
    send('Shorten the summary');
    await waitFor(() => expect(onAskAgent).toHaveBeenCalledTimes(1));
    expect(onAskAgent).toHaveBeenCalledWith({
      blockIds: [], request: 'Shorten the summary', tabId: 't2', attachments: [], onChat: expect.any(Function),
    });
  });

  it('says so when no turn started', async () => {
    const onAskAgent = vi.fn(async () => false);
    renderBar({ onAskAgent });
    send('Add a risks section');
    await waitFor(() => expect(onAskAgent).toHaveBeenCalled());
    expect(await screen.findByText(/couldn.t|could not|failed/i)).toBeInTheDocument();
  });

  it('shows the reply of the chat the host sent the message to', async () => {
    const earlier = [
      { role: 'user', content: 'Shorten the summary' },
      { role: 'assistant', content: 'An old answer.' },
    ];
    const onAskAgent = vi.fn(async ({ onChat }) => {
      onChat('conv-7', earlier, 'Shorten the summary');
      return true;
    });
    const { setTasks } = renderBar({ onAskAgent, tasks: [{ id: 'conv-7', messages: earlier }] });
    send('Shorten the summary');
    await waitFor(() => expect(onAskAgent).toHaveBeenCalled());
    // The earlier copy of the same words is not this message's reply.
    expect(screen.queryByText('An old answer.')).toBeNull();
    act(() => setTasks([{ id: 'conv-7', messages: [
      ...earlier,
      { role: 'user', content: 'Shorten the summary' },
      { role: 'assistant', content: 'Shortened it to two lines.' },
    ] }]));
    expect(await screen.findByText('Shortened it to two lines.')).toBeInTheDocument();
  });

  it('takes "Edit with agent" from the page as a bar message, with its blocks and passage', async () => {
    const askRef = { current: null };
    const onAskAgent = vi.fn(async ({ onChat }) => {
      onChat('conv-7', [], '> Hire two engineers\n\nMake it three');
      return true;
    });
    const { setTasks } = renderBar({ onAskAgent, askRef, tabId: 't1', tasks: [{ id: 'conv-7', messages: [] }] });
    await act(async () => {
      await askRef.current({ blockIds: ['b_1'], quote: 'Hire two engineers', request: 'Make it three', tabId: 't_2', mode: 'edit' });
    });
    await waitFor(() => expect(onAskAgent).toHaveBeenCalledTimes(1));
    expect(onAskAgent).toHaveBeenCalledWith(expect.objectContaining({
      blockIds: ['b_1'], quote: 'Hire two engineers', request: 'Make it three', tabId: 't_2', mode: 'edit', attachments: [],
    }));
    expect(screen.getByText('Make it three')).toBeInTheDocument();
    act(() => setTasks([{ id: 'conv-7', messages: [
      { role: 'user', content: '> Hire two engineers\n\nMake it three' },
      { role: 'assistant', content: 'Changed it to three.' },
    ] }]));
    expect(await screen.findByText('Changed it to three.')).toBeInTheDocument();
  });
});
