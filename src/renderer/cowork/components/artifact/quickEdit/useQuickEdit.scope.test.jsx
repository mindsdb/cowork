// A request scoped to part of a video (ENG-6072): the anchor goes with the
// request, the typed text stays as typed (the server heads it with the scope
// line), and a hand-off to the chat says the scope.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

vi.mock('../../../lib/artifactWorkspaceApi', () => ({ streamQuickEdit: vi.fn(), undoQuickEdit: vi.fn() }));

import { streamQuickEdit } from '../../../lib/artifactWorkspaceApi';
import { useQuickEdit } from './useQuickEdit';

const ARTIFACT = { id: '11111111-2222-3333-4444-555555555555', projectId: 'p1', title: 'Promo', path: '/p/promo.mp4' };
const ANCHOR = { kind: 'time', start: 12, end: 15 };

afterEach(() => vi.clearAllMocks());

function setup(done) {
  streamQuickEdit.mockImplementation(async (_artifact, _body, { onEvent }) => {
    onEvent({ type: 'route', route: 'agent', reason: 'video_not_editable' });
    onEvent({ type: 'done', ...done });
  });
  const continueInChat = vi.fn().mockResolvedValue(true);
  const hook = renderHook(() => useQuickEdit(ARTIFACT, { enabled: true, continueInChat }));
  return { ...hook, continueInChat };
}

describe('useQuickEdit with a time scope', () => {
  it("sends the anchor with the typed text, and hands off the server's scoped text", async () => {
    const { result, continueInChat } = setup({
      status: 'agent', summary: '', scope: { message: 'At 0:12–0:15 (scene: Features)\nSlower' },
    });
    await act(async () => {
      await result.current.send('Slower', { anchor: ANCHOR, scopeLine: 'At 0:12–0:15', scopeLabel: '0:12–0:15' });
    });
    const body = streamQuickEdit.mock.calls[0][1];
    expect(body.message).toBe('Slower');
    expect(body.anchor).toEqual(ANCHOR);
    expect(continueInChat.mock.calls[0][2].message).toBe('At 0:12–0:15 (scene: Features)\nSlower');
    const user = result.current.messages.find((m) => m.role === 'user');
    expect(user).toMatchObject({ text: 'Slower', scopeLabel: '0:12–0:15', sent: 'At 0:12–0:15\nSlower' });
  });

  it('falls back to its own scope line when the server sends none', async () => {
    const { result, continueInChat } = setup({ status: 'agent', summary: '' });
    await act(async () => {
      await result.current.send('Slower', { anchor: ANCHOR, scopeLine: 'At 0:12–0:15', scopeLabel: '0:12–0:15' });
    });
    expect(continueInChat.mock.calls[0][2].message).toBe('At 0:12–0:15\nSlower');
  });

  it('sends no anchor for the whole video', async () => {
    const { result } = setup({ status: 'agent', summary: '' });
    await act(async () => { await result.current.send('Brighter'); });
    const body = streamQuickEdit.mock.calls[0][1];
    expect(body).not.toHaveProperty('anchor');
  });
  // A version other than the main file on screen: its name goes with the anchor.
  it('sends the version with the anchor, and shows the server refusing an unknown one', async () => {
    streamQuickEdit.mockRejectedValueOnce(Object.assign(
      new Error("Time anchor 'variant' names no version of this video; it has: default, vertical"),
      { status: 422, detail: "Time anchor 'variant' names no version of this video; it has: default, vertical" },
    ));
    const hook = renderHook(() => useQuickEdit(ARTIFACT, { enabled: true, continueInChat: vi.fn() }));
    await act(async () => {
      await hook.result.current.send('Slower', { anchor: { ...ANCHOR, variant: 'square' }, scopeLine: 'At 0:12–0:15' });
    });
    expect(streamQuickEdit.mock.calls[0][1].anchor).toEqual({ kind: 'time', start: 12, end: 15, variant: 'square' });
    const reply = hook.result.current.messages.find((m) => m.role === 'assistant');
    expect(reply).toMatchObject({ state: 'error', error: expect.stringContaining('it has: default, vertical') });
  });
});
