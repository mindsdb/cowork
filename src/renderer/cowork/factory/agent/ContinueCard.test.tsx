import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionContinue, WorkItemEvent } from '../../../../shared/factory-contract';
import type { QueuedText, SendQueueSnapshot, SendTypeOutcome } from '../../../../shared/factory-send-queue';

const sidecar = vi.hoisted(() => ({
  due: vi.fn<(sessionId: string, signal: AbortSignal) => Promise<SessionContinue>>(),
  post: vi.fn<(sessionId: string) => Promise<import('./sessionContinue').ContinueOutcome>>(),
  deliver: vi.fn<(sessionId: string, askId: string) => Promise<SendTypeOutcome>>(),
  deliverPlan: vi.fn<(sessionId: string, askId: string, line: string) => Promise<SendTypeOutcome>>(),
}));
vi.mock('./sessionContinue', async actual => ({
  ...await actual<typeof import('./sessionContinue')>(),
  readContinueDue: sidecar.due,
  postContinue: sidecar.post,
}));
vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  deliverFactorySignOff: sidecar.deliver,
  deliverFactoryPlanLine: sidecar.deliverPlan,
}));

import { PLAN_APPROVED_LINE, SIGN_OFF_LINE } from '../../../../shared/factory-send-queue';
import { currentLocale } from '../../../lib/i18n';
import { agent, minutesAgo, NOW, workItemUuid } from '../inbox/inboxFixtures';
import { clockTime } from '../inbox/inboxLabels';
import type { InboxAgent } from '../inbox/inboxModel';
import de from '../../../../shared/i18n/locales/de/factory.json';
import es from '../../../../shared/i18n/locales/es/factory.json';
import fr from '../../../../shared/i18n/locales/fr/factory.json';
import it_ from '../../../../shared/i18n/locales/it/factory.json';
import ja from '../../../../shared/i18n/locales/ja/factory.json';
import pt from '../../../../shared/i18n/locales/pt-BR/factory.json';
import { createSendQueueStore, SendQueueStoreProvider, type SendQueueStore } from '../queue/sendQueueStore';
import { ContinueCard } from './ContinueCard';

const SESSION = '3b2f6a9e-1c44-4d5e-9e8a-6f0b2a1c7d55';
const ITEM = workItemUuid(12);
const SIGNED_AT = minutesAgo(4);
/* The agent's sign-off at `at`; a null `continueLine` leaves the mark off. */
function signedOff(at: string, continueLine: boolean | null = true): WorkItemEvent[] {
  return [
    { seq: 1, kind: 'ask.opened', at: minutesAgo(9), session_id: SESSION, work_item_id: ITEM, harness: 'codex_engine', source: 'window',
      data: { ask_id: 'so-1', kind: 'sign_off' } },
    { seq: 2, kind: 'ask.answered', at, session_id: SESSION, work_item_id: ITEM, harness: 'codex_engine', source: 'window',
      data: { ask_id: 'so-1', decision: 'sign_off', ...(continueLine === null ? {} : { continue_line: continueLine }) } },
  ];
}
const ENGINE_REVIEW = agent(SESSION, ITEM, { name: 'review-12', flow_agent: 'review', harness: 'codex_engine', state: 'idle', group: 'idle' });
const TAB_REVIEW: InboxAgent = { ...ENGINE_REVIEW, harness: 'codex_tab' };
const QUEUED_LINE: QueuedText = {
  kind: 'text', id: 'rec_' + 'e'.repeat(32), sessionId: SESSION, agentName: 'review-12', box: 'sign_off_delivery', text: SIGN_OFF_LINE,
  reason: 'no_input_state', queuedAt: minutesAgo(3),
};

function snapshotOf(items: readonly QueuedText[]): SendQueueSnapshot {
  return { queues: items.length > 0 ? [{ sessionId: SESSION, agentName: 'review-12', items }] : [], returned: [] };
}

function queueStore(items: readonly QueuedText[] = []): SendQueueStore {
  return createSendQueueStore({ type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => snapshotOf(items)), onChanged: () => () => {} });
}

/* A store whose queue changes as desktop main pushes it: `push` sends the
   tab's items. */
