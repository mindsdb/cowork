import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ArtifactViewerBody } from './ArtifactViewerBody';

vi.mock('./workspace/ArtifactSourceEditor', () => { throw new Error('editor chunk unavailable'); });
vi.mock('./workspace/ArtifactComparison', () => { throw new Error('comparison chunk unavailable'); });

function viewer(workspace) {
  return (
    <ArtifactViewerBody
      workspace={{ source: { path: 'deck.html' }, ...workspace }}
      preview={{ url: 'about:blank', title: 'Deck', iframeRef: { current: null } }}
      review={{ layer: {} }}
      agentReview={{}}
    />
  );
}

it('keeps the preview mounted when the editor import rejects', async () => {
  const { rerender } = render(viewer({ mode: 'preview' }));
  const frame = screen.getByTitle('Deck');
  rerender(viewer({ mode: 'edit' }));
  expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t open the editor.');
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Reload to try again' }));
    expect(reload).toHaveBeenCalledOnce();
  } finally {
    reload.mockRestore();
  }
  rerender(viewer({ mode: 'preview' }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByTitle('Deck')).toBe(frame);
});

it('lets the user close a failed comparison without reloading the preview', async () => {
  const setComparison = vi.fn();
  const { rerender } = render(viewer({ comparison: null }));
  const frame = screen.getByTitle('Deck');
  rerender(viewer({ comparison: { kind: 'repair' }, setComparison }));
  expect((await screen.findByRole('alert')).textContent).toContain('Couldn’t open the comparison.');
  fireEvent.click(screen.getByRole('button', { name: 'Close comparison' }));
  expect(setComparison).toHaveBeenCalledWith(null);
  rerender(viewer({ comparison: null }));
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByTitle('Deck')).toBe(frame);
});
