// [n] in an answer that rests on a web search (ENG-6076): a chip for each
// number that names a source, with the source's quote on hover or tap.
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({
  host: { isWeb: false, getApiOrigin: () => 'http://localhost:1', openExternal: vi.fn(async () => {}) },
}));

import { MarkdownContent } from './MarkdownContent';
import { parseWebSources } from '../../lib/webSources';
import { host } from '../../../platform/host';

const SOURCES = parseWebSources({
  sources: [
    { n: 1, url: 'https://airandspace.si.edu/wright', site: 'airandspace.si.edu', title: 'The Wright Brothers', quote: 'On December 17, 1903, the Wrights flew.' },
    { n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'The first powered flight.' },
  ],
}).sources;

const ANSWER = 'The first flight was in 1903 [1][2], not [7]. See `list[1]` and [the page](https://example.com/[1]).';

describe('citations', () => {
  it('turns each [n] that names a source into a chip', () => {
    render(<MarkdownContent text={ANSWER} isAssistant webSources={SOURCES} />);
    const chips = screen.getAllByTestId('citation-chip');
    expect(chips.map((c) => c.textContent)).toEqual(['1', '2']);
    expect(chips[0].getAttribute('aria-label')).toBe('Source 1: airandspace.si.edu');
  });

  it('leaves a number with no source, code and links as written', () => {
    const { container } = render(<MarkdownContent text={ANSWER} isAssistant webSources={SOURCES} />);
    expect(container.textContent).toContain('not [7]');
    expect(container.querySelector('code').textContent).toBe('list[1]');
    expect(container.querySelector('a').querySelector('[data-testid="citation-chip"]')).toBeNull();
  });

  it('renders [n] as text for a turn without web sources', () => {
    const { container } = render(<MarkdownContent text={ANSWER} isAssistant />);
    expect(screen.queryByTestId('citation-chip')).toBeNull();
    expect(container.textContent).toContain('1903 [1][2]');
  });

  it("shows the source's quote, site and a link when tapped", () => {
    render(<MarkdownContent text={ANSWER} isAssistant webSources={SOURCES} />);
    fireEvent.click(screen.getAllByTestId('citation-chip')[1]);
    const popover = screen.getByTestId('citation-popover');
    expect(popover.textContent).toContain('nasa.gov');
    expect(popover.textContent).toContain('“The first powered flight.”');
    const open = screen.getByRole('link', { name: /Open/ });
    expect(open.getAttribute('target')).toBe('_blank');
    expect(open.getAttribute('rel')).toContain('noopener');
    fireEvent.click(open);
    expect(host.openExternal).toHaveBeenCalledWith('https://www.nasa.gov/wright');
    expect(screen.queryByTestId('citation-popover')).toBeNull();
  });

  it('shows the quote while a mouse rests on the chip', () => {
    vi.useFakeTimers();
    try {
      render(<MarkdownContent text={ANSWER} isAssistant webSources={SOURCES} />);
      const chip = screen.getAllByTestId('citation-chip')[0];
      fireEvent.pointerEnter(chip, { pointerType: 'mouse' });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.getByTestId('citation-popover').textContent).toContain('airandspace.si.edu');
      fireEvent.pointerLeave(chip, { pointerType: 'mouse' });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(screen.queryByTestId('citation-popover')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives a source held back from the agent no chip', () => {
    const sources = SOURCES.map((s) => (s.n === 2 ? { ...s, flagged: true } : s));
    const { container } = render(<MarkdownContent text="First [1], second [2]." isAssistant webSources={sources} />);
    expect(screen.getAllByTestId('citation-chip').map((c) => c.textContent)).toEqual(['1']);
    expect(container.textContent).toContain('second [2]');
  });
});