function pushedStore(): { store: SendQueueStore; push: (items: readonly QueuedText[]) => void } {
  let listener: ((snapshot: SendQueueSnapshot) => void) | null = null;
  const store = createSendQueueStore({
    type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => snapshotOf([])),
    onChanged: next => {
      listener = next;
      return () => { listener = null; };
    },
  });
  return { store, push: items => act(() => listener?.(snapshotOf(items))) };
}

function renderCard({
  row = ENGINE_REVIEW, store = queueStore(), events = signedOff(SIGNED_AT), mayWrite = true, step = 'sign_off', takesTicket = false,
}: {
  row?: InboxAgent; store?: SendQueueStore; events?: WorkItemEvent[]; mayWrite?: boolean; step?: string; takesTicket?: boolean;
} = {}) {
  const card = (next: InboxAgent) => <SendQueueStoreProvider value={store}>
    <ContinueCard agent={next} name="Review" step={step} takesTicket={takesTicket} running mayWrite={mayWrite}
      signOff={{ events, openAsks: [] }} />
  </SendQueueStoreProvider>;
  const view = render(card(row));
  return { ...view, rerender: (next: InboxAgent) => view.rerender(card(next)) };
}

const group = () => screen.queryByRole('group', { name: 'Continue Review' });
const button = () => screen.findByRole('button', { name: 'Continue' });
/* The button stays focusable while off, so it reads as aria-disabled. */
const isOff = (element: HTMLElement) => element.getAttribute('aria-disabled') === 'true';

/* The fixtures' clock, so a sign-off minutes ago is from today. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  sidecar.due.mockReset();
  sidecar.due.mockResolvedValue({ due: true, ask_id: 'so-1', line: 'sign_off' });
  sidecar.post.mockReset();
  sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'sent', ask_id: 'so-1', line: 'sign_off' } });
  sidecar.deliver.mockReset();
  sidecar.deliver.mockResolvedValue({ kind: 'typed', id: QUEUED_LINE.id, agentName: 'review-12', state: 'typed' });
  sidecar.deliverPlan.mockReset();
  sidecar.deliverPlan.mockResolvedValue({ kind: 'typed', id: QUEUED_LINE.id, agentName: 'review-12', state: 'typed' });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("Continue's word from the sidecar", () => {
  it('says when you signed it off, once the sidecar says the line is due', async () => {
    renderCard();
    const go = await button();
    expect(group()).toHaveTextContent(`You signed off today, ${clockTime(SIGNED_AT, currentLocale())}, and Review has not started its next turn.`);
    expect(isOff(go)).toBe(false);
    expect(sidecar.due).toHaveBeenCalledOnce();
    expect(sidecar.due.mock.calls[0][0]).toBe(SESSION);
  });

  it('says the day of a sign-off from before today', async () => {
    const at = minutesAgo(3 * 24 * 60);
    renderCard({ events: signedOff(at) });
    await button();
    const day = new Date(at).toLocaleDateString(currentLocale(), { weekday: 'short', month: 'short', day: 'numeric' });
    expect(group()).toHaveTextContent(`You signed off ${day}, and Review has not started its next turn.`);
  });

  /* As when the agent took the line and finished its turn before the page
     read the work item's history. */
  it('stays hidden when the sidecar says a turn already started since the answer, or when it cannot say', async () => {
    sidecar.due.mockResolvedValue({ due: false, ask_id: 'so-1', line: 'sign_off' });
    renderCard();
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(group()).toBeNull();
    sidecar.due.mockRejectedValue(new Error('offline'));
    renderCard({ row: { ...ENGINE_REVIEW, state_since: minutesAgo(1) } });
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(group()).toBeNull();
  });

  it('asks the sidecar nothing for an answer it did not mark continue_line', async () => {
    renderCard({ events: signedOff(SIGNED_AT, null) });
    await act(async () => {});
    expect(sidecar.due).not.toHaveBeenCalled();
    expect(group()).toBeNull();
  });

  /* A Plan's answer with its Linear ticket due moves it to Create the ticket. */
  it('asks the sidecar at Create the ticket only while the Linear ticket is due and can still be created', async () => {
    const [opened, answered] = signedOff(SIGNED_AT);
    const events = [opened, { ...answered, data: { ...answered.data, linear_ticket_due: true } }];
    const { unmount } = renderCard({ events, step: 'create_ticket', takesTicket: false });
    await act(async () => {});
    expect(sidecar.due).not.toHaveBeenCalled();
    expect(group()).toBeNull();
    unmount();
    renderCard({ events, step: 'create_ticket', takesTicket: true });
    expect(isOff(await button())).toBe(false);
    expect(sidecar.due).toHaveBeenCalledOnce();
  });

  it('asks again for the next idle spell at the same step', async () => {
    const view = renderCard();
    await userEvent.click(await button());
    expect(isOff(screen.getByRole('button', { name: 'Continue' }))).toBe(true);
    view.rerender({ ...ENGINE_REVIEW, state: 'working', group: 'working' });
    expect(group()).toBeNull();
    view.rerender({ ...ENGINE_REVIEW, state_since: minutesAgo(1) });
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(isOff(screen.getByRole('button', { name: 'Continue' }))).toBe(false));
  });
});

