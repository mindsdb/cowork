import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { host } from '../../../../platform/host';
import { ArtifactRevisionBar } from './ArtifactRevisionBar';
import { unpublishedChanges } from './unpublishedChanges';

describe('ArtifactRevisionBar permissions', () => {
  it('keeps revision context visible while explaining reviewer access', () => {
    render(
      <ArtifactRevisionBar
        revision={{ id: 'revision-4', number: 4 }}
        revisions={[]}
        status="ready"
        dirty={false}
        canEdit={false}
        onSave={vi.fn()}
        onDiscard={vi.fn()}
        onCompare={vi.fn()}
      />,
    );

    expect(screen.getByText('Draft · Revision 4')).toBeVisible();
    expect(screen.getByText('View only · Only the owner can edit')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });
});

describe('ArtifactRevisionBar history picker', () => {
  const REVISIONS = [
    { id: 'rev-3', number: 3, summary: 'Rejected agent suggestion' },
    { id: 'rev-2', number: 2, summary: 'Agent updated artifact' },
    { id: 'rev-1', number: 1, summary: 'Agent updated artifact' },
  ];

  it('lists the current revision, so a just-written one is not missing', () => {
    // The list is newest-first and used to drop its head, so the revision a
    // reject had only just written was absent from the one place people look.
    render(
      <ArtifactRevisionBar
        revision={REVISIONS[0]}
        revisions={REVISIONS}
        status="ready"
        canEdit
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Compare/ }));
    const current = screen.getByRole('option', { name: /Revision 3 · Rejected agent suggestion \(current\)/ });
    expect(current).toHaveAttribute('aria-disabled', 'true');
  });

  it('offers every older revision to compare against', () => {
    render(
      <ArtifactRevisionBar
        revision={REVISIONS[0]}
        revisions={REVISIONS}
        status="ready"
        canEdit
      />,
    );

    fireEvent.click(screen.getByRole('combobox', { name: /Compare/ }));
    expect(screen.getByRole('option', { name: /Revision 2/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('option', { name: /Revision 1/ })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('opens the comparison for the revision picked', async () => {
    const user = userEvent.setup();
    const onCompare = vi.fn();
    render(
      <ArtifactRevisionBar
        revision={REVISIONS[0]}
        revisions={REVISIONS}
        status="ready"
        canEdit
        onCompare={onCompare}
      />,
    );

    await user.click(screen.getByRole('combobox', { name: /Compare/ }));
    await user.click(screen.getByRole('option', { name: /Revision 2/ }));

    expect(onCompare).toHaveBeenCalledWith('rev-2');
    expect(screen.getByRole('combobox', { name: /Compare/ })).toHaveTextContent('History');
  });
});

// History sits on the left with the revision it compares against (ENG-4455);
// the panels moved to the viewer's rail, so the line has no centre.
describe('ArtifactRevisionBar layout', () => {
  const REVISIONS = [{ id: 'rev-2', number: 2, summary: 'x' }, { id: 'rev-1', number: 1, summary: 'y' }];

  it('puts History beside the revision and its status, on the left', () => {
    render(
      <ArtifactRevisionBar revision={REVISIONS[0]} revisions={REVISIONS} status="ready" canEdit />,
    );

    const history = screen.getByRole('combobox', { name: /Compare/ });
    const identity = history.closest('.artifact-revision-identity');
    expect(identity).not.toBeNull();
    expect(identity).toHaveTextContent('Draft · Revision 2');
    expect(identity.firstElementChild).toHaveClass('artifact-draft-dot');
    expect(document.querySelector('.artifact-revision-center')).toBeNull();
    expect(document.querySelector('.artifact-revision-actions')).toBeNull();
  });

  it('keeps Save and Discard on the right, apart from History', () => {
    render(
      <ArtifactRevisionBar revision={REVISIONS[0]} revisions={REVISIONS} status="ready" dirty canEdit onSave={vi.fn()} onDiscard={vi.fn()} />,
    );

    const actions = document.querySelector('.artifact-revision-actions');
    expect(actions).toContainElement(screen.getByRole('button', { name: 'Discard' }));
    expect(actions).not.toContainElement(screen.getByRole('combobox', { name: /Compare/ }));
    expect(actions.previousElementSibling).toHaveClass('artifact-revision-identity');
  });
});

describe('ArtifactRevisionBar save and discard', () => {
  const bar = (saveInEditor) => (
    <ArtifactRevisionBar
      revision={{ id: 'revision-4', number: 4 }}
      revisions={[]}
      status="ready"
      dirty
      canEdit
      saveInEditor={saveInEditor}
      onSave={vi.fn()}
      onDiscard={vi.fn()}
      onCompare={vi.fn()}
    />
  );

  it('offers Save and Discard for unsaved work', () => {
    render(bar(false));
    expect(screen.getByRole('button', { name: /Save/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });

  it("leaves them to the Live edit panel while it is on", () => {
    render(bar(true));
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });
});

describe('unpublishedChanges', () => {
  const REVISIONS = [{ id: 'r3', number: 3 }, { id: 'r2', number: 2 }, { id: 'r1', number: 1 }];

  it('counts the saved revisions the published page is behind', () => {
    expect(unpublishedChanges({ head: REVISIONS[0], live: REVISIONS[2], revisions: REVISIONS }))
      .toEqual({ count: 2, liveNumber: 1 });
    expect(unpublishedChanges({ head: REVISIONS[0], live: REVISIONS[1], revisions: REVISIONS }))
      .toEqual({ count: 1, liveNumber: 2 });
  });

  it('counts by number when the live revision is older than the list', () => {
    expect(unpublishedChanges({ head: { id: 'r9', number: 9 }, live: { id: 'r4', number: 4 }, revisions: REVISIONS }))
      .toEqual({ count: 5, liveNumber: 4 });
    // Nothing to count by: still at least one change.
    expect(unpublishedChanges({ head: { id: 'a' }, live: { id: 'b' }, revisions: [] }))
      .toEqual({ count: 1, liveNumber: null });
  });

  it('is null when the published page shows the head, or nothing is published', () => {
    expect(unpublishedChanges({ head: REVISIONS[0], live: REVISIONS[0], revisions: REVISIONS })).toBeNull();
    expect(unpublishedChanges({ head: REVISIONS[0], live: null, revisions: REVISIONS })).toBeNull();
    expect(unpublishedChanges({ head: null, live: REVISIONS[1], revisions: REVISIONS })).toBeNull();
  });
});

describe('ArtifactRevisionBar unpublished changes', () => {
  const bar = (props) => render(
    <ArtifactRevisionBar
      revision={{ id: 'r3', number: 3 }}
      revisions={[]}
      status="ready"
      dirty={false}
      canEdit
      onSave={vi.fn()}
      onDiscard={vi.fn()}
      onCompare={vi.fn()}
      {...props}
    />,
  );

  it('offers Publish changes with the count, and stops saying up to date', () => {
    const onPublishChanges = vi.fn();
    bar({ unpublished: { count: 2, liveNumber: 1 }, onPublishChanges });

    const button = screen.getByRole('button', { name: 'Publish 2 changes' });
    expect(button).toHaveTextContent('Publish changes');
    expect(button).toHaveTextContent('2');
    expect(screen.getByText('Not published')).toBeVisible();
    expect(screen.queryByText('Up to date')).toBeNull();
    fireEvent.click(button);
    expect(onPublishChanges).toHaveBeenCalledTimes(1);
  });

  it('shows Publishing… while it publishes, and nothing when the page is current', () => {
    const view = bar({ unpublished: { count: 1, liveNumber: 2 }, onPublishChanges: vi.fn(), publishing: true });
    expect(screen.getByRole('button', { name: 'Publish 1 change' })).toBeDisabled();
    expect(screen.getByText('Publishing…')).toBeVisible();

    view.rerender(
      <ArtifactRevisionBar revision={{ id: 'r3', number: 3 }} revisions={[]} status="ready" dirty={false} canEdit
        onSave={vi.fn()} onDiscard={vi.fn()} onCompare={vi.fn()} unpublished={null} onPublishChanges={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: /Publish/ })).toBeNull();
    expect(screen.getByText('Up to date')).toBeVisible();
  });
});

describe('ArtifactRevisionBar save hint', () => {
  it.each([[true, '⌘S'], [false, 'Ctrl+S']])('names the platform’s own key, on a Mac: %s', async (mac, key) => {
    const isMac = vi.spyOn(host, 'isMac').mockReturnValue(mac);
    render(<ArtifactRevisionBar revision={{ id: 'r', number: 1 }} revisions={[]} status="ready" dirty canEdit
      onSave={vi.fn()} onDiscard={vi.fn()} onCompare={vi.fn()} />);
    await userEvent.hover(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(`Save revision (${key})`)).toBeInTheDocument();
    isMac.mockRestore();
  });
});
