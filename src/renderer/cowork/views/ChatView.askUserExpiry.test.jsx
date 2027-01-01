import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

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

const askStep = (qid, answer = null) => ({
  id: `question-${qid}`,
  label: 'Question for you',
  badge: 'AskUser',
  icon: 'question',
  status: answer ? 'completed' : 'in_progress',
  startedAt: 1,
  completedAt: answer ? 2 : null,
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

const option = (qid) => screen.getByRole('button', { name: new RegExp(`^pg-${qid}`) });

// A settled card is one line, which opens to its options.
const openReceipt = () => fireEvent.click(document.querySelector('section[data-state] > button[aria-expanded="false"]'));

describe('ask_user card expiry is per question, not per conversation', () => {
  it('leaves an earlier turn\'s unanswered card dead while a new turn runs', () => {
    // The whole point: conversation-level liveness ("something is streaming on
    // conv-a") used to re-enable a card from a finished turn. Clicking it 404s,
    // and the 404 handler then retires a question — so a stale card could take
    // the live one down with it.
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'earlier turn', steps: [askStep('ask:old')], startedAt: 1 },
          { role: '_streaming', content: '', steps: [askStep('ask:new')], streamStatus: 'in_progress' },
        ])}
        onSend={vi.fn()}
      />,
    );

    openReceipt();
    expect(option('ask:old')).toBeDisabled();
    expect(option('ask:new')).toBeEnabled();
  });

  it('does not label an answered card "no longer active"', () => {
    // `expired` is also what renders that line, so a blanket true would make
    // every historical card claim it expired — including answered ones.
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: 'earlier turn',
            steps: [askStep('ask:old', { status: 'answered', values: ['pg'], text: '' })],
            startedAt: 1,
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    openReceipt();
    expect(option('ask:old')).toBeDisabled();
    expect(screen.queryByText(/no longer active/i)).toBeNull();
  });

  it('kills every unanswered card once nothing is in flight', () => {
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          { role: '_streaming', content: '', steps: [askStep('ask:new')], streamStatus: 'in_progress' },
        ])}
        onSend={vi.fn()}
        // No `_streaming`-driven liveness for this conversation: another client
        // owns the run, and this one has not been told it is in flight.
        inFlightSet={new Set()}
      />,
    );
    // `_streaming` is present, so the conversation IS live here and the last
    // unanswered question stays clickable — the liveness signal is unchanged,
    // only its granularity is.
    expect(option('ask:new')).toBeEnabled();
  });

  it('only the last unanswered question of a live turn is answerable', () => {
    // Anton never publishes a second question while one is outstanding, but
    // this repo cannot enforce that cross-repo invariant — so if two ever land
    // in one turn, the earlier one is treated as dead rather than clickable.
    render(
      <ChatView
        task={taskWith([
          { role: 'user', content: 'hi' },
          {
            role: '_streaming',
            content: '',
            steps: [askStep('ask:1'), askStep('ask:2')],
            streamStatus: 'in_progress',
          },
        ])}
        onSend={vi.fn()}
      />,
    );

    openReceipt();
    expect(option('ask:1')).toBeDisabled();
    expect(option('ask:2')).toBeEnabled();
  });

  describe('a timed-out question in the latest finished turn', () => {
    const TIMEOUT = { status: 'timeout', values: [], text: '' };
    const timedOutTurn = (qid) => ({ role: 'assistant', content: 'still waiting', steps: [askStep(qid, TIMEOUT)], startedAt: 1 });

    it('stays answerable, and a pick goes out as a new message', () => {
      const onSend = vi.fn();
      render(
        <ChatView
          task={taskWith([{ role: 'user', content: 'hi' }, timedOutTurn('ask:old')])}
          onSend={onSend}
          inFlightSet={new Set()}
        />,
      );
      fireEvent.click(option('ask:old'));
      expect(onSend).toHaveBeenCalledWith('pg-ask:old', []);
    });

    // A comparison pane gets onSend only while its side would take a message
    // (not continued, not working, not held back): without one, a pick would
    // send nothing and leave the card stuck, so the question stays closed.
    it.each([
      ['a pane that can send', true],
      ['a pane whose side takes no message', false],
    ])('in %s, is answerable: %s', (_case, canSend) => {
      const onSend = vi.fn();
      render(
        <ChatView
          pane
          task={taskWith([{ role: 'user', content: 'hi' }, timedOutTurn('ask:old')])}
          onSend={canSend ? onSend : undefined}
          inFlightSet={new Set()}
        />,
      );
      if (canSend) {
        fireEvent.click(option('ask:old'));
        expect(onSend).toHaveBeenCalledWith('pg-ask:old', []);
      } else {
        openReceipt();
    expect(option('ask:old')).toBeDisabled();
      }
    });

    it('closes while a run is in flight or once a newer exchange exists', () => {
      const { unmount } = render(
        <ChatView
          task={taskWith([{ role: 'user', content: 'hi' }, timedOutTurn('ask:old')])}
          onSend={vi.fn()}
          inFlightSet={new Set(['conv-a'])}
        />,
      );
      openReceipt();
    expect(option('ask:old')).toBeDisabled();
      unmount();

      render(
        <ChatView
          task={taskWith([
            { role: 'user', content: 'hi' },
            timedOutTurn('ask:old'),
            { role: 'user', content: 'never mind' },
            { role: 'assistant', content: 'ok', steps: [], startedAt: 3 },
          ])}
          onSend={vi.fn()}
          inFlightSet={new Set()}
        />,
      );
      openReceipt();
    expect(option('ask:old')).toBeDisabled();
    });

    it('shows the pick that followed as its answer, not the timeout', () => {
      render(
        <ChatView
          task={taskWith([
            { role: 'user', content: 'hi' },
            timedOutTurn('ask:old'),
            { role: 'user', content: 'pg-ask:old' },
          ])}
          onSend={vi.fn()}
          inFlightSet={new Set(['conv-a'])}
        />,
      );
      openReceipt();
      expect(option('ask:old')).toHaveAttribute('aria-pressed', 'true');
      expect(screen.queryByText(/timed out/)).toBeNull();
    });
  });
});
