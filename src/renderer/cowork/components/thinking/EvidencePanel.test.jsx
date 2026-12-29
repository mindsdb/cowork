import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({
  host: { isWeb: false, openExternal: vi.fn(async () => {}) },
}));

import {
  EVIDENCE_FOLD_DELAY_MS, EVIDENCE_OPEN_KEY, EvidencePanel, evidencePhase, readEvidenceOpen, writeEvidenceOpen,
} from './EvidencePanel';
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

describe('evidencePhase', () => {
  it('stays open while a direct answer is written', () => {
    expect(evidencePhase({ live: true, answering: true, justFinished: false, route: 'direct' })).toBe('open');
  });

  it("folds an agent turn's panel once its final answer starts", () => {
    expect(evidencePhase({ live: true, answering: false, justFinished: false, route: 'agent' })).toBe('open');
    expect(evidencePhase({ live: true, answering: true, justFinished: false, route: 'agent' })).toBe('folding');
  });

  it('folds a turn that just finished, and starts older turns folded', () => {
    expect(evidencePhase({ live: false, answering: true, justFinished: true, route: 'direct' })).toBe('folding');
    expect(evidencePhase({ live: false, answering: true, justFinished: false, route: 'direct' })).toBe('folded');
    expect(evidencePhase({ live: false, answering: true, justFinished: true, route: 'agent' })).toBe('folding');
  });
});

describe('EvidencePanel', () => {
  it('renders nothing without sources', () => {
    const { container } = render(<EvidencePanel webSources={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows every card open while the answer is written, with site, date and quote', () => {
    render(<EvidencePanel webSources={WEB} phase="open" />);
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
    const { rerender } = render(<EvidencePanel webSources={WEB} phase="open" cited={[]} />);
    expect(screen.queryAllByTestId('evidence-cited')).toHaveLength(0);
    rerender(<EvidencePanel webSources={WEB} phase="open" cited={[2]} />);
    expect(cards()[1].hasAttribute('data-cited')).toBe(true);
    expect(within(cards()[1]).getByTestId('evidence-cited').textContent).toContain('cited');
    expect(cards()[0].hasAttribute('data-cited')).toBe(false);
  });

  it('titles an agent turn "Found so far"', () => {
    render(<EvidencePanel webSources={{ ...WEB, route: 'agent' }} phase="open" />);
    expect(header().textContent).toContain('Found so far');
  });

  it('folds about a second after the answer is done, into one line', () => {
    vi.useFakeTimers();
    render(<EvidencePanel webSources={WEB} phase="folding" cited={[1, 2]} complete />);
    expect(cards()).toHaveLength(3);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS - 50); });
    expect(header().getAttribute('aria-expanded')).toBe('true');
    act(() => { vi.advanceTimersByTime(100); });
    expect(header().getAttribute('aria-expanded')).toBe('false');
    expect(header().textContent).toContain('Evidence · 2 cited of 3');
    expect(header().textContent).toContain('280ms');
  });

  it('starts folded on an older turn and opens with one click, sorting uncited cards last', () => {
    render(<EvidencePanel webSources={WEB} phase="folded" cited={[3]} complete />);
    expect(cards()).toHaveLength(0);
    fireEvent.click(header());
    expect(header().getAttribute('aria-expanded')).toBe('true');
    expect(cards().map((c) => c.textContent.match(/\[(\d)\]/)[1])).toEqual(['3', '1', '2']);
    expect(cards()[1].className).toContain('opacity-55');
    expect(cards()[0].className).not.toContain('opacity-55');
  });

  it('remembers the last choice on this device', () => {
    render(<EvidencePanel webSources={WEB} phase="folded" complete />);
    fireEvent.click(header());
    expect(localStorage.getItem(EVIDENCE_OPEN_KEY)).toBe('1');
    fireEvent.click(header());
    expect(localStorage.getItem(EVIDENCE_OPEN_KEY)).toBe('0');
  });

  it('stays open after the answer for someone who left it open', () => {
    vi.useFakeTimers();
    localStorage.setItem(EVIDENCE_OPEN_KEY, '1');
    render(<EvidencePanel webSources={WEB} phase="folding" complete />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS * 3); });
    expect(header().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens the page through the host when a card is clicked', () => {
    render(<EvidencePanel webSources={WEB} phase="open" />);
    const card = cards()[0];
    expect(card.getAttribute('target')).toBe('_blank');
    expect(card.getAttribute('rel')).toContain('noopener');
    fireEvent.click(card);
    expect(host.openExternal).toHaveBeenCalledWith('https://airandspace.si.edu/wright');
  });

  it("shows the icon the server sent, and the globe for a source without one; never fetches a site's favicon", () => {
    render(<EvidencePanel webSources={WEB} phase="open" />);
    expect(cards()[0].querySelector('img').getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');
    expect(cards()[1].querySelector('img')).toBeNull();
    expect(within(cards()[1]).getByTestId('source-icon-globe')).toBeTruthy();
    expect(document.querySelector('img[src*="favicon.ico"]')).toBeNull();
  });

  it('falls back to the globe when an icon fails to decode, or decodes empty', () => {
    render(<EvidencePanel webSources={WEB} phase="open" />);
    fireEvent.error(cards()[0].querySelector('img'));
    expect(cards()[0].querySelector('img')).toBeNull();
    expect(within(cards()[0]).getByTestId('source-icon-globe')).toBeTruthy();
    const empty = cards()[2].querySelector('img');
    Object.defineProperty(empty, 'naturalWidth', { value: 0 });
    fireEvent.load(empty);
    expect(cards()[2].querySelector('img')).toBeNull();
  });

  it('stacks the cited sources\' icons on the folded line, at most three', () => {
    const many = { ...WEB, sources: [...WEB.sources, { ...WEB.sources[0], n: 4 }, { ...WEB.sources[0], n: 5 }] };
    const { rerender } = render(<EvidencePanel webSources={many} phase="folded" cited={[3, 2]} complete />);
    const stack = () => screen.getByTestId('evidence-icon-stack');
    // Cited 2 (no icon: globe) and 3 (its icon), in order.
    expect(stack().children).toHaveLength(2);
    expect(within(stack().children[0]).getByTestId('source-icon-globe')).toBeTruthy();
    expect(stack().children[1].querySelector('img')).not.toBeNull();
    rerender(<EvidencePanel webSources={many} phase="folded" cited={[]} complete />);
    expect(stack().children).toHaveLength(3);
  });
});

