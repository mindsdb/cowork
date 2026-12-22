import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CommentsPanel, FRAME_SHIFT_GUARD_MS } from './CommentsPanel';

// The panel is mostly presentation; these two cases are the decisions it owns.

const VIEWER = { user_id: 'owner-user', email: 'owner@example.com', role: 'owner' };

const thread = (id, status, text) => ({
  id,
  status,
  created_at: '2026-08-25T12:00:00+00:00',
  payload: { author: { user_id: 'owner-user', email: 'owner@example.com' }, text },
});

const THREADS = [
  thread('t-open', 'open', 'Still needs a decision.'),
  thread('t-resolved', 'resolved', 'Handled already.'),
  thread('t-dismissed', 'dismissed', 'Rejected feedback.'),
];

function open(props = {}) {
  const onDeleteThread = vi.fn();
  render(
    <CommentsPanel
      threads={THREADS}
      viewer={VIEWER}
      onDeleteThread={onDeleteThread}
      {...props}
    />,
  );
  return { onDeleteThread, user: userEvent.setup() };
}

describe('CommentsPanel', () => {
  // Dismissing is the owner rejecting feedback. Resurfacing it in any tab —
  // "All" included — puts a settled decision back in front of them as if it
  // were still pending.
  it('never lists a dismissed thread, not even under All', async () => {
    const { user } = open();

    expect(screen.getByText('Still needs a decision.')).toBeVisible();
    expect(screen.queryByText('Rejected feedback.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'All' }));

    expect(screen.getByText('Still needs a decision.')).toBeVisible();
    expect(screen.getByText('Handled already.')).toBeVisible();
    expect(screen.queryByText('Rejected feedback.')).not.toBeInTheDocument();
  });

  // Deleting a thread is irreversible and has no undo, so the menu item must
  // only ever arm the confirmation — never dispatch the delete itself.
  // One thread on purpose: which card the kebab belongs to is then fixed by the
  // fixture, not by the panel's sort order, which this case says nothing about.
  it('deletes only after the confirmation is accepted', async () => {
    const { onDeleteThread, user } = open({ threads: [THREADS[0]] });

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));

    expect(await screen.findByRole('dialog')).toBeVisible();
    expect(onDeleteThread).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete' }));

    expect(onDeleteThread).toHaveBeenCalledWith('t-open');
  });
});

// The guide card says what Comments is for: in the middle of an empty tab,
// under the list once there are comments (ENG-4455).
describe('CommentsPanel guide', () => {
  const slot = (title) => screen.getByText(title, { selector: '.artifact-panel-guide-title' }).closest('.artifact-panel-guide-slot');

  it('sits in the middle of an empty tab, naming what is empty', () => {
    open({ threads: [] });
    expect(slot('No open comments')).toHaveAttribute('data-placement', 'center');
    expect(slot('No open comments')).toHaveTextContent(/anyone you share it with can comment too/);
  });

  it('moves under the list once there are comments', () => {
    open();
    expect(slot('Comments')).toHaveAttribute('data-placement', 'bottom');
  });
});

