// ENG-3436: an answer that stopped early says why, live and after a reload.
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    getPlatform: () => 'darwin',
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';
import { hydrateMessagesFromServerEvents } from '../lib/conversationHistory';

const taskWith = (messages) => ({ id: 'conv-a', title: 'Alpha task', status: 'active', messages });

const persistedTurn = (response) => [
  { role: 'user', content: 'find the figure' },
  {
    role: 'assistant',
    content: 'Here is how far I got.',
    events: [{ type: 'response.created' }, { type: 'response.completed', response }],
  },
];

describe('incomplete reason under the answer', () => {
  it('names the reason on a live answer', () => {
    render(<ChatView task={taskWith([
      { role: 'user', content: 'find the figure' },
      { role: 'assistant', content: 'Here is how far I got.', incompleteReason: 'round_cap' },
    ])} />);
    expect(screen.getByRole('note')).toHaveTextContent("Stopped at this task's step limit.");
    expect(screen.getByText('Here is how far I got.')).toBeInTheDocument();
  });

  it('shows the same reason after a reload', () => {
    const messages = hydrateMessagesFromServerEvents(persistedTurn(
      { status: 'incomplete', incomplete_details: { reason: 'spend_ceiling' } },
    ));
    render(<ChatView task={taskWith(messages)} />);
    expect(screen.getByTestId('incomplete-reason')).toHaveTextContent("Stopped at this task's token limit.");
  });

  it.each([
    ['spend_ceiling', "Stopped at this task's token limit. Reply “keep going” to pick up where it left off."],
    ['round_cap', "Stopped at this task's step limit. Reply “keep going” to pick up where it left off."],
    ['time_limit', "Stopped at this task's time limit. Reply “keep going” to pick up where it left off."],
    ['task_refused', 'The assistant declined this task.'],
    ['partial_refusal', 'The assistant completed part of this task and declined the rest.'],
    ['question_unanswered', 'Stopped early: a question went unanswered.'],
    ['content_filter', "The model's safety filter blocked part of this reply. Try rephrasing the request."],
  ])('names %s with its own line', (reason, line) => {
    render(<ChatView task={taskWith(hydrateMessagesFromServerEvents(persistedTurn(
      { status: 'incomplete', incomplete_details: { reason } },
    )))} />);
    expect(screen.getByTestId('incomplete-reason')).toHaveTextContent(line);
  });

  it('names the limit after a reload when the turn ran tools but wrote no answer', () => {
    const [question, answer] = persistedTurn({ status: 'incomplete', incomplete_details: { reason: 'time_limit' } });
    const tool = {
      type: 'response.in_progress', thought_role: 'thought.tool_call.progress',
      tool_use_id: 'shell-1', tool_name: 'shell', content: 'Running command',
    };
    const events = [answer.events[0], tool, answer.events[1]];
    render(<ChatView task={taskWith(hydrateMessagesFromServerEvents([question, { ...answer, content: '', events }]))} />);
    expect(screen.getByTestId('incomplete-reason')).toHaveTextContent("Stopped at this task's time limit.");
  });

  it.each(['handback_stuck', 'handback_verifier_failure', 'handback_budget', 'retry_exhausted'])(
    'keeps %s internal: the answer stands alone, live and after a reload',
    (reason) => {
      const { unmount } = render(<ChatView task={taskWith([
        { role: 'user', content: 'find the figure' },
        { role: 'assistant', content: 'Here is how far I got.', incompleteReason: reason },
      ])} />);
      expect(screen.queryByTestId('incomplete-reason')).toBeNull();
      expect(screen.getByText('Here is how far I got.')).toBeInTheDocument();
      unmount();
      render(<ChatView task={taskWith(hydrateMessagesFromServerEvents(persistedTurn(
        { status: 'incomplete', incomplete_details: { reason } },
      )))} />);
      expect(screen.queryByTestId('incomplete-reason')).toBeNull();
      expect(screen.getByText('Here is how far I got.')).toBeInTheDocument();
    },
  );

  it.each(['handback_stuck', 'something_new'])('shows the file and no warning when %s ended a turn with no answer text', (reason) => {
    const made = {
      type: 'response.artifact_created',
      artifact: { slug: 'stock-report', title: 'Stock report', type: 'html-app', file_path: '/proj/stock-report/index.html' },
    };
    const [question, answer] = persistedTurn({ status: 'incomplete', incomplete_details: { reason } });
    const events = [answer.events[0], made, answer.events[1]];
    const messages = hydrateMessagesFromServerEvents([question, { ...answer, content: '', events }]);
    const { steps } = messages.find((m) => m.role === 'assistant');
    const { unmount } = render(<ChatView task={taskWith(messages)} />);
    expect(screen.getAllByText('Stock report').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('incomplete-reason')).toBeNull();
    unmount();
    render(<ChatView task={taskWith([question, { role: 'assistant', content: '', steps, incompleteReason: reason }])} />);
    expect(screen.getAllByText('Stock report').length).toBeGreaterThan(0);
    expect(screen.queryByTestId('incomplete-reason')).toBeNull();
  });

  it('says a question went unanswered on a live answer, not the generic line', () => {
    render(<ChatView task={taskWith([
      { role: 'user', content: 'create approved.txt if I say yes' },
      { role: 'assistant', content: 'I asked: "Create approved.txt?" and haven\'t had an answer.', incompleteReason: 'question_unanswered' },
    ])} />);
    expect(screen.getByRole('note')).toHaveTextContent('Stopped early: a question went unanswered.');
    expect(screen.queryByText('Stopped before it finished.')).toBeNull();
  });

  it('shows nothing for a reason it does not know', () => {
    const messages = hydrateMessagesFromServerEvents(persistedTurn(
      { status: 'incomplete', incomplete_details: { reason: 'something_new' } },
    ));
    render(<ChatView task={taskWith(messages)} />);
    expect(screen.queryByTestId('incomplete-reason')).toBeNull();
    expect(screen.getByText('Here is how far I got.')).toBeInTheDocument();
  });

  it.each([
    ['a finished answer', { status: 'completed', incomplete_details: null }],
    ['a server without the change', { status: 'completed' }],
  ])('shows nothing for %s', (_label, response) => {
    render(<ChatView task={taskWith(hydrateMessagesFromServerEvents(persistedTurn(response)))} />);
    expect(screen.queryByTestId('incomplete-reason')).toBeNull();
    expect(screen.getByText('Here is how far I got.')).toBeInTheDocument();
  });
});
