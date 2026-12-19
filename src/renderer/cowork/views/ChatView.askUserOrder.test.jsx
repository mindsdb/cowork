import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent } from '@testing-library/react';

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

const askStep = (qid, answer) => ({
  id: `question-${qid}`,
  label: 'Question for you',
  badge: 'AskUser',
  icon: 'question',
  status: 'completed',
  startedAt: 1,
  completedAt: 2,
  data: {
    question_id: qid,
    prompt: `Prompt ${qid}`,
    options: [{ value: 'pg', label: `pg-${qid}`, detail: '' }],
    select: 'one',
    allow_custom: true,
    timeout_s: 300,
    answer,
  },
  output: null,
  result: null,
  _questionKey: qid,
  _isScratchpad: false,
  _scratchpadTabId: null,
});

const taskWith = (messages) => ({
  id: 'conv-a',
  title: 'Alpha task',
  status: 'active',
  messages,
});

// Streaming text is split into one <span class="stream-word"> per word (for
// the fade-in animation), so a single node never contains the whole reply —
// getByText can't match it. container.textContent still concatenates in
// document order regardless of how the text is split across nodes, so
// index comparison is the reliable way to assert render order here.
const indexOf = (container, text) => container.textContent.indexOf(text);

describe('ask_user card renders above the text that follows the answer', () => {
  it.each(['ask:1', 'write:1'])('shows a live %s card until the Factory projection owns it', qid => {
    const task = taskWith([{ role: '_streaming', content: '', streamStatus: 'in_progress', steps: [askStep(qid, null)] }]);
    const view = render(<ChatView pane task={task} projectedQuestionIds={[]} />);
    expect(view.getByText('Prompt ' + qid)).toBeVisible();
    view.rerender(<ChatView pane task={task} projectedQuestionIds={[qid]} />);
    expect(view.queryByText('Prompt ' + qid)).toBeNull();
  });

  /* A reopened Anton tab reads the open question from its saved turn. */
  it.each(['ask:1', 'write:1'])('shows a saved turn’s open %s card until the Factory projection owns it', qid => {
    const task = taskWith([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', steps: [askStep(qid, null)], startedAt: 1 },
    ]);
    const view = render(<ChatView pane task={task} onSend={vi.fn()} projectedQuestionIds={[]} />);
    expect(view.getByText('Prompt ' + qid)).toBeVisible();
    view.rerender(<ChatView pane task={task} onSend={vi.fn()} projectedQuestionIds={[qid]} />);
    expect(view.queryByText('Prompt ' + qid)).toBeNull();
  });

  it('completed turn: the card comes before the reply text, not after', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'Test passed — you picked Juice.',
            steps: [askStep('ask:1', { status: 'answered', values: ['pg'], text: '' })],
            startedAt: 1,
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    const cardIdx = indexOf(container, 'Prompt ask:1');
    const replyIdx = indexOf(container, 'Juice');
    expect(cardIdx).toBeGreaterThan(-1);
    expect(replyIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeLessThan(replyIdx);
  });

  it('live streaming turn: the card comes before the text streamed after the answer', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: 'Test passed — you picked Juice.',
            steps: [askStep('ask:1', { status: 'answered', values: ['pg'], text: '' })],
            streamStatus: 'in_progress',
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    const cardIdx = indexOf(container, 'Prompt ask:1');
    const replyIdx = indexOf(container, 'Juice');
    expect(cardIdx).toBeGreaterThan(-1);
    expect(replyIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeLessThan(replyIdx);
  });
});

// ─── ENG-2981: work after an answer renders below the answered card ────────

const row = (id, label, startedAt, completedAt, status = 'completed') => ({
  id,
  label,
  badge: 'ToolProgress',
  icon: 'code',
  status,
  startedAt,
  completedAt,
  data: null,
  output: null,
  result: null,
  _isScratchpad: false,
  _isToolCall: false,
  _scratchpadTabId: 'tc_1',
});

