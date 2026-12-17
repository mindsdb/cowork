import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { CommentsPanel } from './CommentsPanel';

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
