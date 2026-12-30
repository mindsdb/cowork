// A Share clicked outside the viewer (the chat's artifact card) opens the
// dialog, also when the artifact is already on screen and its button mounted.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StrictMode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

const analytics = vi.hoisted(() => ({ opened: vi.fn(), shown: vi.fn() }));
vi.mock('../../lib/artifactShareAnalytics', () => ({
  reportShareOpened: analytics.opened, reportSharePanelShown: analytics.shown, reportLinkCopied: vi.fn(), shareSnapshot: vi.fn(),
}));
vi.mock('../artifact/publish/useArtifactShareState', () => ({
  useArtifactShareState: () => ({ shareState: { kind: 'private', hint: null }, isSharedWithSomeone: false }),
}));
vi.mock('../artifact/publish/sharePanel', () => ({ sharePanelFor: () => 'manage' }));
vi.mock('./ShareTrigger', () => ({
  ShareTrigger: ({ onClick, disabled }) => <button type="button" onClick={onClick} disabled={disabled}>Share</button>,
}));
vi.mock('./ArtifactShareDialog', () => ({
  ArtifactShareDialog: ({ onClose }) => <div role="dialog"><button type="button" onClick={onClose}>Done</button></div>,
}));

import { ArtifactShareButton } from './ArtifactShareButton';

const pub = { artifact: { id: 'a1' }, entry: 'chat_card', publishedUrl: '', accessLoaded: true };
const button = (props) => <StrictMode><ArtifactShareButton controller={pub} title="Report" {...props} /></StrictMode>;
const dialog = () => screen.queryByRole('dialog');
const done = () => fireEvent.click(screen.getByRole('button', { name: 'Done' }));

beforeEach(() => { analytics.opened.mockClear(); });

describe('a Share clicked outside the viewer', () => {
  it('opens the dialog once when the button mounts with it', () => {
    const request = {};
    const closed = vi.fn();
    const { rerender } = render(button({ openRequest: request, onRequestClosed: closed }));
    expect(dialog()).not.toBeNull();
    expect(analytics.opened).toHaveBeenCalledTimes(1);

    done();
    expect(closed).toHaveBeenCalledTimes(1);
    rerender(button({ openRequest: request, onRequestClosed: closed }));
    expect(dialog()).toBeNull();
  });

  it('opens it on a mounted button too, again for every new click', () => {
    const closed = vi.fn();
    const { rerender } = render(button({ openRequest: null, onRequestClosed: closed }));
    expect(dialog()).toBeNull();

    for (const times of [1, 2]) {
      rerender(button({ openRequest: {}, onRequestClosed: closed }));
      expect(dialog()).not.toBeNull();
      expect(analytics.opened).toHaveBeenCalledTimes(times);
      done();
      expect(dialog()).toBeNull();
      expect(closed).toHaveBeenCalledTimes(times);
    }
  });

  it('opens nothing on a disabled button, and nothing when the request goes away', () => {
    const { rerender } = render(button({ openRequest: null, disabled: true }));
    rerender(button({ openRequest: {}, disabled: true }));
    expect(dialog()).toBeNull();
    rerender(button({ openRequest: null }));
    expect(dialog()).toBeNull();
    expect(analytics.opened).not.toHaveBeenCalled();
  });
});
