// A request spoken on a voice call reaches Anton as a message, but the chat
// doesn't show it as if typed (ENG-5766): the server keeps `origin: 'voice'`
// on it. Anton's answer shows as usual.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchHealth: vi.fn(async () => ({ status: 'ok' })),
}));

import ChatView from './ChatView';

const task = (messages) => ({ id: 'conv-v', title: 'Flights', status: 'idle', hasMoreMessages: false, messages });

describe('voice requests in the chat', () => {
  it('leaves out a user message with origin "voice", and shows typed ones and the answers', () => {
    render(<ChatView task={task([
      { role: 'user', id: 'u1', content: 'Find flights to Lisbon for Friday.', origin: 'voice' },
      { role: 'assistant', id: 'a1', content: 'The cheapest is TAP at 9:40.' },
      { role: 'user', id: 'u2', content: 'Find flights to Lisbon for Friday.' },
      { role: 'assistant', id: 'a2', content: 'Same answer, typed this time.' },
    ])} />);
    expect(screen.getAllByText('Find flights to Lisbon for Friday.')).toHaveLength(1);
    expect(screen.getByText('The cheapest is TAP at 9:40.')).toBeInTheDocument();
    expect(screen.getByText('Same answer, typed this time.')).toBeInTheDocument();
  });

  it('leaves out its queued chip too', () => {
    render(<ChatView
      task={task([{ role: 'user', id: 'u1', content: 'Hi' }, { role: 'assistant', id: 'a1', content: 'Hello.' }])}
      queuedMessages={[{ id: 'q1', text: 'Spoken follow-up', origin: 'voice' }, { id: 'q2', text: 'Typed follow-up' }]}
    />);
    const chips = screen.getAllByTestId('queued-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent('Typed follow-up');
  });
});
