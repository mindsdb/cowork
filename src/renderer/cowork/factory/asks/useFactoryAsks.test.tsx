import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ASK_MORE_TIME_PATH, PLAN_RESTART_UNAVAILABLE, START_DRAFT_SIGN_OFF_REFUSALS, type AnswerReceipt, type FactoryStateInclude } from '../../../../shared/factory-contract';
import { authFetch, submitAnswer } from '../../api';
import { type FactoryAsk, type FactoryAskSnapshot, type UntypedNote } from './types';
import {
  AnswerNotSent, AskAnswerRefused, INBOX_FRAME_READ_MS, postFactoryAnswer, StartAnswerRefused, StartGoChanged, useFactoryAsks, useFollowPart,
} from './useFactoryAsks';
import { WorkspaceViewShownContext } from '../workspace/workspaceViewContext';
import { FactoryAskCards } from './FactoryAskCards';
import { hookQuestionHeading } from './askHeading';
import { sharedTranslator } from '../../../lib/i18n';
import type { ShownChecks } from '../start/useHostedPreflight';
import { agent, draftPrAsk, KEPT_QUESTION, snapshot as inboxSnapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { showStartedRows } from '../start/startedRows';
import { RepositoryNotCloned } from '../start/startRequest';
import { beginStart, forgetStartRecords, startRecordOf } from '../start/startRecord';
import { createSendQueueStore, returnedTo, SendQueueStoreProvider, type SendQueueStore } from '../queue/sendQueueStore';
import type {
  FactorySendQueueBridge, ReturnedText, SendQueueSnapshot, SendTypeOutcome,
} from '../../../../shared/factory-send-queue';
import { resetUntypedNotesForTests } from './untypedNotes';
import { pickMore } from './askRowsTesting';

const hostedLaunch = vi.hoisted(() => vi.fn());
const signOffLine = vi.hoisted(() => vi.fn());
const planLine = vi.hoisted(() => vi.fn());
const restartForPlan = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(),
  factoryLaunch: { launch: hostedLaunch, supportsHostedClaude: () => false, readMemory: async () => null, restartForPlan },
  deliverFactorySignOff: signOffLine,
  deliverFactoryPlanLine: planLine,
}));

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1', submitAnswer: vi.fn() }));

/* Records each diagnostic the hook logs, so a test can read its event. */
const diagnosticSpy = vi.hoisted(() => vi.fn());
vi.mock('../../../../shared/diagnostics', async importActual => ({
  ...await importActual<typeof import('../../../../shared/diagnostics')>(),
  diagnostic: diagnosticSpy,
}));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  /* `envelope` carries the event's own fields, such as `source` and `at`. */
  frame(kind: string, data: unknown, seq = 13, envelope: Record<string, unknown> = {}) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, data, seq, project_id: 'p1', ...envelope }) }));
  }
}

/* What a Start click shows before a launch: a warning the user starts past,
   and the project the checks ran with, which the launch options carry. */
const shown: ShownChecks = {
  acknowledgedWarnings: [{ code: 'sideload_no_worktree', level: 'warning' }],
  checkContext: { projectId: 'p1', flowAgent: 'build' },
};

const open: FactoryAsk = {
  ask_id: 'ask/1', session_id: 's1', agent_name: 'Build', project_id: 'p1', work_item_id: '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f',
  kind: 'permission', state: 'open', opened_at: '2026-12-02T11:00:00Z', sent_at: null, expires_at: null,
  refused_at: null, repeatedly_asking: false, repeatedly_asking_until: null, queue_blocked: false,
  grant: { type: 'command', command: 'git status', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] }, secret: false, questions: [],
  answerable_in: ['inbox', 'tab'], summary: 'Read the code?', decision: null,
};
const snapshot = (open_asks: FactoryAsk[], seq = 12): FactoryAskSnapshot => ({ epoch: 7, as_of_seq: seq, open_asks });
async function openStream(index = 0) {
  await waitFor(() => expect(Stream.instances[index]).toBeDefined());
  await act(async () => { Stream.instances[index].onopen?.(); });
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => { Stream.instances = []; vi.stubGlobal('EventSource', Stream); resetUntypedNotesForTests(); });
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); forgetStartRecords(); });

it('follows the epoch-qualified cursor and projection changes in a standalone view without a store key', async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks());
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ ...open, disconnected: true }));
  const stream = Stream.instances[0];
  expect(stream.url).toBe('http://localhost/api/v1/factory/stream?after=7%3A12');
  current = snapshot([{ ...open, refused_at: open.opened_at }]);
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ refused_at: open.opened_at, disconnected: false }));
  current = snapshot([{ ...open, answerable_in: ['tab'] }]);
  act(() => stream.dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })));
  await waitFor(() => expect(view.result.current.asks[0].answerable_in).toEqual(['tab']));
  view.unmount();
  expect(stream.close).toHaveBeenCalled();
});

it('posts the exact answer through the desktop client and shows sent until the closing event', async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method === 'POST') {
      current = snapshot([{ ...open, sent_at: open.opened_at }]);
      return json({ ask_id: open.ask_id, state: 'open', sent_at: open.opened_at });
    }
    return json(current);
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  const body = { decision: 'allow_once' as const };
  await act(() => view.result.current.answer(open.ask_id, body));
  expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/~YXNrLzE/answer?id_encoding=base64url', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: expect.any(AbortSignal),
  });
  expect(view.result.current.asks[0].sent_at).toBe(open.opened_at);
  current = snapshot([], 13);
  const stream = Stream.instances[0];
  /* A refresh may already see the close before its SSE frame arrives. */
  act(() => stream.dispatchEvent(new MessageEvent('factory-state-changed')));
  await waitFor(() => expect(view.result.current.asks).toHaveLength(0));
  act(() => stream.frame('ask.answered', { ask_id: open.ask_id, decision: 'allow_once', answered_in: 'inbox' }));
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ state: 'answered', decision: 'allow_once' }));
});

it('refetches a refused or late answer, keeps the ask open and shows the refusal projection', async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method === 'POST') {
      current = snapshot([{ ...open, refused_at: open.opened_at }]);
      return json({}, 403);
    }
    return json(current);
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  await act(async () => { await expect(view.result.current.answer(open.ask_id, { decision: 'deny' })).rejects.toThrow('403'); });
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open', refused_at: open.opened_at });
});

/* AskBroker.answer refuses with these when the agent no longer waits. Its
   409 for an ask the agent's own view already answered names the ask's state. */
it.each([
  [409, { reason: 'moved_on' }, 'moved_on'],
  [409, { reason: 'hold_lost' }, 'hold_lost'],
  [409, { state: 'answered_in_tab' }, 'moved_on'],
  [409, { state: 'answered' }, '409'],
  [409, { reason: 'older_ask_open' }, '409'],
  [500, { reason: 'moved_on' }, '500'],
] as const)('reads a %i answer with %j as %s', async (status, body, expected) => {
  vi.mocked(authFetch).mockImplementation(async (_url, options) =>
    options?.method === 'POST' ? json(body, status) : json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  let refusal: unknown;
  await act(async () => {
    refusal = await view.result.current.answer(open.ask_id, { decision: 'deny' }).then(() => null, (error: unknown) => error);
  });
  expect(refusal instanceof AskAnswerRefused && refusal.reason ? refusal.reason : (refusal as Error).message).toBe(expected);
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open', submitting: false });
});

it.each([
  ['moved_on', { reason: 'moved_on' }],
  ['the Chat’s answer', { state: 'answered_in_tab' }],
])('reads a refusal for %s as no failure, and keeps the answers off in a card mounted again while the ask stays open', async (_label, body) => {
  const engine: FactoryAsk = { ...open, source: 'engine', harness: 'codex_engine', opened_seq: 12 };
  let current = snapshot([engine]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST' ? json(body, 409) : json(current));
  function View({ shown }: { shown: boolean }) {
    const { asks, answer } = useFactoryAsks('one');
    return shown ? <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /> : null;
  }
  const view = render(<View shown />);
  await openStream();
  fireEvent.click(await screen.findByRole('button', { name: 'Allow once' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled());
  expect(screen.getByText(/· Agent reports it moved on$/)).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  /* The user leaves the page and comes back while the ask is still open. */
  view.rerender(<View shown={false} />);
  view.rerender(<View shown />);
  expect(screen.getByRole('button', { name: 'Allow once' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
  expect(screen.getByText(/· Agent reports it moved on$/)).toBeVisible();
  current = snapshot([], 13);
  await act(async () => { Stream.instances[0].frame('ask.answered', { ask_id: engine.ask_id, opened_seq: 12, answered_in: 'tab' }, 13); });
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it('forgets a moved-on mark when a restore starts a new epoch that reuses the ask', async () => {
  const engine: FactoryAsk = { ...open, source: 'engine', harness: 'codex_engine', opened_seq: 12 };
  let current = snapshot([engine]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ reason: 'moved_on' }, 409) : json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  await act(async () => { await view.result.current.answer(engine.ask_id, { decision: 'allow_once' }).catch(() => {}); });
  expect(view.result.current.asks[0].movedOn).toBe(true);
  /* The restored store holds the same ask, open, at the same opening sequence. */
  vi.useFakeTimers();
  current = { ...snapshot([engine]), epoch: 8 };
  await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  expect(view.result.current.asks[0]).toMatchObject({ ask_id: engine.ask_id, storeEpoch: 8, state: 'open', movedOn: false });
});

it('reads an engine ask again once the sidecar may ask its engine whether it still waits', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(open.opened_at));
  const expiresAt = new Date(Date.now() + 1000).toISOString();
  const engine: FactoryAsk = { ...open, source: 'engine', harness: 'codex_engine', opened_seq: 12, expires_at: expiresAt };
  vi.mocked(authFetch).mockImplementation(async () => json(snapshot([engine])));
  renderHook(() => useFactoryAsks('one'));
  await act(async () => {});
  await act(async () => { await vi.advanceTimersByTimeAsync(1001); });
  expect(authFetch).toHaveBeenCalledTimes(2);
  /* ENGINE_RECORD_GRACE, two minutes past the deadline. */
  await act(async () => { await vi.advanceTimersByTimeAsync(119_000); });
  expect(authFetch).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(1_001); });
  expect(authFetch).toHaveBeenCalledTimes(3);
});

it('closes an engine approval that expired before this view opened to one row, as it does an MCP question', async () => {
  /* A sleep delayed the engine's own deadline, so it expired the ask well after expires_at. */
  const expired: FactoryAsk = { ...open, source: 'engine', harness: 'codex_engine', opened_seq: 9, state: 'expired',
    expiry_effect: 'deny', expires_at: '2026-12-02T12:00:00Z', closed_at: '2026-12-02T13:45:00Z' };
  vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([]), recent_expired_asks: [expired] }));
  const onOpenAgent = vi.fn();
  function View() {
    const { asks, answer } = useFactoryAsks('one');
    return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} onOpenAgent={onOpenAgent} />;
  }
  render(<View />);
  await openStream();
  expect(await screen.findByRole('heading', { name: 'Codex asked to run git status' })).toBeVisible();
  expect(document.querySelector('time[datetime="' + expired.closed_at + '"]')?.textContent)
    .toMatch(/^Expired .+ · the engine denied it on its own$/);
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Open the agent' }));
  expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith(expired.session_id, expired.project_id);
});

it('restarts from the snapshot after a stream error and releases the old store when the owner changes', async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(({ store }) => useFactoryAsks(store), { initialProps: { store: 'old-account' } });
  await openStream();
  const old = Stream.instances[0];
  const oldAnswer = view.result.current.answer;
  current = { ...snapshot([], 1), epoch: 10 };
  vi.useFakeTimers();
  await act(async () => { old.onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  expect(old.close).toHaveBeenCalled();
  expect(Stream.instances.at(-1)?.url).toContain('after=10%3A1');
  expect(view.result.current.asks).toHaveLength(0);
  vi.useRealTimers();
  view.rerender({ store: 'new-account' });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  expect(Stream.instances).toHaveLength(3);
  await expect(oldAnswer(open.ask_id, { decision: 'allow_once' })).rejects.toThrow('store changed');
  act(() => old.frame('ask.answered', { ask_id: open.ask_id, decision: 'allow_once', answered_in: 'inbox' }));
  expect(view.result.current.asks).toHaveLength(0);
  view.rerender({ store: 'old-account' });
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  await expect(oldAnswer(open.ask_id, { decision: 'allow_once' })).rejects.toThrow('store changed');
});

it('ignores an old answer receipt and keeps a restored ask’s own submission pending', async () => {
  let current = snapshot([open]);
  const replies: ((response: Response) => void)[] = [];
  const signals: AbortSignal[] = [];
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    signals.push(options.signal!);
    // A response already in flight can still arrive after cancellation.
    return new Promise<Response>(resolve => replies.push(resolve));
  });
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  let first!: ReturnType<typeof view.result.current.answer>;
  act(() => { first = view.result.current.answer(open.ask_id, { decision: 'allow_once' }); });
  current = { ...snapshot([{ ...open, summary: 'Restored permission' }]), epoch: 8 };
  await act(async () => { Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')); });
  await openStream(1);
  expect(view.result.current.asks[0]).toMatchObject({ storeEpoch: 8, submitting: false });
  expect(signals[0].aborted).toBe(true);

  let second!: ReturnType<typeof view.result.current.answer>;
  act(() => { second = view.result.current.answer(open.ask_id, { decision: 'deny' }); });
  expect(replies).toHaveLength(2);
  await act(async () => {
    replies[0](json({ ask_id: open.ask_id, state: 'answered' }));
    await first;
  });
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open', submitting: true, decision: null });
  await act(async () => {
    replies[1](json({ ask_id: open.ask_id, state: 'answered' }));
    await second;
  });
  expect(view.result.current.asks[0]).toMatchObject({ storeEpoch: 8, state: 'answered', decision: 'deny' });
});

it.each(['question', 'plan_review'])('uses the enriched %s label when its close replays after an outage', async (kind) => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  vi.useFakeTimers();
  current = snapshot([], 14);
  await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  await act(async () => { Stream.instances[1].frame('ask.answered', {
    ask_id: open.ask_id, answered_in: 'tab', display_kind: kind, display_summary: 'Review the next step',
  }, 14); });
  expect(view.result.current.asks).toHaveLength(1);
  expect(view.result.current.asks[0]).toMatchObject({
    state: 'answered_in_tab', kind, summary: 'Review the next step', grant: null,
  });
});

it('refreshes a folded queue once when its 60-second window expires during an idle stream', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(open.opened_at));
  const until = new Date(Date.now() + 1750).toISOString();
  let current = snapshot([{ ...open, repeatedly_asking: true, repeatedly_asking_until: until }]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await act(async () => {});
  expect(view.result.current.asks[0].repeatedly_asking).toBe(true);
  current = snapshot([open]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1751); });
  expect(view.result.current.asks[0].repeatedly_asking).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(authFetch).toHaveBeenCalledTimes(2);
});

it('replays the closing frame missed during a disconnect in the same epoch', async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  vi.useFakeTimers();
  current = snapshot([], 14);
  await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  expect(Stream.instances[1].url).toContain('after=7%3A12');
  await act(async () => { Stream.instances[1].frame('ask.answered', { ask_id: open.ask_id, answered_in: 'tab' }, 14); });
  expect(view.result.current.asks[0].state).toBe('answered_in_tab');
});

it('sends once across two mounted views, updates both cards and preserves unrelated input focus', async () => {
  let current = snapshot([open]);
  let deliver: (response: Response) => void = () => {};
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method === 'POST') return new Promise<Response>(resolve => { deliver = resolve; });
    return json(current);
  });
  function Views() {
    const { asks, answer } = useFactoryAsks('one');
    return <><input aria-label="Unrelated draft" />
      <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /><FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />
    </>;
  }
  render(<Views />);
  await openStream();
  const [first, second] = await screen.findAllByRole('button', { name: 'Allow once' });
  fireEvent.click(first);
  expect(second).toBeDisabled();
  fireEvent.click(second);
  const draft = screen.getByRole('textbox', { name: 'Unrelated draft' });
  draft.focus();
  current = snapshot([{ ...open, sent_at: open.opened_at }]);
  await act(async () => { deliver(json({ ask_id: open.ask_id, state: 'open', sent_at: open.opened_at })); });
  expect(screen.getAllByText(/· Sent$/)).toHaveLength(2);
  current = snapshot([], 13);
  await act(async () => { Stream.instances[0].frame('ask.answered', { ask_id: open.ask_id, answered_in: 'inbox', decision: 'allow_once' }); });
  expect(screen.getAllByText(/· Allowed once by you$/)).toHaveLength(2);
  expect(draft).toHaveFocus();
  expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});

it("sends a draft PR ask's Allow once once across two mounted views, as the decision alone, and shows the answer on both", async () => {
  const draft = draftPrAsk('draft-1', { session_id: 's1', opened_at: '2026-12-02T11:00:00Z' });
  let current = snapshot([draft]);
  let deliver: (response: Response) => void = () => {};
  vi.mocked(authFetch).mockImplementation(async (_url, init) => {
    if (init?.method === 'POST') return new Promise<Response>(resolve => { deliver = resolve; });
    return json(current);
  });
  function Views() {
    const { asks, answer } = useFactoryAsks('one');
    return <><FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /><FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /></>;
  }
  render(<Views />);
  await openStream();
  const [first, second] = await screen.findAllByRole('button', { name: 'Allow once' });
  fireEvent.click(first);
  expect(second).toBeDisabled();
  for (const deny of screen.getAllByRole('button', { name: 'Deny' })) expect(deny).toBeDisabled();
  fireEvent.click(second);
  const posts = vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST');
  expect(posts).toHaveLength(1);
  expect(String(posts[0][0])).toBe('http://localhost/api/v1/factory/asks/draft-1/answer');
  expect(JSON.parse(String(posts[0][1]?.body))).toStrictEqual({ decision: 'allow_once' });
  current = snapshot([{ ...draft, sent_at: draft.opened_at }]);
  await act(async () => { deliver(json({ ask_id: draft.ask_id, state: 'open', sent_at: draft.opened_at })); });
  expect(screen.getAllByText(/· Sent$/)).toHaveLength(2);
  current = snapshot([], 13);
  await act(async () => { Stream.instances[0].frame('ask.answered', { ask_id: draft.ask_id, answered_in: 'inbox', decision: 'allow_once' }); });
  expect(screen.getAllByText(/· Allowed once by you$/)).toHaveLength(2);
  expect(screen.getAllByText('Fix the flaky login test')).toHaveLength(2);
});

