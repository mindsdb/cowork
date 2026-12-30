// The turn's sources after the answer, and under the steps that found them
// (ENG-6076, CONTRACT 5).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../../platform/host', () => ({ host: { isWeb: false, getApiOrigin: () => 'http://localhost:1', openExternal: vi.fn(async () => {}) } }));

import { SOURCES_FOOTER_OPEN_STORAGE_NAME, SourcesFooter, StepSourceCards, TurnSourcesProvider, readSourcesFooterOpen, writeSourcesFooterOpen } from './TurnSources';
import { ThinkingBlock } from './ThinkingBlock';
import { addStepSources, parseStepSources, parseWebSources } from '../../lib/webSources';
import { host } from '../../../platform/host';

const src = (n, host, extra = {}) => ({ n, url: `https://${host}/page-${n}`, site: host, title: `Title ${n}`, quote: `Quote ${n}.`, ...extra });
const DIRECT = () => parseWebSources({ route: 'direct', search_ms: 300, sources: [src(1, 'weather.gov'), src(2, 'accuweather.com')] });
const steps = (updates) => updates.reduce(
  (acc, [event, key]) => addStepSources(acc, parseStepSources({ origin: 'agent_step', ...event }), key),
  null,
);
const AGENT_STEPS = () => steps([
  [{ tool_use_id: 'toolu_1', sources: [src(1, 'nasa.gov'), src(2, 'britannica.com'), src(3, 'wikipedia.org')] }, 'tool:toolu_1'],
  [{ tool_use_id: 'toolu_2', sources: [src(4, 'loc.gov')], cited_urls: ['https://nasa.gov/page-1'] }, 'tool:toolu_2'],
]);

const footerLine = () => within(screen.getByTestId('sources-footer')).getAllByRole('button')[0];

beforeEach(() => { localStorage.clear(); });