describe('Continue for a Codex · MindsHub agent', () => {
  it('asks the sidecar to give the line once, and types nothing through a tab', async () => {
    const view = renderCard();
    const go = await button();
    await userEvent.click(go);
    await userEvent.click(go);
    expect(sidecar.post).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(sidecar.deliver).not.toHaveBeenCalled();
    expect(isOff(go)).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
    view.rerender({ ...ENGINE_REVIEW, state: 'working', group: 'working' });
    expect(group()).toBeNull();
  });

  it('sends once for two clicks in one moment, while the first request is still out', async () => {
    let finish: (value: import('./sessionContinue').ContinueOutcome) => void = () => {};
    sidecar.post.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    renderCard();
    const go = await button();
    act(() => {
      fireEvent.click(go);
      fireEvent.click(go);
    });
    expect(sidecar.post).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: true, answer: { delivery: 'sent', ask_id: 'so-1', line: 'sign_off' } }));
    expect(isOff(go)).toBe(true);
  });

  it('waits while another agent holds the branch’s folder, as its page reads it', async () => {
    renderCard({ mayWrite: false });
    const go = await button();
    expect(isOff(go)).toBe(true);
    await userEvent.click(go);
    expect(sidecar.post).not.toHaveBeenCalled();
  });

  it('keeps the button off with the Chat’s line once the agent’s records were deleted', async () => {
    sidecar.post.mockResolvedValue({ ok: false, refusal: 'records_deleted' });
    renderCard();
    const go = await button();
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('Review’s records were deleted');
    expect(isOff(go)).toBe(true);
  });

  it('says a request that reached nothing, and gives the button back', async () => {
    sidecar.post.mockResolvedValue({ ok: false, refusal: 'unavailable' });
    renderCard();
    const go = await button();
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('Continue didn’t reach Review. Try again.');
    expect(isOff(go)).toBe(false);
  });

  it('reads again after a failed read, and shows once the sidecar says the line is due', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: NOW });
    sidecar.due.mockRejectedValueOnce(new Error('offline'));
    renderCard();
    await act(async () => {});
    expect(group()).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(sidecar.due).toHaveBeenCalledTimes(2);
    expect(within(group()!).getByRole('button', { name: 'Continue' })).toBeVisible();
  });

  it('says a line still on its way, and gives the button back', async () => {
    sidecar.post.mockResolvedValue({ ok: false, refusal: 'on_its_way' });
    renderCard();
    const go = await button();
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('The sign-off line is on its way to Review. If Review doesn’t start soon, try again.');
    expect(isOff(go)).toBe(false);
  });

  it('hides the card and says why when the line is no longer due, keeping the focus on the card', async () => {
    sidecar.post.mockResolvedValue({ ok: false, refusal: 'not_due' });
    renderCard();
    await userEvent.click(await button());
    const note = await screen.findByRole('status');
    expect(note).toHaveTextContent('Review already went on after your sign-off, so Continue has nothing to send.');
    expect(group()).toBeNull();
    expect(note).toHaveFocus();
  });
});