it('counts each open of the event stream, a replacement stream after an error too', async () => {
  vi.useFakeTimers();
  vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('one'));
  await act(async () => {});
  expect(view.result.current.streamOpens).toBe(0);
  await act(async () => { Stream.instances[0].onopen?.(); });
  expect(view.result.current.streamOpens).toBe(1);
  act(() => Stream.instances[0].onerror?.());
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await act(async () => { Stream.instances[1].onopen?.(); });
  expect(view.result.current.streamOpens).toBe(2);
});

it('keeps cached decisions disabled until the replacement stream is open and its snapshot arrives', async () => {
  vi.useFakeTimers();
  const answer = { decision: 'deny' } as const;
  const current = snapshot([open]);
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await act(async () => {});
  await expect(view.result.current.answer(open.ask_id, answer)).rejects.toThrow('reconnecting');
  await act(async () => { Stream.instances[0].onopen?.(); });
  const announcement = view.result.current.asks[0].announcementState;
  expect(view.result.current.asks[0].disconnected).toBe(false);
  act(() => Stream.instances[0].onerror?.());
  expect(view.result.current.asks[0].disconnected).toBe(true);
  await expect(view.result.current.answer(open.ask_id, answer)).rejects.toThrow('reconnecting');
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  let resumeRead!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { resumeRead = resolve; }));
  act(() => Stream.instances[1].onopen?.());
  await expect(view.result.current.answer(open.ask_id, answer)).rejects.toThrow('reconnecting');
  await act(async () => { resumeRead(json(current)); });
  expect(view.result.current.asks[0].disconnected).toBe(false);
  expect(view.result.current.asks[0].announcementState).toBe(announcement);
  expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
});

it("tells a view of each store change, an ask's or any other, and of a replaced store, but not of its own first load", async () => {
  let current = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const moved = vi.fn();
  const view = renderHook(() => useFactoryAsks('one'));
  view.result.current.subscribeStoreMoved(moved);
  await openStream();
  const stream = Stream.instances[0];
  expect(moved).not.toHaveBeenCalled();
  act(() => stream.frame('mail.sent', {}, 13));
  expect(moved).toHaveBeenCalledTimes(1);
  act(() => stream.frame('mail.sent', {}, 13));
  expect(moved).toHaveBeenCalledTimes(1);
  act(() => stream.dispatchEvent(new MessageEvent('factory-state-changed')));
  expect(moved).toHaveBeenCalledTimes(2);
  current = snapshot([open], 14);
  act(() => stream.frame('ask.opened', { ask_id: 'ask/2' }, 14));
  expect(moved).toHaveBeenCalledTimes(3);
  await act(async () => {});
  const heard = moved.mock.calls.length;
  current = { ...snapshot([], 1), epoch: 10 };
  vi.useFakeTimers();
  await act(async () => { stream.onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  expect(moved).toHaveBeenCalledTimes(heard + 1);
});

/* The state leaves each part out unless a read asks for it, and the store
   asks only while a view follows the part. */
it('asks the state for a part only while a view follows it, reading at once for the first follower', async () => {
  /* The sidecar names the parts it sent (`included`). */
  vi.mocked(authFetch).mockImplementation(async url =>
    json({ ...snapshot([open]), included: new URL(String(url)).searchParams.getAll('include') }));
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  const paths = () => vi.mocked(authFetch).mock.calls.map(([url]) => new URL(String(url)).search);
  expect(paths().every(search => search === '')).toBe(true);
  const reads = paths().length;
  let release!: () => void;
  await act(async () => { release = view.result.current.followPart('repositories'); });
  expect(paths().slice(reads)).toEqual(['?include=repositories']);
  /* A second follower of the same part reads nothing more. */
  let second!: () => void;
  await act(async () => { second = view.result.current.followPart('repositories'); });
  expect(paths()).toHaveLength(reads + 1);
  await act(async () => { view.result.current.followPart('dropped'); });
  expect(paths().at(-1)).toBe('?include=dropped&include=repositories');
  release();
  second();
  /* The shown snapshot holds the repositories, so following them again reads nothing. */
  const held = paths().length;
  await act(async () => { view.result.current.followPart('repositories')(); });
  expect(paths()).toHaveLength(held);
  vi.useFakeTimers();
  await act(async () => {
    Stream.instances[0].frame('mail.sent', {}, 13);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(paths().at(-1)).toBe('?include=dropped');
});

/* A kept view the pane doesn't show asks for nothing, wherever it calls
   useFollowPart, and asks again once it shows. Outside the workspace a view
   counts as shown. */
it('follows a part only while the view that asks for it shows', () => {
  const followPart = vi.fn<(part: FactoryStateInclude) => () => void>(() => vi.fn());
  let shown = false;
  const view = renderHook(() => useFollowPart(followPart, 'repositories'), {
    wrapper: ({ children }: { children: ReactNode }) => <WorkspaceViewShownContext.Provider value={shown}>{children}</WorkspaceViewShownContext.Provider>,
  });
  expect(followPart).not.toHaveBeenCalled();
  shown = true;
  view.rerender();
  expect(followPart).toHaveBeenCalledExactlyOnceWith('repositories');
  const release = followPart.mock.results[0].value;
  shown = false;
  view.rerender();
  expect(release).toHaveBeenCalledOnce();
  renderHook(() => useFollowPart(followPart, 'dropped'));
  expect(followPart).toHaveBeenLastCalledWith('dropped');
});

/* A view that follows a part while a read that left the part out is in
   flight gets it from the read right after, not at the next frame. */
it('reads a part again when its follower arrives during a read that left it out', async () => {
  let hold: Promise<void> | null = null;
  vi.mocked(authFetch).mockImplementation(async url => {
    const included = new URL(String(url)).searchParams.getAll('include');
    if (hold) await hold;
    return json({ ...snapshot([open]), included });
  });
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  const paths = () => vi.mocked(authFetch).mock.calls.map(([url]) => new URL(String(url)).search);
  let release!: () => void;
  await act(async () => { release = view.result.current.followPart('dropped'); });
  expect(paths().at(-1)).toBe('?include=dropped');
  release();
  let land!: () => void;
  hold = new Promise(resolve => { land = resolve; });
  vi.useFakeTimers();
  await act(async () => {
    Stream.instances[0].frame('mail.sent', {}, 13);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(paths().at(-1)).toBe('');
  const reads = paths().length;
  act(() => { view.result.current.followPart('dropped'); });
  hold = null;
  await act(async () => { land(); await vi.advanceTimersByTimeAsync(0); });
  expect(paths().slice(reads)).toEqual(['?include=dropped']);
  expect(view.result.current.snapshot?.left_out).toEqual(['repositories']);
});

/* A Start's new row shows from the Start box's answer before the next read
   of the state, and a read from before the create keeps it until one at or
   past it holds the row itself. */
it("shows a Start's row from its answer at once and keeps it through a read from before it", async () => {
  let current: object = snapshot([open]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  const reads = vi.mocked(authFetch).mock.calls.length;
  const started = { ...workItem(2, { title: 'Started' }), repositories: null };
  const proposal: FactoryAsk = { ...open, ask_id: 'start-1', opened_seq: 14, work_item_id: started.id };
  act(() => showStartedRows({ epoch: 7, as_of_seq: 14, work_items: [started], open_asks: [proposal] }));
  expect(vi.mocked(authFetch).mock.calls).toHaveLength(reads);
  const titles = () => view.result.current.snapshot?.work_items.map(row => row.title);
  expect(titles()).toEqual(['Started']);
  expect(view.result.current.asks.map(row => row.ask_id)).toContain('start-1');
  vi.useFakeTimers();
  await act(async () => {
    Stream.instances[0].frame('mail.sent', {}, 13);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(vi.mocked(authFetch).mock.calls.length).toBeGreaterThan(reads);
  expect(titles()).toEqual(['Started']);
  current = snapshot([open], 14);
  await act(async () => {
    Stream.instances[0].frame('mail.sent', {}, 14);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(titles()).toEqual([]);
});

/* The window's views share one store, so each of them hears its moves, and
   one that leaves hears no more. */
it('tells every subscribed view of a store change, until its release', async () => {
  vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const inbox = vi.fn();
  const coordinator = vi.fn();
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  view.result.current.subscribeStoreMoved(inbox);
  const release = view.result.current.subscribeStoreMoved(coordinator);
  await openStream();
  const stream = Stream.instances[0];
  act(() => stream.frame('mail.sent', {}, 13));
  expect(inbox).toHaveBeenCalledOnce();
  expect(coordinator).toHaveBeenCalledOnce();
  release();
  act(() => stream.frame('mail.sent', {}, 14));
  expect(inbox).toHaveBeenCalledTimes(2);
  expect(coordinator).toHaveBeenCalledOnce();
});

/* A model request's telemetry changes only costs, so it moves no view to
   read again; the Inbox reads for it only while a view follows costs. */
it("tells a view of no model request's telemetry", async () => {
  vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const moved = vi.fn();
  const view = renderHook(() => useFactoryAsks('one'));
  view.result.current.subscribeStoreMoved(moved);
  await openStream();
  const stream = Stream.instances[0];
  act(() => stream.frame('usage.request', {}, 13));
  expect(moved).not.toHaveBeenCalled();
  act(() => stream.frame('mail.sent', {}, 14));
  expect(moved).toHaveBeenCalledOnce();
});

/* A tray send changes no store a view reads: the Library page that shows
   the send reads its tray again from its own stream. */
it("tells a view of no tray send's change, and the Inbox reads nothing for it", async () => {
  vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const moved = vi.fn();
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  view.result.current.subscribeStoreMoved(moved);
  await openStream();
  const stream = Stream.instances[0];
  const reads = vi.mocked(authFetch).mock.calls.length;
  vi.useFakeTimers();
  await act(async () => {
    stream.frame('tray_send.changed', { page_id: 'p1', send_id: 's1' }, 13);
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(moved).not.toHaveBeenCalled();
  expect(vi.mocked(authFetch).mock.calls.length).toBe(reads);
  act(() => stream.frame('mail.sent', {}, 14));
  expect(moved).toHaveBeenCalledOnce();
});

describe("the stream's state a work item's page follows", () => {
  it('is live only while the stream is open and read since it opened, and names the store epoch', async () => {
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
    const view = renderHook(() => useFactoryAsks('one'));
    await waitFor(() => expect(view.result.current.snapshot).not.toBeNull());
    expect(view.result.current).toMatchObject({ live: false, epoch: 7 });
    await openStream();
    await waitFor(() => expect(view.result.current.live).toBe(true));
    vi.useFakeTimers();
    await act(async () => { Stream.instances[0].onerror?.(); });
    expect(view.result.current.live).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    vi.useRealTimers();
    expect(view.result.current.live).toBe(false);
    await openStream(1);
    await waitFor(() => expect(view.result.current.live).toBe(true));
  });

  it("counts each frame that names a work item, by its own ID or its session's, a tray send's and a comment's too, but no model request", async () => {
    const item = workItemUuid(1);
    vi.mocked(authFetch).mockImplementation(async () => json(inboxSnapshot({ epoch: 7, as_of_seq: 12, sessions: [agent('s9', item)] })));
    const view = renderHook(() => useFactoryAsks('one'));
    await openStream();
    await waitFor(() => expect(view.result.current.live).toBe(true));
    const changes = view.result.current.workItemChanges;
    const heard = vi.fn();
    changes.subscribe(heard);
    const stream = Stream.instances[0];
    act(() => {
      stream.frame('stopped', {}, 13, { work_item_id: item });
      stream.frame('turn.started', {}, 14, { session_id: 's9' });
      stream.frame('tray_send.changed', { send_id: 'snd_1', page_id: 'pg_1' }, 15, { work_item_id: item, session_id: 's9' });
      stream.frame('usage.request', {}, 16, { work_item_id: item });
      stream.frame('mail.sent', {}, 17, { session_id: 'another' });
      stream.frame('work_item.comment_added', { comment_id: 'c1' }, 18, { work_item_id: item });
      stream.frame('stopped', {}, 15, { work_item_id: item });
    });
    expect(changes.of(item)).toEqual({ events: 4, sends: 1, chat: 1, comments: 1 });
    expect(changes.of(workItemUuid(2))).toEqual({ events: 0, sends: 0, chat: 0, comments: 0 });
    expect(heard).toHaveBeenCalledTimes(4);
    expect(view.result.current.workItemChanges).toBe(changes);
  });

  /* A launch's own frames name its work item; a later frame of the session
     may name none before the next snapshot lists the session. */
  it("counts a frame of a session that joined a work item after the last snapshot, by its launch's frame", async () => {
    const item = workItemUuid(1);
    const other = workItemUuid(2);
    vi.mocked(authFetch).mockImplementation(async () => json(inboxSnapshot({ epoch: 7, as_of_seq: 12, sessions: [agent('s9', item)] })));
    const view = renderHook(() => useFactoryAsks('one'));
    await openStream();
    await waitFor(() => expect(view.result.current.live).toBe(true));
    const changes = view.result.current.workItemChanges;
    const stream = Stream.instances[0];
    act(() => {
      stream.frame('stopped', {}, 13, { session_id: 'new' });
      stream.frame('session.launching', {}, 14, { session_id: 'new', work_item_id: other });
      stream.frame('stopped', {}, 15, { session_id: 'new' });
      /* The snapshot's own session keeps its work item. */
      stream.frame('mail.sent', {}, 16, { session_id: 's9', work_item_id: other });
      stream.frame('stopped', {}, 17, { session_id: 's9' });
    });
    expect(changes.of(other)).toEqual({ events: 3, sends: 0, chat: 0, comments: 0 });
    expect(changes.of(item)).toEqual({ events: 1, sends: 0, chat: 0, comments: 0 });
  });

  /* The coordinator works on no work item. Its append to one's description
     names that work item and the coordinator's own session, and only a
     launch joins a session to a work item. */
  it("counts a coordinator's append for its work item and none of the coordinator's later frames, while a launch still joins its session", async () => {
    const appendedTo = workItemUuid(1);
    const launchedOn = workItemUuid(2);
    vi.mocked(authFetch).mockImplementation(async () => json(inboxSnapshot({ epoch: 7, as_of_seq: 12,
      sessions: [agent('coordinator-1', null, { name: 'coordinator-general', flow_agent: 'coordinator' })] })));
    const view = renderHook(() => useFactoryAsks('one'));
    await openStream();
    await waitFor(() => expect(view.result.current.live).toBe(true));
    const changes = view.result.current.workItemChanges;
    const stream = Stream.instances[0];
    act(() => stream.frame('report.written', { page_id: 'pg_note', report_kind: 'note', version: 2 }, 13,
      { session_id: 'coordinator-1', work_item_id: appendedTo }));
    const appended = changes.of(appendedTo);
    expect(appended).toEqual({ events: 1, sends: 0, chat: 0, comments: 0 });
    const heard = vi.fn();
    changes.subscribe(heard);
    act(() => {
      stream.frame('turn.started', {}, 14, { session_id: 'coordinator-1' });
      stream.frame('mail.sent', {}, 15, { session_id: 'coordinator-1' });
      stream.frame('turn.ended', {}, 16, { session_id: 'coordinator-1' });
    });
    /* The work item's page sees the same counts, so it reads nothing again. */
    expect(changes.of(appendedTo)).toBe(appended);
    expect(heard).not.toHaveBeenCalled();
    /* An agent's launch joins its session, so its later frames count for its work item. */
    act(() => {
      stream.frame('session.launching', {}, 17, { session_id: 'build-1', work_item_id: launchedOn });
      stream.frame('stopped', {}, 18, { session_id: 'build-1' });
      stream.frame('turn.started', {}, 19, { session_id: 'coordinator-1' });
    });
    expect(changes.of(launchedOn)).toEqual({ events: 2, sends: 0, chat: 0, comments: 0 });
    expect(changes.of(appendedTo)).toBe(appended);
  });
});

it("reads a refused answer's status and detail", async () => {
  const body = { decision: 'start', opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null } as const;
  vi.mocked(authFetch).mockResolvedValueOnce(json({ detail: 'unsupported_start_proposal' }, 422));
  const refused = postFactoryAnswer('ask1', body, new AbortController().signal);
  await expect(refused).rejects.toBeInstanceOf(AskAnswerRefused);
  await expect(refused).rejects.toMatchObject({ status: 422, detail: 'unsupported_start_proposal', reason: null });
  vi.mocked(authFetch).mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
  await expect(postFactoryAnswer('ask1', body, new AbortController().signal)).rejects.toMatchObject({ status: 502, detail: null });
});

it("reads a refused rule answer's reason, not a proposal's detail", async () => {
  for (const body of [{ items: [{ index: 0, decision: 'save' as const }] }, { retry: true as const }]) {
    vi.mocked(authFetch).mockResolvedValueOnce(json({ reason: 'quote_changed' }, 409));
    const refused = postFactoryAnswer('ask1', body, new AbortController().signal);
    await expect(refused).rejects.toThrow('quote_changed');
    await expect(refused).rejects.not.toBeInstanceOf(AskAnswerRefused);
  }
});

it("reads a refused change card answer's reason, so the card can draw itself again", async () => {
  const body = { items: [{ index: 0, apply: true }] };
  vi.mocked(authFetch).mockResolvedValueOnce(json({ reason: 'card_changed' }, 409));
  const refused = postFactoryAnswer('change-1', body, new AbortController().signal);
  await expect(refused).rejects.toBeInstanceOf(AskAnswerRefused);
  await expect(refused).rejects.toMatchObject({ status: 409, bodyReason: 'card_changed' });
});

it('accepts refreshed ask data when unrelated stream traffic passes the snapshot cursor', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  const stream = Stream.instances[0];
  let finishRead!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  act(() => stream.dispatchEvent(new MessageEvent('factory-state-changed')));
  const reads = fetch.mock.calls.length;
  act(() => {
    stream.frame('tool.used', {}, 13);
    stream.frame('usage.request', {}, 14);
  });
  await act(async () => { finishRead(json(snapshot([{ ...open, refused_at: open.opened_at }], 12))); });
  expect(view.result.current.asks[0].refused_at).toBe(open.opened_at);
  expect(fetch).toHaveBeenCalledTimes(reads);
  expect(stream.close).not.toHaveBeenCalled();
});

it('reads the Inbox again for a session change but not for a tray send change', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const stream = Stream.instances[0];
  vi.useFakeTimers();
  const reads = fetch.mock.calls.length;
  await act(async () => {
    stream.frame('tray_send.changed', { send_id: 'snd_1', page_id: 'pg_1', state: 'read', reason: null, note_count: 1 }, 13);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(fetch).toHaveBeenCalledTimes(reads);
  fetch.mockImplementation(async () => json(snapshot([open], 14)));
  await act(async () => {
    stream.frame('session.changed', { session_id: 's1', state: 'working' }, 14);
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(fetch).toHaveBeenCalledTimes(reads + 1);
});

/* An answered send marks its work item New, so the Inbox shows the mark
   within one frame window. */
it('reads the Inbox again for an answered tray send', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  const stream = Stream.instances[0];
  vi.useFakeTimers();
  const reads = fetch.mock.calls.length;
  fetch.mockImplementation(async () => json(snapshot([open], 13)));
  await act(async () => {
    stream.frame('tray_send.changed', { send_id: 'snd_1', page_id: 'pg_1', state: 'answered', reason: null, note_count: 1 }, 13);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(reads + 1);
});

/* An agent's append to a work item's description comes as `report.written`
   with no state change, so the snapshot read the frame brings counts the
   frame's page, and its work item unless the page is a note
   (`libraryWrites`), which that work item's page reads its files again on.
   The work item's page list leaves notes out, so a note's version counts no
   work item. `fileRead`, which every such page reads again on, stays for
   the changes that come with no event. */
it("counts a report.written frame's page, and its work item for a page other than a note, once the snapshot it brings lands, and moves fileRead for none", async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  await waitFor(() => expect(view.result.current.live).toBe(true));
  const stream = Stream.instances[0];
  vi.useFakeTimers();
  const opened = view.result.current.fileRead;
  const counts = () => {
    const { workItems, pages } = view.result.current.libraryWrites;
    return { workItems: Object.fromEntries(workItems), pages: Object.fromEntries(pages) };
  };
  expect(counts()).toEqual({ workItems: {}, pages: {} });
  const item = open.work_item_id!;
  const other = workItemUuid(2);
  let reads = fetch.mock.calls.length;
  /* Frames of other kinds read the snapshot and count nothing. */
  for (const [seq, kind] of [[13, 'session.changed'], [14, 'work_item.changed']] as const) {
    await act(async () => {
      stream.frame(kind, { session_id: 's1' }, seq, { work_item_id: item });
      await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
    });
    expect(fetch).toHaveBeenCalledTimes(++reads);
    expect(counts()).toEqual({ workItems: {}, pages: {} });
  }
  /* The append's frame counts nothing until its snapshot lands. */
  let finishRead!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  await act(async () => {
    stream.frame('report.written', { page_id: 'pg_note', report_kind: 'note', version: 3 }, 15, { work_item_id: item, session_id: 's1' });
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(++reads);
  expect(counts()).toEqual({ workItems: {}, pages: {} });
  await act(async () => { finishRead(json(snapshot([open], 15))); });
  expect(counts()).toEqual({ workItems: {}, pages: { pg_note: 1 } });
  /* Saves inside one frame window share one read, which counts each work
     item and page once: two of this work item's and another work item's.
     Only the finding counts its work item. */
  await act(async () => {
    stream.frame('report.written', { page_id: 'pg_findings', report_kind: 'findings', version: 1 }, 16, { work_item_id: item });
    stream.frame('report.written', { page_id: 'pg_note', report_kind: 'note', version: 4 }, 17, { work_item_id: item });
    stream.frame('report.written', { page_id: 'pg_other', report_kind: 'note', version: 2 }, 18, { work_item_id: other });
    stream.frame('report.written', { page_id: 'pg_other_findings', report_kind: 'findings', version: 1 }, 19, { work_item_id: other });
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(++reads);
  const written = { workItems: { [item]: 1, [other]: 1 }, pages: { pg_note: 2, pg_findings: 1, pg_other: 1, pg_other_findings: 1 } };
  expect(counts()).toEqual(written);
  /* The read a later frame of another kind brings counts no further. */
  await act(async () => {
    stream.frame('session.changed', { session_id: 's1' }, 20);
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(++reads);
  expect(counts()).toEqual(written);
  /* A frame whose data names no page doesn't match ReportWritten, so it counts nothing. */
  await act(async () => {
    stream.frame('report.written', { report_kind: 'findings', version: 5 }, 21, { work_item_id: other });
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(reads + 1);
  expect(counts()).toEqual(written);
  /* No append moved the count every page reads its files again on. */
  expect(view.result.current.fileRead).toBe(opened);
});

/* A change the store reports with no event, such as an answered ask's
   failure, comes as `factory-state-changed`. The snapshot read it brings
   counts as a file read (`fileRead`), which a work item's History reads its
   first page again on, once that read lands. */
it('moves fileRead by one once the snapshot read after a factory-state-changed frame lands', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('state-changed'));
  await openStream();
  await waitFor(() => expect(view.result.current.live).toBe(true));
  const opened = view.result.current.fileRead;
  let finishRead!: (value: Response) => void;
  fetch.mockImplementationOnce(() => new Promise(resolve => { finishRead = resolve; }));
  const reads = fetch.mock.calls.length;
  act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(reads + 1));
  expect(view.result.current.fileRead).toBe(opened);
  await act(async () => { finishRead(json(snapshot([open], 13))); });
  expect(view.result.current.fileRead).toBe(opened + 1);
});

/* A snapshot read that fails after a `report.written` frame keeps the
   frame's page and work item for the retry's read, so the pages that show
   them still read their files again, once. */
it("counts a report.written frame's page and work item once when the read after it fails and the retry's read lands", async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  await waitFor(() => expect(view.result.current.live).toBe(true));
  const stream = Stream.instances[0];
  vi.useFakeTimers();
  const counts = () => {
    const { workItems, pages } = view.result.current.libraryWrites;
    return { workItems: Object.fromEntries(workItems), pages: Object.fromEntries(pages) };
  };
  const item = open.work_item_id!;
  fetch.mockImplementation(async () => json(snapshot([open], 13)));
  fetch.mockRejectedValueOnce(new Error('offline'));
  const reads = fetch.mock.calls.length;
  await act(async () => {
    stream.frame('report.written', { page_id: 'pg_findings', report_kind: 'findings', version: 1 }, 13, { work_item_id: item });
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(reads + 1);
  expect(view.result.current.live).toBe(false);
  expect(counts()).toEqual({ workItems: {}, pages: {} });
  /* The retry reads again a second later, and its snapshot counts the frame. */
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(fetch).toHaveBeenCalledTimes(reads + 2);
  expect(counts()).toEqual({ workItems: { [item]: 1 }, pages: { pg_findings: 1 } });
  /* The stream the retry opened reads again on its open, and counts the frame no further. */
  const reopened = Stream.instances[1];
  await act(async () => {
    reopened.onopen?.();
    await vi.advanceTimersByTimeAsync(INBOX_FRAME_READ_MS);
  });
  expect(fetch).toHaveBeenCalledTimes(reads + 3);
  expect(view.result.current.live).toBe(true);
  expect(counts()).toEqual({ workItems: { [item]: 1 }, pages: { pg_findings: 1 } });
});

it('publishes a waiting Inbox permission while newer tool events keep arriving', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([])));
  const view = renderHook(() => useFactoryAsks('one', { followInbox: true }));
  await openStream();
  vi.useFakeTimers();
  const stream = Stream.instances[0];
  const opening = { ...open, answerable_in: ['tab'] as FactoryAsk['answerable_in'], opened_seq: 13 };
  let seq = 13;
  let finishRead!: () => void;
  fetch.mockImplementation(() => {
    const current = json(snapshot([opening], seq));
    return new Promise(resolve => { finishRead = () => resolve(current); });
  });
  const initialReads = fetch.mock.calls.length;
  act(() => stream.frame('ask.opened', opening, seq));
  for (let n = 0; n < 20; n++) {
    await act(async () => {
      stream.frame('tool.used', { tool_name: 'Read' }, ++seq);
      finishRead();
    });
    expect(view.result.current.asks).toEqual([expect.objectContaining({ ask_id: open.ask_id, disconnected: false })]);
    if (n < 19) await act(async () => { await vi.advanceTimersByTimeAsync(250); });
  }
  expect(fetch).toHaveBeenCalledTimes(initialReads + 20);
});

it('retains a replayed opening that closes before the snapshot can contain it', async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([])));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  vi.useFakeTimers();
  const afterClose = snapshot([], 14);
  fetch.mockImplementation(async () => json(afterClose));
  await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  const replay = Stream.instances[1];
  await act(async () => { replay.onopen?.(); replay.frame('ask.opened', open, 13); });
  expect(view.result.current.asks).toHaveLength(0);
  await act(async () => { replay.frame('ask.answered', { ask_id: open.ask_id, answered_in: 'tab' }, 14); });
  expect(view.result.current.asks).toHaveLength(1);
  expect(view.result.current.asks[0]).toMatchObject({
    ask_id: open.ask_id, project_id: open.project_id, summary: open.summary,
    kind: 'permission', state: 'answered_in_tab', answerable_in: [],
  });
});

/* A Claude Code agent's own question that its tab answered before any
   snapshot listed it keeps the questions its opening carried, so History
   words it by its text, not by AskUserQuestion, its summary. A question the
   stream cut out of shape reads as none. */
it("keeps a Claude Code question's text from its opening when its tab answers it before any snapshot lists it", async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([])));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  fetch.mockImplementation(async () => json(snapshot([], 16)));
  const stream = Stream.instances[0];
  const checks = { text: 'Which checks run?', multi_select: true, is_other: false,
    options: [{ label: 'Lint, format', description: null }, { label: 'Unit tests', description: null }] };
  const question = { ...open, kind: 'question', harness: 'claude_code', grant: null, summary: 'AskUserQuestion', answerable_in: ['tab'] };
  await act(async () => {
    stream.frame('ask.opened', { ...question, questions: [checks] }, 13, { source: 'hook' });
    stream.frame('ask.answered', { ask_id: open.ask_id, opened_seq: 13, answered_in: 'tab' }, 14);
    stream.frame('ask.opened', { ...question, ask_id: 'ask/2', questions: [{ text: 'Which checks run?' }] }, 15, { source: 'hook' });
    stream.frame('ask.answered', { ask_id: 'ask/2', opened_seq: 15, answered_in: 'tab' }, 16);
  });
  const t = sharedTranslator('factory');
  const closed = (askId: string) => view.result.current.asks.find(row => row.ask_id === askId)!;
  expect(closed(open.ask_id)).toMatchObject({ state: 'answered_in_tab', source: 'hook', questions: [checks] });
  expect(hookQuestionHeading(closed(open.ask_id), t)).toBe('Which checks run?');
  expect(closed('ask/2')).toMatchObject({ state: 'answered_in_tab', questions: [] });
  expect(hookQuestionHeading(closed('ask/2'), t)).toBe('Claude Code asks a question in its Terminal');
});

/* A replayed opening's body is history: it can name an ID the store has
   since rewritten. The event's own row carries the current ID. */
it("names a replayed opening's work item by the event's current ID, not the ID its body recorded", async () => {
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([])));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  vi.useFakeTimers();
  fetch.mockImplementation(async () => json(snapshot([], 14)));
  await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
  const replay = Stream.instances[1];
  await act(async () => {
    replay.onopen?.();
    replay.frame('ask.opened', { ...open, work_item_id: 'wi_3' }, 13, { work_item_id: open.work_item_id });
  });
  await act(async () => { replay.frame('ask.answered', { ask_id: open.ask_id, answered_in: 'tab' }, 14); });
  expect(view.result.current.asks).toEqual([expect.objectContaining({ ask_id: open.ask_id, work_item_id: open.work_item_id })]);
});

it('aborts a stalled snapshot and retries without changing stores', async () => {
  vi.useFakeTimers();
  let stalled!: AbortSignal;
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
  fetch.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
    stalled = init!.signal!;
    stalled.addEventListener('abort', () => reject(stalled.reason), { once: true });
  }));
  const view = renderHook(() => useFactoryAsks('one'));
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(stalled.aborted).toBe(true);
  expect(view.result.current.error).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  await act(async () => { Stream.instances[0].onopen?.(); });
  expect(view.result.current.error).toBe(false);
  expect(view.result.current.asks[0]).toMatchObject({ ask_id: open.ask_id, disconnected: false });
});

/* The card shows the start line Start sends and who proposed it, so a
   proposal the desktop can't read fails the read rather than reach a card. */
it("shows a proposal it can read, and fails the read on one out of the contract's shape", async () => {
  const proposal = {
    flow_agent: 'build', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
    start_line: 'Build work item 00000012.', proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha',
  } as const;
  const next = { ...open, ask_id: 'proposal-1', opened_seq: 12, kind: 'next_agent' as const, proposal };
  let current: unknown = snapshot([next]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('owner-a'));
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]?.proposal).toEqual(proposal));
  expect(view.result.current.error).toBe(false);
  current = snapshot([{ ...next, proposal: { ...proposal, start_line: undefined } as never }], 13);
  act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })));
  await waitFor(() => expect(view.result.current.error).toBe(true));
});