const toolStep = (status = 'completed') => ({
  id: 'step-1',
  label: 'generate_artifact',
  badge: 'Tool',
  icon: 'code',
  status,
  startedAt: 1000,
  completedAt: status === 'completed' ? 90000 : null,
  data: {},
  output: null,
  result: null,
  _isScratchpad: false,
  _isToolCall: true,
  _toolUseId: 'tc_1',
  _scratchpadTabId: 'tc_1',
});

const timedAsk = (qid, answer, startedAt, completedAt) => ({
  ...askStep(qid, answer),
  status: answer ? 'completed' : 'in_progress',
  startedAt,
  completedAt,
});

const ACCEPT = { status: 'answered', values: ['pg'], text: '' };
const headers = (container) => [...container.querySelectorAll('.answer-turn button[aria-expanded]')];
const expandAll = (container) => headers(container).forEach((h) => {
  if (h.getAttribute('aria-expanded') === 'false') fireEvent.click(h);
});
// Each text must appear after the previous one in document order.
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

describe('tool step lines render around ask_user cards in event order (ENG-2981)', () => {
  it('completed turn: lines before the question sit above its card, lines after it below', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'Done.',
            startedAt: 1000,
            steps: [
              toolStep(),
              row('step-2', 'Gathering what the artifact needs', 1000, 5000),
              timedAsk('ask:1', ACCEPT, 5000, 20000),
              row('step-3', 'Writing the page (step 3 of 4)', 20000, 30000),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    expandAll(container);

    expect(inOrder(container, [
      'Gathering what the artifact needs',
      'Prompt ask:1',
      'Writing the page (step 3 of 4)',
      'Done.',
    ])).toBe(true);
  });

  it('completed turn with three briefs keeps every line between the right cards', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'Done.',
            startedAt: 1000,
            steps: [
              toolStep(),
              row('step-2', 'Preparing a short brief for you', 1000, 5000),
              timedAsk('ask:1', { status: 'answered', values: [], text: 'bluer' }, 5000, 10000),
              row('step-3', 'Updating the brief with your changes', 10000, 12000),
              timedAsk('ask:2', { status: 'answered', values: [], text: 'bigger' }, 12000, 15000),
              row('step-4', 'Updating the brief with your changes', 15000, 17000),
              timedAsk('ask:3', ACCEPT, 17000, 20000),
              row('step-5', 'Writing down the agreed requirements (step 1 of 4)', 20000, 25000),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );
    expandAll(container);

    expect(inOrder(container, [
      'Preparing a short brief for you',
      'Prompt ask:1',
      'Updating the brief with your changes',
      'Prompt ask:2',
      'Updating the brief with your changes',
      'Prompt ask:3',
      'Writing down the agreed requirements (step 1 of 4)',
    ])).toBe(true);
  });

  it('completed turn: each block times only its own work, not the wait on the user', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'Done.',
            startedAt: 1000,
            steps: [
              toolStep(),
              row('step-2', 'Preparing a short brief for you', 1000, 5000),
              timedAsk('ask:1', ACCEPT, 5000, 20000),
              row('step-3', 'Writing the page (step 3 of 4)', 20000, 30000),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    expect(headers(container).map((h) => h.textContent)).toEqual([
      expect.stringContaining('Worked for 4s'),
      expect.stringContaining('Worked for 10s'),
    ]);
  });

  it('streaming turn, question pending: the work above it settles and the card asks for the answer', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: '',
            startedAt: 1000,
            streamStatus: 'in_progress',
            steps: [
              toolStep('in_progress'),
              row('step-2', 'Preparing a short brief for you', 1000, 5000),
              timedAsk('ask:1', null, 5000, null),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    const hs = headers(container);
    expect(hs).toHaveLength(1);
    // Counted to the question, not to now.
    expect(hs[0].textContent).toBe('Worked for 4s');
    expect(container.querySelector('.thinking-shimmer')).toBeNull();
    expect(inOrder(container, ['Worked for 4s', 'Needs your answer', 'Prompt ask:1'])).toBe(true);
  });

  it('streaming turn, a card the app answers itself: the turn still reads as working', () => {
    const card = timedAsk('browser:approve:t-abc:1', null, 5000, null);
    card.data.options = [{ value: 'approve', label: 'Approve', detail: 'Allow clicks by position on this page' }];
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          { role: '_streaming', content: '', startedAt: 1000, streamStatus: 'in_progress', steps: [toolStep('in_progress'), card] },
        ])}
        onSend={vi.fn()}
      />,
    );

    expect(headers(container)[0].textContent).toContain('Working for');
    expect(container.textContent).not.toContain('Needs your answer');
  });

  it('streaming turn after the answer: the live header moves below the card and shows the current step', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: '',
            startedAt: 1000,
            streamStatus: 'in_progress',
            steps: [
              toolStep('in_progress'),
              row('step-2', 'Preparing a short brief for you', 1000, 5000),
              timedAsk('ask:1', ACCEPT, 5000, 20000),
              row('step-3', 'Writing the page (step 3 of 4)', 20000, null, 'in_progress'),
            ],
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    const hs = headers(container);
    expect(hs).toHaveLength(2);
    // Exactly one live (shimmering) header, and it is the one below the card.
    const live = hs.filter((h) => h.querySelector('.thinking-shimmer'));
    expect(live).toHaveLength(1);
    expect(live[0]).toBe(hs[1]);
    // The row is visible without a click (the live block auto-expands) and
    // sits below the card.
    expect(inOrder(container, ['Prompt ask:1', 'Writing the page (step 3 of 4)'])).toBe(true);
    // Collapsed, the live header names the current pipeline step.
    fireEvent.click(hs[1]);
    expect(hs[1].textContent).toContain('Writing the page (step 3 of 4)');
  });

  it('streaming turn, text then a question with no earlier steps: only the card shows', () => {
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: 'Let me ask you first.',
            startedAt: 1000,
            streamStatus: 'in_progress',
            steps: [timedAsk('ask:1', null, 5000, null)],
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    expect(headers(container)).toHaveLength(0);
    expect(container.querySelector('.thinking-shimmer')).toBeNull();
    expect(inOrder(container, ['Needs your answer', 'Prompt ask:1'])).toBe(true);
  });
  it('streaming turn, reply streaming after an answer with no new steps: the live header stays until the turn ends', () => {
    // Before the split the AskUser step counted as a step, so the in-flight
    // header (and the orb slot on it) stayed for the whole turn. It must not
    // vanish once the closing text starts streaming below the answered card.
    const { container } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: 'Test passed.',
            startedAt: 1000,
            streamStatus: 'in_progress',
            steps: [timedAsk('ask:1', ACCEPT, 5000, 20000)],
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    const hs = headers(container);
    expect(hs).toHaveLength(1);
    expect(hs[0].querySelector('.thinking-shimmer')).not.toBeNull();
    const text = container.textContent;
    const headerIdx = text.indexOf(hs[0].textContent);
    expect(text.indexOf('Prompt ask:1')).toBeLessThan(headerIdx);
    expect(headerIdx).toBeLessThan(text.indexOf('Test passed.'));
  });
});