describe('Continue for a tab agent', () => {
  it('shows only while the tab runs', async () => {
    const store = queueStore();
    render(<SendQueueStoreProvider value={store}>
      <ContinueCard agent={TAB_REVIEW} name="Review" step="sign_off" takesTicket={false}
        signOff={{ events: signedOff(SIGNED_AT), openAsks: [] }} running={false} mayWrite />
    </SendQueueStoreProvider>);
    await act(async () => {});
    expect(sidecar.due).not.toHaveBeenCalled();
    expect(group()).toBeNull();
  });

  /* A fixed line: desktop main holds it for a dialog and never gives it to a box. */
  it('sends the answered ask’s line through desktop main as a Sign off line once the sidecar re-arms it', async () => {
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } });
    renderCard({ row: TAB_REVIEW });
    const go = await button();
    await userEvent.click(go);
    expect(sidecar.post).toHaveBeenCalledExactlyOnceWith(SESSION);
    expect(sidecar.deliver).toHaveBeenCalledExactlyOnceWith(SESSION, 'so-1');
    expect(isOff(go)).toBe(true);
  });

  /* The tab's queue holds the line Continue sent, which hides the card
     for any other Sign off line. */
  it('says the line waits in the queue and keeps the focus on the card while the queue holds it', async () => {
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } });
    const { store, push } = pushedStore();
    sidecar.deliver.mockImplementation(async () => {
      push([QUEUED_LINE]);
      return { kind: 'queued', id: QUEUED_LINE.id, agentName: 'review-12', reason: 'no_input_state' };
    });
    renderCard({ row: TAB_REVIEW, store });
    const go = await button();
    await userEvent.click(go);
    expect(await screen.findByRole('status')).toHaveTextContent('The sign-off line waits in Review’s queue, under its Terminal.');
    expect(store.getState().snapshot.queues).toHaveLength(1);
    expect(isOff(go)).toBe(true);
    expect(go).toHaveFocus();
  });

  /* As on the line's Remove, or an account switch's drain. */
  it('gives the button back once the queued line leaves the queue unsent', async () => {
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } });
    const { store, push } = pushedStore();
    sidecar.deliver.mockImplementation(async () => {
      push([QUEUED_LINE]);
      return { kind: 'queued', id: QUEUED_LINE.id, agentName: 'review-12', reason: 'no_input_state' };
    });
    renderCard({ row: TAB_REVIEW, store });
    await userEvent.click(await button());
    await screen.findByRole('status');
    push([]);
    const go = within(group()!).getByRole('button', { name: 'Continue' });
    expect(isOff(go)).toBe(false);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('hides the card and says why when desktop main finds the line already claimed', async () => {
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } });
    sidecar.deliver.mockResolvedValue({ kind: 'refused', refusal: 'not_due' });
    renderCard({ row: TAB_REVIEW });
    await userEvent.click(await button());
    expect(await screen.findByRole('status')).toHaveTextContent('Review already went on after your sign-off');
    expect(group()).toBeNull();
  });

  it('says a send that failed, and gives the button back', async () => {
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'so-1', line: 'sign_off' } });
    sidecar.deliver.mockRejectedValue(new Error('ipc closed'));
    renderCard({ row: TAB_REVIEW });
    const go = await button();
    await userEvent.click(go);
    expect(await screen.findByRole('alert')).toHaveTextContent('Cowork couldn’t reach Review’s queue. Try again in a moment.');
    expect(isOff(go)).toBe(false);
  });

  /* The line a Sign off sent waits there for the tab, so Continue would send it twice. */
  it('stays hidden while the tab’s queue holds a Sign off line', async () => {
    const store = queueStore([QUEUED_LINE]);
    renderCard({ row: TAB_REVIEW, store });
    await waitFor(() => expect(store.getState().snapshot.queues).toHaveLength(1));
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(group()).toBeNull();
  });

  it('shows while the queue holds only the Chat’s input', async () => {
    const store = queueStore([{ ...QUEUED_LINE, box: 'chat_view', text: 'Look again' }]);
    renderCard({ row: TAB_REVIEW, store });
    await waitFor(() => expect(store.getState().snapshot.queues).toHaveLength(1));
    expect(isOff(within(await screen.findByRole('group', { name: 'Continue Review' })).getByRole('button', { name: 'Continue' }))).toBe(false);
  });
});

/* A Codex tab writer's plan, answered at `at` with `decision`, which the
   sidecar marks `continue_line`. */
