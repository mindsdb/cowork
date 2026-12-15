import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import type { WorktreeAuthority, WorktreeCall } from '../../../../shared/factory-worktree';

const engine = vi.hoisted(() => ({
  turn: vi.fn<(id: string, prompt: string) => Promise<unknown>>(),
  authority: vi.fn<(sessionId: string) => Promise<WorktreeCall<WorktreeAuthority>>>(),
}));
vi.mock('../../code/api', async actual => ({
  ...await actual<typeof import('../../code/api')>(),
  codingApi: { turn: engine.turn },
}));
vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  factoryLaunch: { worktreeAuthority: engine.authority },
}));

import { SIGN_OFF_LINE } from '../../../../shared/factory-send-queue';
import { currentLocale } from '../../../lib/i18n';
import { agent, minutesAgo, workItemUuid } from '../inbox/inboxFixtures';
import { dayLabel } from '../inbox/inboxLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { ContinueCard } from './ContinueCard';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const ITEM = workItemUuid(12);
const SIGNED_AT = minutesAgo(4);
const EVENTS: WorkItemEvent[] = [
  { seq: 1, kind: 'ask.opened', at: minutesAgo(9), session_id: SESSION, work_item_id: ITEM, harness: 'codex_engine', source: 'window',
    data: { ask_id: 'so-1', kind: 'sign_off' } },
  { seq: 2, kind: 'ask.answered', at: SIGNED_AT, session_id: SESSION, work_item_id: ITEM, harness: 'codex_engine', source: 'window',
    data: { ask_id: 'so-1', decision: 'sign_off' } },
];
const SIGN_OFF = { events: EVENTS, openAsks: [], signedOffAt: SIGNED_AT };
const ENGINE_REVIEW = agent(SESSION, ITEM, { name: 'review-12', flow_agent: 'review', harness: 'codex_engine', state: 'idle', group: 'idle' });
const FOLDER_HELD: WorktreeAuthority = {
  authorized: false, held_by: 'build-12', holder_session_id: 'build', holder_busy: true, holder_background: false, holder_state_since: null,
};

function renderCard(row: InboxAgent = ENGINE_REVIEW, type = vi.fn()) {
  const store = createSendQueueStore({ type, act: vi.fn(), snapshot: vi.fn(async () => ({ queues: [], returned: [] })), onChanged: () => () => {} });
  const card = (next: InboxAgent) => <SendQueueStoreProvider value={store}>
    <ContinueCard agent={next} name="Review" step="sign_off" signOff={SIGN_OFF} running={next.harness === 'codex_engine'} />
  </SendQueueStoreProvider>;
  const view = render(card(row));
  return { ...view, type, rerender: (next: InboxAgent) => view.rerender(card(next)) };
}

beforeEach(() => {
  engine.turn.mockReset();
  engine.turn.mockResolvedValue({});
  engine.authority.mockReset();
  engine.authority.mockResolvedValue({ kind: 'ok', value: { ...FOLDER_HELD, authorized: true, held_by: null, holder_session_id: null, holder_busy: false } });
});

describe('Continue for a Codex · MindsHub agent', () => {
  it('says when you signed it off, and sends the sign-off line once as a Code turn, not through a tab', async () => {
    const view = renderCard();
    const card = screen.getByRole('group', { name: 'Continue Review' });
    expect(card).toHaveTextContent(`You signed off ${dayLabel(SIGNED_AT, Date.now(), currentLocale())}, and Review has not started its next turn.`);
    const go = within(card).getByRole('button', { name: 'Continue' });
    await waitFor(() => expect(go).toBeEnabled());
    await userEvent.click(go);
    await userEvent.click(go);
    expect(engine.turn).toHaveBeenCalledExactlyOnceWith(SESSION, SIGN_OFF_LINE);
    expect(view.type).not.toHaveBeenCalled();
    expect(go).toBeDisabled();
    view.rerender({ ...ENGINE_REVIEW, state: 'working', group: 'working' });
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  it('sends once for two clicks in one moment, while the first send is still out', async () => {
    let finish: (value: unknown) => void = () => {};
    engine.turn.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderCard();
    const go = screen.getByRole('button', { name: 'Continue' });
    await waitFor(() => expect(go).toBeEnabled());
    act(() => {
      fireEvent.click(go);
      fireEvent.click(go);
    });
    expect(engine.turn).toHaveBeenCalledOnce();
    await act(async () => finish({}));
    expect(go).toBeDisabled();
  });

  it('comes back for the next idle spell at the same step', async () => {
    const view = renderCard();
    await userEvent.click(await screen.findByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    view.rerender({ ...ENGINE_REVIEW, state_since: minutesAgo(1) });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled());
  });

  it('says a failed turn reached nothing, and gives the button back', async () => {
    engine.turn.mockRejectedValue(new Error('offline'));
    renderCard();
    const go = await screen.findByRole('button', { name: 'Continue' });
    await waitFor(() => expect(go).toBeEnabled());
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('Continue didn’t reach Review. Try again.');
    expect(go).toBeEnabled();
  });

  it('waits while another agent holds the branch’s folder, as the agent’s Chat does', async () => {
    engine.authority.mockResolvedValue({ kind: 'ok', value: FOLDER_HELD });
    renderCard();
    expect(await screen.findByText('build-12 is working in this branch’s folder. Resume when it’s idle.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    expect(engine.turn).not.toHaveBeenCalled();
  });
});

describe('Continue for a tab agent', () => {
  it('shows only while the tab runs', () => {
    renderCard({ ...ENGINE_REVIEW, harness: 'claude_code' });
    expect(screen.queryByRole('group', { name: 'Continue Review' })).toBeNull();
  });

  it('types the line into the tab through the send queue, with no Code turn', async () => {
    const type = vi.fn(async () => ({ kind: 'queued' as const, id: 'rec_' + 'e'.repeat(32), agentName: 'review-12', reason: 'no_input_state' as const }));
    const store = createSendQueueStore({ type, act: vi.fn(), snapshot: vi.fn(async () => ({ queues: [], returned: [] })), onChanged: () => () => {} });
    render(<SendQueueStoreProvider value={store}>
      <ContinueCard agent={{ ...ENGINE_REVIEW, harness: 'codex_tab' }} name="Review" step="sign_off" signOff={SIGN_OFF} running />
    </SendQueueStoreProvider>);
    const go = screen.getByRole('button', { name: 'Continue' });
    await userEvent.click(go);
    expect(type).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, box: 'chat_view', text: SIGN_OFF_LINE });
    expect(engine.turn).not.toHaveBeenCalled();
    expect(engine.authority).not.toHaveBeenCalled();
    expect(go).toBeDisabled();
  });
});
