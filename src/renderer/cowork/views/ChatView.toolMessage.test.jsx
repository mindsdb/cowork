import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('../../platform/host', () => ({
  host: {
    isElectron: false,
    isMac: () => false,
    getApiOrigin: () => 'http://localhost:1',
    openPath: vi.fn(),
    openExternal: vi.fn(),
  },
  getAccessToken: vi.fn(async () => null),
  isElectron: false,
}));

import ChatView from './ChatView';

const row = (id, label, startedAt, completedAt, status = 'completed') => ({
  id, label, badge: 'ToolProgress', icon: 'code', status, startedAt, completedAt,
  data: null, output: null, result: null,
  _isScratchpad: false, _isToolCall: false, _scratchpadTabId: 'tc_1',
});
const brief = (id, markdown, at) => ({
  id, label: '', badge: 'Message', status: 'completed', startedAt: at, completedAt: at,
  data: { markdown }, output: null, result: null,
  _isScratchpad: false, _isToolCall: false, _toolUseId: 'tc_1',
});
const taskWith = (messages) => ({ id: 'conv-a', title: 'Alpha task', status: 'active', messages });
const inOrder = (container, texts) => {
  const text = container.textContent;
  let from = 0;
  for (const t of texts) {
    const at = text.indexOf(t, from);
    if (at === -1) return false;
    from = at + t.length;
  }
  return true;
};
const headers = (container) => [...container.querySelectorAll('.answer-turn button[aria-expanded]')];

describe('a tool message renders as an agent message between the steps', () => {
  it('completed turn: the brief sits between the work and the reply, once', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'Done.',
            startedAt: 1000,
            steps: [
              row('step-1', 'Preparing a short brief for you', 1000, 5000),
              brief('step-2', 'BRIEF-TEXT assumptions', 5000),
              row('step-3', 'Writing down the requirements (step 1 of 4)', 5000, 9000),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(inOrder(container, ['BRIEF-TEXT assumptions', 'Done.'])).toBe(true);
    expect(container.textContent.split('BRIEF-TEXT').length - 1).toBe(1);
  });

  it('live turn: the working header stays below the brief', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: 'Let me build it.',
            streamStatus: 'in_progress',
            steps: [
              row('step-1', 'Preparing a short brief for you', 1000, 5000),
              brief('step-2', 'BRIEF-TEXT assumptions', 5000),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    // One header for the finished work above the brief, one live header below it.
    const [finished, liveHeader] = headers(container);
    expect(headers(container).length).toBe(2);
    const briefNode = [...container.querySelectorAll('*')]
      .find((el) => el.children.length === 0 && el.textContent.includes('BRIEF-TEXT'));
    expect(briefNode).toBeTruthy();
    expect(finished.compareDocumentPosition(briefNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(briefNode.compareDocumentPosition(liveHeader) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// The page builder's plan (generate_artifact's brief): a card, open while the
// turn works, folded once the answer is done, and opened again on a click.
describe("the page builder's plan", () => {
  const plan = (id, markdown, at) => ({ ...brief(id, markdown, at), data: { markdown, toolName: 'generate_artifact' } });

  it('is open while the turn works', () => {
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming', content: '', streamStatus: 'in_progress',
            steps: [row('step-1', 'Preparing a short brief for you', 1000, 5000), plan('step-2', 'PLAN-TEXT goal', 5000)],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    const card = screen.getByTestId('plan-card');
    expect(within(card).getByRole('button', { name: /Plan/ })).toHaveAttribute('aria-expanded', 'true');
    expect(card.textContent).toContain('PLAN-TEXT goal');
  });

  it('is folded once the answer is done, and opens on a click', () => {
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant', content: 'Created the slide.', startedAt: 1000,
            steps: [row('step-1', 'Preparing a short brief for you', 1000, 5000), plan('step-2', 'PLAN-TEXT goal', 5000)],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    const card = screen.getByTestId('plan-card');
    const toggle = within(card).getByRole('button', { name: /Plan/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('Created the slide.')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(card.textContent).toContain('PLAN-TEXT goal');
  });

  // ENG-5492: folded, the card is its line's width, with the plan's first
  // line beside "Plan" and the chevron right after it.
  it('shows the plan\'s first line beside its title while folded, not once open', () => {
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant', content: 'Done.', startedAt: 1000,
            steps: [plan('step-1', '## Plan\n\n**Goal:** Rebuild the landing page\n- read the site', 1000)],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    const card = screen.getByTestId('plan-card');
    const toggle = within(card).getByRole('button', { name: /Plan/ });
    expect(toggle).toHaveTextContent('PlanRebuild the landing page');
    expect(card.className).toContain('w-fit');
    fireEvent.click(toggle);
    expect(card.className).toContain('w-full');
    expect(toggle).toHaveTextContent(/^Plan$/);
  });

  it("leaves another tool's message as it was", () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'Done.', startedAt: 1000, steps: [brief('step-1', 'OTHER-TEXT', 1000)] },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('plan-card')).toBeNull();
    expect(container.textContent).toContain('OTHER-TEXT');
  });
});

// The scratchpad's print_to_user(): the text stays open between the steps and
// the reply that refers to it, live and after a reload.
describe('the text a cell shows the user', () => {
  const shown = (at) => ({
    ...brief('step-2', '', at), data: { markdown: '```text\nTREE-TEXT/\n```', toolName: 'print_to_user' },
  });

  it.each([
    ['live', { role: '_streaming', content: '', streamStatus: 'in_progress' }],
    ['finished', { role: 'assistant', content: 'The tree is above.', startedAt: 1000 }],
  ])('is an open card in a %s turn', (_name, message) => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'give me dir tree' },
          { ...message, steps: [row('step-1', 'Listing the folders', 1000, 5000), shown(5000)] },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByTestId('user-text-card').querySelector('pre')).toHaveTextContent('TREE-TEXT/');
    expect(inOrder(container, ['TREE-TEXT/', message.content])).toBe(true);
  });
});
