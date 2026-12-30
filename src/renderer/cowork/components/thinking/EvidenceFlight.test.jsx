// The panel's cards fly into the Sources footer as it folds away (ENG-6076).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({ host: { isWeb: false, openExternal: vi.fn(async () => {}) } }));

import { EVIDENCE_FOLD_DELAY_MS, EvidencePanel, FLY_STAGGER_MS, flyCardsToFooter } from './EvidencePanel';
import { SOURCES_FOOTER_OPEN_STORAGE_NAME, SourcesFooter } from './TurnSources';
import { parseWebSources } from '../../lib/webSources';

const EVENT = {
  route: 'direct', search_ms: 280,
  sources: [
    { n: 1, url: 'https://a.example/p', site: 'a.example', title: 'A', quote: 'Quote A.' },
    { n: 2, url: 'https://b.example/p', site: 'b.example', title: 'B', quote: 'Quote B.' },
  ],
};

let animate;
let reduced = false;
const rect = { left: 10, top: 20, width: 200, height: 80, right: 210, bottom: 100, x: 10, y: 20 };

beforeEach(() => {
  localStorage.clear();
  reduced = false;
  animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null }));
  Element.prototype.animate = animate;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(rect);
  window.matchMedia = vi.fn(() => ({ matches: reduced, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete Element.prototype.animate;
});

/* A finished turn as ChatView draws it: the panel above the answer, the
   footer below, in one .answer-turn. */
function Turn({ webSources, leaving = true }) {
  return (
    <div className="answer-turn">
      <EvidencePanel webSources={webSources} leaving={leaving} />
      <p>The answer [1].</p>
      <SourcesFooter webSources={webSources} content="The answer [1]." />
    </div>
  );
}
const copies = () => document.querySelectorAll('[data-evidence-flight]');

describe('flyCardsToFooter', () => {
  it("flies each card into its footer row, one after another, and the row fades in as it lands", () => {
    localStorage.setItem(SOURCES_FOOTER_OPEN_STORAGE_NAME, '1');
    const { container } = render(<Turn webSources={parseWebSources(EVENT)} leaving={false} />);
    const panel = container.querySelector('[data-testid="evidence-panel"]');
    const flight = flyCardsToFooter(panel);
    expect(copies()).toHaveLength(2);
    // The panel fades but keeps its height until the cards land.
    expect(panel.style.opacity).toBe('0');
    expect(flight.ms).toBe(400 + FLY_STAGGER_MS);
    expect([...copies()].every((c) => c.style.position === 'fixed' && c.getAttribute('aria-hidden') === 'true')).toBe(true);
    const flights = animate.mock.calls.filter(([frames]) => String(frames[1].transform).startsWith('translate'));
    expect(flights.map(([, opts]) => opts.delay)).toEqual([0, FLY_STAGGER_MS]);
    // Transforms and opacity only.
    expect(flights.every(([frames]) => frames.every((f) => Object.keys(f).every((k) => k === 'transform' || k === 'opacity')))).toBe(true);
    // Each row, then the footer's line, answers the landing.
    expect(animate.mock.calls.filter(([frames]) => frames[0].opacity === 0)).toHaveLength(2);
    flight.stop();
    expect(copies()).toHaveLength(0);
  });

  it("flies into the footer's line while the footer is shut", () => {
    const { container } = render(<Turn webSources={parseWebSources(EVENT)} leaving={false} />);
    const flight = flyCardsToFooter(container.querySelector('[data-testid="evidence-panel"]'));
    expect(copies()).toHaveLength(2);
    // No rows to fade in; the line pulses once.
    expect(animate.mock.calls.filter(([frames]) => frames[0].opacity === 0)).toHaveLength(0);
    expect(animate.mock.calls.filter(([frames]) => frames.length === 3)).toHaveLength(1);
    flight.stop();
  });

  it('does nothing with reduced motion', () => {
    reduced = true;
    const { container } = render(<Turn webSources={parseWebSources(EVENT)} leaving={false} />);
    expect(flyCardsToFooter(container.querySelector('[data-testid="evidence-panel"]'))).toBeNull();
    expect(copies()).toHaveLength(0);
    expect(animate).not.toHaveBeenCalled();
  });

  it('does nothing without a footer in the turn', () => {
    const { container } = render(<div className="answer-turn"><EvidencePanel webSources={parseWebSources(EVENT)} /></div>);
    expect(flyCardsToFooter(container.querySelector('[data-testid="evidence-panel"]'))).toBeNull();
  });
});

describe('the panel folding away', () => {
  it('starts the flight as it folds, closes once the cards land, and removes the copies if it unmounts mid-flight', () => {
    vi.useFakeTimers();
    const { unmount } = render(<Turn webSources={parseWebSources(EVENT)} />);
    expect(copies()).toHaveLength(0);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS + 10); });
    expect(copies()).toHaveLength(2);
    expect(screen.getByTestId('evidence-panel')).not.toHaveAttribute('data-leaving');
    act(() => { vi.advanceTimersByTime(400 + FLY_STAGGER_MS); });
    expect(screen.getByTestId('evidence-panel')).toHaveAttribute('data-leaving');
    unmount();
    expect(copies()).toHaveLength(0);
  });

  it('with reduced motion, just folds, on time', () => {
    vi.useFakeTimers();
    reduced = true;
    render(<Turn webSources={parseWebSources(EVENT)} />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS + 10); });
    expect(copies()).toHaveLength(0);
    // Reduced motion folds at once.
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
  });
});

