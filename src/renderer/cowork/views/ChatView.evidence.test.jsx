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
import { parseWebSources } from '../lib/webSources';

const WEB = parseWebSources({
  query: 'when was the airplane invented',
  search_ms: 280,
  route: 'direct',
  sources: [
    { n: 1, url: 'https://airandspace.si.edu/wright', site: 'airandspace.si.edu', title: 'The Wright Brothers', quote: 'On December 17, 1903, the Wrights flew.' },
    { n: 2, url: 'https://www.nasa.gov/wright', site: 'nasa.gov', title: 'Wright Flyer', quote: 'The first powered flight.' },
  ],
});
const ANSWER = 'The Wright brothers flew on December 17, 1903 [1].';

const renderChat = (messages) => render(
  <ChatView
    task={{ id: 'conv-a', title: 'Airplane', status: 'idle', messages: [{ role: 'user', content: 'when was the airplane invented' }, ...messages] }}
    onSend={vi.fn()}
  />,
);

beforeEach(() => { localStorage.clear(); });

describe('evidence in the chat', () => {
  it('shows nothing for a turn without a web search, and leaves [n] as text', () => {
    const { container } = renderChat([{ role: 'assistant', id: 'a1', content: ANSWER }]);
    expect(screen.queryByTestId('evidence-panel')).toBeNull();
    expect(screen.queryByTestId('citation-chip')).toBeNull();
    expect(container.textContent).toContain('1903 [1]');
  });

  it('shows a finished turn folded above its answer, with its citations as chips', () => {
    renderChat([{ role: 'assistant', id: 'a1', content: ANSWER, webSources: WEB }]);
    const panel = screen.getByTestId('evidence-panel');
    expect(panel.hasAttribute('data-open')).toBe(false);
    expect(panel.textContent).toContain('Evidence · 1 cited of 2');
    expect(screen.getAllByTestId('citation-chip').map((c) => c.textContent)).toEqual(['1']);
    // Above the answer.
    const answer = screen.getByText(/The Wright brothers flew/);
    expect(panel.compareDocumentPosition(answer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the live turn open, before any answer text', () => {
    renderChat([{ role: '_streaming', content: '', steps: [], webSources: WEB, streamStatus: 'thinking', harness: 'cowork-direct' }]);
    const panel = screen.getByTestId('evidence-panel');
    expect(panel.hasAttribute('data-open')).toBe(true);
    expect(screen.getAllByTestId('evidence-card')).toHaveLength(2);
  });
});