describe('across a turn', () => {
  it("unfolds an agent turn whose answer went back to narration", () => {
    vi.useFakeTimers();
    const agent = { ...WEB, route: 'agent' };
    const { rerender } = render(<EvidencePanel webSources={agent} phase="folding" />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS + 10); });
    expect(header().getAttribute('aria-expanded')).toBe('false');
    rerender(<EvidencePanel webSources={agent} phase="open" />);
    expect(header().getAttribute('aria-expanded')).toBe('true');
    expect(header().textContent).toContain('Found so far');
  });

  it("doesn't fold when the answer reverts before the timer fires", () => {
    vi.useFakeTimers();
    const agent = { ...WEB, route: 'agent' };
    const { rerender } = render(<EvidencePanel webSources={agent} phase="folding" />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS / 2); });
    rerender(<EvidencePanel webSources={agent} phase="open" />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS * 2); });
    expect(header().getAttribute('aria-expanded')).toBe('true');
  });

  it('keeps a close made while the answer streamed when the finished message takes over', () => {
    vi.useFakeTimers();
    const live = render(<EvidencePanel webSources={WEB} phase="open" />);
    fireEvent.click(header());
    expect(header().getAttribute('aria-expanded')).toBe('false');
    live.unmount();
    render(<EvidencePanel webSources={WEB} phase="folding" complete />);
    expect(header().getAttribute('aria-expanded')).toBe('false');
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS * 2); });
    expect(header().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps an open made while the answer streamed, past the fold', () => {
    vi.useFakeTimers();
    const live = render(<EvidencePanel webSources={WEB} phase="folded" />);
    fireEvent.click(header());
    live.unmount();
    localStorage.clear();
    render(<EvidencePanel webSources={WEB} phase="folding" complete />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS * 2); });
    expect(header().getAttribute('aria-expanded')).toBe('true');
  });

  it("starts the finished message folded when the live panel already folded (an agent turn)", () => {
    vi.useFakeTimers();
    const agent = { ...WEB, route: 'agent' };
    const live = render(<EvidencePanel webSources={agent} phase="folding" />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS + 10); });
    live.unmount();
    render(<EvidencePanel webSources={agent} phase="folding" complete />);
    expect(header().getAttribute('aria-expanded')).toBe('false');
  });

  it('folds a finished answer at once for someone who last closed the panel', () => {
    localStorage.setItem(EVIDENCE_OPEN_KEY, '0');
    render(<EvidencePanel webSources={WEB} phase="folding" complete />);
    expect(header().getAttribute('aria-expanded')).toBe('false');
  });
});

describe('searching', () => {
  it('shows the searching line until the sources arrive', () => {
    const { rerender } = render(<EvidencePanel webSources={null} searching={{ query: 'weather in SF today' }} />);
    expect(screen.getByTestId('evidence-searching').textContent).toBe('Searching the web for “weather in SF today”…');
    rerender(<EvidencePanel webSources={WEB} searching={null} phase="open" />);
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
