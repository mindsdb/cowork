import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CommentThreadCard } from './CommentThreadCard';

const THREAD = {
  id: 'thread-1',
  status: 'open',
  selector: null,
  created_at: '2026-08-25T12:00:00Z',
  payload: {
    author: { user_id: 'reviewer', email: 'reviewer@example.com' },
    text: 'Please clarify the outcome.',
    replies: [],
  },
};

describe('CommentThreadCard collaboration actions', () => {
  it('keeps the agent action visible and labels whole-artifact feedback plainly', () => {
    render(
      <CommentThreadCard
        thread={THREAD}
        viewer={{ user_id: 'owner', role: 'owner' }}
        canResolve
        canAddressWithAgent
        onAddressWithAgent={vi.fn()}
        onStatus={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Address with agent' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Mark as resolved' })).toBeVisible();
    expect(screen.getByText('general')).toBeVisible();
    expect(screen.queryByText('unanchored')).not.toBeInTheDocument();
  });

  it('does not show owner decisions to reviewers', () => {
    render(
      <CommentThreadCard
        thread={THREAD}
        viewer={{ user_id: 'reviewer', role: 'commenter' }}
        onAddressWithAgent={vi.fn()}
        onStatus={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Address with agent' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).not.toBeInTheDocument();
  });

  // Deleting your own comment is authorized by authorship, not by role — the
  // comments service answers 403 "not author", never "not owner". Gating it
  // behind `canResolve` also cost the owner their own Delete whenever the
  // service returns no capabilities at all (inference before #465).
  it('keeps Delete for the comment author without resolve rights', () => {
    render(
      <CommentThreadCard
        thread={THREAD}
        viewer={{ user_id: 'reviewer', role: 'commenter' }}
        onRequestDelete={vi.fn()}
        onStatus={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'More' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).not.toBeInTheDocument();
  });

  it('offers nothing on someone else\'s comment without resolve rights', () => {
    render(
      <CommentThreadCard
        thread={THREAD}
        viewer={{ user_id: 'bystander', role: 'commenter' }}
        onRequestDelete={vi.fn()}
        onStatus={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'More' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as resolved' })).not.toBeInTheDocument();
  });
});

describe('CommentThreadCard agent action feedback', () => {
  const render_ = (props) => render(
    <CommentThreadCard
      thread={THREAD}
      viewer={{ user_id: 'owner', role: 'owner' }}
      canResolve
      canAddressWithAgent
      onAddressWithAgent={vi.fn()}
      onStatus={vi.fn()}
      {...props}
    />,
  );

  it('says the request is starting while one is in flight', () => {
    // Clicking used to leave the button unchanged, so nothing on screen said
    // the click had registered until the turn card appeared in chat.
    render_({ agentBusy: true });

    const button = screen.getByRole('button', { name: /Starting/ });
    expect(button).toBeDisabled();
  });

  it('says the agent is working on this thread', () => {
    render_({ agentWorking: true });

    const button = screen.getByRole('button', { name: /Agent is working/ });
    expect(button).toBeDisabled();
  });

  it('does not report another thread\'s turn as this one\'s', () => {
    render_({ agentBusy: false, agentWorking: false });

    expect(screen.getByRole('button', { name: 'Address with agent' })).toBeEnabled();
  });

  it('cannot be clicked twice while a request is in flight', async () => {
    const onAddressWithAgent = vi.fn();
    render_({ agentBusy: true, onAddressWithAgent });

    screen.getByRole('button', { name: /Starting/ }).click();

    expect(onAddressWithAgent).not.toHaveBeenCalled();
  });
});

// Images (ENG-4410): the text's image markers show as thumbnails, read with
// the viewer's credential, never as the raw marker.
describe('CommentThreadCard images', () => {
  const ID = '0123456789abcdef0123456789abcdef.png';
  const withImage = {
    ...THREAD,
    payload: { ...THREAD.payload, text: `Like this\n\n![shot.png](cowork-image:${ID})` },
  };

  it('shows the words and a thumbnail, not the marker', async () => {
    URL.createObjectURL ||= () => 'blob:thumb';
    URL.revokeObjectURL ||= () => {};
    const loadImage = vi.fn(async () => new Blob(['png'], { type: 'image/png' }));
    render(<CommentThreadCard thread={withImage} viewer={{ user_id: 'owner', role: 'owner' }} loadImage={loadImage} />);

    expect(screen.getByText('Like this')).toBeInTheDocument();
    expect(screen.queryByText(/cowork-image:/)).not.toBeInTheDocument();
    expect(await screen.findByRole('img', { name: 'shot.png' })).toBeInTheDocument();
    expect(loadImage).toHaveBeenCalledWith(ID, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it('says so when an image cannot be read', async () => {
    const loadImage = vi.fn(async () => { throw new Error('gone'); });
    render(<CommentThreadCard thread={withImage} viewer={{ user_id: 'owner', role: 'owner' }} loadImage={loadImage} />);

    expect(await screen.findByText('Image unavailable')).toBeInTheDocument();
  });
});

describe('CommentThreadCard queued for the agent', () => {
  it('says Queued and holds the button while the comment waits its turn', () => {
    render(
      <CommentThreadCard
        thread={THREAD}
        viewer={{ user_id: 'owner', role: 'owner' }}
        canResolve
        canAddressWithAgent
        agentQueued
        onAddressWithAgent={vi.fn()}
        onStatus={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Queued' })).toBeDisabled();
  });
});

// A pinned label for comments on a part of the artifact, and editing your own
// comment right in its card (ENG-4383).
describe('CommentThreadCard pinned and inline edit', () => {
  const IMG = '0123456789abcdef0123456789abcdef.png';
  const mineThread = {
    ...THREAD,
    selector: 'main > h2',
    payload: { ...THREAD.payload, text: `Old words\n\n![s.png](cowork-image:${IMG})` },
  };
  const reviewer = { user_id: 'reviewer', role: 'commenter' };

  it('labels a comment pinned to the page, and explains it', () => {
    render(<CommentThreadCard thread={mineThread} viewer={reviewer} />);
    expect(screen.getByText('pinned')).toBeInTheDocument();
  });

  it('goes to the comment from the keyboard on Enter or Space on its text', () => {
    const onFocus = vi.fn();
    render(<CommentThreadCard thread={mineThread} viewer={reviewer} onFocus={onFocus} />);
    const text = screen.getByRole('button', { name: 'Old words' });

    fireEvent.keyDown(text, { key: 'Enter' });
    fireEvent.keyDown(text, { key: ' ' });
    fireEvent.keyDown(text, { key: 'a' });

    expect(onFocus.mock.calls).toEqual([['thread-1'], ['thread-1']]);
  });

  it('labels no pin on a general comment or one on another slide', () => {
    const { rerender } = render(<CommentThreadCard thread={THREAD} viewer={reviewer} />);
    expect(screen.queryByText('pinned')).toBeNull();
    rerender(<CommentThreadCard thread={mineThread} state="hidden" viewer={reviewer} />);
    expect(screen.queryByText('pinned')).toBeNull();
  });

  it('edits your own comment in place on Enter, keeping its images, without going to it', () => {
    const onEditThread = vi.fn(async () => true);
    const onFocus = vi.fn();
    render(<CommentThreadCard thread={mineThread} viewer={reviewer} onEditThread={onEditThread} onFocus={onFocus} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    expect(box).toHaveValue('Old words');
    fireEvent.change(box, { target: { value: 'New words' } });
    fireEvent.keyDown(box, { key: 'Enter' });

    expect(onEditThread).toHaveBeenCalledWith('thread-1', `New words\n\n![s.png](cowork-image:${IMG})`);
    expect(onFocus).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Edit comment' })).toBeNull();
  });

  it('saves when focus leaves the box, and cancels on Escape', async () => {
    const onEditThread = vi.fn(async () => true);
    const { unmount } = render(<CommentThreadCard thread={mineThread} viewer={reviewer} onEditThread={onEditThread} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Blurred' } });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Edit comment' }));
    await vi.waitFor(() => expect(onEditThread).toHaveBeenCalledTimes(1));
    unmount();

    render(<CommentThreadCard thread={mineThread} viewer={reviewer} onEditThread={onEditThread} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Dropped' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Edit comment' }), { key: 'Escape' });
    expect(onEditThread).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Old words')).toBeInTheDocument();
  });

  it("offers no edit on someone else's comment", () => {
    render(<CommentThreadCard thread={mineThread} viewer={{ user_id: 'owner', role: 'owner' }} onEditThread={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('CommentThreadCard holding its thread (a doc)', () => {
  const withReply = {
    ...THREAD,
    payload: {
      ...THREAD.payload,
      replies: [{ id: 'r1', text: 'Done in the summary.', author: { user_id: 'owner', email: 'owner@example.com' } }],
    },
  };

  it('shows the replies and a box to reply while open, and nothing more while closed', async () => {
    const onReply = vi.fn().mockResolvedValue(true);
    const { rerender } = render(<CommentThreadCard thread={withReply} viewer={{ user_id: 'owner' }} onReply={onReply} />);
    expect(screen.queryByText('Done in the summary.')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Reply to this comment' })).toBeNull();

    rerender(<CommentThreadCard thread={withReply} viewer={{ user_id: 'owner' }} onReply={onReply} expanded />);
    expect(screen.getByText('Done in the summary.')).toBeInTheDocument();
    const box = screen.getByRole('textbox', { name: 'Reply to this comment' });
    fireEvent.change(box, { target: { value: 'Thanks' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onReply).toHaveBeenCalledWith('thread-1', 'Thanks', []));
  });

  it('renders no reply composer where the card has no onReply', () => {
    render(<CommentThreadCard thread={withReply} viewer={{ user_id: 'owner' }} expanded />);
    expect(screen.queryByRole('textbox', { name: 'Reply to this comment' })).toBeNull();
  });
});

const REPLY_THREAD = {
  ...THREAD,
  payload: {
    ...THREAD.payload,
    replies: [
      { id: 'r-mine', text: 'My reply', author: { user_id: 'me', email: 'me@example.com' } },
      { id: 'r-other', text: 'Their reply', author: { user_id: 'other', email: 'o@example.com' } },
    ],
  },
};

let cleanupCard = () => {};
function openCard(props = {}) {
  const handlers = { onEditReply: vi.fn(async () => true), onRequestDelete: vi.fn(), onReply: vi.fn() };
  const { rerender } = render(<CommentThreadCard thread={REPLY_THREAD} viewer={{ user_id: 'me' }} expanded {...handlers} {...props} />);
  // Folding the card unmounts its replies, as a pin click elsewhere does.
  cleanupCard = () => rerender(
    <CommentThreadCard thread={REPLY_THREAD} viewer={{ user_id: 'me' }} expanded={false} {...handlers} {...props} />,
  );
  return handlers;
}

describe('CommentThreadCard replies', () => {
  it('offers edit and delete on your own replies only', () => {
    openCard();
    expect(screen.getAllByRole('button', { name: 'Edit' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'More' })).toHaveLength(1);
  });

  it('keeps a gap between Edit and More on a reply', () => {
    openCard();
    const controls = screen.getByRole('button', { name: 'Edit' }).closest('.ml-auto');
    expect(controls).toContainElement(screen.getByRole('button', { name: 'More' }));
    expect(controls).toHaveClass('gap-1.5');
  });

  it('offers nothing to a viewer who cannot comment', () => {
    openCard({ canComment: false });
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('saves an edited reply with Enter', async () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Better reply' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onEditReply).toHaveBeenCalledWith('thread-1', 'r-mine', 'Better reply'));
  });

  it('does not save when focus leaves for the preview frame', async () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Half typed' } });
    // Not attached: happy-dom would try to load it. Only the tag is read.
    const frame = document.createElement('iframe');
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => frame });
    try {
      fireEvent.blur(box);
      await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      delete document.activeElement;
    }
    expect(onEditReply).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toBeInTheDocument();
  });

  it('saves when the person clicks into the preview and then elsewhere in the app', async () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Looked at the page' } });
    const frame = document.createElement('iframe');
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => frame });
    try {
      fireEvent.blur(box);
      await new Promise((resolve) => setTimeout(resolve, 5));
    } finally {
      delete document.activeElement;
    }
    expect(onEditReply).not.toHaveBeenCalled();
    // Back in the app: no blur is left to fire, the press itself saves.
    fireEvent.pointerDown(document.body);
    expect(onEditReply).toHaveBeenCalledWith('thread-1', 'r-mine', 'Looked at the page');
  });

  it('keeps editing when the press is inside the box', () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.pointerDown(box);
    expect(onEditReply).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Edit comment' })).toBeInTheDocument();
  });

  it('saves when focus leaves for the rest of the app', async () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Done typing' } });
    fireEvent.blur(box);
    await vi.waitFor(() => expect(onEditReply).toHaveBeenCalledWith('thread-1', 'r-mine', 'Done typing'));
  });

  it('does not save when the card folds with the edit still focused', () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Edit comment' }), { target: { value: 'Half typed' } });
    cleanupCard();
    expect(onEditReply).not.toHaveBeenCalled();
  });

  it('saves when the person clicked away and the card folded before the save ran', () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.change(box, { target: { value: 'Clicked away' } });
    fireEvent.blur(box);
    cleanupCard();
    expect(onEditReply).toHaveBeenCalledWith('thread-1', 'r-mine', 'Clicked away');
  });

  it('does not save when the frame takes focus and hands it back to the app', async () => {
    const { onEditReply } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Half typed' } });
    fireEvent.blur(box);
    window.dispatchEvent(new Event('blur'));   // window.focus() in the frame
    window.dispatchEvent(new Event('focus'));  // parent.focus() back
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(onEditReply).not.toHaveBeenCalled();
  });

  it('keeps the images of a reply it edits', async () => {
    const IMG_ID = '0123456789abcdef0123456789abcdef.png';
    const withImage = {
      ...REPLY_THREAD,
      payload: {
        ...REPLY_THREAD.payload,
        replies: [{ id: 'r-mine', text: `Mine\n\n![s.png](cowork-image:${IMG_ID})`,
          author: { user_id: 'me', email: 'me@example.com' } }],
      },
    };
    const onEditReply = vi.fn(async () => true);
    render(<CommentThreadCard thread={withImage} viewer={{ user_id: 'me' }} expanded onReply={vi.fn()}
      onEditReply={onEditReply} onRequestDelete={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const box = screen.getByRole('textbox', { name: 'Edit comment' });
    expect(box).toHaveValue('Mine');
    fireEvent.change(box, { target: { value: 'New' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await vi.waitFor(() => expect(onEditReply).toHaveBeenCalledWith(
      'thread-1', 'r-mine', `New\n\n![s.png](cowork-image:${IMG_ID})`,
    ));
  });

  it('asks the panel to confirm a reply delete', async () => {
    const { onRequestDelete } = openCard();
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(onRequestDelete).toHaveBeenCalledWith({ threadId: 'thread-1', replyId: 'r-mine' });
  });
});

describe('CommentThreadCard on a video (ENG-6072)', () => {
  it('shows when a time comment is, in place of "pinned"', () => {
    render(
      <CommentThreadCard
        thread={{ ...THREAD, selector: JSON.stringify({ kind: 'time', start: 12, end: 15 }) }}
        viewer={{ user_id: 'owner', role: 'owner' }}
        onStatus={vi.fn()}
      />,
    );
    const chip = screen.getByTestId('comment-time');
    expect(chip).toHaveTextContent('0:12–0:15');
    expect(chip).toHaveTextContent('from 0:12 to 0:15');
    expect(screen.queryByText('pinned')).not.toBeInTheDocument();
  });
});