// ─── A held browser step's card folds into the steps once answered ─────────

const heldStep = (answer) => ({
  ...askStep('browser:approve:t-abc:p1', answer),
  data: {
    ...askStep('browser:approve:t-abc:p1', answer).data,
    prompt: '**Approve this browser step?**\n\nThis step may commit something for you, such as a purchase, a payment, a message, a deletion or a form:\n\n```\nhttps://www.united.com/en/us\nclick "Booking"\n```\n\nIt runs only if you approve. Cancel, Skip or no answer stops it.',
    options: [
      { value: 'approve', label: 'Approve', detail: 'Take this step once' },
      { value: 'cancel', label: 'Cancel', detail: 'Leave the page as it is' },
    ],
    allow_custom: false,
  },
});

describe("a held browser step's card", () => {
  const renderTurn = (answer) => render(
    <ChatView
      task={taskWith([
        { role: 'user', content: 'book it' },
        { role: 'assistant', content: 'Done.', steps: [row('r1', 'Reading the page', 1, 2), heldStep(answer)], startedAt: 1 },
      ])}
      onSend={vi.fn()}
    />,
  );

  for (const [answer, line] of [
    [{ status: 'answered', values: ['approve'], text: '' }, 'Browser action approved'],
    [{ status: 'answered', values: ['cancel'], text: '' }, 'Browser action cancelled'],
  ]) {
    it(`is one line in the steps once answered: ${line}`, () => {
      const { getByText, queryByText, queryByRole, getByRole } = renderTurn(answer);
      expect(queryByRole('button', { name: /Approve/ })).toBeNull();
      expect(queryByRole('button', { name: /Cancel/ })).toBeNull();
      expect(queryByText('Answered:')).toBeNull();
      fireEvent.click(getByRole('button', { expanded: false }));
      expect(getByText(line)).toBeTruthy();
      expect(getByText('united.com').closest('[title]').getAttribute('title')).toBe('https://www.united.com/en/us');
      expect(getByText('Click "Booking"')).toBeTruthy();
      expect(queryByRole('button', { name: /Approve/ })).toBeNull();
    });
  }
});

