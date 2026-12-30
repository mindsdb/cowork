import { useRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { pinForLayer, useArtifactCommentLayer } from './useArtifactCommentLayer';

// A srcdoc-loaded iframe's contentWindow is what the real preview hands this
// hook; the trust check keys on `ev.source === iframe.contentWindow`, never on
// origin. The artifact's own code shares that window, so a message that passes
// the check is still the page's word, not the person's.
function Harness({ onLayer = () => {}, threads = [], enabled = true, frameKey = null, handlers = {} }) {
  const iframeRef = useRef(null);
  onLayer(useArtifactCommentLayer(iframeRef, { threads, enabled, frameKey, ...handlers }));
  return <iframe ref={iframeRef} title="Draft preview" srcDoc="<html></html>" />;
}

function LayerlessHarness({ onLayer }) {
  const iframeRef = useRef(null);
  onLayer(useArtifactCommentLayer(iframeRef, { threads: [], enabled: true, hasLayer: false }));
  return <iframe ref={iframeRef} title="Published app" srcDoc="<html></html>" />;
}

const fromFrame = (frame, data) => fireEvent(window, new MessageEvent('message', {
  source: frame.contentWindow,
  data: { source: 'anton-comments', ...data },
}));
const types = (spy) => spy.mock.calls.map(([msg]) => msg.type);

const OPEN = { id: 't1', status: 'open', selector: '#total', created_at: '2026-01-01T00:00:00Z',
  payload: { text: 'secret words', author: { email: 'a@example.com' }, replies: [{ id: 'r1', text: 'x' }] } };
const RESOLVED = { id: 't2', status: 'resolved', selector: '#a', created_at: '2026-01-01T00:00:00Z', payload: {} };

describe('useArtifactCommentLayer: the frame cannot write', () => {
  it('calls nothing for any write message from the frame', () => {
    // The old write handlers too: a hook that went back to honouring the
    // frame's writes would call one of them.
    const handlers = {
      onPick: vi.fn(), onOpen: vi.fn(),
      onCreate: vi.fn(), onReply: vi.fn(), onStatus: vi.fn(), onEditThread: vi.fn(),
      onDeleteThread: vi.fn(), onEditReply: vi.fn(), onDeleteReply: vi.fn(),
    };
    render(<Harness threads={[OPEN]} handlers={handlers} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    for (const data of [
      { type: 'create', selector: '#total', text: 'x' },
      { type: 'reply', id: 't1', text: 'x' },
      { type: 'status', id: 't1', status: 'resolved' },
      { type: 'edit', id: 't1', text: 'x' },
      { type: 'delete', id: 't1' },
      { type: 'edit-reply', id: 't1', replyId: 'r1', text: 'x' },
      { type: 'delete-reply', id: 't1', replyId: 'r1' },
    ]) fromFrame(frame, data);
    for (const spy of Object.values(handlers)) expect(spy).not.toHaveBeenCalled();
  });

  it('pushes v2 only what pins need', () => {
    expect(pinForLayer(OPEN)).toEqual({ id: 't1', selector: '#total', status: 'open', reply_count: 1 });
    render(<Harness threads={[OPEN]} />);
    const frame = screen.getByTitle('Draft preview');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    fromFrame(frame, { type: 'ready', version: 2 });
    const list = post.mock.calls.map(([m]) => m).find((m) => m.type === 'list');
    expect(list.comments).toEqual([pinForLayer(OPEN)]);
    expect(JSON.stringify(post.mock.calls)).not.toContain('secret words');
    expect(JSON.stringify(post.mock.calls)).not.toContain('a@example.com');
    expect(list).not.toHaveProperty('viewer');
  });

  it('gives a layer that is not v2 an empty list and no mode, focus or draft', () => {
    let layer;
    render(<Harness threads={[OPEN]} onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.enterModeWhenReady(); layer.focus('t1'); layer.setDraft('#total'); });
    fromFrame(frame, { type: 'ready' });
    expect(types(post)).not.toContain('enter-mode');
    expect(types(post)).not.toContain('focus');
    expect(types(post)).not.toContain('draft');
    expect(post.mock.calls.filter(([m]) => m.type === 'list').every(([m]) => m.comments.length === 0)).toBe(true);
  });

  it('forgets the version when the renderer loads another document', () => {
    let layer;
    const { rerender } = render(<Harness threads={[OPEN]} frameKey="a" onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    rerender(<Harness threads={[OPEN]} frameKey="b" onLayer={(v) => { layer = v; }} />);
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.setPlacing(true); });
    expect(types(post)).not.toContain('enter-mode');
    fromFrame(frame, { type: 'ready', version: 2 });
    expect(types(post)).toContain('enter-mode');
  });

  it('ignores messages from another window', () => {
    const handlers = { onPick: vi.fn() };
    render(<Harness handlers={handlers} />);
    const foreign = { postMessage: vi.fn() };
    fireEvent(window, new MessageEvent('message', {
      source: foreign, data: { source: 'anton-comments', type: 'pick', selector: '#a', label: 'a' },
    }));
    expect(handlers.onPick).not.toHaveBeenCalled();
  });

  it('posts nothing to a frame that holds no layer', () => {
    let layer;
    render(<LayerlessHarness onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Published app');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.setPlacing(true); layer.hlOn('t1'); layer.focus('t1'); layer.setDraft('#a'); });
    fromFrame(frame, { type: 'ready', version: 2 });
    expect(post).not.toHaveBeenCalled();
  });
});

describe('useArtifactCommentLayer: pick and open', () => {
  function setup(threads = [OPEN, RESOLVED]) {
    let layer;
    const handlers = { onPick: vi.fn(), onOpen: vi.fn() };
    render(<Harness threads={threads} handlers={handlers} onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    return { frame, handlers, layer: () => layer };
  }

  it('takes a pick only while the renderer has comment mode on', () => {
    const { frame, handlers, layer } = setup();
    fromFrame(frame, { type: 'pick', selector: '#total', label: 'td "42"' });
    expect(handlers.onPick).not.toHaveBeenCalled();

    fromFrame(frame, { type: 'mode', active: true });
    fromFrame(frame, { type: 'pick', selector: '#total', label: 'td "42"' });
    expect(handlers.onPick).not.toHaveBeenCalled();

    act(() => { layer().enterModeWhenReady(); });
    fromFrame(frame, { type: 'pick', selector: '#total', label: 'td "42"' });
    expect(handlers.onPick).toHaveBeenCalledWith({ selector: '#total', label: 'td "42"' });
  });

  it('drops a pick with an empty or oversized selector, and trims the label', () => {
    const { frame, handlers, layer } = setup();
    act(() => { layer().setPlacing(true); });
    fromFrame(frame, { type: 'pick', selector: '', label: 'x' });
    fromFrame(frame, { type: 'pick', selector: 'a'.repeat(2001), label: 'x' });
    fromFrame(frame, { type: 'pick', selector: 42, label: 'x' });
    expect(handlers.onPick).not.toHaveBeenCalled();
    fromFrame(frame, { type: 'pick', selector: '#a', label: 'y'.repeat(100) });
    expect(handlers.onPick).toHaveBeenCalledWith({ selector: '#a', label: 'y'.repeat(60) });
  });

  it('lets the frame turn comment mode off, never on', () => {
    const { frame, layer } = setup();
    act(() => { layer().setPlacing(true); });
    expect(layer().mode).toBe(true);
    act(() => { fromFrame(frame, { type: 'mode', active: false }); });
    expect(layer().mode).toBe(false);
    act(() => { fromFrame(frame, { type: 'mode', active: true }); });
    expect(layer().mode).toBe(false);
  });

  it('opens only an open thread it knows', () => {
    const { frame, handlers } = setup();
    fromFrame(frame, { type: 'open', id: 'nope' });
    fromFrame(frame, { type: 'open', id: 't2' });
    expect(handlers.onOpen).not.toHaveBeenCalled();
    fromFrame(frame, { type: 'open', id: 't1' });
    expect(handlers.onOpen).toHaveBeenCalledWith('t1');
  });
});

describe('useArtifactCommentLayer: comment mode reaches the layer', () => {
  it('waits for ready v2, then enters, and repeats it for each new ready', () => {
    let layer;
    render(<Harness onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.enterModeWhenReady(); });
    expect(types(post)).not.toContain('enter-mode');
    fromFrame(frame, { type: 'ready', version: 2 });
    expect(types(post).filter((t) => t === 'enter-mode')).toHaveLength(1);
    fromFrame(frame, { type: 'ready', version: 2 });
    expect(types(post).filter((t) => t === 'enter-mode')).toHaveLength(2);
  });

  it('asks the current layer right away once it is known', () => {
    let layer;
    render(<Harness onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    // The harness passes a new `threads` array on each render, which re-pushes
    // the list; only the mode messages matter here.
    const modes = () => types(post).filter((t) => t.endsWith('-mode'));
    act(() => { layer.enterModeWhenReady(); });
    expect(modes()).toEqual(['enter-mode']);
    act(() => { layer.setPlacing(false); });
    expect(modes()).toEqual(['enter-mode', 'exit-mode']);
  });

  it('learns the version before Comments is enabled', () => {
    let layer;
    const { rerender } = render(<Harness enabled={false} onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    rerender(<Harness enabled onLayer={(v) => { layer = v; }} />);
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.enterModeWhenReady(); });
    expect(types(post)).toContain('enter-mode');
  });

  it('asks the next page for comment mode, and nothing of the page going away', () => {
    let layer;
    render(<Harness onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.enterModeOnNextLoad(); });
    expect(types(post)).not.toContain('enter-mode');
    fromFrame(frame, { type: 'ready', version: 2 });
    expect(types(post)).toContain('enter-mode');
  });

  it('takes the pins off the page when comments close, and puts them back', () => {
    const { rerender } = render(<Harness threads={[OPEN]} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    const lists = () => post.mock.calls.map(([m]) => m).filter((m) => m.type === 'list').map((m) => m.comments);
    rerender(<Harness threads={[OPEN]} enabled={false} />);
    expect(lists()).toEqual([[]]);
    rerender(<Harness threads={[OPEN]} />);
    expect(lists()).toEqual([[], [pinForLayer(OPEN)]]);
  });

  it('forgets which anchors were hidden when comments close', () => {
    let layer;
    const onLayer = (next) => { layer = next; };
    const { rerender } = render(<Harness threads={[OPEN]} onLayer={onLayer} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    fromFrame(frame, { type: 'anchor-states', states: { t1: 'hidden' } });
    expect(layer.anchorStates).toEqual({ t1: 'hidden' });
    rerender(<Harness threads={[OPEN]} onLayer={onLayer} enabled={false} />);
    rerender(<Harness threads={[OPEN]} onLayer={onLayer} />);
    expect(layer.anchorStates).toEqual({});
  });

  it('sends the draft anchor, and again after a new ready', () => {
    let layer;
    render(<Harness onLayer={(v) => { layer = v; }} />);
    const frame = screen.getByTitle('Draft preview');
    fromFrame(frame, { type: 'ready', version: 2 });
    const post = vi.spyOn(frame.contentWindow, 'postMessage');
    act(() => { layer.setDraft('#total'); });
    fromFrame(frame, { type: 'ready', version: 2 });
    const drafts = post.mock.calls.map(([m]) => m).filter((m) => m.type === 'draft');
    expect(drafts).toEqual([
      expect.objectContaining({ selector: '#total' }),
      expect.objectContaining({ selector: '#total' }),
    ]);
  });
});