it('reloads the snapshot at an ask deadline without a new stream event', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(open.opened_at));
  let current = snapshot([{ ...open, expires_at: new Date(Date.now() + 1750).toISOString() }]);
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await act(async () => {});
  expect(view.result.current.asks).toHaveLength(1);
  current = snapshot([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(1751); });
  expect(view.result.current.asks).toHaveLength(0);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  ['ask_42-OK', 'ask_42-OK/answer'],
  ['~old', '~fm9sZA/answer?id_encoding=base64url'],
  ['📝/id', '~8J-TnS9pZA/answer?id_encoding=base64url'],
])('posts %s through its canonical answer URL', async (id, expected) => {
  const ask = { ...open, ask_id: id };
  const fetch = vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === 'POST'
    ? json({ ask_id: id, state: 'open', sent_at: open.opened_at }) : json(snapshot([ask])));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  await act(() => view.result.current.answer(id, { decision: 'allow_once' }));
  expect(fetch.mock.calls.find(([, init]) => init?.method === 'POST')?.[0])
    .toBe('http://localhost/api/v1/factory/asks/' + expected);
});

it('correlates terminal events by their opening sequence when several preview IDs are identical', async () => {
  const previewId = '[redacted]';
  const first = { ...open, ask_id: 'long/' + 'x'.repeat(8200), opened_seq: 10, summary: 'Oldest permission' };
  const other = { ...open, ask_id: previewId, opened_seq: 11, summary: 'Permission still pending' };
  let current = snapshot([first, other]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  const stream = Stream.instances[0];
  // The snapshot no longer has the first row when its close reaches the view.
  current = snapshot([other], 14);
  await act(async () => { stream.dispatchEvent(new MessageEvent('factory-state-changed')); });
  await act(async () => { stream.frame('ask.answered', { ask_id: previewId, opened_seq: 10, answered_in: 'inbox', decision: 'deny' }, 13); });
  expect(view.result.current.asks).toEqual(expect.arrayContaining([
    expect.objectContaining({ ask_id: first.ask_id, state: 'answered', decision: 'deny' }),
    expect.objectContaining({ ask_id: other.ask_id, state: 'open' }),
  ]));
  // An unknown opening cannot close the row whose ID happens to match the preview.
  await act(async () => { stream.frame('ask.withdrawn', { ask_id: previewId, opened_seq: 2, reason: 'Agent ended' }, 14); });
  expect(view.result.current.asks.find(row => row.opened_seq === 11)?.state).toBe('open');
  // Neither of these asks appears in any snapshot. Both terminal outcomes survive.
  current = snapshot([other], 18);
  await act(async () => {
    stream.frame('ask.opened', { ...open, ask_id: previewId, summary: 'Ask A', kind: 'question',
      expiry_effect: 'no_answer', harness: 'codex_engine' }, 15);
    stream.frame('ask.opened', { ...open, ask_id: previewId, summary: 'Ask B' }, 16);
    stream.frame('ask.withdrawn', { ask_id: previewId, opened_seq: 16, reason: 'Agent ended' }, 17);
    stream.frame('ask.expired', { ask_id: previewId, opened_seq: 15 }, 18);
  });
  expect(view.result.current.asks).toHaveLength(4);
  expect(view.result.current.asks).toEqual(expect.arrayContaining([
    expect.objectContaining({ opened_seq: 15, summary: 'Ask A', state: 'expired', harness: 'codex_engine' }),
    expect.objectContaining({ opened_seq: 16, summary: 'Ask B', state: 'withdrawn' }),
  ]));
});

it('keeps distinct legacy rows when both have zero as their missing opening sequence', async () => {
  const one = { ...open, ask_id: 'legacy-one', opened_seq: 0 };
  const two = { ...open, ask_id: 'legacy-two', opened_seq: 0 };
  let current = snapshot([one, two]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  expect(view.result.current.asks.map(row => row.ask_id)).toEqual(['legacy-one', 'legacy-two']);
  current = snapshot([two], 13);
  await act(async () => {
    Stream.instances[0].frame('ask.withdrawn', { ask_id: one.ask_id, opened_seq: 0, reason: 'Agent ended' });
  });
  expect(view.result.current.asks.map(row => [row.ask_id, row.state])).toEqual([
    ['legacy-two', 'open'], ['legacy-one', 'withdrawn'],
  ]);
});

it('starts the accepted proposal from its current opening once, including when the card closes before the receipt arrives', async () => {
  const ask = { ...open, ask_id: 'proposal-1', opened_seq: 12, kind: 'next_agent' as const };
  let complete!: (response: Response) => void;
  let current = snapshot([ask]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) =>
    options?.method === 'POST' ? new Promise(resolve => { complete = resolve; }) : json(current));
  hostedLaunch.mockResolvedValue({ ok: true, agent: { sessionId: 'start-12' } });
  const view = renderHook(() => useFactoryAsks('owner-a'));
  await openStream();
  const body = { decision: 'start' as const, opened_seq: 12, pick: { model: 'opus', effort: 'high' as const, ultracode: false }, memory_level: 'normal' as const };
  let first!: ReturnType<typeof view.result.current.answer>;
  act(() => { first = view.result.current.answer(ask.ask_id, body); });
  await expect(view.result.current.answer(ask.ask_id, body)).rejects.toThrow('already in progress');
  expect(hostedLaunch).not.toHaveBeenCalled();
  current = snapshot([], 13);
  act(() => Stream.instances[0].frame('ask.answered', { ask_id: ask.ask_id, opened_seq: 12, decision: 'start' }));
  await act(async () => {
    complete(json({ ask_id: ask.ask_id, state: 'answered' }));
    await first;
  });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(ask.ask_id, undefined, {expectedOpenedSeq: 12, acknowledgedWarnings: undefined});
});

/* Main runs Claude Code for a launch that names no harness, and the go
   check then refuses the Codex tab's go. */
it("names the user's own Codex to main when an answered start launches it", async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12 };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ ask_id: row.ask_id, state: 'answered' }) : json(snapshot([row])));
  hostedLaunch.mockResolvedValue({ ok: true, agent: { sessionId: 'start-12' } });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  const body = { decision: 'start' as const, opened_seq: 12, pick: { harness: 'codex_tab' as const, model: null, effort: null, ultracode: false },
    memory_level: null };
  await act(async () => { await view.result.current.answer(row.ask_id, body); });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(row.ask_id, undefined, {
    expectedOpenedSeq: 12, acknowledgedWarnings: undefined, harness: 'codex_tab',
  });
});

