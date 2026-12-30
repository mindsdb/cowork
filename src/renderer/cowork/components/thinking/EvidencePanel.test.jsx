import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({
  host: { isWeb: false, openExternal: vi.fn(async () => {}) },
}));

import {
  EVIDENCE_FOLD_DELAY_MS, EvidencePanel, IconStack, readEvidenceOpen, writeEvidenceOpen,
} from './EvidencePanel';
import { GENTLE_FOLD_MS } from '../../hooks/useFold';
import { parseWebSources } from '../../lib/webSources';
import { host } from '../../../platform/host';

const EVENT = {
  type: 'response.web_sources',
  query: 'when was the airplane invented',
  search_ms: 280,
  route: 'direct',
  sources: [
    { n: 1, url: 'https://airandspace.si.edu/wright', site: 'airandspace.si.edu', title: 'The Wright Brothers', quote: 'On December 17, 1903, Wilbur and Orville Wright made four brief flights.', published_date: null, icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' },
    { n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'The first powered, sustained and controlled airplane flight.', published_date: '2023-05-01' },
    { n: 3, url: 'https://www.britannica.com/x', site: 'britannica.com', title: 'Airplane history', quote: '', published_date: null, icon: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==' },
  ],
};
/* Fresh per test: the panel keeps a turn's choice keyed by its sources object. */
let WEB;

const header = () => screen.getAllByRole('button')[0];
const cards = () => screen.queryAllByTestId('evidence-card');

beforeEach(() => { localStorage.clear(); WEB = parseWebSources(EVENT); });
afterEach(() => { vi.useRealTimers(); });

describe('EvidencePanel', () => {
  it('renders nothing without sources or a search under way', () => {
    const { container } = render(<EvidencePanel webSources={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows every card open while the answer is written, with site, date and quote', () => {
    render(<EvidencePanel webSources={WEB} />);
    expect(header().textContent).toContain('Evidence · 3 sources');
    expect(cards()).toHaveLength(3);
    const nasa = cards()[1];
    expect(nasa.textContent).toContain('nasa.gov');
    expect(nasa.textContent).toContain('May 1, 2023');
    expect(nasa.textContent).toContain('“The first powered, sustained and controlled airplane flight.”');
    // No usable quote: the title stands in.
    expect(cards()[2].textContent).toContain('Airplane history');
  });

  it('marks a card cited as soon as the answer cites it', () => {
    const { rerender } = render(<EvidencePanel webSources={WEB} cited={[]} />);
    expect(screen.queryAllByTestId('evidence-cited')).toHaveLength(0);
    rerender(<EvidencePanel webSources={WEB} cited={[2]} />);
    expect(cards()[1].hasAttribute('data-cited')).toBe(true);
    expect(within(cards()[1]).getByTestId('evidence-cited').textContent).toContain('cited');
    expect(cards()[0].hasAttribute('data-cited')).toBe(false);
  });

  it('titles an agent turn "Found so far"', () => {
    render(<EvidencePanel webSources={{ ...WEB, route: 'agent' }} />);
    expect(header().textContent).toContain('Found so far');
  });

  it('folds away about a second after the turn ends, into the footer', () => {
    vi.useFakeTimers();
    render(<EvidencePanel webSources={WEB} leaving />);
    expect(cards()).toHaveLength(3);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS - 50); });
    expect(screen.getByTestId('evidence-panel').hasAttribute('data-leaving')).toBe(false);
    act(() => { vi.advanceTimersByTime(100); });
    expect(screen.getByTestId('evidence-panel').className).toContain('is-folded');
    act(() => { vi.advanceTimersByTime(GENTLE_FOLD_MS + 50); });
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
  });

  it('shows two cards on a wide screen, then "+N more" for the rest; a phone row keeps all', () => {
    const five = { ...WEB, sources: [...WEB.sources, { ...WEB.sources[0], n: 4 }, { ...WEB.sources[0], n: 5 }] };
    render(<EvidencePanel webSources={five} />);
    // All five stay in the DOM for the phone's swipe row; past two they hide from sm up.
    expect(cards()).toHaveLength(5);
    expect(cards().map((c) => c.className.includes('sm:hidden'))).toEqual([false, false, true, true, true]);
    const more = screen.getByTestId('evidence-more');
    expect(more.textContent).toBe('+3 more');
    expect(more.className).toContain('max-sm:hidden');
    fireEvent.click(more);
    expect(cards().some((c) => c.className.includes('sm:hidden'))).toBe(false);
    expect(screen.queryByTestId('evidence-more')).toBeNull();
  });

  it('dims a source held back from the agent and says so', () => {
    render(<EvidencePanel webSources={{ ...WEB, sources: WEB.sources.map((s) => (s.n === 3 ? { ...s, flagged: true } : s)) }} />);
    expect(cards()[2]).toHaveAttribute('data-flagged');
    expect(cards()[2].className).toContain('opacity-55');
    expect(within(cards()[2]).getByTestId('source-flagged').textContent).toBe('Hidden from the agent');
    expect(cards()[0]).not.toHaveAttribute('data-flagged');
  });

  it('has no "+N more" with two cards or fewer', () => {
    render(<EvidencePanel webSources={{ ...WEB, sources: WEB.sources.slice(0, 2) }} />);
    expect(screen.queryByTestId('evidence-more')).toBeNull();
  });

  it('opens and closes with one click while the answer is written', () => {
    render(<EvidencePanel webSources={WEB} />);
    fireEvent.click(header());
    expect(header().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(header());
    expect(header().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens the page through the host when a card is clicked', () => {
    render(<EvidencePanel webSources={WEB} />);
    const card = cards()[0];
    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toContain('noopener');
    fireEvent.click(card);
    expect(host.openExternal).toHaveBeenCalledWith('https://airandspace.si.edu/wright');
  });

  it("shows the icon the server sent, and the globe for a source without one; never fetches a site's favicon", () => {
    render(<EvidencePanel webSources={WEB} />);
    expect(cards()[0].querySelector('img').getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
    expect(cards()[1].querySelector('img')).toBeNull();
    expect(within(cards()[1]).getByTestId('source-icon-globe')).toBeTruthy();
    expect(document.querySelector('img[src*="favicon.ico"]')).toBeNull();
  });

  it('falls back to the globe when an icon fails to decode, or decodes empty', () => {
    render(<EvidencePanel webSources={WEB} />);
    fireEvent.error(cards()[0].querySelector('img'));
    expect(cards()[0].querySelector('img')).toBeNull();
    expect(within(cards()[0]).getByTestId('source-icon-globe')).toBeTruthy();
    const empty = cards()[2].querySelector('img');
    Object.defineProperty(empty, 'naturalWidth', { value: 0 });
    fireEvent.load(empty);
    expect(cards()[2].querySelector('img')).toBeNull();
  });

});

describe('across a turn', () => {
  it('keeps a close made while the answer streamed when the finished message takes over', () => {
    const live = render(<EvidencePanel webSources={WEB} />);
    fireEvent.click(header());
    live.unmount();
    render(<EvidencePanel webSources={WEB} leaving />);
    expect(header().getAttribute('aria-expanded')).toBe('false');
  });

  it('does not come back on a finished message once it folded away', () => {
    vi.useFakeTimers();
    const first = render(<EvidencePanel webSources={WEB} leaving />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS + GENTLE_FOLD_MS + 100); });
    first.unmount();
    render(<EvidencePanel webSources={WEB} leaving />);
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
  });
});

describe('IconStack', () => {
  it("stacks the cited sources' icons, at most three, else the first three", () => {
    const many = [...WEB.sources, { ...WEB.sources[0], n: 4 }, { ...WEB.sources[0], n: 5 }];
    const { rerender } = render(<IconStack sources={many} cited={new Set([3, 2])} />);
    const stack = () => screen.getByTestId('evidence-icon-stack');
    // Cited 2 (no icon: globe) and 3 (its icon), in order.
    expect(stack().children).toHaveLength(2);
    expect(within(stack().children[0]).getByTestId('source-icon-globe')).toBeTruthy();
    expect(stack().children[1].querySelector('img')).not.toBeNull();
    rerender(<IconStack sources={many} cited={new Set()} />);
    expect(stack().children).toHaveLength(3);
  });
});

describe('searching', () => {
  it('shows the searching line until the sources arrive', () => {
    const { rerender } = render(<EvidencePanel webSources={null} searching={{ query: 'weather in SF today' }} />);
    expect(screen.getByTestId('evidence-searching').textContent).toBe('Searching the web for “weather in SF today”…');
    rerender(<EvidencePanel webSources={WEB} searching={null} />);
    expect(screen.queryByTestId('evidence-searching')).toBeNull();
    expect(cards()).toHaveLength(3);
  });

  it('says only that it is searching when the step names no query', () => {
    render(<EvidencePanel webSources={null} searching={{ query: '' }} />);
    expect(screen.getByTestId('evidence-searching').textContent).toBe('Searching the web…');
  });
});

describe('the saved choice', () => {
  it('reads back what was written, and nothing before a choice', () => {
    expect(readEvidenceOpen()).toBeNull();
    writeEvidenceOpen(true);
    expect(readEvidenceOpen()).toBe(true);
    writeEvidenceOpen(false);
    expect(readEvidenceOpen()).toBe(false);
  });

  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readEvidenceOpen(broken)).toBeNull();
    expect(() => writeEvidenceOpen(true, broken)).not.toThrow();
  });
});
