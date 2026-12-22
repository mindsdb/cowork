import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AntonAgentChat } from './AntonAgentChat';
import { createAntonTrayQueue } from '../library/antonTrayChat';
import { factoryTray } from '../../../platform/host';
import { clearDraftAttachments } from '../../lib/draftAttachments';
import { clearDraft, getDraft } from '../../lib/draftStore';
import { bindTrayReopenDraft, resetTrayReopenDrafts, trayReopenDraft } from '../library/trayReopenDrafts';

const api = vi.hoisted(() => ({
  fetchSessionResult: vi.fn(), fetchInFlightStatus: vi.fn(), fetchOlderMessages: vi.fn(),
  uploadAttachments: vi.fn(), streamMessage: vi.fn(), tailInFlight: vi.fn(), cancelResponse: vi.fn(),
}));
vi.mock('../../api', () => api);
vi.mock('../../views/ChatView', () => ({
  default: ({ task, onLoadEarlierMessages, worktreeSessionId, renderStartLine }) => <article data-worktree-session={worktreeSessionId}>
    {task.messages.map((message, i) => <div key={message.id ?? i}>{message.start_line ? renderStartLine(message.start_line) : message.content}</div>)}
    {task.hasMoreMessages && <button onClick={() => onLoadEarlierMessages()}>Earlier</button>}
  </article>,
}));
/* The composer's text starts as its prefill, or 'follow up', and reports
   each edit, and a Send that throws shows its words, as Composer does. */
vi.mock('../../components/Composer', async () => {
  const { useState } = await import('react');
  return {
    default: function Composer({ onSend, canSend, modelControl, streaming, onStop, onAttachFiles, attachments, prefill, onValueChange }) {
      const [value, setValue] = useState(prefill?.text ?? 'follow up');
      const [sendError, setSendError] = useState('');
      return <div>{modelControl}
        <input type="file" aria-label="Attach" onChange={event => onAttachFiles(event.target.files)} />
        <input type="text" aria-label="Message" value={value} onChange={event => { setValue(event.target.value); onValueChange?.(event.target.value); }} />
        {sendError && <p role="status">{sendError}</p>}
        {attachments.map(file => <span key={file.id}>{file.name}</span>)}
        <button onClick={() => onSend('follow up', null, { output: 'doc' }).catch(() => {})}>Send as doc</button>
        {streaming && <button onClick={onStop}>Stop</button>}
        <button disabled={!canSend(value)} onClick={() => onSend(value).then(() => setSendError(''), reason => setSendError(reason.message))}>Send</button></div>;
    },
  };
});
vi.mock('../start/StartPicks', () => ({
  StartPicks: ({ onChange }) => <button onClick={() => onChange({ harness: 'anton', model: 'other', effort: 'high' })}>Change model</button>,
}));
const authority = vi.hoisted(() => vi.fn());
vi.mock('../start/WorktreeCheck', () => ({ useWorktreeAuthority: authority, ReclaimWorktree: () => null }));

const props = { sessionId: 's-1', projectId: 'p-1', active: true, flowAgent: 'build', name: 'Build' };
const task = { id: 's-1', projectId: 'p-1', projectName: 'Project', harness: 'anton', model: 'sonnet', reasoningEffort: 'medium',
  messages: [{ role: 'user', id: 'first', content: 'Start work' }] };
beforeEach(() => {
  vi.resetAllMocks();
  api.fetchSessionResult.mockResolvedValue({ status: 'ok', task });
  api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
  authority.mockReturnValue({ call: { kind: 'ok', value: { authorized: true } } });
});

