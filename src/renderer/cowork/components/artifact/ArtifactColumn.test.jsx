import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';

const pane = vi.hoisted(() => ({ props: [], mounts: 0 }));
const store = vi.hoisted(() => ({ card: null, revalidate: vi.fn(() => Promise.resolve()), noteArtifactChanged: vi.fn() }));

vi.mock('./ArtifactPane', async () => {
  const { useEffect } = await import('react');
  return {
    ArtifactPane: (props) => {
      useEffect(() => { pane.mounts += 1; }, []);
      pane.props.push(props);
      return <div data-testid="pane" />;
    },
  };
});
vi.mock('../../lib/artifactsStore', () => ({
  useArtifactCardById: () => store.card,
  revalidate: store.revalidate,
  noteArtifactChanged: store.noteArtifactChanged,
}));

import ArtifactColumn from './ArtifactColumn';

const ID = '0123456789abcdef0123456789abcdef';
const layout = { share: null, expanded: false, resizing: false, setShare: vi.fn(), setResizing: vi.fn(), setExpanded: vi.fn(), toggleExpand: vi.fn() };
const sideFor = (artifact) => ({
  item: { taskId: 'c1', artifact, viewRequest: null, shareRequest: null, shareEntry: 'chat_card', openSeq: 4 },
  openSeq: 4, update: vi.fn(), close: vi.fn(), registerLeave: vi.fn(),
});
const last = () => pane.props[pane.props.length - 1];

beforeEach(() => { pane.props = []; pane.mounts = 0; store.card = null; store.revalidate.mockClear(); store.noteArtifactChanged.mockClear(); });
afterEach(() => { vi.useRealTimers(); });

describe('ArtifactColumn', () => {
  it('mounts the pane once, already on the newest mtime the store has', () => {
    store.card = { id: ID, mtime: 200, title: 'Listed' };
    render(<ArtifactColumn side={sideFor({ id: ID, path: '/a', mtime: 100, title: 'Card' })} layout={layout} narrow={false} areaRef={{ current: null }} />);
    expect(pane.props[0].artifact).toMatchObject({ mtime: 200, title: 'Listed', path: '/a' });
    expect(pane.mounts).toBe(1);
  });

  it('keeps a newer client mtime over an older store mtime, and never takes the store id or path', () => {
    store.card = { id: ID, mtime: 100, path: '/static/index.html', title: 'Old' };
    render(<ArtifactColumn side={sideFor({ id: '01234567', stableId: ID, path: '/a', mtime: 150.5, title: 'Own' })} layout={layout} narrow={false} areaRef={{ current: null }} />);
    expect(last().artifact).toMatchObject({ id: '01234567', path: '/a', mtime: 150.5, title: 'Own' });
  });

  it('reports a change to the hook and to the store', () => {
    const side = sideFor({ id: ID, path: '/a' });
    render(<ArtifactColumn side={side} layout={layout} narrow={false} areaRef={{ current: null }} />);
    act(() => last().onChange({ id: ID, path: '/a', publishedUrl: 'https://x' }));
    expect(side.update).toHaveBeenCalledWith({ id: ID, path: '/a', publishedUrl: 'https://x' });
    expect(store.noteArtifactChanged).toHaveBeenCalledWith({ id: ID, path: '/a', publishedUrl: 'https://x' });
  });

  it('refreshes the store every 3 s while the chat streams, and once after', () => {
    vi.useFakeTimers();
    const side = sideFor({ id: ID, path: '/a' });
    const { rerender } = render(<ArtifactColumn side={side} layout={layout} narrow={false} areaRef={{ current: null }} streaming />);
    act(() => { vi.advanceTimersByTime(6000); });
    expect(store.revalidate).toHaveBeenCalledTimes(2);
    rerender(<ArtifactColumn side={side} layout={layout} narrow={false} areaRef={{ current: null }} streaming={false} />);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(store.revalidate).toHaveBeenCalledTimes(3);
    act(() => { vi.advanceTimersByTime(9000); });
    expect(store.revalidate).toHaveBeenCalledTimes(3);
  });

  it('does not poll for an artifact with no identity', () => {
    vi.useFakeTimers();
    render(<ArtifactColumn side={sideFor({ path: '/a.md' })} layout={layout} narrow={false} areaRef={{ current: null }} streaming />);
    act(() => { vi.advanceTimersByTime(9000); });
    expect(store.revalidate).not.toHaveBeenCalled();
  });

  it('shows the chat by closing on the sheet, collapsing when expanded, and not at all otherwise', () => {
    const side = sideFor({ id: ID, path: '/a' });
    const { rerender } = render(<ArtifactColumn side={side} layout={layout} narrow={false} areaRef={{ current: null }} />);
    expect(last().onShowChat).toBeUndefined();
    expect(last().onToggleExpand).toBe(layout.toggleExpand);
    rerender(<ArtifactColumn side={side} layout={{ ...layout, expanded: true }} narrow={false} areaRef={{ current: null }} />);
    last().onShowChat();
    expect(layout.setExpanded).toHaveBeenCalledWith(false);
    rerender(<ArtifactColumn side={side} layout={layout} narrow areaRef={{ current: null }} />);
    last().onShowChat();
    expect(side.close).toHaveBeenCalled();
    expect(last().onToggleExpand).toBeUndefined();
  });

  it('passes on the deck copies its host owns', () => {
    const deckCopies = {};
    render(<ArtifactColumn side={sideFor({ id: ID, path: '/a' })} layout={layout} narrow={false} areaRef={{ current: null }} deckCopies={deckCopies} />);
    expect(last().deckCopies).toBe(deckCopies);
  });
});