function planAnswered(at: string, decision: 'approve_review_edits' | 'send_back'): WorkItemEvent[] {
  return [
    { seq: 1, kind: 'ask.opened', at: minutesAgo(9), session_id: SESSION, work_item_id: ITEM, harness: 'codex_tab', source: 'window',
      data: { ask_id: 'plan-1', kind: 'plan_review' } },
    { seq: 2, kind: 'ask.answered', at, session_id: SESSION, work_item_id: ITEM, harness: 'codex_tab', source: 'window',
      data: { ask_id: 'plan-1', decision, continue_line: true } },
  ];
}

describe('Continue for the answer to a Codex tab writer’s plan', () => {
  it.each([
    ['approve_review_edits', 'plan_approved', 'You approved the plan', 'the line that your approval sends'],
    ['send_back', 'keep_planning', 'You chose Keep planning', 'the line that Keep planning sends'],
  ] as const)('says the answer (%s) and sends its line through desktop main once the sidecar re-arms it', async (decision, line, head, says) => {
    sidecar.due.mockResolvedValue({ due: true, ask_id: 'plan-1', line });
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'plan-1', line } });
    renderCard({ row: TAB_REVIEW, events: planAnswered(SIGNED_AT, decision), step: 'plan' });
    const go = await button();
    expect(group()).toHaveTextContent(`${head} today, ${clockTime(SIGNED_AT, currentLocale())}, and Review has not started its next turn.`);
    expect(group()).toHaveTextContent(says);
    await userEvent.click(go);
    expect(sidecar.deliverPlan).toHaveBeenCalledExactlyOnceWith(SESSION, 'plan-1', line);
    expect(sidecar.deliver).not.toHaveBeenCalled();
    expect(isOff(go)).toBe(true);
  });

  /* The route counts a Sign off's line before a plan's. */
  it('stays hidden while the sidecar counts the line of another ask', async () => {
    sidecar.due.mockResolvedValue({ due: true, ask_id: 'so-1', line: 'sign_off' });
    renderCard({ row: TAB_REVIEW, events: planAnswered(SIGNED_AT, 'approve_review_edits'), step: 'plan' });
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(group()).toBeNull();
  });

  it('stays hidden while the queue holds a plan line that an answer sent', async () => {
    sidecar.due.mockResolvedValue({ due: true, ask_id: 'plan-1', line: 'plan_approved' });
    const store = queueStore([{ ...QUEUED_LINE, box: 'plan_delivery', text: PLAN_APPROVED_LINE, reason: 'writer_working' }]);
    renderCard({ row: TAB_REVIEW, events: planAnswered(SIGNED_AT, 'approve_review_edits'), step: 'plan', store });
    await waitFor(() => expect(store.getState().snapshot.queues).toHaveLength(1));
    await waitFor(() => expect(sidecar.due).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(group()).toBeNull();
  });

  it('says the line waits in the queue', async () => {
    sidecar.due.mockResolvedValue({ due: true, ask_id: 'plan-1', line: 'plan_approved' });
    sidecar.post.mockResolvedValue({ ok: true, answer: { delivery: 'window', ask_id: 'plan-1', line: 'plan_approved' } });
    const { store, push } = pushedStore();
    const queued = { ...QUEUED_LINE, box: 'plan_delivery', text: PLAN_APPROVED_LINE } as const;
    sidecar.deliverPlan.mockImplementation(async () => {
      push([queued]);
      return { kind: 'queued', id: queued.id, agentName: 'review-12', reason: 'writer_working' };
    });
    renderCard({ row: TAB_REVIEW, events: planAnswered(SIGNED_AT, 'approve_review_edits'), step: 'plan', store });
    await userEvent.click(await button());
    expect(await screen.findByRole('status')).toHaveTextContent('The line of your answer waits in Review’s queue, under its Terminal.');
  });
});

/* An approval from an earlier day carries its date in the time, so these locales set it in parentheses. */
it.each(Object.entries({ de, es, fr, it: it_, 'pt-BR': pt }))('sets the time of an approved stop in parentheses in %s', (_locale, words) => {
  expect(words.agent.continue.skillHead).toContain('({time})');
});

it.each(Object.entries({ de, ja }))("names the button's own word in the approved stop's line in %s", (_locale, words) => {
  expect(words.agent.continue.skillLine).toContain(words.agent.continue.button);
});