/* The ask closes with its answer, and its launch runs on: the work item's
   page reads the mark (useStartingAgent). */
it("keeps a Start's closed ask marked as sending until its launch ends", async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12 };
  let current = snapshot([row]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    current = snapshot([]);
    return json({ ask_id: row.ask_id, state: 'answered' });
  });
  let launched: (result: unknown) => void = () => {};
  hostedLaunch.mockReturnValue(new Promise(resolve => { launched = resolve; }));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  let sent: Promise<unknown> = Promise.resolve();
  await act(async () => {
    sent = view.result.current.answer(row.ask_id, { decision: 'start', opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null });
    await vi.waitFor(() => expect(hostedLaunch).toHaveBeenCalledOnce());
  });
  expect(view.result.current.asks[0]).toMatchObject({ ask_id: row.ask_id, state: 'answered', submitting: true });
  await act(async () => { launched({ ok: true, agent: { sessionId: 'start-12' } }); await sent; });
  expect(view.result.current.asks.some(ask => ask.submitting)).toBe(false);
});

/* A failed launch opens the same ask again, and the opening it failed stays
   in the store as answered. */
it('marks only the opening a second Start answers, never the one whose launch failed', async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12 };
  let current = snapshot([row]);
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    current = snapshot([]);
    return json({ ask_id: row.ask_id, state: 'answered' });
  });
  const start = (opened_seq: number) => ({ decision: 'start' as const, opened_seq, pick: { model: null, effort: null, ultracode: false }, memory_level: null });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  const reopened = { ...row, opened_seq: 20 };
  hostedLaunch.mockImplementationOnce(async () => { current = snapshot([reopened]); return { ok: false, refusal: { code: 'launch_failed', reason: 'spawn_failed' } }; });
  await act(async () => { await view.result.current.answer(row.ask_id, start(12)); });
  await vi.waitFor(() => expect(view.result.current.asks.some(ask => ask.opened_seq === 20 && ask.state === 'open')).toBe(true));
  let launched: (result: unknown) => void = () => {};
  hostedLaunch.mockReturnValueOnce(new Promise(resolve => { launched = resolve; }));
  let sent: Promise<unknown> = Promise.resolve();
  await act(async () => {
    sent = view.result.current.answer(row.ask_id, start(20));
    await vi.waitFor(() => expect(hostedLaunch).toHaveBeenCalledTimes(2));
  });
  expect(view.result.current.asks.filter(ask => ask.submitting).map(ask => ask.opened_seq)).toEqual([20]);
  await act(async () => { launched({ ok: true, agent: { sessionId: 'start-20' } }); await sent; });
});

it('recovers a committed proposal answer when its response is lost, for the submitted opening and picks only', async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12 };
  const body = { decision: 'start' as const, opened_seq: 12, pick: { model: 'opus', effort: 'low' as const, ultracode: false }, memory_level: null };
  const actual = { work_item_id: row.work_item_id, ask_id: row.ask_id, opened_seq: 12, original_opening: false, state: 'approved', pick: body.pick,
    work_kind: 'small_fix', flow_agent: 'start_work', session_id: null };
  let recovered = actual;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') throw new Error('Lost reply');
    return String(url).endsWith('/first-start') ? json(recovered) : json(snapshot([row]));
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  recovered = { ...actual, opened_seq: 13 };
  await act(async () => { await expect(view.result.current.answer(row.ask_id, body)).rejects.toThrow(); });
  expect(hostedLaunch).not.toHaveBeenCalled();
  recovered = actual;
  await act(async () => { await view.result.current.answer(row.ask_id, body, shown); });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(row.ask_id, undefined, {
    expectedOpenedSeq: 12, acknowledgedWarnings: shown.acknowledgedWarnings, checkContext: shown.checkContext,
  });
});

it('takes an engine opening’s source from the event and its card’s close time from the closing event', async () => {
  /* The opening's data names no source; the event itself does. */
  const opening = { ...open, harness: 'codex_engine' as const, expiry_effect: 'deny' as const };
  const engine = { ...opening, ask_id: 'engine-1', opened_seq: 13, source: 'engine' as const };
  let current = snapshot([engine], 13);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('one'));
  await openStream();
  expect(view.result.current.asks[0]).toMatchObject({ ask_id: 'engine-1', source: 'engine' });
  /* The snapshot lists the expired ask too, with the close's time. */
  current = { ...snapshot([], 18), recent_expired_asks: [{ ...engine, state: 'expired', closed_at: '2026-12-02T12:00:00Z' }] };
  await act(async () => {
    Stream.instances[0].frame('ask.expired', { ask_id: engine.ask_id, opened_seq: 13 }, 14, { source: 'engine', at: '2026-12-02T12:00:00Z' });
    Stream.instances[0].frame('ask.opened', { ...opening, ask_id: 'engine-2' }, 15, { source: 'engine' });
    Stream.instances[0].frame('ask.withdrawn', { ask_id: 'engine-2', opened_seq: 15, reason: 'Agent interrupted' }, 16,
      { source: 'engine', at: 'not a time' });
    /* A producer this build doesn't know reads as none. */
    Stream.instances[0].frame('ask.opened', { ...opening, ask_id: 'engine-3' }, 17, { source: 'a_newer_producer' });
    Stream.instances[0].frame('ask.withdrawn', { ask_id: 'engine-3', opened_seq: 17, reason: 'Agent interrupted' }, 18);
  });
  expect(view.result.current.asks).toEqual(expect.arrayContaining([
    expect.objectContaining({ ask_id: 'engine-1', source: 'engine', state: 'expired', closed_at: '2026-12-02T12:00:00Z' }),
    expect.objectContaining({ ask_id: 'engine-2', source: 'engine', state: 'withdrawn', closed_at: null,
      withdrawal_reason: 'Agent interrupted' }),
    expect.objectContaining({ ask_id: 'engine-3', source: null, state: 'withdrawn' }),
  ]));
});

it.each(['start', 'rerun', 'not_now', 'sign_off'] as const)('records a decision-only %s without starting a process', async decision => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12, handoff: { kind: 'ended' as const, flow_agent: 'build' as const, report_written: false } };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ ask_id: row.ask_id, state: 'answered' }) : json(snapshot([row])));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  /* Start, Rerun and Not now carry the window's memory reading, here none. */
  const body = decision === 'sign_off' ? { decision, opened_seq: 12 } : { decision, opened_seq: 12, memory_level: null };
  await act(async () => { await view.result.current.answer(row.ask_id, body); });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it.each([false, true])('launches the exact later opening and edited line once (lost response %s)', async lost => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12, handoff: { kind: 'next' as const, flow_agent: 'start_work' as const, report_written: true } };
  const body = { decision: 'start' as const, opened_seq: 12, pick: { model: null, effort: null, ultracode: false },
    memory_level: null, start_line: 'Answer 00000012-0000-4000-8000-000000000012, with my edit.' };
  const actual = { work_item_id: row.work_item_id, ask_id: row.ask_id, opened_seq: 12, original_opening: false, state: 'approved',
    pick: body.pick, work_kind: 'general', flow_agent: 'answer', start_line: body.start_line, session_id: null };
  let saved = { ...actual, start_line: 'Another window’s edit' };
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') {
      if (lost) throw new Error('Lost reply');
      return json({ ask_id: row.ask_id, state: 'answered' });
    }
    return String(url).includes('/launch-opening?ask_id=') ? json(saved) : json(snapshot([row]));
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  if (lost) {
    await act(async () => { await expect(view.result.current.answer(row.ask_id, body)).rejects.toThrow('Lost reply'); });
    expect(hostedLaunch).not.toHaveBeenCalled();
  }
  saved = actual;
  await act(async () => { await view.result.current.answer(row.ask_id, body); });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(row.ask_id, undefined, { expectedOpenedSeq: 12, acknowledgedWarnings: undefined });
});

it("launches Auto's go when its answer's response was lost and the next try is refused, though Auto's Start sends no start line", async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12, handoff: { kind: 'next' as const, flow_agent: 'start_work' as const, report_written: true } };
  /* Auto's Start: the pick the ask opened on, and no start line. */
  const body = { decision: 'start' as const, opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null, by_auto: true as const };
  const saved = { work_item_id: row.work_item_id, ask_id: row.ask_id, opened_seq: 12, original_opening: false, state: 'approved',
    pick: body.pick, work_kind: 'general', flow_agent: 'answer', start_line: 'Answer 00000012-0000-4000-8000-000000000012.', session_id: null };
  let online = false;
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    /* The sidecar recorded the first answer, whose response the window never
       read, and refuses the next one as no longer Auto's to give. */
    if (options?.method === 'POST') {
      if (!online) throw new TypeError('Failed to fetch');
      return json({ reason: 'auto_declined' }, 409);
    }
    if (String(url).includes('/launch-opening?ask_id=')) {
      if (!online) throw new TypeError('Failed to fetch');
      return json(saved);
    }
    return json(snapshot([row]));
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  await act(async () => { await expect(view.result.current.answer(row.ask_id, body)).rejects.toThrow('Failed to fetch'); });
  expect(hostedLaunch).not.toHaveBeenCalled();
  online = true;
  await act(async () => { await view.result.current.answer(row.ask_id, body); });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(row.ask_id, undefined, { expectedOpenedSeq: 12 });
});

/* Auto's Start, which the sidecar refuses; its go's read answers `saved`
   once Auto's answer is refused, or 404 for null. */
function autoStartRefused(refusal: Record<string, unknown>, saved: Record<string, unknown> | null) {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12, handoff: { kind: 'next' as const, flow_agent: 'start_work' as const, report_written: true } };
  const body = { decision: 'start' as const, opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null, by_auto: true as const };
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') return json(refusal, 409);
    if (String(url).includes('/launch-opening?ask_id=')) return saved ? json(saved) : json({ detail: 'not_found' }, 404);
    return json(snapshot([row]));
  });
  return { row, body };
}

it("refuses Auto's Start that the sidecar declined with its reason, so Auto can tell it from a Start whose go may be recorded", async () => {
  const { row, body } = autoStartRefused({ reason: 'auto_declined' }, null);
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  let refused: unknown;
  await act(async () => { await view.result.current.answer(row.ask_id, body).catch((cause: unknown) => { refused = cause; }); });
  expect(refused).toBeInstanceOf(StartAnswerRefused);
  expect(refused).toMatchObject({ status: 409, bodyReason: 'auto_declined', message: '409' });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

/* The user's own Start with other picks landed while Auto's checks ran, so
   the sidecar refuses Auto's and its go holds the user's picks. */
it("refuses Auto's Start with the sidecar's reason when its read finds the opening answered with other picks", async () => {
  const { row, body } = autoStartRefused({ reason: 'ask_closed' }, {
    work_item_id: open.work_item_id, ask_id: open.ask_id, opened_seq: 12, original_opening: false, state: 'approved',
    pick: { model: 'claude-opus-5-5', effort: 'max', ultracode: true }, work_kind: 'general', flow_agent: 'answer',
    start_line: 'Answer 00000012-0000-4000-8000-000000000012.', session_id: null,
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  let refused: unknown;
  await act(async () => { await view.result.current.answer(row.ask_id, body).catch((cause: unknown) => { refused = cause; }); });
  expect(refused).toBeInstanceOf(StartAnswerRefused);
  expect(refused).toMatchObject({ status: 409, bodyReason: 'ask_closed' });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it('names the repositories with no checkout on this computer when the sidecar refuses a Start for them, and launches nothing', async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12, handoff: { kind: 'next' as const, flow_agent: 'start_work' as const, report_written: true } };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ reason: 'repository_not_cloned', repositories: ['billing', 'web'] }, 422) : json(snapshot([row])));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  let refused: unknown;
  await act(async () => {
    await view.result.current.answer(row.ask_id, { decision: 'start', opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null })
      .catch((cause: unknown) => { refused = cause; });
  });
  expect(refused).toBeInstanceOf(RepositoryNotCloned);
  expect(refused).toMatchObject({ repositories: ['billing', 'web'] });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it('says an answer it sent nowhere was not sent: before the first read, while reconnecting, and for a second Start of an ask', async () => {
  const row = { ...open, kind: 'next_agent' as const, opened_seq: 12 };
  const start = { decision: 'start' as const, opened_seq: 12, pick: { model: null, effort: null, ultracode: false }, memory_level: null };
  let posts = 0;
  let read!: () => void;
  const firstRead = new Promise<void>((resolve) => { read = resolve; });
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method === 'POST') {
      posts += 1;
      return new Promise<Response>(() => {});
    }
    await firstRead;
    return json(snapshot([row]));
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await expect(view.result.current.answer(row.ask_id, start)).rejects.toBeInstanceOf(AnswerNotSent);
  read();
  await openStream();
  let first!: Promise<unknown>;
  act(() => { first = view.result.current.answer(row.ask_id, start); });
  await waitFor(() => expect(posts).toBe(1));
  await expect(view.result.current.answer(row.ask_id, start)).rejects.toBeInstanceOf(AnswerNotSent);
  void first.catch(() => undefined);
  act(() => Stream.instances[0].onerror?.());
  await expect(view.result.current.answer('ask/2', { decision: 'allow_once' })).rejects.toBeInstanceOf(AnswerNotSent);
  expect(posts).toBe(1);
});

/* The coordinator's panel holds its own useFactoryAsks beside the window's
   (CoordinatorPanel), so the one start of a hand-off is the window's, not one
   view's. */
describe("a hand-off's one start, across the views that can answer it", () => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true },
    proposal: { flow_agent: 'build', work_kind: 'feature', harness: 'claude_code', launch_mode: null, model: null, effort: null, ultracode: false,
      start_line: 'Build the export.', proposed_by_session_id: null, proposed_by_name: null } };
  const pick = { model: null, effort: null, ultracode: false };
  const start = () => ({ decision: 'start' as const, opened_seq: 12, pick, memory_level: null });
  const branch = { flowAgent: 'build' as const, workItemId: row.work_item_id!, name: null };
  const own = { ask_id: row.ask_id, opened_seq: 12, store_epoch: snapshot([]).epoch, work_item_id: row.work_item_id, agent: 'build' as const, pick, own_pick: false };
  const started = { ok: true, agent: { sessionId: 's9' } };
  const refused = { ok: false, refusal: { code: 'branch_refused', refusal: { error: 'no_repository_selected' } } };
  const posted = () => vi.mocked(authFetch).mock.calls.filter(([, options]) => options?.method === 'POST');

  async function views() {
    const window = renderHook(() => useFactoryAsks('store'));
    const panel = renderHook(() => useFactoryAsks('store'));
    /* Both views read the window's one stream. */
    await openStream();
    return { window: window.result.current.answer, panel: panel.result.current.answer };
  }

  it("launches once for a Start from a card and one from the coordinator panel's copy", async () => {
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([row])));
    let finish!: (result: unknown) => void;
    hostedLaunch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { window, panel } = await views();
    let first!: Promise<unknown>;
    act(() => { first = window(row.ask_id, start(), shown, branch); });
    expect(startRecordOf(row)).toMatchObject({ ...own, state: { kind: 'running', stage: 'asked' } });
    await expect(panel(row.ask_id, start(), shown, branch)).rejects.toBeInstanceOf(AnswerNotSent);
    await act(async () => { finish(refused); await first; });
    expect(hostedLaunch).toHaveBeenCalledOnce();
    expect(startRecordOf(row)?.state).toEqual({ kind: 'refused', refusal: refused.refusal });
    /* The first start ended, so the panel's Start goes, and its success clears the record. */
    hostedLaunch.mockResolvedValueOnce(started);
    await act(async () => { await panel(row.ask_id, start(), shown, branch); });
    expect(hostedLaunch).toHaveBeenCalledTimes(2);
    expect(startRecordOf(row)).toBeNull();
  });

  it('sends the one answer the running start names, and leaves its end to the start', async () => {
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([row])));
    hostedLaunch.mockResolvedValue(refused);
    const { window, panel } = await views();
    const run = beginStart(own)!;
    const body = start();
    await expect(window(row.ask_id, body, shown, branch)).rejects.toBeInstanceOf(AnswerNotSent);
    run.asks(body);
    await expect(panel(row.ask_id, start(), shown, branch)).rejects.toBeInstanceOf(AnswerNotSent);
    await act(async () => { await window(row.ask_id, body, shown, branch); });
    expect(hostedLaunch).toHaveBeenCalledOnce();
    expect(startRecordOf(row)?.state.kind).toBe('running');
  });

  it("keeps the record through the launch that follows a posted answer", async () => {
    vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
      ? json({ ask_id: row.ask_id, state: 'answered' }) : json(snapshot([row])));
    let finish!: (result: unknown) => void;
    hostedLaunch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { window, panel } = await views();
    let first!: Promise<unknown>;
    act(() => { first = window(row.ask_id, start(), shown); });
    await waitFor(() => expect(hostedLaunch).toHaveBeenCalledOnce());
    expect(posted()).toHaveLength(1);
    expect(startRecordOf(row)?.state).toMatchObject({ kind: 'running', stage: 'asked' });
    await expect(panel(row.ask_id, start(), shown)).rejects.toBeInstanceOf(AnswerNotSent);
    await act(async () => { finish(started); await first; });
    expect(posted()).toHaveLength(1);
    expect(startRecordOf(row)).toBeNull();
  });

  it('names a start the sidecar refused, with the pick where it differs from the one the ask proposes', async () => {
    vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
      ? json({ reason: 'repository_not_cloned', repositories: ['web'] }, 422) : json(snapshot([row])));
    const { window } = await views();
    const chosen = { ...pick, model: 'claude-opus-5-5' };
    await act(async () => { await expect(window(row.ask_id, { ...start(), pick: chosen }, shown)).rejects.toBeInstanceOf(RepositoryNotCloned); });
    expect(startRecordOf(row)).toMatchObject({ pick: chosen, own_pick: true, state: { kind: 'held', held: { by: 'repositories', status: 'remote' } } });
  });

  /* The answer path throws this one refusal, so its card says the worktree is unavailable. */
  it("keeps the launch's refusal of an agent whose worktree Code can't make", async () => {
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([row])));
    const refusal = { code: 'launch_failed', reason: 'agent_writes_code' };
    hostedLaunch.mockResolvedValue({ ok: false, refusal });
    const { window } = await views();
    await act(async () => { await expect(window(row.ask_id, start(), shown, branch)).rejects.toThrow('The worktree for this agent is unavailable'); });
    expect(startRecordOf(row)?.state).toEqual({ kind: 'refused', refusal });
  });

  it("records no first agent's Start, which has its own box", async () => {
    vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
      ? json({ reason: 'repository_not_cloned', repositories: ['web'] }, 422) : json(snapshot([{ ...row, handoff: undefined }])));
    const { window } = await views();
    await act(async () => { await expect(window(row.ask_id, start(), shown)).rejects.toBeInstanceOf(RepositoryNotCloned); });
    expect(startRecordOf(row)).toBeNull();
  });
});

