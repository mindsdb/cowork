// The evidence panel in the chat (ENG-6076): above the answer for a turn with
// a web search, nowhere for a turn without one.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
    showItemInFolder: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';
import { addStepSources, parseStepSources, parseWebSources } from '../lib/webSources';

const EVENT = {
  query: 'when was the airplane invented',
  search_ms: 280,
  route: 'direct',
  sources: [
    { n: 1, url: 'https://airandspace.si.edu/wright', site: 'airandspace.si.edu', title: 'The Wright Brothers', quote: 'On December 17, 1903, the Wrights flew.' },
    { n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'The first powered flight.' },
  ],
};
/* Fresh per test: the panel keeps a turn's fold keyed by its sources object. */
let WEB;
const ANSWER = 'The Wright brothers flew on December 17, 1903 [1].';

const renderChat = (messages) => render(
  <ChatView
    task={{ id: 'conv-a', title: 'Airplane', status: 'idle', messages: [{ role: 'user', content: 'when was the airplane invented' }, ...messages] }}
    onSend={vi.fn()}
  />,
);

beforeEach(() => { localStorage.clear(); WEB = parseWebSources(EVENT); });

describe('evidence in the chat', () => {
  it('shows nothing for a turn without a web search, and leaves [n] as text', () => {
    const { container } = renderChat([{ role: 'assistant', id: 'a1', content: ANSWER }]);
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
    expect(screen.queryByTestId('sources-footer')).toBeNull();
    expect(screen.queryByTestId('citation-chip')).toBeNull();
    expect(container.textContent).toContain('1903 [1]');
  });

  it('ends a finished direct answer with the Sources footer, with its citations as chips', () => {
    renderChat([{ role: 'assistant', id: 'a1', content: ANSWER, webSources: WEB }]);
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
    const footer = screen.getByTestId('sources-footer');
    expect(footer.hasAttribute('data-open')).toBe(false);
    expect(footer.textContent).toContain('Sources · 1 cited · 1 more');
    expect(screen.getAllByTestId('citation-chip').map((c) => c.textContent)).toEqual(['1']);
    // Below the answer.
    const answer = screen.getByText(/The Wright brothers flew/);
    expect(answer.compareDocumentPosition(footer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the panel above a direct answer that just finished, while it folds away', () => {
    renderChat([{ role: 'assistant', id: 'a1', content: ANSWER, webSources: WEB, _justFinishedAt: Date.now() }]);
    expect(screen.getByTestId('evidence-panel')).toBeTruthy();
    expect(screen.getByTestId('sources-footer')).toBeTruthy();
  });

  it('shows the live turn open, before any answer text', () => {
    renderChat([{ role: '_streaming', content: '', steps: [], webSources: WEB, streamStatus: 'thinking', harness: 'cowork-direct' }]);
    const panel = screen.getByTestId('evidence-panel');
    expect(panel.hasAttribute('data-open')).toBe(true);
    expect(screen.getAllByTestId('evidence-card')).toHaveLength(2);
  });

  it("keeps an agent answer's [n] as text", () => {
    const { container } = renderChat([{ role: 'assistant', id: 'a1', content: ANSWER, webSources: { ...WEB, route: 'agent' } }]);
    expect(screen.getByTestId('sources-footer').textContent).toContain('Sources · 2 sources');
    expect(screen.queryByTestId('citation-chip')).toBeNull();
    expect(container.textContent).toContain('1903 [1]');
  });

  it('shows the searching line on the live turn until the sources arrive', () => {
    renderChat([{ role: '_streaming', content: '', steps: [], webSearching: { query: '' }, streamStatus: 'thinking', harness: 'cowork-direct' }]);
    expect(screen.getByTestId('evidence-searching').textContent).toBe('Searching the web…');
  });

  it("shows an agent step's sources under it while the agent works, and counts them when it is done", () => {
    const stepSources = addStepSources(null, parseStepSources({
      origin: 'agent_step', tool_use_id: 'toolu_1',
      sources: [{ n: 3, url: 'https://www.loc.gov/wright', site: 'loc.gov', title: 'Papers', quote: 'Letters and diaries.' }],
      cited_urls: ['https://www.loc.gov/wright'],
    }), 'tool:toolu_1');
    const cell = (status) => ({
      id: 'step-1', label: 'Read the papers', badge: 'Script', icon: 'code', status, startedAt: 1000, completedAt: status === 'completed' ? 6000 : null,
      data: { one_line_description: 'Read the papers', name: 'pad', code: 'x' }, _isScratchpad: true, _scratchpadTabId: 'pad', _toolUseId: 'toolu_1',
    });
    const live = renderChat([{ role: '_streaming', content: '', steps: [cell('in_progress')], webSources: { ...WEB, route: 'agent' }, stepSources, streamStatus: 'thinking', harness: 'anton', startedAt: 1000 }]);
    expect(screen.getAllByTestId('step-source-card').map((c) => c.textContent)).toEqual(['loc.gov“Letters and diaries.”']);
    live.unmount();
    renderChat([{ role: 'assistant', id: 'a2', content: 'Done.', steps: [cell('completed')], startedAt: 1000, endedAt: 6000, webSources: { ...WEB, route: 'agent' }, stepSources }]);
    expect(screen.getByTestId('thinking-source-count').textContent).toBe(' · 3 sources');
    expect(screen.getByTestId('sources-footer').textContent).toContain('Sources · 1 cited · 2 more');
  });
});