describe("a Factory Anton agent's conversation", () => {
  it('tails the server-dispatched start line and stops observing when hidden', async () => {
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const reader = { abort: vi.fn() };
    api.tailInFlight.mockReturnValue(reader);
    const view = render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    expect(api.tailInFlight).toHaveBeenCalledExactlyOnceWith('s-1', expect.any(Object));
    act(() => api.tailInFlight.mock.calls[0][1].onEvent({ type: 'response.output_text.delta', delta: '- Inspecting the worktree' }));
    expect(await screen.findByText('- Inspecting the worktree')).toBeVisible();
    expect(screen.getByText('Send')).toBeDisabled();
    view.rerender(<AntonAgentChat {...props} active={false} />);
    expect(reader.abort).toHaveBeenCalledOnce();
    expect(api.streamMessage).not.toHaveBeenCalled();
    expect(api.cancelResponse).not.toHaveBeenCalled();
  });

  it.each([['no note', '', null], ['a note', '\nKeep the old API.', 'Keep the old API.']])(
    "opens with the agent's start, with %s", async (_case, added, note) => {
      const line = 'Build on work item 3f2a1c0e (feature). Read it with work_item_get.' + added;
      api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task, messages: [
        { role: 'user', id: 'first', content: `You are Build.\n\n${line}`, start_line: line },
        { role: 'user', id: 'later', content: 'Run the tests' },
      ] } });
      render(<AntonAgentChat {...props} />);
      const start = (await screen.findByText('Build started')).closest('.factory-chat__line');
      expect(start.querySelector('.factory-chat__line-prompt')?.textContent ?? null).toBe(note);
      expect(screen.getByRole('article')).not.toHaveTextContent(/work_item_get|You are Build/);
      expect(screen.getByText('Run the tests').closest('.factory-chat__line')).toBeNull();
    });

  /* generate_image saves into the agent's checkout, outside the Project,
     which only the session's worktree file route serves. */
  it("reads the agent's generated images through its own session", async () => {
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    expect(screen.getByRole('article')).toHaveAttribute('data-worktree-session', 's-1');
  });

  it('reloads the saved answer after a tail completes and unlocks the next turn', async () => {
    api.fetchInFlightStatus.mockResolvedValueOnce({ in_flight: true });
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task,
      messages: [...task.messages, { id: 'answer', role: 'assistant', content: 'The worktree is ready.' }] } });
    act(() => api.tailInFlight.mock.calls[0][1].onDone());
    expect(await screen.findByText('The worktree is ready.')).toBeVisible();
    expect(screen.getByText('Send')).toBeEnabled();
    expect(api.streamMessage).not.toHaveBeenCalled();
  });

  it('observes a turn accepted from the Library while its private chat is already visible', async () => {
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    const submit = vi.fn((id, _text, callbacks) => {
      callbacks.onEvent({ type: 'response.created', conversation_id: id });
      if (id !== props.sessionId) callbacks.onDone(id);
    });
    const send = createAntonTrayQueue({
      ready: async () => true,
      readTask: async id => ({ status: 'ok', task: { ...task, id } }),
      submit,
    });
    const note = { sendId: 'a', attemptId: 'first', projectId: props.projectId, text: 'Notes from Library' };
    const receipt = async () => {};
    const initialReads = api.fetchSessionResult.mock.calls.length;
    await act(async () => { await send({ ...note, conversationId: 'other-chat' }, receipt); });
    expect(api.fetchSessionResult).toHaveBeenCalledTimes(initialReads);

    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task,
      messages: [...task.messages, { id: 'note', role: 'user', content: note.text }] } });
    api.tailInFlight.mockReturnValue({ abort: vi.fn() });
    await act(async () => { await send({ ...note, sendId: 'b', conversationId: props.sessionId }, receipt); });
    expect(await screen.findByText(note.text)).toBeVisible();
    expect(screen.getByText('Send')).toBeDisabled();
    expect(api.tailInFlight).toHaveBeenCalledExactlyOnceWith(props.sessionId, expect.any(Object));
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task,
      messages: [...task.messages, { id: 'note', role: 'user', content: note.text },
        { id: 'reply', role: 'assistant', content: 'Applied the notes' }] } });
    await act(async () => {
      submit.mock.calls[1][2].onDone(props.sessionId);
      api.tailInFlight.mock.calls[0][1].onDone();
    });
    expect(await screen.findByText('Applied the notes')).toBeVisible();
    expect(screen.getByText('Send')).toBeEnabled();
    expect(submit).toHaveBeenCalledTimes(2);
    expect(api.streamMessage).not.toHaveBeenCalled();
  });

  it('sends a user follow-up with the selected model and effort once', async () => {
    api.streamMessage.mockReturnValue({ abort: vi.fn() });
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    fireEvent.click(screen.getByText('Change model'));
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledOnce());
    expect(api.streamMessage).toHaveBeenCalledExactlyOnceWith('s-1', 'follow up', expect.objectContaining({
      projectId: 'p-1', harness: 'anton', model: 'other', reasoningEffort: 'high', resetPicks: [],
    }));
    act(() => api.streamMessage.mock.calls[0][2].onEvent({ type: 'response.created', conversation_id: 's-1' }));
    expect(await screen.findByText('follow up')).toBeVisible();
    expect(screen.getByText('Send')).toBeDisabled();
  });

  it('shows the answer that finished between its first history read and the idle response', async () => {
    api.fetchInFlightStatus.mockImplementationOnce(async () => {
      api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task,
        messages: [...task.messages, { id: 'answer', role: 'assistant', content: 'Verified and done' }] } });
      return { in_flight: false };
    });
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Verified and done')).toBeVisible();
    expect(screen.getByText('Send')).toBeEnabled();
    expect(api.tailInFlight).not.toHaveBeenCalled();
  });

  it('keeps Stop available and shows the failed request while the same turn runs', async () => {
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: true });
    const abort = vi.fn();
    api.tailInFlight.mockReturnValue({ abort });
    api.cancelResponse.mockResolvedValueOnce({ status: 'error' }).mockResolvedValueOnce({ status: 'ok' });
    render(<AntonAgentChat {...props} />);
    fireEvent.click(await screen.findByText('Stop'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t stop the task/i);
    expect(screen.getByText('Stop')).toBeEnabled();
    expect(api.fetchInFlightStatus).toHaveBeenCalledTimes(2);
    expect(abort).not.toHaveBeenCalled();
    api.fetchInFlightStatus.mockResolvedValue({ in_flight: false });
    fireEvent.click(screen.getByText('Stop'));
    await waitFor(() => expect(screen.getByText('Send')).toBeEnabled());
    expect(abort).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('sends the picked file and document output in the first follow-up request', async () => {
    api.streamMessage.mockReturnValue({ abort: vi.fn() });
    const file = new File(['note'], 'note.md');
    api.uploadAttachments.mockResolvedValue([{ id: 'attachment-id', name: file.name }]);
    render(<AntonAgentChat {...props} />);
    fireEvent.change(await screen.findByLabelText('Attach'), { target: { files: [file] } });
    expect(screen.getByText(file.name)).toBeVisible();
    fireEvent.click(screen.getByText('Send as doc'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledExactlyOnceWith('s-1', 'follow up', expect.objectContaining({
      attachmentIds: ['attachment-id'], output: 'doc',
    })));
    expect(api.uploadAttachments).toHaveBeenCalledExactlyOnceWith([file], { projectName: 'Project', sessionId: 's-1' });
    await act(async () => api.streamMessage.mock.calls[0][2].onEvent({ type: 'response.created', conversation_id: 's-1' }));
    expect(screen.queryByText(file.name)).toBeNull();
  });

  /* The server may already hold a message whose first event hadn't come
     when the user left Chat, so the send settles as the server answers it. */
  it.each([
    ['takes the message', (callbacks) => callbacks.onEvent({ type: 'response.created', conversation_id: 's-1' }), true],
    ['refuses the message', (callbacks) => callbacks.onError('This agent no longer holds its branch. End the agent and start a new one.',
      { code: 'stream_error', http_status: 409 }), false],
  ])('settles a send in flight when Chat goes inactive once the server %s', async (_case, answer, sent) => {
    const abort = vi.fn();
    api.streamMessage.mockReturnValue({ abort });
    /* Its own conversation, since a refused send keeps its draft attachment. */
    const inFlight = { ...props, sessionId: `s-${sent}` };
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task, id: inFlight.sessionId } });
    const file = new File(['note'], 'note.md');
    api.uploadAttachments.mockResolvedValue([{ id: 'attachment-id', name: file.name }]);
    const view = render(<AntonAgentChat {...inFlight} />);
    fireEvent.change(await screen.findByLabelText('Attach'), { target: { files: [file] } });
    fireEvent.click(screen.getByText('Send as doc'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledOnce());
    view.rerender(<AntonAgentChat {...inFlight} active={false} />);
    expect(abort).not.toHaveBeenCalled();
    await act(async () => answer(api.streamMessage.mock.calls[0][2]));
    expect(abort).toHaveBeenCalledTimes(sent ? 1 : 0);
    /* A send that went through clears the attachment it carried. */
    if (sent) expect(screen.queryByText(file.name)).toBeNull();
    else expect(screen.getByText(file.name)).toBeVisible();
    expect(api.tailInFlight).not.toHaveBeenCalled();
  });

  it("shows the sidecar's own refusal of a send", async () => {
    api.streamMessage.mockReturnValue({ abort: vi.fn() });
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByText('Start work')).toBeVisible();
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledOnce());
    act(() => api.streamMessage.mock.calls[0][2].onError("This agent's checkout moved off its revision. End the agent and start a new one.",
      { code: 'stream_error', http_status: 409 }));
    expect(await screen.findByRole('alert')).toHaveTextContent("This agent's checkout moved off its revision. End the agent and start a new one.");
  });

  it('retries the failed history cursor while keeping the latest page and its reader', async () => {
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task, hasMoreMessages: true, messagesCursor: 'older-1' } });
    api.fetchOlderMessages.mockResolvedValueOnce(null).mockResolvedValueOnce({ messages: [
      { id: 'older', role: 'user', content: 'First page' },
    ], hasMoreMessages: false, messagesCursor: null });
    render(<AntonAgentChat {...props} ended />);
    fireEvent.click(await screen.findByText('Earlier'));
    const again = await screen.findByRole('button', { name: 'Try again' });
    expect(again).toHaveClass('btn', 'sm');
    expect(screen.getByRole('alert')).toHaveClass('mx-[22px]', 'bg-danger-bg');
    fireEvent.click(again);
    expect(await screen.findByText('First page')).toBeVisible();
    expect(api.fetchOlderMessages.mock.calls).toEqual([['s-1', 'older-1'], ['s-1', 'older-1']]);
    expect(api.fetchSessionResult).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([{ id: 'other' }, { projectId: 'other' }, { harness: 'code' }])('refuses a mismatched conversation %o', async mismatch => {
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task, ...mismatch } });
    render(<AntonAgentChat {...props} />);
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveClass('mx-[22px]', 'bg-danger-bg');
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Try again' })).toHaveClass('btn', 'sm');
    expect(screen.queryByText('Start work')).toBeNull();
    expect(api.tailInFlight).not.toHaveBeenCalled();
  });

  it('opens the work item to retry an initial launch whose empty conversation was discarded', async () => {
    api.fetchSessionResult.mockResolvedValue({ status: 'not_found' });
    const open = vi.fn();
    render(<AntonAgentChat {...props} stopped onOpenWorkItem={open} />);
    fireEvent.click(await screen.findByText('Open work item'));
    expect(open).toHaveBeenCalledOnce();
    expect(api.streamMessage).not.toHaveBeenCalled();
    expect(api.fetchInFlightStatus).not.toHaveBeenCalled();
  });

  it('accepts an explicit next turn after Stop while the writer still holds its branch', async () => {
    api.streamMessage.mockReturnValue({ abort: vi.fn() });
    render(<AntonAgentChat {...props} stopped />);
    expect(await screen.findByText('Start work')).toBeVisible();
    fireEvent.click(screen.getByText('Send'));
    await waitFor(() => expect(api.streamMessage).toHaveBeenCalledExactlyOnceWith('s-1', 'follow up', expect.any(Object)));
  });

  it('keeps the transcript readable when a writer has lost its branch', async () => {
    authority.mockReturnValue({ call: { kind: 'ok', value: { authorized: false } } });
    render(<AntonAgentChat {...props} stopped />);
    expect(await screen.findByText('Start work')).toBeVisible();
    expect(screen.getByText('Send')).toBeDisabled();
    expect(api.streamMessage).not.toHaveBeenCalled();
  });

  it('loads an earlier page of an ended conversation and preserves it across a refresh', async () => {
    api.fetchSessionResult.mockResolvedValue({ status: 'ok', task: { ...task, hasMoreMessages: true, messagesCursor: 'c1' } });
    api.fetchOlderMessages.mockResolvedValue({ messages: [{ id: 'older', role: 'user', content: 'Earlier request' }],
      hasMoreMessages: false, messagesCursor: null });
    render(<AntonAgentChat {...props} ended />);
    fireEvent.click(await screen.findByText('Earlier'));
    expect(await screen.findByText('Earlier request')).toBeVisible();
    fireEvent.focus(window);
    await waitFor(() => expect(api.fetchSessionResult).toHaveBeenCalledTimes(4));
    expect(screen.getByText('Earlier request')).toBeVisible();
    expect(screen.queryByText('Send')).toBeNull();
  });

  describe("with a Proposed send's notes bound to its composer", () => {
    const FOUND = [{ note_id: 'n1', resolved_version: 4, line: 12 }];
    const bind = () => bindTrayReopenDraft({ sessionId: 's-1', sendId: 'ts_1', pageId: 'pg', noteCount: 1, harness: 'anton', text: 'follow up', notes: FOUND });
    /* A file a send left in the composer stays in its draft store. */
    afterEach(() => {
      resetTrayReopenDrafts();
      clearDraft('s-1');
      clearDraftAttachments('s-1');
    });

    it('shows the composer of an ended agent for them, and sends them through the reopen send route rather than a turn', async () => {
      const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'typed', sendId: 'ts_1', agentName: 'Build', state: 'read' });
      bind();
      render(<AntonAgentChat {...props} ended />);
      expect(await screen.findByText('Start work')).toBeVisible();
      expect(screen.getByText('Send')).toBeEnabled();
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(reopenSend).toHaveBeenCalledExactlyOnceWith({
        harness: 'anton', sendId: 'ts_1', sessionId: 's-1', pageId: 'pg', noteCount: 1, notes: FOUND,
      }));
      expect(api.streamMessage).not.toHaveBeenCalled();
      expect(trayReopenDraft('s-1')).toBeNull();
      resetTrayReopenDrafts();
      reopenSend.mockRestore();
    });

    it('makes them a normal draft once a file joins them, which sends as a turn with the file', async () => {
      const reopenSend = vi.spyOn(factoryTray, 'reopenSend');
      api.streamMessage.mockReturnValue({ abort: vi.fn() });
      const file = new File(['note'], 'note.md');
      api.uploadAttachments.mockResolvedValue([{ id: 'attachment-id', name: file.name }]);
      bind();
      render(<AntonAgentChat {...props} />);
      fireEvent.change(await screen.findByLabelText('Attach'), { target: { files: [file] } });
      fireEvent.click(screen.getByText('Send'));
      await waitFor(() => expect(api.streamMessage).toHaveBeenCalledExactlyOnceWith('s-1', 'follow up', expect.objectContaining({
        attachmentIds: ['attachment-id'],
      })));
      expect(reopenSend).not.toHaveBeenCalled();
      expect(trayReopenDraft('s-1')).toBeNull();
      reopenSend.mockRestore();
    });

    it('shows no composer for an ended agent with no notes bound', async () => {
      render(<AntonAgentChat {...props} ended />);
      expect(await screen.findByText('Start work')).toBeVisible();
      expect(screen.queryByText('Send')).toBeNull();
    });

    /* The edit makes the notes a normal draft, which an ended agent can't
       send, and the composer stays with the user's words. */
    it("keeps an ended agent's composer with the notes the user edited, and sends nothing", async () => {
      const reopenSend = vi.spyOn(factoryTray, 'reopenSend');
      bind();
      render(<AntonAgentChat {...props} ended />);
      expect(await screen.findByText('Start work')).toBeVisible();
      fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), { target: { value: 'follow up, and check the cache too' } });
      await waitFor(() => expect(trayReopenDraft('s-1')).toBeNull());
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('follow up, and check the cache too');
      expect(screen.getByText('Send')).toBeDisabled();
      fireEvent.click(screen.getByText('Send'));
      expect(reopenSend).not.toHaveBeenCalled();
      expect(api.streamMessage).not.toHaveBeenCalled();
      reopenSend.mockRestore();
    });

    it("says the reopen didn't go and keeps the notes bound for the next Send", async () => {
      const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({ kind: 'failed', failure: 'unavailable' });
      bind();
      render(<AntonAgentChat {...props} ended />);
      expect(await screen.findByText('Start work')).toBeVisible();
      fireEvent.click(screen.getByText('Send'));
      expect(await screen.findByRole('status')).toHaveTextContent('Couldn’t reopen Build. Try again in a moment.');
      expect(trayReopenDraft('s-1')).toMatchObject({ sendId: 'ts_1' });
      expect(screen.getByText('Send')).toBeEnabled();
      expect(api.streamMessage).not.toHaveBeenCalled();
      reopenSend.mockRestore();
    });

    it('says where the notes went when the sidecar returned the send to the tray, and drops them and the composer', async () => {
      const reopenSend = vi.spyOn(factoryTray, 'reopenSend').mockResolvedValue({
        kind: 'returned', sendId: 'ts_1', agentName: 'Build', reason: 'stale_passage', staleNoteIds: ['n1'],
      });
      bind();
      render(<AntonAgentChat {...props} ended />);
      expect(await screen.findByText('Start work')).toBeVisible();
      fireEvent.click(screen.getByText('Send'));
      expect(await screen.findByRole('alert')).toHaveTextContent('Build didn’t get your notes. They’re back in the tray on their page.');
      expect(trayReopenDraft('s-1')).toBeNull();
      expect(getDraft('s-1')).toBe('');
      expect(screen.queryByText('Send')).toBeNull();
      expect(api.streamMessage).not.toHaveBeenCalled();
      reopenSend.mockRestore();
    });
  });
});