it('leaves an already claimed native session preparing after its answer response is lost', async () => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } };
  const pick = { model: null, effort: null, ultracode: false };
  const body = { decision: 'start' as const, opened_seq: 12, pick, memory_level: null, start_line: 'Answer this question' };
  const claimed = { ask_id: row.ask_id, work_item_id: row.work_item_id, opened_seq: 12, original_opening: false,
    state: 'approved', pick, work_kind: 'general', flow_agent: 'answer', start_line: body.start_line, session_id: 'native-claim' };
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    if (options?.method === 'POST') throw new Error('Lost reply');
    return String(url).includes('/launch-opening?ask_id=') ? json(claimed) : json(snapshot([row]));
  });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  await act(async () => { await expect(view.result.current.answer(row.ask_id, body)).rejects.toThrow('Preparing'); });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it('keeps the writing hand-off available when Code cannot provide its worktree', async () => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } };
  const fetch = vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ reason: 'code_worktree_unavailable' }, 409) : json(snapshot([row])));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  await act(async () => {
    await expect(view.result.current.answer(row.ask_id, { decision: 'start', opened_seq: 12,
      pick: { model: null, effort: null, ultracode: false }, memory_level: null, start_line: 'Build 00000012-0000-4000-8000-000000000012' })).rejects.toThrow('The worktree for this agent is unavailable');
  });
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open' });
  expect(fetch.mock.calls.some(([url]) => String(url).includes('/launch-opening'))).toBe(false);
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it('asks for an edit when the sidecar refuses a Codex tab start line that Codex would run as a shell command', async () => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ detail: 'codex_start_line_shell' }, 422) : json(snapshot([row])));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  await act(async () => {
    await expect(view.result.current.answer(row.ask_id, { decision: 'start', opened_seq: 12,
      pick: { harness: 'codex_tab', model: null, effort: null, ultracode: false }, memory_level: null,
      start_line: '\u00a0!touch x' })).rejects.toThrow('Edit the start line before starting this agent.');
  });
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open' });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it('asks for another Start when the go no longer matches what the card showed, with a refusal Auto reads as declined', async () => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12, handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST'
    ? json({ reason: 'go_changed' }, 409) : json(snapshot([row])));
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  let refused: unknown;
  await act(async () => {
    await view.result.current.answer(row.ask_id, { decision: 'start', opened_seq: 12,
      pick: { harness: 'codex_engine', model: null, effort: null, ultracode: false, engine_permission_mode: 'full_access' }, memory_level: null,
      start_line: 'Build 00000012-0000-4000-8000-000000000012' }).catch((cause: unknown) => { refused = cause; });
  });
  expect(refused).toBeInstanceOf(StartGoChanged);
  expect(refused).toHaveProperty('message', 'The launch request changed. Check the picks and click Start to try again.');
  expect(view.result.current.asks[0]).toMatchObject({ state: 'open' });
  expect(hostedLaunch).not.toHaveBeenCalled();
});

it.each(['claude_code', 'codex_engine', 'codex_tab'] as const)('sends the edited branch and %s click to main before posting any answer', async harness => {
  const row: FactoryAsk = { ...open, kind: 'next_agent', opened_seq: 12,
    handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } };
  const fetch = vi.mocked(authFetch).mockImplementation(async () => json(snapshot([row])));
  const body = { decision: 'start' as const, opened_seq: 12, pick: { harness, model: null, effort: null, ultracode: false },
    memory_level: 'warning' as const, start_line: 'Use the edited line' };
  const branch = { flowAgent: 'debug' as const, workItemId: row.work_item_id!, name: 'me/fix-parser' };
  hostedLaunch.mockResolvedValueOnce({ ok: false, refusal: { code: 'launch_failed', reason: 'agent_writes_code' } });
  const view = renderHook(() => useFactoryAsks('store'));
  await openStream();
  await act(async () => {
    await expect(view.result.current.answer(row.ask_id, body, shown, branch)).rejects.toThrow('The worktree for this agent is unavailable');
  });
  expect(hostedLaunch).toHaveBeenCalledExactlyOnceWith(row.ask_id, undefined, {
    expectedOpenedSeq: 12, acknowledgedWarnings: shown.acknowledgedWarnings, checkContext: shown.checkContext, branch, branchApproval: body,
    ...(harness === 'codex_engine' && { engineWorkItemId: branch.workItemId }), ...(harness === 'codex_tab' && { harness }),
  });
  expect(fetch.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  expect(view.result.current.asks[0].state).toBe('open');
});

it('restores a recent rule save after reload and refreshes the snapshot after Undo', async () => {
  const saved = { ...open, kind: 'rule_proposal' as const, state: 'answered' as const,
    answered_at: new Date().toISOString(), rules: [], decision: 'save' };
  let current: FactoryAskSnapshot = { ...snapshot([]), recent_rule_saves: [saved] };
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method === 'POST') {
      current = snapshot([], 13);
      return json({ ask_id: open.ask_id, state: 'answered' });
    }
    return json(current);
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ ...saved, undoAvailable: true, disconnected: false }));
  await act(() => view.result.current.undoRuleSave(saved.ask_id));
  expect(authFetch).toHaveBeenCalledWith('http://localhost/api/v1/factory/asks/~YXNrLzE/undo?id_encoding=base64url',
    { method: 'POST', signal: expect.any(AbortSignal) });
  await waitFor(() => expect(view.result.current.asks).toHaveLength(0));
});

it("keeps a page question's sent text on its answered card, whether the receipt or the close frame comes first", async () => {
  const question: FactoryAsk = {
    ...open, ask_id: 'pq_1', kind: 'question', grant: null, answerable_in: ['inbox'], summary: 'Ship both together?',
    questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
    page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan',
  };
  const body = { answers: [{ index: 0, values: [], text: 'Both together' }] };
  let current = snapshot([question]);
  let receipt: (() => void) | undefined;
  let answering = question.ask_id;
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    /* Each answer's close comes at the sequence its frame carries below. */
    current = snapshot([], answering === question.ask_id ? 13 : 15);
    await new Promise<void>(resolve => { receipt = resolve; });
    return json({ ask_id: answering, state: 'answered' });
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]?.ask_id).toBe('pq_1'));
  let sent!: Promise<unknown>;
  act(() => { sent = view.result.current.answer(question.ask_id, body); });
  await waitFor(() => expect(receipt).toBeDefined());
  act(() => Stream.instances[0].frame('ask.answered', { ask_id: question.ask_id, answered_in: 'inbox' }));
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ state: 'answered' }));
  expect(view.result.current.asks[0].answer_text).toBeUndefined();
  await act(async () => { receipt!(); await sent; });
  expect(view.result.current.asks[0]).toMatchObject({ state: 'answered', answer_text: 'Both together' });

  const second = { ...question, ask_id: 'pq_2', opened_at: '2026-12-02T11:01:00Z' };
  current = snapshot([second], 14);
  act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
  await waitFor(() => expect(view.result.current.asks.some(ask => ask.ask_id === 'pq_2' && ask.state === 'open')).toBe(true));
  receipt = undefined;
  answering = second.ask_id;
  const reply = { answers: [{ index: 0, values: [], text: 'Nightly only' }] };
  await act(async () => {
    const answered = view.result.current.answer(second.ask_id, reply);
    await waitFor(() => expect(receipt).toBeDefined());
    receipt!();
    await answered;
  });
  act(() => Stream.instances[0].frame('ask.answered', { ask_id: second.ask_id, answered_in: 'inbox' }, 15));
  await waitFor(() => expect(view.result.current.asks.find(ask => ask.ask_id === 'pq_2'))
    .toMatchObject({ state: 'answered', answer_text: 'Nightly only' }));
});

it("keeps a page question's sent text when a snapshot read drops the ask before the receipt and its close frame", async () => {
  const question: FactoryAsk = {
    ...open, ask_id: 'pq_1', kind: 'question', grant: null, answerable_in: ['inbox'], summary: 'Ship both together?',
    questions: [{ text: 'Ship both together?', options: [], multi_select: false, is_other: true }],
    page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan',
  };
  let current = snapshot([question]);
  let receipt: (() => void) | undefined;
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    /* The sidecar has committed the answer; its receipt is still on the way. */
    current = snapshot([], 13);
    await new Promise<void>(resolve => { receipt = resolve; });
    return json({ ask_id: question.ask_id, state: 'answered' });
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]?.ask_id).toBe('pq_1'));
  let sent!: Promise<unknown>;
  act(() => { sent = view.result.current.answer(question.ask_id, { answers: [{ index: 0, values: [], text: 'Both together' }] }); });
  await waitFor(() => expect(receipt).toBeDefined());
  act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
  await waitFor(() => expect(view.result.current.asks).toHaveLength(0));
  await act(async () => { receipt!(); await sent; });
  act(() => Stream.instances[0].frame('ask.answered', { ask_id: question.ask_id, answered_in: 'inbox' }));
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ ask_id: 'pq_1', state: 'answered', answer_text: 'Both together' }));
});

/* A Linear ticket's card, whose title and description the user edits before Create the ticket. */
const ticketAsk: FactoryAsk = {
  ...open, ask_id: 'ticket_1', kind: 'reaches_people', source: 'mcp', grant: null, answerable_in: ['inbox'],
  summary: 'Create the Linear ticket',
  linear_write: { kind: 'ticket', team: 'ENG', priority: 2, title: 'Retry the sync', description: 'Keep retries bounded.' },
};
const sentTicket = { title: 'Retry the nightly sync', description: 'At most three retries.' };

/* The sidecar stores the user's text as the ticket's `published`, which no
   receipt or close frame carries, so the closed card would otherwise show
   the agent's draft as what the user approved. */
it.each(['receipt', 'close frame'] as const)(
  'shows the text the user sent on a created ticket\'s closed card when its %s comes first', async first => {
    let current = snapshot([ticketAsk]);
    let receipt: (() => void) | undefined;
    vi.mocked(authFetch).mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST') return json(current);
      current = snapshot([], 13);
      await new Promise<void>(resolve => { receipt = resolve; });
      return json({ ask_id: ticketAsk.ask_id, state: 'answered' });
    });
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks[0]?.ask_id).toBe(ticketAsk.ask_id));
    let sent!: Promise<unknown>;
    act(() => { sent = view.result.current.answer(ticketAsk.ask_id, { decision: 'allow_once', ...sentTicket }); });
    await waitFor(() => expect(receipt).toBeDefined());
    const close = () => Stream.instances[0].frame('ask.answered', { ask_id: ticketAsk.ask_id, decision: 'create_ticket', answered_in: 'inbox' });
    if (first === 'close frame') {
      act(close);
      await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ state: 'answered', decision: 'create_ticket' }));
    }
    await act(async () => { receipt!(); await sent; });
    if (first === 'receipt') act(close);
    await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ state: 'answered', decision: 'create_ticket' }));
    expect(view.result.current.asks[0].linear_write).toEqual({ ...ticketAsk.linear_write, published: sentTicket });
  });

it("shows the text the user sent on a created ticket's closed card when a snapshot read drops the ask before the receipt", async () => {
  let current = snapshot([ticketAsk]);
  let receipt: (() => void) | undefined;
  vi.mocked(authFetch).mockImplementation(async (_url, options) => {
    if (options?.method !== 'POST') return json(current);
    current = snapshot([], 13);
    await new Promise<void>(resolve => { receipt = resolve; });
    return json({ ask_id: ticketAsk.ask_id, state: 'answered' });
  });
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  await waitFor(() => expect(view.result.current.asks[0]?.ask_id).toBe(ticketAsk.ask_id));
  let sent!: Promise<unknown>;
  act(() => { sent = view.result.current.answer(ticketAsk.ask_id, { decision: 'allow_once', ...sentTicket }); });
  await waitFor(() => expect(receipt).toBeDefined());
  act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
  await waitFor(() => expect(view.result.current.asks).toHaveLength(0));
  await act(async () => { receipt!(); await sent; });
  act(() => Stream.instances[0].frame('ask.answered', { ask_id: ticketAsk.ask_id, decision: 'create_ticket', answered_in: 'inbox' }));
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ state: 'answered', decision: 'create_ticket' }));
  expect(view.result.current.asks[0].linear_write).toEqual({ ...ticketAsk.linear_write, published: sentTicket });
});

it("draws a page question's opening as a page question, and reads the snapshot for its title at once", async () => {
  let current = snapshot([]);
  vi.mocked(authFetch).mockImplementation(async () => json(current));
  const view = renderHook(() => useFactoryAsks('account-1'));
  await openStream();
  const reads = vi.mocked(authFetch).mock.calls.length;
  current = snapshot([], 13);
  act(() => Stream.instances[0].frame('ask.opened', { ask_id: 'pq_1', kind: 'question', summary: 'Ship both together?',
    opened_at: '2026-12-02T11:00:00Z', page_id: 'pg_plan', line: 9, item_key: 'q1' }, 13));
  await waitFor(() => expect(vi.mocked(authFetch).mock.calls.length).toBeGreaterThan(reads));
  /* Withdrawn before any snapshot listed it, the card keeps its page and item. */
  current = snapshot([], 14);
  act(() => Stream.instances[0].frame('ask.withdrawn', { ask_id: 'pq_1', opened_seq: 13, reason: 'answered on the page' }, 14));
  await waitFor(() => expect(view.result.current.asks[0]).toMatchObject({ ask_id: 'pq_1', state: 'withdrawn', page_id: 'pg_plan', line: 9, item_key: 'q1' }));
  expect(view.result.current.asks[0].page_title).toBeUndefined();
});