describe('a resend of the sources (the icons arrived)', () => {
  const resend = (prev) => ({ ...parseWebSources({ ...EVENT, sources: EVENT.sources.map((s) => ({ ...s, icon: 'data:image/png;base64,iVBORw0KGgo=' })) }), turnKey: prev.turnKey });

  it('keeps the cards (no re-fade), the "+N more" expansion and the cited marks', () => {
    const five = { ...parseWebSources({ ...EVENT, sources: [...EVENT.sources, { n: 3, url: 'https://c.example', site: 'c' }, { n: 4, url: 'https://d.example', site: 'd' }] }), turnKey: {} };
    const { rerender } = render(<EvidencePanel webSources={five} cited={[1]} />);
    const first = screen.getAllByTestId('evidence-card')[0];
    fireEvent.click(screen.getByTestId('evidence-more'));
    rerender(<EvidencePanel webSources={{ ...five, sources: five.sources.map((s) => ({ ...s, icon: 'data:image/png;base64,iVBORw0KGgo=' })) }} cited={[1]} />);
    expect(screen.getAllByTestId('evidence-card')[0]).toBe(first);
    expect(screen.queryByTestId('evidence-more')).toBeNull();
    expect(first).toHaveAttribute('data-cited');
  });

  it('keeps a close made before it, on the finished message too', () => {
    const live = { ...parseWebSources(EVENT), turnKey: {} };
    const view = render(<EvidencePanel webSources={live} />);
    fireEvent.click(screen.getAllByRole('button')[0]);
    view.unmount();
    render(<EvidencePanel webSources={resend(live)} leaving />);
    expect(screen.getAllByRole('button')[0].getAttribute('aria-expanded')).toBe('false');
  });

  it('does not restart the fold', () => {
    vi.useFakeTimers();
    const live = { ...parseWebSources(EVENT), turnKey: {} };
    const { rerender } = render(<EvidencePanel webSources={live} leaving />);
    act(() => { vi.advanceTimersByTime(EVIDENCE_FOLD_DELAY_MS - 300); });
    rerender(<EvidencePanel webSources={resend(live)} leaving />);
    act(() => { vi.advanceTimersByTime(350); });
    expect(screen.getByTestId('evidence-panel')).toHaveAttribute('data-leaving');
  });
});
