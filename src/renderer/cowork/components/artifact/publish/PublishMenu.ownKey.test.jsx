import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

// A web build without the platform UI whose server publishes with the person's
// own key: the SPA wrapper's tag says no shared publish token is set.
vi.mock('../../../../lib/deployment', () => ({ PLATFORM_UI: false }));
vi.mock('../../../../lib/sharedPublishToken', () => ({ hasSharedPublishToken: () => false }));

import { PublishMenu } from './PublishMenu';

function makeController(overrides = {}) {
  return {
    publishedUrl: '',
    phase: 'idle',
    busy: false,
    error: '',
    accessMode: 'public',
    accessPassword: '',
    accessEmails: [],
    orgAllowed: false,
    ownerOnly: false,
    accessLoaded: true,
    versions: [],
    modified: false,
    setError: vi.fn(),
    loadVersions: vi.fn(),
    publish: vi.fn(),
    unpublish: vi.fn(),
    activate: vi.fn(),
    update: vi.fn(),
    ...overrides,
  };
}

function shareButton() {
  // The trigger, the panel header and the footer all read "Share"; the
  // footer's button is the one in the panel.
  return within(screen.getByTestId('publish-menu-body').parentElement).getByRole('button', { name: 'Share' });
}


describe('PublishMenu with the platform UI off and no shared publish token', () => {
  it('opens an unpublished artifact on every choice, nothing picked, Only me last', () => {
    const ctrl = makeController();
    render(<PublishMenu controller={ctrl} />);
    fireEvent.click(screen.getByText('Share'));

    expect(screen.queryByTestId('access-dropdown')).toBeNull();
    const radios = screen.getAllByRole('radio');
    expect(radios.at(-1)).toHaveAccessibleName(/^Only me/);
    for (const radio of radios) expect(radio).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Anyone on the internet with the URL')).toBeInTheDocument();
    expect(shareButton()).toBeDisabled();
  });

  it('shares as owner-only once "Only me" is picked', () => {
    const ctrl = makeController();
    render(<PublishMenu controller={ctrl} />);
    fireEvent.click(screen.getByText('Share'));

    fireEvent.click(screen.getByRole('radio', { name: /Only me/ }));
    expect(screen.getByRole('radio', { name: /Only me/ })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(shareButton());
    expect(ctrl.publish).toHaveBeenCalledWith({
      mode: 'restricted', emails: [], org_allowed: false, owner_only: true,
    }, expect.anything());
  });

  it('describes an artifact shared as Public as reaching the internet', () => {
    render(<PublishMenu controller={makeController({ publishedUrl: 'https://view.example/r/a' })} />);
    fireEvent.click(screen.getByText('Shared'));

    expect(screen.getByText('Anyone on the internet with the URL')).toBeInTheDocument();
  });
});
