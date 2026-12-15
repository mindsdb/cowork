import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const copyText = vi.hoisted(() => vi.fn(async () => true));
vi.mock('../../lib/clipboard', () => ({ copyText }));

import { ArtifactAddressPill, displayAddress, middleEllipsis, splitAddress } from './ArtifactAddressPill';

describe('ArtifactAddressPill', () => {
  it('shows a published address without its scheme, and copies the whole of it', async () => {
    render(<ArtifactAddressPill kind="published" url="https://pages.example/launch-brief/" fallback="Launch" canOpen onOpen={vi.fn()} />);
    const text = document.querySelector('.artifact-address-pill-text');
    expect(text).toHaveTextContent('pages.example/launch-brief');
    expect(text).toHaveAttribute('title', 'https://pages.example/launch-brief/');
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(copyText).toHaveBeenCalledWith('https://pages.example/launch-brief/');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('names a draft with no address yet by its slug, offers no copy, and mints the link on open', () => {
    const onOpen = vi.fn();
    render(<ArtifactAddressPill kind="draft" url="" fallback="launch-brief-a1b2" canOpen onOpen={onOpen} />);
    expect(screen.getByText('Draft')).toBeInTheDocument();
    expect(screen.getByText('launch-brief-a1b2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy address' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open in a browser tab' }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('offers no open-in-a-tab where the old button would not have been', () => {
    render(<ArtifactAddressPill kind="draft" url="https://cowork.example/d/x.csv" fallback="x" canOpen={false} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Open in a browser tab' })).toBeNull();
  });

  it('cuts a long address in the middle and keeps its end', () => {
    const long = 'cowork.example/api/v1/artifacts/drafts/11111111-2222/aaaaaaaa/mindshub-explainer-a8c2272e';
    const cut = middleEllipsis(long, 40);
    expect(cut).toHaveLength(40);
    expect(cut).toContain('…');
    expect(cut.endsWith('explainer-a8c2272e')).toBe(true);
    expect(middleEllipsis('short', 40)).toBe('short');
    expect(displayAddress('http://a.example/')).toBe('a.example');
  });

  it('keeps the slug as its own, never-shrinking tail; the host and path give way first', () => {
    render(<ArtifactAddressPill kind="published" url="https://view-pr-cowork-1422.dev.mindshub.ai/p/mindshub-explainer-a8c2272e" fallback="x" canOpen={false} onOpen={vi.fn()} />);
    expect(document.querySelector('.artifact-address-pill-head')).toHaveTextContent('view-pr-cowork-1422.dev.mindshub.ai/p/');
    expect(document.querySelector('.artifact-address-pill-tail')).toHaveTextContent(/^mindshub-explainer-a8c2272e$/);
    expect(splitAddress('a.example')).toEqual({ head: '', tail: 'a.example' });
    expect(splitAddress('a.example/x/y')).toEqual({ head: 'a.example/x/', tail: 'y' });
  });

  describe('a link only its owner can open', () => {
    const pill = (props) => render(
      <ArtifactAddressPill kind="published" url="https://pages.example/a/" fallback="a" canOpen={false} onOpen={vi.fn()} warnBeforeCopy {...props} />,
    );

    it('warns before copying, and copies on "Copy for myself"', async () => {
      copyText.mockClear();
      const onWarningAnswered = vi.fn();
      const onCopied = vi.fn();
      pill({ onWarningAnswered, onCopied });
      fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));

      expect(await screen.findByText('Only you can open this link')).toBeInTheDocument();
      expect(copyText).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Copy for myself' }));
      expect(onWarningAnswered).toHaveBeenCalledWith('copy_for_myself');
      await waitFor(() => expect(onCopied).toHaveBeenCalledTimes(1));
      expect(copyText).toHaveBeenCalledWith('https://pages.example/a/');
    });

    it('gives focus back to the copy button when the warning is dismissed with Escape', async () => {
      pill({ onWarningAnswered: vi.fn() });
      const copy = screen.getByRole('button', { name: 'Copy address' });
      copy.focus();
      fireEvent.click(copy);
      await screen.findByText('Only you can open this link');
      fireEvent.keyDown(document.activeElement, { key: 'Escape' });

      await waitFor(() => expect(screen.queryByText('Only you can open this link')).toBeNull());
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy address' })));
    });

    it('still names the copy button on hover, but not while the warning is open', async () => {
      const user = userEvent.setup();
      pill({ onWarningAnswered: vi.fn() });
      const copy = screen.getByRole('button', { name: 'Copy address' });
      await user.hover(copy);
      expect(await screen.findByText('Copy address', { selector: ':not(button)' })).toBeInTheDocument();

      await user.click(copy);
      await screen.findByText('Only you can open this link');
      // Pointing at the button again while the warning is open shows no hint over it.
      await user.unhover(copy);
      await user.hover(screen.getByRole('button', { name: 'Copy address' }));
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      expect(screen.queryByText('Copy address', { selector: ':not(button)' })).toBeNull();
    });

    it('copies nothing on "Choose who"', async () => {
      copyText.mockClear();
      const onWarningAnswered = vi.fn();
      pill({ onWarningAnswered });
      fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Choose who' }));

      expect(onWarningAnswered).toHaveBeenCalledWith('choose_who');
      expect(copyText).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByText('Only you can open this link')).toBeNull());
    });
  });
});