describe('an Anton ask', () => {
  const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  /* As cowork-server's anton_stream adapter opens a question: its options
     carry Anton's values, and the ask names the chat and question it answers. */
  const antonAsk = (askId: string, questionId: string, fields: Partial<FactoryAsk> = {}): FactoryAsk => ({
    ...open, ask_id: askId, kind: 'question', grant: null, source: 'anton_stream', harness: 'anton', session_id: 'conv-1',
    conversation_id: 'conv-1', question_id: questionId, summary: 'Which database?', expiry_effect: 'model_told',
    expires_at: inMinutes(4), questions: [{ text: 'Which database?', multi_select: false, is_other: true, options: [
      { label: 'Postgres', description: 'primary', value: 'pg' }, { label: 'MySQL', description: null, value: 'my' }] }],
    ...fields,
  });
  const factoryPosts = () => vi.mocked(authFetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && String(url).endsWith('/answer'));

  it("answers on Anton's own route, with the Inbox's source only where the view passes it, and shows sent until the close", async () => {
    const first = antonAsk('anton-1', 'ask:1');
    const second = antonAsk('anton-2', 'ask:2');
    let current = snapshot([first, second]);
    vi.mocked(authFetch).mockImplementation(async () => json(current));
    vi.mocked(submitAnswer).mockResolvedValue({ accepted: true });
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(2));
    await act(() => view.result.current.answer(first.ask_id, { answers: [{ index: 0, values: ['pg'], text: null }] },
      undefined, undefined, undefined, undefined, { source: 'inbox' }));
    expect(submitAnswer).toHaveBeenLastCalledWith('conv-1', 'ask:1', { values: ['pg'] }, { source: 'inbox', signal: expect.any(AbortSignal) });
    expect(view.result.current.asks.find(row => row.ask_id === first.ask_id)?.sent_at).toEqual(expect.any(String));
    /* The agent tab and the coordinator panel pass no source. */
    await act(() => view.result.current.answer(second.ask_id, { answers: [{ index: 0, values: [], text: ' Keep both ' }] }));
    expect(submitAnswer).toHaveBeenLastCalledWith('conv-1', 'ask:2', { text: 'Keep both' }, { signal: expect.any(AbortSignal) });
    expect(vi.mocked(submitAnswer).mock.lastCall?.[3]?.source).toBeUndefined();
    expect(factoryPosts()).toEqual([]);
    /* Anton's route writes no sent_at on the ask, so a snapshot read before
       the close keeps the window's own mark. */
    const reads = vi.mocked(authFetch).mock.calls.length;
    act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
    await waitFor(() => expect(vi.mocked(authFetch).mock.calls.length).toBeGreaterThan(reads));
    await act(async () => {});
    expect(view.result.current.asks.find(row => row.ask_id === first.ask_id)?.sent_at).toEqual(expect.any(String));
    current = snapshot([second], 13);
    act(() => Stream.instances[0].frame('ask.answered', { ask_id: first.ask_id, answered_in: 'inbox' }));
    await waitFor(() => expect(view.result.current.asks.find(row => row.ask_id === first.ask_id)?.state).toBe('answered'));
  });

  it.each([
    ['not_found', 'hold_lost'],
    ['already_answered', 'moved_on'],
    ['rejected', '400'],
    ['error', 'Anton answer not sent'],
  ] as const)("reads Anton's %s as %s, and posts nothing to the Factory's answer route", async (status, expected) => {
    const anton = antonAsk('anton-1', 'ask:1');
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([anton])));
    vi.mocked(submitAnswer).mockResolvedValue({ status });
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    let refusal: unknown;
    await act(async () => {
      refusal = await view.result.current.answer(anton.ask_id, { answers: [{ index: 0, values: ['my'], text: null }] })
        .then(() => null, (error: unknown) => error);
    });
    expect(refusal instanceof AskAnswerRefused && refusal.reason ? refusal.reason : (refusal as Error).message).toBe(expected);
    expect(view.result.current.asks[0]).toMatchObject({ state: 'open', submitting: false, movedOn: status === 'already_answered' });
    expect(factoryPosts()).toEqual([]);
  });

  it("answers an Anton ask that closed since its card drew on Anton's route, never the Factory's", async () => {
    const anton = antonAsk('anton-1', 'ask:1');
    let current = snapshot([anton]);
    vi.mocked(authFetch).mockImplementation(async () => json(current));
    vi.mocked(submitAnswer).mockResolvedValue({ status: 'not_found' });
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    current = snapshot([], 13);
    act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed')));
    await waitFor(() => expect(view.result.current.asks).toHaveLength(0));
    await act(async () => {
      await view.result.current.answer(anton.ask_id, { answers: [{ index: 0, values: ['pg'], text: null }] }).catch(() => {});
    });
    expect(submitAnswer).toHaveBeenCalledOnce();
    expect(factoryPosts()).toEqual([]);
  });

  it("asks for More time on the Factory's more-time route, and shows the deadline the next snapshot names", async () => {
    const anton = antonAsk('anton-1', 'ask:1');
    const later = inMinutes(9);
    let current = snapshot([anton]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      current = snapshot([{ ...anton, expires_at: later }], 13);
      return json({ ask_id: anton.ask_id, expires_at: later });
    });
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(anton.ask_id, { more_time: true }));
    /* The sidecar's route, as the paired contract test pins ASK_MORE_TIME_PATH. */
    expect(authFetch).toHaveBeenCalledWith('http://localhost' + ASK_MORE_TIME_PATH.replace('{ask_id}', 'anton-1'),
      { method: 'POST', signal: expect.any(AbortSignal) });
    await waitFor(() => expect(view.result.current.asks[0].expires_at).toBe(later));
    expect(submitAnswer).not.toHaveBeenCalled();
    expect(factoryPosts()).toEqual([]);
  });

  /* ASK_MORE_TIME_PATH carries an id the way every other ask route does:
     a plain id as it is, any other as ~ and its base64url bytes. */
  it.each([
    ['anton-1', 'anton-1/more-time'],
    ['~old', '~fm9sZA/more-time?id_encoding=base64url'],
    ['📝/id', '~8J-TnS9pZA/more-time?id_encoding=base64url'],
  ])('asks for More time on %s through its canonical URL', async (id, expected) => {
    const anton = antonAsk(id, 'ask:1');
    vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === 'POST'
      ? json({ ask_id: id, expires_at: inMinutes(9) }) : json(snapshot([anton])));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(id, { more_time: true }));
    expect(vi.mocked(authFetch).mock.calls.find(([, init]) => init?.method === 'POST')?.[0])
      .toBe('http://localhost/api/v1/factory/asks/' + expected);
  });

  it('refuses More time for an ask that is not Anton’s without posting anything', async () => {
    vi.mocked(authFetch).mockImplementation(async () => json(snapshot([open])));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(async () => {
      await expect(view.result.current.answer(open.ask_id, { more_time: true })).rejects.toThrow('More time is for an Anton ask');
    });
    expect(vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toEqual([]);
  });

  /* Only a 409 that names moved_on means Anton stopped waiting; any other
     refusal is More time's own failure, which the card shows. */
  it.each([
    [403, { detail: 'window_proof_required' }],
    [404, { detail: 'not_found' }],
    [422, { detail: 'invalid' }],
    [409, { reason: 'other' }],
  ] as const)('refuses More time on a %s, and keeps the ask open and not moved on', async (status, body) => {
    const anton = antonAsk('anton-1', 'ask:1');
    vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === 'POST' ? json(body, status) : json(snapshot([anton])));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    let refusal: unknown;
    await act(async () => {
      refusal = await view.result.current.answer(anton.ask_id, { more_time: true }).then(() => null, (error: unknown) => error);
    });
    expect(refusal).toBeInstanceOf(AskAnswerRefused);
    expect(refusal).toMatchObject({ status, reason: null });
    expect(view.result.current.asks[0]).toMatchObject({ state: 'open', submitting: false, movedOn: false, expires_at: anton.expires_at });
  });

  it('keeps an Anton ask that expired before the visit in the expired history', async () => {
    const expired = antonAsk('anton-1', 'ask:1', { state: 'expired', closed_at: '2026-12-02T11:05:00Z' });
    vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([]), recent_expired_asks: [expired] }));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toEqual([expect.objectContaining({ ask_id: 'anton-1', state: 'expired' })]));
  });

  /* The work item's page and the agent's tab each draw the same ask from the
     window's one store, so More time's new deadline and a moved-on mark reach
     both copies, whichever copy asked. */
  it("moves the deadline in both copies of the card, and marks both moved on when Anton stopped waiting", async () => {
    const anton = antonAsk('anton-1', 'ask:1');
    const later = inMinutes(9);
    let current = snapshot([anton]);
    let refuse = false;
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      if (refuse) return json({ reason: 'moved_on' }, 409);
      current = snapshot([{ ...anton, expires_at: later }], 13);
      return json({ ask_id: anton.ask_id, expires_at: later });
    });
    function Views() {
      const { asks, answer } = useFactoryAsks('one');
      return <>
        <section aria-label="Work item page"><FactoryAskCards asks={asks} onOpenTerminal={vi.fn()}
          onAnswer={(askId, body, shownChecks, branch, worktree, codexCheckouts) =>
            answer(askId, body, shownChecks, branch, worktree, codexCheckouts, { source: 'inbox' })} /></section>
        <section aria-label="Agent tab"><FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /></section>
      </>;
    }
    render(<Views />);
    await openStream();
    const waits = (minutes: number) => `Anton waits ${minutes} more min, then ends its turn without an answer · More time adds 5 minutes`;
    expect(await screen.findAllByText(waits(4))).toHaveLength(2);
    const [page] = screen.getAllByRole('button', { name: 'More time' });
    await waitFor(() => expect(page).toBeEnabled());
    fireEvent.click(page);
    await waitFor(() => expect(screen.getAllByText(waits(9))).toHaveLength(2));
    refuse = true;
    fireEvent.click(screen.getAllByRole('button', { name: 'More time' })[1]);
    await waitFor(() => expect(screen.getAllByText(/· Agent reports it moved on$/)).toHaveLength(2));
    expect(screen.queryByText(waits(9))).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    for (const button of screen.getAllByRole('button', { name: 'More time' })) expect(button).toBeDisabled();
  });
});

