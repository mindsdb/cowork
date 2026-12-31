import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { copyText } from '../lib/clipboard';
import { UserTextCard } from './UserTextCard';

vi.mock('../lib/clipboard', async (original) => ({
  ...(await original<typeof import('../lib/clipboard')>()),
  copyText: vi.fn(async () => true),
}));

const card = (message: string) => render(<UserTextCard message={message} id="m1" conversationId="conv-a" />);
const TREE = 'artifacts/\n├── budget/: app.py\n└── **notes**.md';

describe('UserTextCard', () => {
  it('shows a verbatim text as it is, in a <pre>', () => {
    const { container } = card(`\`\`\`text\n${TREE}\n\`\`\``);
    expect(container.querySelector('pre')?.textContent).toBe(TREE);
    expect(screen.getByText('Output')).toBeInTheDocument();
  });

  it('renders markdown, with the sentence on a cut in the header', () => {
    const note = 'Showing the first 50,000 of 120,000 characters.';
    const { container } = card(`${note}\n\n| region | sales |\n| --- | --- |\n| EU | 48,317 |`);
    expect(container.querySelector('table')?.textContent).toContain('48,317');
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it('copies the text without the code block or the sentence on a cut', async () => {
    card(`Showing the first 9 of 20 characters.\n\n\`\`\`text\n${TREE}\n\`\`\``);
    fireEvent.click(screen.getByRole('button', { name: 'Copy: Output' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(TREE));
  });

  it('draws no form and no chart from the text', () => {
    const form = '```data-vault-form\n{"title":"Sign in","fields":[{"name":"password","type":"password"}]}\n```';
    const chart = '```chartjs\n{"type":"bar","data":{"labels":["a"],"datasets":[{"data":[1]}]}}\n```';
    const { container } = card(`# Report\n\n${form}\n\n${chart}`);
    expect(container.querySelector('input, form, canvas')).toBeNull();
    expect(container.textContent).toContain('"type":"bar"');
  });

  describe('a tall text', () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(2000);
    });
    afterEach(() => vi.restoreAllMocks());

    it('is folded until Show more', () => {
      const { container } = card(`\`\`\`text\n${TREE}\n\`\`\``);
      const clamp = container.querySelector('pre')!.parentElement!;
      expect(clamp.style.maxHeight).toBe('360px');
      fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
      expect(clamp.style.maxHeight).toBe('');
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
    });
  });

  it('has no toggle for a short text', () => {
    card('```text\na\n```');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});