describe('SourcesFooter', () => {
  it('splits a direct answer into the sources its [n] chips cite and the rest', () => {
    render(<SourcesFooter webSources={DIRECT()} content="Sunny today [2]." />);
    expect(footerLine().textContent).toContain('Sources · 1 cited · 1 more');
    fireEvent.click(footerLine());
    const cited = screen.getAllByTestId('footer-cited');
    expect(cited).toHaveLength(1);
    expect(cited[0].textContent).toContain('2');
    expect(cited[0].textContent).toContain('accuweather.com');
    expect(cited[0].textContent).toContain('Title 2');
    expect(cited[0].textContent).toContain('Quote 2.');
    expect(screen.getByText('Also consulted')).toBeTruthy();
    expect(screen.getAllByTestId('footer-consulted').map((r) => r.textContent)).toEqual(['weather.govTitle 1']);
  });

  it("counts an agent turn's source cited when an update cited its URL, or the answer links to it or its site", () => {
    render(<SourcesFooter stepSources={AGENT_STEPS()} content="See the [Library of Congress](https://www.loc.gov/other) papers." />);
    // nasa.gov (cited_urls) and loc.gov (a link to the same site).
    expect(footerLine().textContent).toContain('Sources · 2 cited · 2 more');
    fireEvent.click(footerLine());
    // Numbered 1, 2 in the order first cited (nasa.gov in an update, then the
    // answer's link), not by the turn-wide n.
    expect(screen.getAllByTestId('footer-cited').map((r) => r.textContent.match(/^\d+/)[0])).toEqual(['1', '2']);
    expect(screen.getAllByTestId('footer-cited').map((r) => r.textContent)).toEqual([
      expect.stringContaining('nasa.gov'), expect.stringContaining('loc.gov'),
    ]);
  });

  it("numbers an agent turn's cited sources by first citation, gaps in the turn-wide n closed", () => {
    localStorage.setItem(SOURCES_FOOTER_OPEN_STORAGE_NAME, '1');
    const later = steps([
      [{ tool_use_id: 't1', sources: [src(3, 'nasa.gov'), src(9, 'loc.gov')], cited_urls: ['https://loc.gov/page-9'] }, 'tool:t1'],
    ]);
    render(<SourcesFooter stepSources={later} content="See https://nasa.gov/page-3." />);
    expect(screen.getAllByTestId('footer-cited').map((r) => [r.textContent.match(/^\d+/)[0], r.textContent.includes('loc.gov')])).toEqual([
      ['1', true], ['2', false],
    ]);
  });

  it("keeps a direct answer's turn-wide n, to match its chips", () => {
    localStorage.setItem(SOURCES_FOOTER_OPEN_STORAGE_NAME, '1');
    const direct = parseWebSources({ route: 'direct', sources: [src(1, 'a.example'), src(2, 'b.example'), src(3, 'c.example')] });
    render(<SourcesFooter webSources={direct} content="Per [3] and [1]." />);
    expect(screen.getAllByTestId('footer-cited').map((r) => r.textContent.match(/^\d+/)[0])).toEqual(['1', '3']);
  });

  it('ignores [n] in an agent answer', () => {
    const pre = parseWebSources({ route: 'agent', sources: [src(5, 'weather.gov'), src(6, 'accuweather.com')] });
    render(<SourcesFooter stepSources={AGENT_STEPS()} webSources={pre} content="Per [2] and [5]." />);
    // Only nasa.gov, from cited_urls.
    expect(footerLine().textContent).toContain('Sources · 1 cited · 5 more');
  });

  it('lists everything as consulted when nothing was cited', () => {
    render(<SourcesFooter webSources={DIRECT()} content="Sunny today." />);
    expect(footerLine().textContent).toContain('Sources · 2 sources');
    fireEvent.click(footerLine());
    expect(screen.queryByText('Also consulted')).toBeNull();
    expect(screen.getAllByTestId('footer-consulted')).toHaveLength(2);
  });

  it('remembers open or closed on this device', () => {
    const { unmount } = render(<SourcesFooter webSources={DIRECT()} content="" />);
    expect(footerLine().getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(footerLine());
    expect(localStorage.getItem(SOURCES_FOOTER_OPEN_STORAGE_NAME)).toBe('1');
    unmount();
    render(<SourcesFooter webSources={DIRECT()} content="" />);
    expect(footerLine().getAttribute('aria-expanded')).toBe('true');
  });

  it('opens a source in a new tab through the host', () => {
    localStorage.setItem(SOURCES_FOOTER_OPEN_STORAGE_NAME, '1');
    render(<SourcesFooter webSources={DIRECT()} content="[1]" />);
    const row = screen.getAllByTestId('footer-cited')[0];
    expect(row.getAttribute('target')).toBe('_blank');
    expect(row.getAttribute('rel')).toContain('noopener');
    fireEvent.click(row);
    expect(host.openExternal).toHaveBeenCalledWith('https://weather.gov/page-1');
  });
});

describe('the steps list', () => {
  const step = (id, toolUseId, status = 'completed') => ({
    id, label: `Step ${id}`, badge: 'Script', icon: 'code', status, startedAt: 1000, completedAt: status === 'completed' ? 42_000 : null,
    _isScratchpad: true, _toolUseId: toolUseId,
  });

  it('shows two of a step\'s sources, then +N that shows the rest', () => {
    render(
      <TurnSourcesProvider stepSources={AGENT_STEPS()}>
        <StepSourceCards step={step('s1', 'toolu_1')} />
      </TurnSourcesProvider>,
    );
    expect(screen.getAllByTestId('step-source-card').map((c) => c.textContent)).toEqual([
      'nasa.gov“Quote 1.”', 'britannica.com“Quote 2.”',
    ]);
    fireEvent.click(screen.getByRole('button', { name: '+1' }));
    expect(screen.getAllByTestId('step-source-card')).toHaveLength(3);
  });

  it('shows nothing under a step that found nothing', () => {
    const { container } = render(
      <TurnSourcesProvider stepSources={AGENT_STEPS()}>
        <StepSourceCards step={step('s9', 'toolu_9')} />
      </TurnSourcesProvider>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('adds the count to the finished line: "Worked for 41s · 4 sources"', () => {
    render(
      <TurnSourcesProvider stepSources={AGENT_STEPS()}>
        <ThinkingBlock steps={[step('s1', 'toolu_1'), step('s2', 'toolu_2')]} startedAt={1000} endedAt={42_000} />
      </TurnSourcesProvider>,
    );
    expect(screen.getAllByRole('button')[0].textContent).toBe('Worked for 41s · 4 sources');
  });

  it('counts the pre-search sources too, and adds nothing to a turn without sources', () => {
    const { rerender } = render(
      <TurnSourcesProvider webSources={DIRECT()} stepSources={AGENT_STEPS()}>
        <ThinkingBlock steps={[step('s1', 'toolu_1')]} startedAt={1000} endedAt={42_000} />
      </TurnSourcesProvider>,
    );
    // Pre-search 1–2 and steps 1–4 share numbers turn-wide: 4 in all.
    expect(screen.getAllByRole('button')[0].textContent).toContain('· 4 sources');
    rerender(<ThinkingBlock steps={[step('s1', 'toolu_1')]} startedAt={1000} endedAt={42_000} />);
    expect(screen.queryByTestId('thinking-source-count')).toBeNull();
  });
});

describe("the footer's saved choice", () => {
  it('keeps the storage key it had, so a saved choice carries over', () => {
    expect(SOURCES_FOOTER_OPEN_STORAGE_NAME).toBe('cowork.evidence.open');
  });

  it('reads back what was written, and nothing before a choice', () => {
    expect(readSourcesFooterOpen()).toBeNull();
    writeSourcesFooterOpen(true);
    expect(readSourcesFooterOpen()).toBe(true);
    writeSourcesFooterOpen(false);
    expect(readSourcesFooterOpen()).toBe(false);
  });

  it('survives storage that throws', () => {
    const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readSourcesFooterOpen(broken)).toBeNull();
    expect(() => writeSourcesFooterOpen(true, broken)).not.toThrow();
  });
});