// ─── A browser hand-over's card, and its fold once handed back ─────────────

const handOver = (answer) => ({
  ...askStep('browser:0123456789abcdef', answer),
  data: {
    ...askStep('browser:0123456789abcdef', answer).data,
    prompt: "Your turn on www.united.com: Check United's unaccompanied-minor policy box\n\nUse the browser beside the chat. I'll carry on by myself once that's done, or click Done in the browser.",
    options: [{ value: 'later', label: 'Finish later' }, { value: 'stop', label: 'Stop' }],
    allow_custom: false,
  },
});

describe("a browser hand-over's card", () => {
  it('shows while anton waits on the person, with Done, continue and the reason', () => {
    const { getByRole, getByText, queryByText } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'book it' },
          { role: '_streaming', content: '', startedAt: 1, streamStatus: 'in_progress', steps: [row('r1', 'Reading the page', 1, 2), handOver(null)] },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(getByRole('button', { name: 'Done, continue' })).toBeTruthy();
    expect(getByText("Check United's unaccompanied-minor policy box")).toBeTruthy();
    expect(getByText(/carries on by itself/)).toBeTruthy();
    expect(queryByText('Answered:')).toBeNull();
  });

  it('is one line in the steps once handed back, whichever way it came back', () => {
    const { getByText, queryByRole, getByRole } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'book it' },
          { role: 'assistant', content: 'Booked.', steps: [row('r1', 'Reading the page', 1, 2), handOver({ status: 'answered', values: ['done'], text: '' })], startedAt: 1 },
          { role: 'user', content: 'thanks' },
          { role: 'assistant', content: 'Sure.', steps: [], startedAt: 3 },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(queryByRole('button', { name: 'Done, continue' })).toBeNull();
    fireEvent.click(getByRole('button', { expanded: false }));
    expect(getByText('Handed back — continued')).toBeTruthy();
    expect(getByText("Check United's unaccompanied-minor policy box")).toBeTruthy();
  });

  it('stays a card with Done, continue when the turn ended with the browser still theirs', () => {
    const { getByRole, getByText } = render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'book it' },
          { role: 'assistant', content: 'Tell me when it is done.', steps: [handOver({ status: 'answered', values: ['later'], text: '' })], startedAt: 1 },
        ])}
        onSend={vi.fn()}
      />,
    );
    expect(getByRole('button', { name: 'Done, continue' })).toBeTruthy();
    expect(getByText(/The browser is still yours/)).toBeTruthy();
  });
});
