import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const widgetWindow = vi.fn<(...args: unknown[]) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
vi.mock('../platform/host', () => ({ widgetWindow: (...a: unknown[]) => widgetWindow(...a) }));
vi.mock('../cowork/components/artifact/ArtifactInlinePreview', () => ({
  ArtifactInlinePreview: ({ maxHeight }: { maxHeight: number }) => <div data-testid="frame" data-max={maxHeight} />,
}));

const { default: ArtifactWidget } = await import('./ArtifactWidget');
const card = { title: 'Weekly numbers', artifact: { path: '/w/weekly.html' } };

beforeEach(() => widgetWindow.mockClear());

describe('a floating widget\'s header (ENG-5836, the owner\'s feedback)', () => {
  it('is a HUD strip: the title in small caps, then icon-only buttons with tooltips and names (ask, open, close)', async () => {
    render(<ArtifactWidget card={card} />);
    const header = screen.getByTestId('widget-header');
    expect(header).toHaveClass('aw-header');
    expect(screen.getByRole('heading', { name: 'Weekly numbers' })).toHaveAttribute('title', 'Weekly numbers');
    for (const name of ['Ask about this', 'Open in Cowork', 'Close']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('title', name);
      expect(button).toHaveTextContent('');
    }
    expect(screen.getByText('Weekly numbers')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(widgetWindow).toHaveBeenCalledWith('close');
    await userEvent.click(screen.getByRole('button', { name: 'Open in Cowork' }));
    expect(widgetWindow).toHaveBeenCalledWith('open');
  });

  it('"Ask about this" opens a field; what is typed goes to main, which routes it', async () => {
    render(<ArtifactWidget card={card} />);
    await userEvent.click(screen.getByRole('button', { name: 'Ask about this' }));
    const field = screen.getByRole('textbox', { name: 'Ask about this' });
    expect(field).toHaveFocus();
    await userEvent.type(field, 'which number dropped most?{Enter}');
    expect(widgetWindow).toHaveBeenCalledWith('ask', { text: 'which number dropped most?' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('the ask row: "Ask anything…", a send icon, Escape closes it; the ask button shows it is open', async () => {
    render(<ArtifactWidget card={card} />);
    const toggle = screen.getByRole('button', { name: 'Ask about this' });
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByPlaceholderText('Ask anything…')).toHaveFocus();
    await userEvent.type(screen.getByRole('textbox'), 'why{Escape}');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(widgetWindow).not.toHaveBeenCalledWith('ask', expect.anything());
    await userEvent.click(toggle);
    await userEvent.type(screen.getByRole('textbox'), 'what changed?');
    await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(widgetWindow).toHaveBeenCalledWith('ask', { text: 'what changed?' });
  });

  it('lets the frame grow past the chat\'s limit: the window fits itself to it', () => {
    render(<ArtifactWidget card={card} />);
    expect(Number(screen.getByTestId('frame').dataset.max)).toBeGreaterThan(640);
  });
});
