// A doc's creation opens it beside the chat once: a replay of that event (the
// stream repeats recent events on every reconnect) does not bring it back
// after the person closed it or opened another doc.
import { describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

const stream = vi.hoisted(() => ({ handlers: null }));
vi.mock('./useConversationDocs', () => ({
  useConversationDocs: (_id, handlers) => { stream.handlers = handlers; },
}));
vi.mock('../../lib/docViewContext', () => ({
  askAgentAbout: vi.fn(),
  clearDocView: vi.fn(),
  setDocView: vi.fn(),
}));

import { useDocBesideChat } from './useDocBesideChat';
import { askAgentAbout } from '../../lib/docViewContext';

const created = (id, extra = {}) => ({ type: 'doc.created', artifactId: id, title: `Doc ${id}`, ...extra });

function setup() {
  return renderHook(() => useDocBesideChat({ taskId: 'c1', projectId: 'p1', streaming: true, onSend: vi.fn() }));
}

describe('useDocBesideChat', () => {
  it('opens a doc the agent creates', () => {
    const { result } = setup();
    act(() => stream.handlers.onCreated(created('a')));
    expect(result.current.doc?.artifactId).toBe('a');
  });

  it('does not reopen a closed doc when its creation is replayed', () => {
    const { result } = setup();
    act(() => stream.handlers.onCreated(created('a')));
    act(() => result.current.close());
    act(() => stream.handlers.onCreated(created('a', { replayed: true })));
    expect(result.current.doc).toBeNull();
  });

  it('keeps the doc on screen when an earlier creation is replayed', () => {
    const { result } = setup();
    act(() => stream.handlers.onCreated(created('a')));
    act(() => result.current.open({ id: 'b', title: 'Doc b' }));
    act(() => stream.handlers.onCreated(created('a', { replayed: true })));
    expect(result.current.doc?.artifactId).toBe('b');
  });

  it('opens a doc on the tab it is asked to, and an agent-opened doc on its first', () => {
    const { result } = setup();
    act(() => result.current.open({ id: 'a', title: 'Doc a' }, { tabId: 't_2' }));
    expect(result.current.doc).toMatchObject({ artifactId: 'a', tabId: 't_2' });
    act(() => stream.handlers.onCreated(created('b')));
    expect(result.current.doc).toMatchObject({ artifactId: 'b', tabId: null });
  });

  it('opens a doc whose creation only reaches it as a replay', () => {
    const { result } = setup();
    act(() => stream.handlers.onCreated(created('a', { replayed: true })));
    expect(result.current.doc?.artifactId).toBe('a');
  });

  it('sends "Edit with agent" with its turn-end callback and answers whether it was sent', async () => {
    askAgentAbout.mockReturnValue({ message: 'Shorter', docRequest: { artifactId: 'a' } });
    const onSend = vi.fn(async () => true);
    const { result } = renderHook(() => useDocBesideChat({ taskId: 'c1', projectId: 'p1', streaming: true, onSend }));
    const onTurnEnd = vi.fn();
    expect(result.current.askAgent({ blockIds: ['b_1'], request: 'Shorter', onTurnEnd })).toBe(false); // no doc open
    act(() => result.current.open({ id: 'a', title: 'Doc a' }));
    await expect(result.current.askAgent({ blockIds: ['b_1'], request: 'Shorter', onTurnEnd })).resolves.toBe(true);
    expect(onSend).toHaveBeenCalledWith('Shorter', [], { docRequest: { artifactId: 'a' }, skipPendingAnswer: true, onTurnEnd });
  });

  it('opens nothing by itself while canAutoOpen says no, and does not open a replayed creation later', () => {
    let allow = false;
    const { result } = renderHook(() => useDocBesideChat({
      taskId: 'c1', projectId: 'p1', streaming: true, onSend: vi.fn(), canAutoOpen: () => allow,
    }));
    act(() => stream.handlers.onCreated(created('a')));
    act(() => stream.handlers.onUpdated({ artifactId: 'b', title: 'Doc b' }));
    expect(result.current.doc).toBeNull();
    allow = true;
    act(() => stream.handlers.onCreated(created('a', { replayed: true })));
    expect(result.current.doc).toBeNull();
  });

  it('closes without dismissing when asked, so an agent edit can bring the doc back', () => {
    const { result } = setup();
    act(() => result.current.open({ id: 'a', title: 'Doc a' }));
    act(() => result.current.close({ dismiss: false }));
    act(() => stream.handlers.onUpdated({ artifactId: 'a', title: 'Doc a' }));
    expect(result.current.doc?.artifactId).toBe('a');
  });
});
