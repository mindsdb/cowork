/* A generated image's inline card (ENG-4024): a picture that fails to decode
   says so, and a new file in the same card gets a fresh try. */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

// The bytes "arrive" at once, as a blob: URL named after the file's url.
vi.mock('./AttachmentThumbnail', () => ({
  useBlobImageSrc: ({ url }) => ({ src: url ? `blob:${url}` : '', failed: !url }),
}));

import GeneratedImageCard from './GeneratedImageCard';

const image = (path) => ({ path, name: path.split('/').pop(), width: 512, height: 512, prompt: `A picture at ${path}` });
const card = (path) => <GeneratedImageCard image={image(path)} projectName="acme" projectPath="/tmp/acme" />;

describe('GeneratedImageCard', () => {
  it('says a picture that does not decode could not be shown', () => {
    render(card('images/cat.png'));
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByText(/could not be shown/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('tries again when the card is handed a different file', () => {
    const view = render(card('images/cat.png'));
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByText(/could not be shown/)).toBeInTheDocument();

    view.rerender(card('images/dog.png'));
    expect(screen.queryByText(/could not be shown/)).toBeNull();
    expect(screen.getByRole('img')).toHaveAttribute('alt', 'A picture at images/dog.png');
  });

  /* A Factory agent saves into its own checkout, outside the project. */
  it("reads an image outside the project through the agent session's worktree file route", () => {
    render(<GeneratedImageCard image={image('/Users/me/wt/docs/arch.png')} projectName="acme" projectPath="/tmp/acme" worktreeSessionId="s/1" />);
    expect(screen.getByRole('img').getAttribute('src'))
      .toMatch(/^blob:.*\/api\/v1\/factory\/sessions\/s%2F1\/worktree-file\?path=%2FUsers%2Fme%2Fwt%2Fdocs%2Farch\.png$/);
  });

  it("reads a project image through the project's files route in an agent tab too", () => {
    render(<GeneratedImageCard image={image('/tmp/acme/images/cat.png')} projectName="acme" projectPath="/tmp/acme" worktreeSessionId="s-1" />);
    expect(screen.getByRole('img').getAttribute('src')).toMatch(/\/projects\/acme\/files-raw\/images\/cat\.png$/);
  });

  it('says an image outside the project could not be shown in a chat that is no agent tab, or for a `..` path', () => {
    const view = render(card('/Users/me/wt/docs/arch.png'));
    expect(screen.getByText(/could not be shown/)).toBeInTheDocument();
    view.rerender(<GeneratedImageCard image={image('/Users/me/wt/../secret.png')} projectName="acme" projectPath="/tmp/acme" worktreeSessionId="s-1" />);
    expect(screen.getByText(/could not be shown/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });
});
