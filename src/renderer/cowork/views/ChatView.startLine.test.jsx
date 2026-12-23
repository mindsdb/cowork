// A Factory agent's page draws the start line of its chat, which Cowork wrote.
// The server names it on the first question as `start_line`.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok' })),
}));

import ChatView from './ChatView';

const task = { id: 'conv-s', title: 'Plan', status: 'idle', hasMoreMessages: false, messages: [
  { role: 'user', id: 'u1', content: 'You are Plan. Plan on work item 3f9a1c2e.', start_line: 'Plan on work item 3f9a1c2e.' },
  { role: 'assistant', id: 'a1', content: 'Planned.' },
  { role: 'user', id: 'u2', content: 'Plan on work item 3f9a1c2e.' },
] };
const bubbles = (view) => [...view.container.querySelectorAll('.user-turn-bubble')].map((bubble) => bubble.textContent);

describe("a Factory agent's start line in the chat", () => {
  it('draws it as the page does, and every other message as the user\'s bubble', () => {
    const view = render(<ChatView pane task={task} renderStartLine={(line) => <p>Started: {line}</p>} />);
    expect(screen.getByText('Started: Plan on work item 3f9a1c2e.')).toBeInTheDocument();
    expect(bubbles(view)).toEqual(['Plan on work item 3f9a1c2e.']);
    expect(screen.getByText('Planned.')).toBeInTheDocument();
  });

  it('keeps the whole question in a chat that draws no start line', () => {
    expect(bubbles(render(<ChatView task={task} />))).toHaveLength(2);
  });
});
