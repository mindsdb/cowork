import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('../lib/clipboard', async (original) => ({ ...await original<object>(), copyText: vi.fn() }));

import { copyText } from '../lib/clipboard';
import { PromptBlock } from './PromptBlock';

const TEXT = '## Steps\n\n- Gather the numbers\n- Send them';

// happy-dom has no layout, so the text's height is given.
const tall = (height: number) => vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(height);

afterEach(() => vi.restoreAllMocks());

describe('PromptBlock', () => {
  it('renders the text as selectable markdown under its heading', () => {
    render(<PromptBlock title="Instructions" text={TEXT} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Instructions' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Steps' })).toBeInTheDocument();
    // The app turns selection off on <body>.
    expect(screen.getByTestId('prompt-text')).toHaveClass('select-text');
  });

  it('copies the whole text as written, even while it is cut short, and says so', async () => {
    tall(400);
    vi.mocked(copyText).mockResolvedValue(true);
    const user = userEvent.setup();
    render(<PromptBlock title="Instructions" text={TEXT} collapsible />);
    expect(screen.getByRole('button', { name: 'Show more' })).toHaveAttribute('aria-expanded', 'false');
    await user.click(screen.getByRole('button', { name: 'Copy: Instructions' }));
    expect(copyText).toHaveBeenCalledWith(TEXT);
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('says when it could not copy', async () => {
    vi.mocked(copyText).mockResolvedValue(false);
    const user = userEvent.setup();
    render(<PromptBlock title="Instructions" text={TEXT} />);
    await user.click(screen.getByRole('button', { name: 'Copy: Instructions' }));
    expect(await screen.findByRole('button', { name: 'Could not copy' })).toBeInTheDocument();
  });

  it('shows and hides the rest of long text only when it is collapsible', async () => {
    tall(400);
    const user = userEvent.setup();
    const { rerender } = render(<PromptBlock title="Instructions" text={TEXT} collapsible />);
    await user.click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    rerender(<PromptBlock title="Instructions" text={TEXT} />);
    expect(screen.queryByRole('button', { name: /^Show/ })).not.toBeInTheDocument();
  });

  it('shows the empty state in place of blank text, with nothing to copy', () => {
    render(<PromptBlock title="Instructions" text="  " empty="Nothing yet." />);
    expect(screen.getByText('Nothing yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