it('closes a Codex engine ask and an Anton ask a restart withdrew as Cowork restarted from the snapshot alone', async () => {
  /* A window that loads after a quit and relaunch never hears the ask.withdrawn. */
  const restarted = { state: 'withdrawn', withdrawal_reason: 'Cowork restarted', closed_at: '2026-12-02T11:04:00Z' } as const;
  const engine: FactoryAsk = { ...open, ...restarted, ask_id: 'engine', source: 'engine', harness: 'codex_engine', opened_seq: 12 };
  const anton: FactoryAsk = { ...open, ...restarted, ask_id: 'anton', source: 'anton_stream', harness: 'anton', kind: 'question',
    grant: null, conversation_id: 's1', question_id: 'ask:1', opened_seq: 13, summary: 'Which database?',
    questions: [{ text: 'Which database?', options: [], multi_select: false, is_other: true }] };
  /* Another harness's withdrawn ask is no card the snapshot restores. */
  const hook: FactoryAsk = { ...open, ...restarted, ask_id: 'hook', source: 'hook', harness: 'claude_code', opened_seq: 14 };
  vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([], 14), recent_restarted_asks: [engine, anton, hook] }));
  function View() {
    const { asks, answer } = useFactoryAsks('one');
    return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
  }
  render(<View />);
  await openStream();
  await waitFor(() => expect(screen.getAllByText(/· Cowork restarted$/)).toHaveLength(2));
  expect(screen.getByRole('heading', { name: 'Anton asked: Which database?' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});

describe("a Claude Code agent's own plan", () => {
  const plan: FactoryAsk = { ...open, ask_id: 'plan-1', kind: 'plan_review', source: 'hook', harness: 'claude_code', grant: null,
    handoff: null, summary: 'ExitPlanMode', plan: 'Retry the sync job on network errors.' };
  const NOTE = 'Run the migration first.';
  const SENT_AT = '2026-12-02T11:01:00Z';
  /* Desktop main's send queue, as the window's type IPC answers. `push`
     hands the store a snapshot, as desktop main pushes one. */
  function queue() {
    let pushed: (next: SendQueueSnapshot) => void = () => {};
    const bridge = {
      type: vi.fn<FactorySendQueueBridge['type']>(), act: vi.fn<FactorySendQueueBridge['act']>(),
      snapshot: vi.fn(async () => ({ queues: [], returned: [] })),
      onChanged: (listener: (next: SendQueueSnapshot) => void) => {
        pushed = listener;
        return () => {};
      },
    };
    return { bridge, store: createSendQueueStore(bridge), push: (next: SendQueueSnapshot) => act(() => pushed(next)) };
  }
  const inQueue = (store: SendQueueStore) => ({ children }: { children: ReactNode }) =>
    <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider>;
  /* The sidecar's receipt closes the ask (`answered`), or keeps it open and
     sent while Claude Code's hook still holds it (`open`). */
  function answering(row: FactoryAsk, receipt: 'answered' | 'open' = 'answered') {
    let current = snapshot([row]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      if (receipt === 'open') {
        current = snapshot([{ ...row, sent_at: SENT_AT }], 13);
        return json({ ask_id: row.ask_id, state: 'open', sent_at: SENT_AT });
      }
      current = snapshot([], 13);
      return json({ ask_id: row.ask_id, state: 'answered', sent_at: null });
    });
  }
  /* Text desktop main gave back to its box unsent. */
  const returned = (id: string, fields: Partial<ReturnedText> = {}): ReturnedText => ({
    id, sessionId: 's1', agentName: 'Build', box: 'chat_view', text: NOTE, cause: 'agent_ended', returnedAt: '2026-12-02T11:05:00Z', ...fields,
  });
  function Views() {
    const { asks, answer } = useFactoryAsks('one');
    return <>
      <section aria-label="Work item page"><FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /></section>
      <section aria-label="Agent page"><FactoryAskCards inAgentView asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} /></section>
    </>;
  }

  it('types the input added to Approve plan into the agent’s Terminal after the receipt: Chat’s box for a work item’s agent, the panel’s for the coordinator', async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'queued', id: 'rec_' + 'a'.repeat(32), agentName: 'Build', reason: 'needs_you' });
    answering(plan);
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: ({ children }) =>
      <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider> });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: 'Run the migration first.' }));
    const posted = vi.mocked(authFetch).mock.calls.findIndex(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[posted][1]!.body))).toEqual(
      { decision: 'plan_accepted', note: 'Run the migration first.' });
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', box: 'chat_view', text: 'Run the migration first.' });
    /* A queued send is a send: nothing shows. */
    expect(view.result.current.asks.every(ask => !ask.untypedNote)).toBe(true);
    view.unmount();

    const coordinator = { ...plan, ask_id: 'plan-2', work_item_id: null, session_id: 'coordinator-1' };
    answering(coordinator);
    const panel = renderHook(() => useFactoryAsks('two'), { wrapper: ({ children }) =>
      <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider> });
    await openStream(1);
    await waitFor(() => expect(panel.result.current.asks).toHaveLength(1));
    await act(() => panel.result.current.answer(coordinator.ask_id, { decision: 'plan_accepted', note: 'Ask Review next.' }));
    expect(bridge.type).toHaveBeenLastCalledWith({ sessionId: 'coordinator-1', box: 'dock', text: 'Ask Review next.' });
  });

  /* The sidecar keeps the input for the agent's start again, and the agent's
     row starts the restart (usePlanRestarts), not this answer's receipt. */
  it("sends an approval's input to the sidecar, and on a receipt that says restart types nothing into the process that ends and starts no restart", async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'typed', id: 'rec_' + 'a'.repeat(32), agentName: 'Build', state: 'typed' });
    const opened = { ...plan, opened_seq: 9 };
    let current = snapshot([opened]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      current = snapshot([{ ...opened, sent_at: SENT_AT }], 13);
      return json({ ask_id: plan.ask_id, state: 'open', sent_at: SENT_AT, restart: true });
    });
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: ({ children }) =>
      <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider> });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    const restart = { effort: 'max', ultracode: true } as const;
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, restart }));
    const posted = vi.mocked(authFetch).mock.calls.findIndex(([, init]) => init?.method === 'POST');
    expect(JSON.parse(String(vi.mocked(authFetch).mock.calls[posted][1]!.body))).toEqual({ decision: 'plan_accepted', note: NOTE, restart });
    await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
    expect(bridge.type).not.toHaveBeenCalled();
    expect(restartForPlan).not.toHaveBeenCalled();
    expect(view.result.current.asks.every(ask => !ask.untypedNote)).toBe(true);
  });

  it('types the input as before, and restarts nothing, when the receipt says no restart', async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'typed', id: 'rec_' + 'a'.repeat(32), agentName: 'Build', state: 'typed' });
    answering(plan);
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: ({ children }) =>
      <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider> });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE }));
    expect(bridge.type).toHaveBeenCalledOnce();
    expect(restartForPlan).not.toHaveBeenCalled();
  });

  it('types nothing for Keep planning or for Approve plan without input', async () => {
    const { bridge, store } = queue();
    answering(plan);
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: ({ children }) =>
      <SendQueueStoreProvider value={store}>{children}</SendQueueStoreProvider> });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'send_back', note: 'Split the parser change out.' }));
    answering(plan);
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'plan_accepted' }));
    expect(bridge.type).not.toHaveBeenCalled();
  });

  it('shows the input it couldn’t type, and why, in both copies of the card', async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'no_agent' });
    answering(plan);
    render(<SendQueueStoreProvider value={store}><Views /></SendQueueStoreProvider>);
    await openStream();
    const agentPage = within(await screen.findByRole('region', { name: 'Agent page' }));
    await userEvent.type(await agentPage.findByRole('textbox', { name: 'Add your input (optional)' }), 'Run the migration first.');
    await userEvent.click(agentPage.getByRole('button', { name: 'Approve plan' }));
    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(2));
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', box: 'chat_view', text: 'Run the migration first.' });
    expect(screen.getAllByDisplayValue('Run the migration first.')).toHaveLength(2);
    for (const alert of screen.getAllByRole('alert')) expect(alert).toHaveTextContent(/didn’t type your input into its Terminal/);
  });

  it.each([
    ['a work item’s agent', plan, 's1', 'chat_view', 'agent_ended'],
    ['the coordinator', { ...plan, work_item_id: null, session_id: 'coordinator-1' }, 'coordinator-1', 'dock', 'removed_by_user'],
  ] as const)('keeps input that the queue gives back unsent as the note of %s’s plan, with the return’s cause, and takes it', async (
    _label, row, sessionId, box, cause,
  ) => {
    const { bridge, store, push } = queue();
    const id = 'rec_' + 'b'.repeat(32);
    bridge.type.mockResolvedValue({ kind: 'queued', id, agentName: 'Build', reason: 'needs_you' });
    bridge.act.mockResolvedValue({ kind: 'taken' });
    answering(row);
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(row.ask_id, { decision: 'plan_accepted', note: NOTE }));
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId, box, text: NOTE });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
    /* Text that another send left in the same box is no plan's input, and
       stays for its box. */
    const other = returned('rec_' + 'c'.repeat(32), { sessionId, box, cause, text: 'Check the logs.' });
    await push({ queues: [], returned: [other, returned(id, { sessionId, box, cause })] });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: row.ask_id, state: 'answered' });
    expect(view.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome: { kind: 'returned', cause } });
    expect(bridge.act).toHaveBeenCalledExactlyOnceWith({ action: 'take_returned', id });
    expect(returnedTo(store.getState(), box)).toEqual([other]);
  });

  it.each([
    ['starts a new epoch', 8, 12],
    ['keeps the epoch and takes the sequences back', 7, 11],
  ])('drops a note when a restore %s and reuses the plan’s opening sequence', async (_label, epoch, asOfSeq) => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'no_agent' });
    const held = { ...plan, opened_seq: 12 };
    answering(held, 'open');
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }));
    await waitFor(() => expect(view.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome: { kind: 'refused', refusal: 'no_agent' } }));
    /* The restored store holds another plan, open, at the same opening sequence. */
    vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([{ ...held, plan: 'Rewrite the sync job.' }], asOfSeq), epoch }));
    vi.useFakeTimers();
    await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: held.ask_id, opened_seq: 12, storeEpoch: epoch, state: 'open', sent_at: null });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
  });

  it('leaves for its box the queued input of a plan that a restore replaced', async () => {
    const { bridge, store, push } = queue();
    const id = 'rec_' + 'e'.repeat(32);
    bridge.type.mockResolvedValue({ kind: 'queued', id, agentName: 'Build', reason: 'needs_you' });
    const held = { ...plan, opened_seq: 12 };
    answering(held, 'open');
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(() => view.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }));
    vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([held]), epoch: 8 }));
    vi.useFakeTimers();
    await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: held.ask_id, storeEpoch: 8 });
    const back = returned(id);
    await push({ queues: [], returned: [back] });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
    expect(bridge.act).not.toHaveBeenCalled();
    expect(returnedTo(store.getState(), 'chat_view')).toEqual([back]);
  });

  it('keeps what a type came to in its own store when it lands after an organization switch, never in the store the view moved to', async () => {
    const { bridge, store } = queue();
    let typed!: (outcome: SendTypeOutcome) => void;
    bridge.type.mockImplementation(() => new Promise(resolve => { typed = resolve; }));
    const held = { ...plan, opened_seq: 12 };
    answering(held, 'open');
    const view = renderHook(({ storeKey }) => useFactoryAsks(storeKey), { initialProps: { storeKey: 'one' }, wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    let answered!: Promise<unknown>;
    act(() => { answered = view.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }); });
    await waitFor(() => expect(bridge.type).toHaveBeenCalledOnce());
    /* An organization switch while desktop main types. The other store
       holds a plan at the same projection key. */
    view.rerender({ storeKey: 'two' });
    await openStream(1);
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(async () => {
      typed({ kind: 'refused', refusal: 'no_agent' });
      await answered;
    });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: held.ask_id, opened_seq: 12 });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
    view.rerender({ storeKey: 'one' });
    await openStream(2);
    await waitFor(() => expect(view.result.current.asks[0]?.untypedNote).toEqual({ note: NOTE, outcome: { kind: 'refused', refusal: 'no_agent' } }));
  });

  it('shows what a type came to on the Inbox copy when it lands after the coordinator’s panel that answered closed', async () => {
    const { bridge, store } = queue();
    let typed!: (outcome: SendTypeOutcome) => void;
    bridge.type.mockImplementation(() => new Promise(resolve => { typed = resolve; }));
    const held = { ...plan, work_item_id: null, session_id: 'coordinator-1', opened_seq: 12 };
    answering(held, 'open');
    const inbox = renderHook(() => useFactoryAsks('one', { followInbox: true }), { wrapper: inQueue(store) });
    const panel = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => {
      expect(inbox.result.current.asks).toHaveLength(1);
      expect(panel.result.current.asks).toHaveLength(1);
    });
    let answered!: Promise<unknown>;
    act(() => { answered = panel.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }); });
    await waitFor(() => expect(bridge.type).toHaveBeenCalledOnce());
    panel.unmount();
    await act(async () => {
      typed({ kind: 'refused', refusal: 'no_agent' });
      await answered;
    });
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coordinator-1', box: 'dock', text: NOTE });
    await waitFor(() => expect(inbox.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome: { kind: 'refused', refusal: 'no_agent' } }));
  });

  it.each([
    ['starts a new epoch', 8, 12],
    ['keeps the epoch and takes the sequences back', 7, 11],
  ])('drops what a type came to when it lands after a restore that %s', async (_label, epoch, asOfSeq) => {
    const { bridge, store } = queue();
    let typed!: (outcome: SendTypeOutcome) => void;
    bridge.type.mockImplementation(() => new Promise(resolve => { typed = resolve; }));
    const held = { ...plan, opened_seq: 12 };
    answering(held, 'open');
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    let answered!: Promise<unknown>;
    act(() => { answered = view.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }); });
    await waitFor(() => expect(bridge.type).toHaveBeenCalledOnce());
    /* The restored store holds another plan, open, at the same opening sequence. */
    vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([{ ...held, plan: 'Rewrite the sync job.' }], asOfSeq), epoch }));
    vi.useFakeTimers();
    await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: held.ask_id, opened_seq: 12, storeEpoch: epoch, state: 'open', sent_at: null });
    await act(async () => {
      typed({ kind: 'refused', refusal: 'no_agent' });
      await answered;
    });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
  });

  it.each(['aborts', 'answers'] as const)('keeps the input of an Approve plan whose panel closed while its POST was in flight, when the POST %s', async how => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'typed', id: 'rec_' + 'd'.repeat(32), agentName: 'Coordinator', state: 'typed' });
    const held = { ...plan, work_item_id: null, session_id: 'coordinator-1', opened_seq: 12 };
    let receipt: (() => void) | undefined;
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(snapshot([held]));
      /* The window's fetch aborts with the panel's signal, or the sidecar's
         receipt lands after the panel closed. */
      return new Promise<Response>((resolve, reject) => {
        receipt = () => resolve(json({ ask_id: held.ask_id, state: 'answered', sent_at: null }));
        if (how === 'aborts') init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const inbox = renderHook(() => useFactoryAsks('one', { followInbox: true }), { wrapper: inQueue(store) });
    const panel = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => {
      expect(inbox.result.current.asks).toHaveLength(1);
      expect(panel.result.current.asks).toHaveLength(1);
    });
    let answered!: Promise<unknown>;
    act(() => { answered = panel.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }).catch(() => {}); });
    await waitFor(() => expect(receipt).toBeDefined());
    panel.unmount();
    await act(async () => {
      if (how === 'answers') receipt!();
      await answered;
    });
    if (how === 'aborts') {
      await waitFor(() => expect(inbox.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome: { kind: 'answer_failed' } }));
      expect(bridge.type).not.toHaveBeenCalled();
    } else {
      expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 'coordinator-1', box: 'dock', text: NOTE });
      expect(inbox.result.current.asks[0].untypedNote).toBeUndefined();
    }
  });

  it.each([
    ['starts a new epoch', 8, 12],
    ['keeps the epoch and takes the sequences back', 7, 11],
  ])('keeps no note for an Approve plan whose POST a restore that %s aborted', async (_label, epoch, asOfSeq) => {
    const { bridge, store } = queue();
    const held = { ...plan, opened_seq: 12 };
    let posted = false;
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(snapshot([held]));
      posted = true;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    });
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    let answered!: Promise<unknown>;
    act(() => { answered = view.result.current.answer(held.ask_id, { decision: 'plan_accepted', note: NOTE }).catch(() => {}); });
    await waitFor(() => expect(posted).toBe(true));
    /* The restored store holds another plan, open, at the same opening sequence. */
    vi.mocked(authFetch).mockImplementation(async () => json({ ...snapshot([{ ...held, plan: 'Rewrite the sync job.' }], asOfSeq), epoch }));
    vi.useFakeTimers();
    await act(async () => { Stream.instances[0].onerror?.(); await vi.advanceTimersByTimeAsync(1000); });
    await act(async () => { await answered; });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: held.ask_id, opened_seq: 12, storeEpoch: epoch, state: 'open' });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
    expect(bridge.type).not.toHaveBeenCalled();
  });

  it('shows the note that one view keeps in every view of the store, and in a view that mounts later', async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'refused', refusal: 'command' });
    const held = { ...plan, work_item_id: null, session_id: 'coordinator-1', opened_seq: 12 };
    answering(held, 'open');
    /* The Inbox and the coordinator's panel each mount their own view. */
    const views = renderHook(() => ({ inbox: useFactoryAsks('one', { followInbox: true }), panel: useFactoryAsks('one') }),
      { wrapper: inQueue(store) });
    /* The two views share the window's one stream. */
    await openStream();
    await waitFor(() => {
      expect(views.result.current.inbox.asks).toHaveLength(1);
      expect(views.result.current.panel.asks).toHaveLength(1);
    });
    await act(() => views.result.current.panel.answer(held.ask_id, { decision: 'plan_accepted', note: '/compact, then build' }));
    const note: UntypedNote = { note: '/compact, then build', outcome: { kind: 'refused', refusal: 'command' } };
    await waitFor(() => expect(views.result.current.inbox.asks[0].untypedNote).toEqual(note));
    expect(views.result.current.panel.asks[0].untypedNote).toEqual(note);
    const later = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await waitFor(() => expect(later.result.current.asks[0]?.untypedNote).toEqual(note));
  });

  it.each([
    ['refuses because Claude Code’s Terminal answered first', async () => json({ state: 'answered_in_tab' }, 409),
      { kind: 'answer_refused', refusal: 'moved_on' }],
    ['refuses because the agent no longer waits on the card', async () => json({ reason: 'hold_lost' }, 409),
      { kind: 'answer_refused', refusal: 'hold_lost' }],
    ['refuses for another reason', async () => json({ reason: 'older_ask_open' }, 409), { kind: 'answer_failed' }],
    ['answers with an error', async () => json({}, 500), { kind: 'answer_failed' }],
    ['never answers', async (): Promise<Response> => { throw new TypeError('Failed to fetch'); }, { kind: 'answer_failed' }],
  ] as const)('keeps the input of an Approve plan that the sidecar %s as the plan’s note, and types none of it', async (
    _label, respond, outcome,
  ) => {
    const { bridge, store } = queue();
    vi.mocked(authFetch).mockImplementation(async (_url, init) => init?.method === 'POST' ? respond() : json(snapshot([plan])));
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(async () => { await view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE }).catch(() => {}); });
    expect(view.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome });
    expect(bridge.type).not.toHaveBeenCalled();
  });

  /* A view that shows the plan's card and hands the test its answer path. */
  function PlanView({ expose }: { expose: (answer: ReturnType<typeof useFactoryAsks>['answer']) => void }) {
    const { asks, answer } = useFactoryAsks('one');
    useEffect(() => { expose(answer); }, [answer, expose]);
    return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
  }
  const RESTART = { effort: 'max', ultracode: true } as const;
  const TYPE_IT = /type your input in its Terminal yourself/;

  /* The sidecar keeps an approval's input for the agent's start again
     (HeldPlanGo.note), and the restart types it after the go's line. */
  it.each([
    ['would restart the agent at other picks', RESTART, false],
    ['restarts nothing', undefined, true],
  ] as const)('after an Approve plan that %s lost its response and the plan closed as approved, asks the user to type the input only when no restart types it', async (
    _label, restart, typeYourself,
  ) => {
    const { bridge, store } = queue();
    let current = snapshot([plan]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      /* The sidecar took the approval, and its response never came back. */
      current = snapshot([], 13);
      throw new TypeError('Failed to fetch');
    });
    let answer!: ReturnType<typeof useFactoryAsks>['answer'];
    render(<SendQueueStoreProvider value={store}><PlanView expose={next => { answer = next; }} /></SendQueueStoreProvider>);
    await openStream();
    await screen.findByRole('textbox', { name: 'Add your input (optional)' });
    await act(async () => {
      await answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, ...(restart && { restart }) }).catch(() => {});
    });
    /* The snapshot read after the failure no longer lists the plan, and its close says it was approved. */
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Add your input (optional)' })).toBeNull());
    act(() => Stream.instances[0].frame('ask.answered', { ask_id: plan.ask_id, decision: 'plan_accepted', answered_in: 'inbox' }));
    if (typeYourself) expect(await screen.findByRole('alert')).toHaveTextContent(TYPE_IT);
    else {
      await waitFor(() => expect(screen.queryAllByRole('article').length).toBeGreaterThan(0));
      expect(screen.queryByText(TYPE_IT)).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    }
    expect(bridge.type).not.toHaveBeenCalled();
  });

  /* A refusal says the sidecar took no approval of this answer, so no
     restart types its input, however the plan closes after it. */
  it.each([
    ['its agent ended', 'ask.withdrawn', { reason: 'Agent ended' }],
    ['another window approved it as written', 'ask.answered', { decision: 'plan_accepted', answered_in: 'inbox' }],
  ] as const)('after an Approve plan that would restart the agent and that the sidecar refused, asks the user to type the input once the plan closes because %s', async (
    _label, close, data,
  ) => {
    const { bridge, store } = queue();
    let current = snapshot([plan]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      /* The agent's picks take no save now, so the sidecar holds no go. */
      current = snapshot([], 13);
      return json({ reason: PLAN_RESTART_UNAVAILABLE }, 409);
    });
    let answer!: ReturnType<typeof useFactoryAsks>['answer'];
    render(<SendQueueStoreProvider value={store}><PlanView expose={next => { answer = next; }} /></SendQueueStoreProvider>);
    await openStream();
    await screen.findByRole('textbox', { name: 'Add your input (optional)' });
    await act(async () => {
      await answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, restart: RESTART }).catch(() => {});
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Add your input (optional)' })).toBeNull());
    act(() => Stream.instances[0].frame(close, { ask_id: plan.ask_id, ...data }));
    expect(await screen.findByText(TYPE_IT)).toHaveAttribute('role', 'alert');
    expect(bridge.type).not.toHaveBeenCalled();
  });

  /* An approval whose response never came back may have reached the
     sidecar, but only a plan that a window approved outside its tab took
     it: a plan its agent's end withdrew, one its Terminal answered, or one
     Auto approved took no approval of this answer, and no restart types its
     input. */
  it.each([
    ['its agent ended', 'ask.withdrawn', { reason: 'Agent ended' }],
    ['its Terminal approved it', 'ask.answered', { decision: 'plan_accepted', answered_in: 'tab' }],
    ['Auto approved it', 'ask.answered', { decision: 'plan_accepted', answered_in: 'auto' }],
  ] as const)('after an Approve plan that would restart the agent and lost its response, asks the user to type the input once the plan closes because %s', async (
    _label, close, data,
  ) => {
    const { bridge, store } = queue();
    let current = snapshot([plan]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      current = snapshot([], 13);
      throw new TypeError('Failed to fetch');
    });
    let answer!: ReturnType<typeof useFactoryAsks>['answer'];
    render(<SendQueueStoreProvider value={store}><PlanView expose={next => { answer = next; }} /></SendQueueStoreProvider>);
    await openStream();
    await screen.findByRole('textbox', { name: 'Add your input (optional)' });
    await act(async () => {
      await answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, restart: RESTART }).catch(() => {});
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Add your input (optional)' })).toBeNull());
    act(() => Stream.instances[0].frame(close, { ask_id: plan.ask_id, ...data }));
    expect(await screen.findByText(TYPE_IT)).toHaveAttribute('role', 'alert');
    expect(bridge.type).not.toHaveBeenCalled();
  });

  /* A server error is no refusal the sidecar gave: the approval may have
     reached it, as a lost response may have. */
  it('after an Approve plan that would restart the agent and met a server error, asks nothing of the user once the plan closes approved outside its tab', async () => {
    const { bridge, store } = queue();
    let current = snapshot([plan]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      current = snapshot([], 13);
      return json({}, 502);
    });
    let answer!: ReturnType<typeof useFactoryAsks>['answer'];
    render(<SendQueueStoreProvider value={store}><PlanView expose={next => { answer = next; }} /></SendQueueStoreProvider>);
    await openStream();
    await screen.findByRole('textbox', { name: 'Add your input (optional)' });
    await act(async () => {
      await answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, restart: RESTART }).catch(() => {});
    });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Add your input (optional)' })).toBeNull());
    act(() => Stream.instances[0].frame('ask.answered', { ask_id: plan.ask_id, decision: 'plan_accepted', answered_in: 'inbox' }));
    await waitFor(() => expect(screen.queryAllByRole('article').length).toBeGreaterThan(0));
    expect(screen.queryByText(TYPE_IT)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(bridge.type).not.toHaveBeenCalled();
  });

  it('keeps the input of a failed Approve plan that would restart the agent in the field of the plan that still waits, for a retry', async () => {
    const { bridge, store } = queue();
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method === 'POST') throw new TypeError('Failed to fetch');
      return json(snapshot([plan]));
    });
    let answer!: ReturnType<typeof useFactoryAsks>['answer'];
    render(<SendQueueStoreProvider value={store}><PlanView expose={next => { answer = next; }} /></SendQueueStoreProvider>);
    await openStream();
    const field = await screen.findByRole('textbox', { name: 'Add your input (optional)' });
    await act(async () => { await answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE, restart: RESTART }).catch(() => {}); });
    await waitFor(() => expect(field).toHaveValue(NOTE));
    expect(screen.getByRole('button', { name: 'Approve plan' })).toBeEnabled();
    expect(screen.queryByText(TYPE_IT)).toBeNull();
    expect(bridge.type).not.toHaveBeenCalled();
  });

  it('keeps no note for a refused Keep planning, which approves no plan', async () => {
    const { store } = queue();
    vi.mocked(authFetch).mockImplementation(async (_url, init) =>
      init?.method === 'POST' ? json({ reason: 'hold_lost' }, 409) : json(snapshot([plan])));
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(async () => { await view.result.current.answer(plan.ask_id, { decision: 'send_back', note: NOTE }).catch(() => {}); });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
  });

  it('drops the note of a failed Approve plan once a later answer reaches the sidecar, and types that answer’s input', async () => {
    const { bridge, store } = queue();
    bridge.type.mockResolvedValue({ kind: 'typed', id: 'rec_' + 'd'.repeat(32), agentName: 'Build', state: 'typed' });
    let reachable = false;
    let current = snapshot([plan]);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      if (!reachable) throw new TypeError('Failed to fetch');
      current = snapshot([], 13);
      return json({ ask_id: plan.ask_id, state: 'answered', sent_at: null });
    });
    const view = renderHook(() => useFactoryAsks('one'), { wrapper: inQueue(store) });
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    await act(async () => { await view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE }).catch(() => {}); });
    expect(view.result.current.asks[0].untypedNote).toEqual({ note: NOTE, outcome: { kind: 'answer_failed' } });
    reachable = true;
    await act(() => view.result.current.answer(plan.ask_id, { decision: 'plan_accepted', note: NOTE }));
    expect(bridge.type).toHaveBeenCalledExactlyOnceWith({ sessionId: 's1', box: 'chat_view', text: NOTE });
    expect(view.result.current.asks[0]).toMatchObject({ ask_id: plan.ask_id, state: 'answered' });
    expect(view.result.current.asks[0].untypedNote).toBeUndefined();
  });
});