// A viewer of a shared artifact reads its comments and leaves none (ENG-5283):
// the comments service answers `canComment: false`, or refuses a write with
// `comment_not_allowed` (useArtifactComments then answers the same).
describe('CommentsPanel for someone who may not comment', () => {
  const readOnly = (props = {}) => open({
    threads: [THREADS[0]],
    capabilities: { canComment: false, canResolve: false },
    viewer: { ...VIEWER, role: 'viewer' },
    onEditThread: vi.fn(),
    onReply: vi.fn(),
    ...props,
  });

  it('offers no composer and says why', () => {
    readOnly();
    expect(screen.queryByRole('textbox', { name: 'Add a comment' })).not.toBeInTheDocument();
    expect(screen.getByRole('note')).toBeInTheDocument();
    expect(screen.getByText('Still needs a decision.')).toBeVisible();
  });

  it('offers no edit or delete, even on a comment of their own', () => {
    readOnly();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
  });

  it('shows a thread\'s replies with no box to reply', async () => {
    const { user } = readOnly({
      threads: [{
        ...THREADS[0],
        payload: {
          ...THREADS[0].payload,
          replies: [{ id: 'r1', text: 'Agreed.', author: { user_id: 'u2', email: 'ana@example.com' } }],
        },
      }],
    });
    await user.click(screen.getByText('Still needs a decision.'));
    expect(await screen.findByText('Agreed.')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Reply to this comment' })).not.toBeInTheDocument();
  });

  it('keeps the composer, edit and delete for a commenter', () => {
    open({
      threads: [THREADS[0]],
      capabilities: { canComment: true },
      viewer: { ...VIEWER, role: 'commenter' },
      onEditThread: vi.fn(),
    });
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveAttribute('placeholder', 'Report an issue…');
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('keeps the composer when an older server says nothing about commenting', () => {
    open({ capabilities: null });
    expect(screen.getByRole('textbox', { name: 'Add a comment' })).toHaveAttribute('placeholder', 'Add a comment…');
  });
});

describe('CommentsPanel anchor and frame-driven changes', () => {
  it('shows the picked element and posts the comment there', async () => {
    const onCreate = vi.fn(async () => true);
    const onClearAnchor = vi.fn();
    render(<CommentsPanel threads={[]} viewer={VIEWER} onCreate={onCreate}
      anchor={{ selector: '#total', label: 'td "42"' }} onClearAnchor={onClearAnchor} />);
    expect(screen.getByText('On: td "42"')).toBeVisible();
    const box = screen.getByRole('textbox', { name: 'Add a comment' });
    fireEvent.change(box, { target: { value: 'Too high' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ selector: '#total' })));
    fireEvent.click(screen.getByRole('button', { name: 'Comment on the whole artifact' }));
    expect(onClearAnchor).toHaveBeenCalled();
  });

  it('says why a pick was ignored, and drops clicks while the hint moves the panel', () => {
    const hint = 'Send or clear your comment first, then pick an element.';
    const { container, rerender } = render(<CommentsPanel threads={[]} viewer={VIEWER} onCreate={vi.fn()} />);
    expect(screen.queryByText(hint)).not.toBeInTheDocument();
    rerender(<CommentsPanel threads={[]} viewer={VIEWER} onCreate={vi.fn()} pickIgnored />);
    expect(screen.getByRole('status')).toHaveTextContent(hint);
    expect(container.querySelector('.artifact-comments-panel').style.pointerEvents).toBe('none');
  });

  it('does not move focus when an anchor arrives', () => {
    const { rerender } = render(<CommentsPanel threads={[THREADS[0]]} viewer={VIEWER} onCreate={vi.fn()} />);
    const outside = document.createElement('textarea');
    document.body.appendChild(outside);
    outside.focus();
    rerender(<CommentsPanel threads={[THREADS[0]]} viewer={VIEWER} onCreate={vi.fn()}
      anchor={{ selector: '#a', label: 'a' }} />);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  it('opens the card it is told to, and switches away from Resolved', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<CommentsPanel threads={THREADS} viewer={VIEWER} onReply={vi.fn()}
      expandedId={null} onExpandedChange={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Resolved' }));
    rerender(<CommentsPanel threads={THREADS} viewer={VIEWER} onReply={vi.fn()}
      expandedId="t-open" onExpandedChange={vi.fn()} />);
    expect(screen.getByText('Still needs a decision.')).toBeVisible();
  });

  it('keeps its own expanded card when no expandedId is passed', async () => {
    const user = userEvent.setup();
    render(<CommentsPanel threads={[THREADS[0]]} viewer={VIEWER} onReply={vi.fn()} />);
    await user.click(screen.getByText('Still needs a decision.'));
    expect(screen.getByRole('textbox', { name: 'Reply to this comment' })).toBeVisible();
  });

  it('confirms before deleting a reply', async () => {
    const onDeleteReply = vi.fn();
    const withReply = { ...THREADS[0], payload: { ...THREADS[0].payload,
      replies: [{ id: 'r1', text: 'Mine', author: { user_id: 'owner-user', email: 'owner@example.com' } }] } };
    const user = userEvent.setup();
    render(<CommentsPanel threads={[withReply]} viewer={VIEWER} onReply={vi.fn()}
      onDeleteReply={onDeleteReply} expandedId="t-open" onExpandedChange={vi.fn()} />);
    // The reply's menu comes first in the card; the thread's own is in its footer.
    const mores = screen.getAllByRole('button', { name: 'More' });
    await user.click(mores[0]);
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(onDeleteReply).not.toHaveBeenCalled();
    expect(screen.getByText('Delete this reply?')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDeleteReply).toHaveBeenCalledWith('t-open', 'r1');
  });

  it('brings an opened card into view unless the pointer is over the panel', () => {
    const scrolled = vi.fn();
    const restoreScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrolled;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect')
      .mockReturnValue({ left: 0, right: 300, top: 0, bottom: 600, width: 300, height: 600, x: 0, y: 0 });
    try {
      const props = { threads: THREADS, viewer: VIEWER, onReply: vi.fn(), onExpandedChange: vi.fn() };
      const { rerender } = render(<CommentsPanel {...props} expandedId={null} />);
      fireEvent.pointerMove(document.body, { clientX: 10, clientY: 10 });
      rerender(<CommentsPanel {...props} expandedId="t-open" />);
      expect(scrolled).not.toHaveBeenCalled();
      // The pointer goes over the preview frame, outside the panel.
      fireEvent.pointerOver(document.body, { clientX: 500, clientY: 10 });
      rerender(<CommentsPanel {...props} expandedId="t-resolved" />);
      rerender(<CommentsPanel {...props} expandedId="t-open" />);
      expect(scrolled).toHaveBeenCalled();
    } finally {
      rect.mockRestore();
      Element.prototype.scrollIntoView = restoreScroll;
    }
  });

  it('ignores clicks from the commit that attaches the composer', () => {
    vi.useFakeTimers();
    try {
      const { container, rerender } = render(<CommentsPanel threads={[]} viewer={VIEWER} onCreate={vi.fn()} />);
      const panel = container.querySelector('.artifact-comments-panel');
      expect(panel.style.pointerEvents).toBe('');
      rerender(<CommentsPanel threads={[]} viewer={VIEWER} onCreate={vi.fn()} anchor={{ selector: '#a', label: 'a' }} />);
      expect(panel.style.pointerEvents).toBe('none');
      act(() => { vi.advanceTimersByTime(FRAME_SHIFT_GUARD_MS); });
      expect(panel.style.pointerEvents).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores clicks for a moment after its content changes size', () => {
    vi.useFakeTimers();
    let fire;
    vi.stubGlobal('ResizeObserver', class {
      constructor(cb) { fire = cb; }
      observe() {}
      disconnect() {}
    });
    try {
      const { container } = render(<CommentsPanel threads={[THREADS[0]]} viewer={VIEWER} />);
      const panel = container.querySelector('.artifact-comments-panel');
      act(() => { fire([]); });              // initial observation: no guard
      expect(panel.style.pointerEvents).toBe('');
      act(() => { fire([]); });
      expect(panel.style.pointerEvents).toBe('none');
      act(() => { vi.advanceTimersByTime(FRAME_SHIFT_GUARD_MS); });
      expect(panel.style.pointerEvents).toBe('');
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