describe('a Sign off whose agent goes on after it', () => {
  const signOff: FactoryAsk = {
    ...open, ask_id: 'sign-1', agent_name: 'PR review', kind: 'sign_off', grant: null, opened_seq: 16, harness: 'claude_code',
    summary: 'Two findings to post.', handoff: { kind: 'sign_off', flow_agent: 'pr_review', report_written: true },
  };
  const typed: SendTypeOutcome = { kind: 'typed', id: `rec_${'0'.repeat(32)}`, agentName: 'PR review', state: 'typed' };
  const lostReceipt = () => Promise.reject(new TypeError('Failed to fetch'));
  const askClosed = async () => json({ detail: 'ask_closed', reason: 'ask_closed' }, 409);
  const receipt = (continueLine: boolean | undefined) => async () => json({
    ask_id: signOff.ask_id, state: 'answered', ...(continueLine === undefined ? {} : { continue_line: continueLine }),
  } satisfies AnswerReceipt);

  /* Shows `ask`, with its POST answered by `post`, and returns the call
     that answers it. */
  async function showSignOff(ask: FactoryAsk, post: () => Promise<Response>) {
    vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST' ? post() : json(snapshot([ask])));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    return (decision: 'sign_off' | 'send_back') => view.result.current.answer(ask.ask_id, decision === 'sign_off'
      ? { decision, opened_seq: 16 } : { decision, opened_seq: 16, note: 'Check the retry.' });
  }

  /* The sign-off line events the hook logged, in order. */
  const lineEvents = () => diagnosticSpy.mock.calls.map(call => String(call[2])).filter(event => event.startsWith('factory_sign_off_line_'));

  it.each(['claude_code', 'codex_tab'] as const)('types the line into its %s tab', async harness => {
    signOffLine.mockResolvedValue(typed);
    const answer = await showSignOff({ ...signOff, harness }, receipt(true));
    await act(() => answer('sign_off'));
    await waitFor(() => expect(signOffLine).toHaveBeenCalledExactlyOnceWith('s1', 'sign-1'));
  });

  /* The sidecar starts a Codex engine agent's turn itself, and an agent with
     no hosted tab has nowhere to type. An older sidecar's receipt carries no
     continue_line. */
  it.each([
    ['Send back', signOff, 'send_back', false],
    ['a Codex engine agent', { ...signOff, harness: 'codex_engine' }, 'sign_off', true],
    ['an Anton agent', { ...signOff, harness: 'anton' }, 'sign_off', true],
    ['an agent with no harness', { ...signOff, harness: null }, 'sign_off', true],
    ['an opening with no session', { ...signOff, session_id: null }, 'sign_off', true],
    ['a receipt with no continue_line', signOff, 'sign_off', undefined],
  ] as const)('sends nothing on %s', async (_name, ask, decision, continueLine) => {
    const answer = await showSignOff(ask as FactoryAsk, receipt(continueLine));
    await act(() => answer(decision));
    expect(signOffLine).not.toHaveBeenCalled();
  });

  /* The window may never read a committed answer's receipt, and a second
     click then gets the sidecar's ask_closed. The sidecar's claim types
     only an answered and due Sign off, so the window tries the line. */
  it.each([
    ['a lost receipt', lostReceipt],
    ['a second click’s ask_closed', askClosed],
  ] as const)('tries the line after %s on a hosted Sign off', async (_name, post) => {
    signOffLine.mockResolvedValue(typed);
    const answer = await showSignOff(signOff, post);
    await act(async () => { await expect(answer('sign_off')).rejects.toThrow(); });
    await waitFor(() => expect(signOffLine).toHaveBeenCalledExactlyOnceWith('s1', 'sign-1'));
  });

  it.each([
    ['a refused Send back', signOff, 'send_back', askClosed],
    ['a lost receipt on a Codex engine agent', { ...signOff, harness: 'codex_engine' }, 'sign_off', lostReceipt],
    ['a lost receipt on an Anton agent', { ...signOff, harness: 'anton' }, 'sign_off', lostReceipt],
  ] as const)('sends nothing after %s', async (_name, ask, decision, post) => {
    const answer = await showSignOff(ask as FactoryAsk, post);
    await act(async () => { await expect(answer(decision)).rejects.toThrow(); });
    expect(signOffLine).not.toHaveBeenCalled();
  });

  /* Only Plan's Sign off refused because the description can't take
     the draft is sure to have written nothing, and tries no line (a refused
     Sign off of Plan's draft, below). Plan's Sign off with a lost
     receipt or a second click's ask_closed may have committed, and another
     agent's Sign off writes no description, so each still tries the line. */
  const startWork: FactoryAsk = {
    ...signOff, agent_name: 'Start work', handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false },
  };
  const draftRefused = async () => json({ reason: 'page_file_not_text' }, 409);
  it.each([
    ["a lost receipt on Plan's Sign off", startWork, lostReceipt],
    ["a second click’s ask_closed on Plan's Sign off", startWork, askClosed],
    ["page_file_not_text on PR review's Sign off", signOff, draftRefused],
  ] as const)('still tries the line after %s', async (_name, ask, post) => {
    signOffLine.mockResolvedValue(typed);
    const answer = await showSignOff(ask, post);
    await act(async () => { await expect(answer('sign_off')).rejects.toThrow(); });
    await waitFor(() => expect(signOffLine).toHaveBeenCalledExactlyOnceWith('s1', 'sign-1'));
  });

  /* The answer stands whatever the line comes to, and the log names why it
     didn't go: a claim the sidecar refused, no sidecar, or a bridge that threw. */
  it.each([
    ['refused as not due', () => signOffLine.mockResolvedValue({ kind: 'refused', refusal: 'not_due' }), 'factory_sign_off_line_not_due'],
    ['failed with no sidecar', () => signOffLine.mockResolvedValue({ kind: 'failed', failure: 'unavailable' }), 'factory_sign_off_line_unavailable'],
    ['thrown', () => signOffLine.mockRejectedValue(new Error('bridge gone')), 'factory_sign_off_line_failed'],
  ] as const)('keeps the answer and logs a line %s', async (_name, line, event) => {
    line();
    const answer = await showSignOff(signOff, receipt(true));
    await act(() => answer('sign_off'));
    await waitFor(() => expect(lineEvents()).toEqual([event]));
    expect(signOffLine).toHaveBeenCalledOnce();
  });

  it('logs nothing for a line that typed', async () => {
    signOffLine.mockResolvedValue(typed);
    const answer = await showSignOff(signOff, receipt(true));
    await act(() => answer('sign_off'));
    await waitFor(() => expect(signOffLine).toHaveBeenCalledOnce());
    await act(() => Promise.resolve());
    expect(lineEvents()).toEqual([]);
  });
});

/* A Codex tab writer's plan has no hook to answer, so its approval and its
   Keep planning each reach the agent as a fixed line (`plan_line` in
   cowork-server). Keep planning's note stays in plan_review. */
describe("the answer to a Codex tab writer's plan", () => {
  const plan: FactoryAsk = {
    ...open, ask_id: 'plan-1', agent_name: 'Build', kind: 'plan_review', source: 'sidecar', harness: 'codex_tab', grant: null, opened_seq: 16,
    summary: 'Retry the sync job.', plan: 'Retry the sync job on network errors.', parts: [],
    handoff: { kind: 'plan', flow_agent: 'build', report_written: false },
  };
  const typed: SendTypeOutcome = { kind: 'typed', id: `rec_${'0'.repeat(32)}`, agentName: 'Build', state: 'typed' };
  const receipt = (continueLine: boolean) => async () => json({
    ask_id: plan.ask_id, state: 'answered', continue_line: continueLine,
  } satisfies AnswerReceipt);

  async function showPlan(ask: FactoryAsk, post: () => Promise<Response>) {
    vi.mocked(authFetch).mockImplementation(async (_url, options) => options?.method === 'POST' ? post() : json(snapshot([ask])));
    const view = renderHook(() => useFactoryAsks('account-1'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks).toHaveLength(1));
    return (decision: 'approve_review_edits' | 'send_back') => view.result.current.answer(ask.ask_id, decision === 'send_back'
      ? { decision, opened_seq: 16, note: 'Split the migration first.' } : { decision, opened_seq: 16 });
  }

  it.each([['approve_review_edits', 'plan_approved'], ['send_back', 'keep_planning']] as const)(
    'sends %s’s line to its tab', async (decision, line) => {
      planLine.mockResolvedValue(typed);
      const answer = await showPlan(plan, receipt(true));
      await act(() => answer(decision));
      await waitFor(() => expect(planLine).toHaveBeenCalledExactlyOnceWith('s1', 'plan-1', line));
      expect(signOffLine).not.toHaveBeenCalled();
    });

  it('tries the approval’s line after a lost receipt, since the claim types only a due line', async () => {
    planLine.mockResolvedValue(typed);
    const answer = await showPlan(plan, () => Promise.reject(new TypeError('Failed to fetch')));
    await act(async () => { await expect(answer('approve_review_edits')).rejects.toThrow(); });
    await waitFor(() => expect(planLine).toHaveBeenCalledExactlyOnceWith('s1', 'plan-1', 'plan_approved'));
  });

  /* A sign-off's Send back and a Claude Code agent's plan reach their agent
     another way, and a receipt with no continue_line sends nothing. */
  it.each([
    ['a receipt with continue_line false', plan, 'approve_review_edits', false],
    ['a Claude Code agent’s plan', { ...plan, harness: 'claude_code' }, 'approve_review_edits', true],
    ['a sign-off’s Send back', { ...plan, kind: 'sign_off', handoff: { kind: 'sign_off', flow_agent: 'pr_review', report_written: true } },
      'send_back', true],
  ] as const)('sends no plan line for %s', async (_name, ask, decision, continueLine) => {
    const answer = await showPlan(ask as FactoryAsk, receipt(continueLine));
    await act(() => answer(decision));
    expect(planLine).not.toHaveBeenCalled();
    expect(signOffLine).not.toHaveBeenCalled();
  });

  it('keeps the answer and logs a plan line the sidecar refused as not due', async () => {
    planLine.mockResolvedValue({ kind: 'refused', refusal: 'not_due' });
    const answer = await showPlan(plan, receipt(true));
    await act(() => answer('send_back'));
    await waitFor(() => expect(diagnosticSpy.mock.calls.map(call => String(call[2])))
      .toContain('factory_keep_planning_line_not_due'));
  });
});

/* Plan's Sign off adds the draft to the work item's description in the
   sidecar's own write, which refuses it with 409 and the Library's code when
   the description can't take the draft. Nothing of the answer stays, and the
   same Sign off goes through once the user fixes the description. */
describe("a refused Sign off of Plan's draft", () => {
  const draft: FactoryAsk = {
    ...open, ask_id: 'draft-1', agent_name: 'Start work', kind: 'sign_off', grant: null, opened_seq: 16,
    summary: '# Add retry to the sync job\n\nThe sync job fails on the first `503`.',
    handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false },
  };
  function View() {
    const { asks, answer } = useFactoryAsks('account-1');
    return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
  }
  /* Shows `ask` in the Inbox's card. The sidecar refuses its first answer
     with `reason`, and takes the next one, which closes the ask. Returns the
     answers posted. */
  async function showRefused(ask: FactoryAsk, reason: string, detail?: string) {
    let current = snapshot([ask]);
    const posts: unknown[] = [];
    vi.mocked(authFetch).mockImplementation(async (_url, options) => {
      if (options?.method !== 'POST') return json(current);
      posts.push(JSON.parse(String(options.body)));
      if (posts.length === 1) return json({ reason, detail }, 409);
      current = snapshot([], 13);
      return json({ ask_id: ask.ask_id, state: 'answered' } satisfies AnswerReceipt);
    });
    render(<View />);
    await openStream();
    fireEvent.click(await screen.findByRole('button', { name: 'Sign off' }));
    return posts;
  }

  it.each([
    ['page_file_not_text', 'The work item’s description file isn’t valid UTF-8 text, so Sign off can’t add the draft to it. Fix or replace the file, then sign off again.'],
    ['page_file_link', 'The work item’s description file is a link, so Sign off can’t add the draft to it. Replace the link with the file, then sign off again.'],
    ['page_file_too_large', 'The work item’s description file is over 2 MB, so Sign off can’t add the draft to it. Shorten the description, then sign off again.'],
    ['invalid_argument', 'The work item’s description would be over 2 MB with the draft added, so Sign off can’t add the draft to it. Shorten the description and sign off again, or send the draft back for a shorter one.'],
    ['page_file_unreadable', 'Cowork can’t read the work item’s description file, so Sign off can’t add the draft to it. Fix the file’s permissions or replace the file, then sign off again.'],
    ['not_found', 'This work item has no description page, so Sign off can’t add the draft to it. Copy the draft, then start a new work item with it.'],
  ])('says what %s means and what to do, keeps the card open with Sign off on, and closes it once Sign off goes through', async (reason, sentence) => {
    const posts = await showRefused(draft, reason);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(sentence));
    expect(screen.getByRole('article')).toHaveAttribute('data-factory-ask-state', 'open');
    expect(screen.getByRole('button', { name: 'Sign off' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send back' })).toBeEnabled();
    /* The user fixed the description, and the same Sign off goes through and closes the card. */
    fireEvent.click(screen.getByRole('button', { name: 'Sign off' }));
    await waitFor(() => expect(screen.getByRole('article')).toHaveAttribute('data-factory-ask-state', 'answered'));
    expect(screen.getByRole('button', { name: 'Start work · Answered' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Sign off' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(posts).toEqual([{ decision: 'sign_off', opened_seq: 16 }, { decision: 'sign_off', opened_seq: 16 }]);
  });

  /* The sidecar wrote nothing of the refused Sign off, so the window tries
     no sign-off line in a hosted agent's tab, which the sidecar's claim
     would refuse, and the card says why. */
  it.each(START_DRAFT_SIGN_OFF_REFUSALS)("tries no sign-off line in a hosted agent's tab after %s, and says why", async reason => {
    await showRefused({ ...draft, harness: 'claude_code' }, reason);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Sign off can’t add the draft'));
    expect(screen.getByRole('article')).toHaveAttribute('data-factory-ask-state', 'open');
    expect(signOffLine).not.toHaveBeenCalled();
  });

  it('identifies the findings file when the accepted draft would not fit there', async () => {
    await showRefused({ ...draft, harness: 'claude_code' }, 'invalid_argument', 'findings');
    expect(await screen.findByRole('alert')).toHaveTextContent('Open the finding to check it.');
    expect(screen.getByRole('button', { name: 'Sign off' })).toBeEnabled();
    expect(signOffLine).not.toHaveBeenCalled();
  });

  /* Only Plan's Sign off writes the description: another agent's
     sign-off refused with the same code keeps the card's general line. */
  it("reads the same code on Build's Sign off as an answer Cowork couldn't send", async () => {
    await showRefused({ ...draft, agent_name: 'Build', handoff: { kind: 'sign_off', flow_agent: 'build', report_written: true } }, 'page_file_not_text');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Cowork could not send your answer.'));
  });
});

describe('a kept card', () => {
  const original: FactoryAsk = {
    ...open, ask_id: 'q-1', kind: 'question', grant: null, summary: 'Which database?', opened_seq: 12, source: 'mcp',
    questions: [{ text: 'Which database?', options: [], multi_select: false, is_other: true }],
  };
  const kept: FactoryAsk = {
    ...open, ask_id: 'kept-1', kind: 'kept_ask', grant: null, summary: 'Which database?', opened_seq: 14, answerable_in: ['inbox'],
    kept: { ...KEPT_QUESTION, kept_from: 'q-1' },
  };
  const keptOpening = { ask_id: 'kept-1', kind: 'kept_ask', summary: 'Which database?', opened_at: open.opened_at, kept: { kept_from: 'q-1' } };

  /* The original closes as the cut withdraws it, and the kept card that
     copies it shows in its place. */
  async function withdrawnOriginal() {
    let current = snapshot([original]);
    vi.mocked(authFetch).mockImplementation(async () => json(current));
    const view = renderHook(() => useFactoryAsks('one'));
    await openStream();
    await waitFor(() => expect(view.result.current.asks.map(ask => ask.ask_id)).toEqual(['q-1']));
    current = snapshot([], 13);
    await act(async () => { Stream.instances[0].frame('ask.withdrawn', { ask_id: 'q-1', opened_seq: 12, reason: 'Cowork restarted' }, 13); });
    await waitFor(() => expect(view.result.current.asks).toMatchObject([{ ask_id: 'q-1', state: 'withdrawn' }]));
    return { view, setSnapshot: (next: FactoryAskSnapshot) => { current = next; } };
  }

  it('hides the closed original once the snapshot holds its kept card', async () => {
    const { view, setSnapshot } = await withdrawnOriginal();
    setSnapshot(snapshot([kept], 14));
    act(() => Stream.instances[0].dispatchEvent(new MessageEvent('factory-state-changed', { data: '{}' })));
    await waitFor(() => expect(view.result.current.asks.map(ask => ask.ask_id)).toEqual(['kept-1']));
  });

  /* The stream's opening names the original before any snapshot this
     view reads holds the card, as when the card closes again at once. */
  it("hides the closed original once a kept card's opening names it, though no snapshot holds the card", async () => {
    const { view, setSnapshot } = await withdrawnOriginal();
    setSnapshot(snapshot([], 14));
    await act(async () => { Stream.instances[0].frame('ask.opened', keptOpening, 14); });
    await waitFor(() => expect(view.result.current.asks.map(ask => ask.ask_id)).toEqual([]));
  });

  it('posts Dismiss as the decision alone', async () => {
    vi.mocked(authFetch).mockImplementation(async (_url, init) => (init?.method === 'POST'
      ? json({ ask_id: 'kept-1', state: 'answered', sent_at: null }) : json(snapshot([kept]))));
    function View() {
      const { asks, answer } = useFactoryAsks('one');
      return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
    }
    render(<View />);
    await openStream();
    await screen.findByRole('button', { name: 'More actions' });
    await pickMore('Dismiss');
    const posts = vi.mocked(authFetch).mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toEqual([[expect.stringMatching(/\/asks\/.+\/answer/), expect.objectContaining({ body: '{"decision":"dismiss"}' })]]);
  });

  /* The card's Ask again already queued its line, so the card reads Sent.
     The sidecar closes it as withdrawn on Dismiss, and its receipt says so. */
  it("closes a Sent kept card when its Dismiss's receipt answers withdrawn", async () => {
    const sentAt = '2026-12-02T11:05:00Z';
    let current = snapshot([{ ...kept, sent_at: sentAt }], 14);
    vi.mocked(authFetch).mockImplementation(async (_url, init) => {
      if (init?.method !== 'POST') return json(current);
      current = snapshot([], 15);
      return json({ ask_id: 'kept-1', state: 'withdrawn', sent_at: sentAt });
    });
    function View() {
      const { asks, answer } = useFactoryAsks('one');
      return <FactoryAskCards asks={asks} onAnswer={answer} onOpenTerminal={vi.fn()} />;
    }
    render(<View />);
    await openStream();
    expect(await screen.findByText(/Sent/)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.getByRole('article')).toHaveAttribute('data-factory-ask-state', 'withdrawn'));
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });
});
