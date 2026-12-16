import { describe, expect, it, vi } from 'vitest';
import { FACTORY_NOTIFIER_CURSOR_PATH } from '../../shared/factory-contract';
import { WINDOW_PROOF_HEADER } from '../../shared/server-launch';
import { startFactoryNotifierStream } from './notifier-stream';
import type { FactoryNotificationEvent, FactoryNotificationSnapshot, FactoryNotificationTarget } from '../../shared/factory-notifications';
import { FactoryActivityNotifier, isActivityFailureCandidate, refreshForActivity } from './activity-notifier';
import { FactoryAskNotifier, type FactoryAskNotifierOptions } from './ask-notifier';
import { notificationLanguage } from './notification-language';

function state(as_of_seq = 10): FactoryNotificationSnapshot {
  return {
    epoch: 1, as_of_seq, open_asks: [],
    sessions: [{ session_id: 'build', name: 'build-3f9a1c2e', work_item_id: 'wi', harness: 'claude_code', flow_agent: 'build' }],
    work_items: [{ id: 'wi', title: 'Fix login', parts: [{ label: 'a', state: 'running' }, { label: 'b', state: 'running' }],
      prs: [{ repo: 'cowork', number: 812, ci: 'pending' }] }],
  };
}

function event(kind: string, seq: number, data: Record<string, unknown> = {}): FactoryNotificationEvent {
  return { kind, seq, data, project_id: 'project', work_item_id: 'wi', session_id: 'build' };
}

function ci(seq: number, state: string) {
  return event('ci.state', seq, { repo: 'cowork', number: 812, state, failing_checks: state === 'failing' ? ['lint'] : [] });
}

function harness() {
  const post = vi.fn();
  const enabled = vi.fn<(kind: string) => boolean>(() => true);
  /* Agent kinds read their names from the English catalog, as the Agents list does; every other key reads as its last part and its values. */
  const translate = vi.fn((key: string, values?: Record<string, string | number>) => key.startsWith('factoryInbox:')
    ? english(key, values) : key.split('.').at(-1) + ' ' + Object.values(values ?? {}).join(' '));
  const events: FactoryNotificationEvent[] = [];
  const history = vi.fn(async (visit: (e: FactoryNotificationEvent) => void) => { events.forEach(visit); });
  const notifier = new FactoryActivityNotifier({ post, enabled, translate });
  async function emit(e: FactoryNotificationEvent) {
    await notifier.onEvent(e, history);
    events.push(e);
  }
  return { notifier, post, enabled, history, emit };
}

const english = notificationLanguage('en');

describe('Factory activity notifications', () => {
  it('uses the transition recorded for each failure receipt across launch modes and engine exits', async () => {
    const h = harness();
    const snapshot = state(30);
    // Same raw Claude hook, different launcher picks. The sidecar persists
    // the chosen outcome on each receipt even if the latest snapshot is idle.
    for (const [id, name, harness] of [['own', 'Own login', 'claude_code'], ['hub', 'MindsHub', 'claude_code'],
      ['engine-fail', 'Engine A', 'codex_engine'], ['engine-loss', 'Engine B', 'codex_engine'], ['engine-cancel', 'Engine C', 'codex_engine']]) {
      snapshot.sessions.push({ session_id: id, name, harness, state: 'idle', work_item_id: 'wi' });
    }
    h.notifier.onSnapshot(snapshot, 10);
    const receipt = (seq: number, session_id: string, kind: string, reason: string, transition: string | null) =>
      ({ ...event(kind, seq, { reason, session_state_transition: transition }), session_id });
    await h.emit(receipt(11, 'build', 'session.ended', 'spawn_failed', 'failed'));
    await h.emit(receipt(12, 'own', 'failed', 'rate_limit', null));
    await h.emit(receipt(13, 'hub', 'failed', 'rate_limit', 'failed'));
    await h.emit(receipt(14, 'hub', 'failed', 'rate_limit', null));
    await h.emit(receipt(15, 'build', 'session.ended', 'exit', null));
    await h.emit(receipt(16, 'engine-fail', 'turn.ended', 'failed', 'failed'));
    await h.emit(receipt(18, 'engine-loss', 'turn.ended', 'interrupted', 'interrupted'));
    await h.emit(receipt(19, 'engine-cancel', 'turn.ended', 'interrupt', null));
    await h.emit(event('tool.used', 20));
    await h.emit(event('ask.opened', 21, { kind: 'next_agent' }));
    await h.emit({ ...receipt(22, 'stranger', 'failed', 'process_exit', 'failed'), work_item_id: 'elsewhere' });
    expect(h.post.mock.calls).toEqual(['agentFailed Build', 'agentFailed MindsHub', 'agentFailed Engine A', 'agentInterrupted Engine B']
      .map(body => [{ title: 'Fix login', body }, { kind: 'work-item', workItemId: 'wi', changeLine: body }]));
    expect(h.history).not.toHaveBeenCalled();
  });

  it('corroborates older receipts against the time the session entered the failure state', async () => {
    const h = harness();
    const snapshot = state(17);
    const enteredAt = '2026-12-05T10:01:00.123456Z';
    snapshot.sessions[0] = { ...snapshot.sessions[0], state: 'failed', state_since: '2026-12-05T02:01:00.123456-08:00' };
    h.notifier.onSnapshot(snapshot, 10);
    await h.emit({ ...event('session.ended', 11, { reason: 'spawn_failed' }), at: enteredAt });
    await h.emit({ ...event('failed', 12, { reason: 'process_exit' }), at: '2026-12-05T10:01:00.123457Z' });
    await h.emit({ ...event('interrupted', 13), at: enteredAt });
    await h.emit({ ...event('turn.ended', 14, { reason: 'interrupt' }), at: enteredAt });
    await h.emit({ ...event('failed', 15, { session_state_transition: null }), at: enteredAt });
    await h.emit({ ...event('failed', 16, { session_state_transition: 'unknown' }), at: enteredAt });
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['agentFailed Build']);
  });

  it('opens the project panel for a coordinator failure without an ask', async () => {
    const h = harness();
    const snapshot = state();
    snapshot.sessions.push({ session_id: 'coord', name: 'Helper', flow_agent: 'coordinator' });
    h.notifier.onSnapshot(snapshot, 10);
    await h.emit({ ...event('session.ended', 11, { reason: 'spawn_failed', session_state_transition: 'failed' }), session_id: 'coord', work_item_id: null });
    expect(h.post).toHaveBeenCalledWith({ title: 'coordinator project', body: 'agentFailed Coordinator' },
      { kind: 'coordinator', projectId: 'project', sessionId: 'coord' });
  });

  it('refreshes the title on a rename before posting the next failure', async () => {
    const h = harness();
    const before = state();
    h.notifier.onSnapshot(before, 10);
    const rename = event('work_item.changed', 11, { title: { old: 'Fix login', new: 'Renamed login' } });
    const latest = state(11);
    latest.work_items[0].title = 'Renamed login';
    expect(refreshForActivity(rename, before)).toBe(true);
    h.notifier.onSnapshot(latest, 10);
    await h.emit(rename);
    await h.emit(event('failed', 12, { session_state_transition: 'failed' }));
    expect(h.post.mock.calls.map(([banner]) => banner.title)).toEqual(['Renamed login']);
  });

  it('notifies a red transition alone, including after recovery, ignoring an unrelated change in the failing checks', async () => {
    const h = harness();
    const snapshot = state();
    h.notifier.onSnapshot(snapshot, 10);
    await h.emit(ci(11, 'passing'));
    await h.emit(event('pr.state', 12, { repo: 'cowork', number: 812, ci: 'failing' }));
    await h.emit(ci(13, 'failing'));
    await h.emit({ ...ci(14, 'failing'), data: { ...ci(14, 'failing').data, failing_checks: ['lint', 'types'] } });
    await h.emit(ci(15, 'pending'));
    await h.emit(ci(16, 'failing'));
    await h.emit(ci(16, 'failing'));
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['ciFailed cowork 812', 'ciFailed cowork 812']);
    expect(h.history).not.toHaveBeenCalled();
  });

  it.each([['passing', 1], ['failing', 0]])('recovers the CI state at the delivery cursor when the snapshot is already red', async (previous, posts) => {
    const h = harness();
    const latest = state(16);
    latest.work_items[0].prs![0].ci = 'failing';
    h.notifier.onSnapshot(latest, 10);
    h.history.mockImplementation(async visit => {
      visit(ci(8, previous as string));
      visit(event('pr.state', 11, { repo: 'cowork', number: 812, ci: 'failing' }));
    });
    await h.emit(ci(12, 'failing'));
    h.notifier.onSnapshot(latest, 12);
    await h.emit(ci(16, 'failing'));
    expect(h.post).toHaveBeenCalledTimes(posts as number);
    expect(h.history).toHaveBeenCalledTimes(1);
  });

  it('starts a fresh failure streak when the worker clears the check suite via pr.state', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    await h.emit(ci(11, 'failing'));
    await h.emit(event('pr.state', 12, { repo: 'cowork', number: 812, state: 'open', ci: 'none' }));
    await h.emit(ci(13, 'failing'));
    expect(h.post).toHaveBeenCalledTimes(2);
  });

  it('shows short repository names while keeping two owners’ identically numbered PRs independent', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    for (const [index, repo] of ['mindsdb/cowork', 'another/cowork', 'mindsdb/cowork'].entries()) {
      await h.emit(event('ci.state', 11 + index, { repo, number: 812, state: 'failing', failing_checks: ['lint'] }));
    }
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['ciFailed cowork 812', 'ciFailed cowork 812']);
  });

  it('drops an old account’s historical result when its event is still being classified', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(16), 10);
    let finish!: () => void;
    h.history.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = h.emit(ci(12, 'failing'));
    expect(h.history).toHaveBeenCalledOnce();
    h.notifier.reset();
    h.notifier.onSnapshot({ ...state(10), epoch: 2 }, 10);
    finish();
    await pending;
    expect(h.post).not.toHaveBeenCalled();
    await h.emit(ci(11, 'failing'));
    expect(h.post).toHaveBeenCalledOnce();
  });

  it('consumes a muted failure and restores progress once for the enabled part', async () => {
    const h = harness();
    const latest = state(14);
    h.notifier.onSnapshot(latest, 10);
    h.enabled.mockImplementation(kind => kind !== 'failures');
    h.history.mockImplementation(async visit => {
      visit(event('work_item.changed', 8, { parts: { old: [], new: latest.work_items[0].parts } }));
      visit(ci(11, 'failing'));
    });
    await h.emit(ci(11, 'failing'));
    await h.emit(event('failed', 12));
    await h.emit(event('part.state', 13, { label: 'a', state: 'done' }));
    h.enabled.mockReturnValue(true);
    await h.emit(ci(14, 'failing'));
    expect(h.history).toHaveBeenCalledOnce();
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['partsDone 1 2']);
  });

  it('shows progress from part transitions and ignores step updates and merges', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    const current = state(12);
    current.work_items[0].parts![0].state = 'done';
    current.work_items[0].parts![1].state = 'done';
    h.notifier.onSnapshot(current, 10);
    await h.emit(event('part.state', 11, { label: 'a', state: 'done' }));
    await h.emit(event('part.state', 12, { label: 'b', state: 'done' }));
    await h.emit(event('part.state', 13, { label: 'b', state: 'merged' }));
    await h.emit(event('part.state', 14, { label: 'b', state: 'running', agent_step: 'code' }));
    await h.emit(event('part.state', 15, { label: 'b', state: 'failed' }));
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['partsDone 1 2', 'partsDone 2 2', 'partFailed b']);
  });

  it('supports a producer that sends ordered completions without separate roster events', async () => {
    const h = harness();
    h.history.mockImplementation(async visit => { visit(event('work_item.created', 1, { parts: [] })); });
    const latest = state(12);
    latest.work_items[0].parts = ['a', 'b'].map(label => ({ label, state: 'done' }));
    h.notifier.onSnapshot(latest, 10);
    await h.emit(event('part.state', 11, { label: 'a', state: 'done' }));
    await h.emit(event('part.state', 12, { label: 'b', state: 'done' }));
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['partsDone 1 2', 'partsDone 2 2']);
    expect(h.history).toHaveBeenCalledOnce();
  });

  it('counts one then two on a cold replay when the latest snapshot already has both parts done', async () => {
    const h = harness();
    const latest = state(12);
    latest.work_items[0].parts = ['a', 'b'].map(label => ({ label, state: 'done' }));
    h.notifier.onSnapshot(latest, 10);
    h.history.mockImplementation(async visit => {
      visit(event('work_item.created', 1, { parts: [] }));
      // A bounded field is only a preview. Use the snapshot's roster without
      // importing the later completion states from that snapshot.
      visit({ ...event('work_item.changed', 6, { parts: { old: [], new: [{ label: 'a', state: 'proposed' }] } }),
        partial_fields: ['parts'] });
      visit(event('part.state', 7, { label: 'a', state: 'running' }));
      visit({ ...event('part.state', 8, { label: 'b', state: 'running' }), work_item_id: null });
    });
    await h.emit(event('part.state', 11, { label: 'a', state: 'done' }));
    await h.emit(event('part.state', 12, { label: 'b', state: 'done' }));
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['partsDone 1 2', 'partsDone 2 2']);
    expect(h.history).toHaveBeenCalledOnce();
  });

  it('reconstructs completed parts and their roster in order when the snapshot already includes later completions', async () => {
    const h = harness();
    const latest = state(16);
    latest.work_items[0].parts = ['a', 'b', 'c', 'd'].map(label => ({ label, state: 'done' }));
    h.notifier.onSnapshot(latest, 10);
    const initial = ['a', 'b', 'c'].map(label => ({ label, state: 'proposed' }));
    h.history.mockImplementation(async visit => {
      visit(event('work_item.changed', 6, { parts: { old: [], new: initial } }));
      visit(event('part.state', 7, { label: 'c', state: 'done' }));
      visit(event('part.state', 8, { label: 'c', state: 'merged' }));
    });
    await h.emit(event('part.state', 11, { label: 'a', state: 'done' }));
    await h.emit(event('part.state', 12, { label: 'a', state: 'done' }));
    await h.emit(event('part.state', 13, { label: 'b', state: 'done' }));
    await h.emit(event('work_item.changed', 14, { parts: { old: initial, new: [...initial, { label: 'd', state: 'proposed' }] } }));
    await h.emit(event('part.state', 15, { label: 'd', state: 'done' }));
    expect(h.post.mock.calls.map(([banner]) => banner.body)).toEqual(['partsDone 2 3', 'partsDone 3 3', 'partsDone 4 4']);
    expect(h.history).toHaveBeenCalledOnce();
  });

  it('keeps a marked wait through a later CI change and deduplicates a reminder across a desktop restart', async () => {
    const first = harness();
    const latest = state(13);
    latest.unread = [{ entry_key: 'wi', last_read_seq: 10, unread_reason: 'ci.failing', unread_params: { number: 812 }, marked_seq: 12 }];
    const wait = (seq: number, marked_new: boolean) => event('waiting.user', seq, { marked_new });
    const marked = wait(11, true);
    const red = ci(12, 'failing');
    const reminder = wait(13, true);
    first.notifier.onSnapshot(latest, 10);
    await first.emit(marked);
    await first.emit(red);
    expect(first.post.mock.calls.map(([banner]) => banner.body)).toEqual(['waiting Build', 'ciFailed cowork 812']);
    expect(first.history).toHaveBeenCalledOnce();

    const second = harness();
    second.notifier.onSnapshot(latest, 12);
    second.history.mockImplementation(async visit => { visit(marked); visit(red); });
    await second.emit(reminder);
    await second.emit(event('turn.started', 14));
    await second.emit(wait(15, false));
    await second.emit(event('waiting.user', 16)); // old or unqualified producer
    await second.emit(event('waiting.user', 17, { marked_new: 'true' }));
    await second.emit(wait(18, true));
    await second.emit(wait(19, true));
    expect(second.post.mock.calls.map(([banner]) => banner.body)).toEqual(['waiting Build']);
    expect(second.history).toHaveBeenCalledOnce();
  });

  it('posts once for a send whose reading turn both saved a version and replied, at its Library thread', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    const sendId = 'snd_' + 'a'.repeat(32);
    const answered = (seq: number, data: Record<string, unknown> = {}) =>
      event('tray_send.changed', seq, { send_id: sendId, page_id: 'pg_one', state: 'answered', note_count: 2, ...data });
    // The sidecar's version join answers the send, then the turn end's reply answers it again.
    await h.emit(answered(11));
    await h.emit(answered(12));
    const target: FactoryNotificationTarget = { kind: 'library-thread', pageId: 'pg_one', sendId, storeEpoch: 1 };
    expect(h.post).toHaveBeenCalledExactlyOnceWith({ title: 'Fix login', body: 'answeredNotes Build' }, target);
    expect(h.enabled).toHaveBeenCalledWith('notes');
  });

  it('tells a finished flow once, with its closing note, though the note never waits in Needs you', async () => {
    const h = harness();
    const snapshot = state();
    snapshot.sessions.push({ session_id: 'review', name: 'review-3f9a1c2e', work_item_id: 'wi', harness: 'claude_code', flow_agent: 'review' });
    h.notifier.onSnapshot(snapshot, 10);
    const note = (seq: number, summary: unknown, handoff: unknown = { kind: 'final', flow_agent: 'review' }) =>
      ({ ...event('ask.opened', seq, { kind: 'next_agent', summary, handoff }), session_id: 'review' });
    await h.emit(note(11, 'Review signed off.\nNo defects in 86a7e83.'));
    await h.emit(note(12, ''));
    /* A hand-off to a next agent is an open ask, which the ask notifier tells. */
    await h.emit(note(13, 'Ready for review', { kind: 'next', flow_agent: 'build' }));
    expect(h.post.mock.calls.map(([banner, target]) => [banner.title, banner.body, target.kind])).toEqual([
      ['Fix login', 'summary Review Review signed off.', 'work-item'],
      ['Fix login', 'Review is done', 'work-item'],
    ]);
    h.enabled.mockReturnValue(false);
    await h.emit(note(14, 'Muted'));
    expect(h.post).toHaveBeenCalledTimes(2);
  });

  it('names an agent by its kind, as the Agents list does, and by its handle for a kind this build doesn’t name', async () => {
    const h = harness();
    const snapshot = state();
    snapshot.sessions.push({ session_id: 'later', name: 'later-kind-1a2b3c4d', work_item_id: 'wi', harness: 'claude_code', flow_agent: 'later_kind' });
    h.notifier.onSnapshot(snapshot, 10);
    await h.emit(event('tray_send.changed', 11, { send_id: 'snd_one', page_id: 'pg', state: 'answered' }));
    await h.emit({ ...event('tray_send.changed', 12, { send_id: 'snd_two', page_id: 'pg', state: 'answered' }), session_id: 'later' });
    expect(h.post.mock.calls.map(([post]) => post.body)).toEqual(['answeredNotes Build', 'answeredNotes later-kind-1a2b3c4d']);
  });

  it('posts nothing for a send that needs attention, finished without answering or names no page', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    const sendId = 'snd_' + 'b'.repeat(32);
    await h.emit(event('tray_send.changed', 11, { send_id: sendId, page_id: 'pg', state: 'needs_attention', reason: 'writer_failed' }));
    await h.emit(event('tray_send.changed', 12, { send_id: sendId, page_id: 'pg', state: 'finished_unanswered', reason: null }));
    await h.emit(event('tray_send.changed', 13, { send_id: 'snd_other', state: 'answered' }));
    expect(h.post).not.toHaveBeenCalled();
  });

  it('consumes a send while its switch is off, so turning the switch on posts only for a new send', async () => {
    const h = harness();
    h.notifier.onSnapshot(state(), 10);
    h.enabled.mockImplementation(kind => kind !== 'notes');
    await h.emit(event('tray_send.changed', 11, { send_id: 'snd_one', page_id: 'pg', state: 'answered' }));
    expect(h.post).not.toHaveBeenCalled();
    h.enabled.mockReturnValue(true);
    await h.emit(event('tray_send.changed', 12, { send_id: 'snd_one', page_id: 'pg', state: 'answered' }));
    await h.emit(event('tray_send.changed', 13, { send_id: 'snd_two', page_id: 'pg', state: 'answered' }));
    expect(h.post).toHaveBeenCalledExactlyOnceWith({ title: 'Fix login', body: 'answeredNotes Build' },
      { kind: 'library-thread', pageId: 'pg', sendId: 'snd_two', storeEpoch: 1 });
  });

  it('titles an answer on the coordinator’s own page with its project', async () => {
    const h = harness();
    const snapshot = state();
    snapshot.sessions.push({ session_id: 'coord', name: 'Coordinator', flow_agent: 'coordinator', work_item_id: null });
    h.notifier.onSnapshot(snapshot, 10);
    await h.emit({ ...event('tray_send.changed', 11, { send_id: 'snd_c', page_id: 'pg', state: 'answered' }),
      session_id: 'coord', work_item_id: null });
    expect(h.post).toHaveBeenCalledExactlyOnceWith({ title: 'coordinator project', body: 'answeredNotes Coordinator' },
      { kind: 'library-thread', pageId: 'pg', sendId: 'snd_c', storeEpoch: 1 });
  });

  it('posts no answered notes while the window is focused, through the ask notifier’s focus gate', async () => {
    let focused = true;
    const shown = vi.fn<FactoryAskNotifierOptions['post']>(() => ({ close() {} }));
    const policy = new FactoryAskNotifier({
      isFocused: () => focused, asksEnabled: () => true, badgeEnabled: () => false, setBadge: vi.fn(), onFailed: vi.fn(),
      post: shown, open: vi.fn(), translate: key => key,
    });
    const notifier = new FactoryActivityNotifier({
      enabled: () => true, isFocused: () => focused, translate: key => key,
      post: (banner, target) => { policy.post(banner, target); },
    });
    notifier.onSnapshot(state(), 10);
    policy.onSnapshot(state());
    const answered = (seq: number, sendId: string) =>
      notifier.onEvent(event('tray_send.changed', seq, { send_id: sendId, page_id: 'pg', state: 'answered' }), async () => {});
    await answered(11, 'snd_seen');
    expect(shown).not.toHaveBeenCalled();
    focused = false;
    // The send answered while the user watched stays quiet when a later event repeats it.
    await answered(12, 'snd_seen');
    expect(shown).not.toHaveBeenCalled();
    await answered(13, 'snd_away');
    expect(shown).toHaveBeenCalledOnce();
    expect(shown.mock.calls[0][0]).toEqual({ title: 'Fix login', body: 'notifications.banner.answeredNotes' });
  });

  it('refreshes missing scope, work item renames and historical failure-state timestamps', () => {
    expect(refreshForActivity(event('waiting.user', 12, { marked_new: true }), state())).toBe(false);
    expect(refreshForActivity(event('part.state', 12, { label: 'c' }), state())).toBe(true);
    expect(refreshForActivity(event('part.state', 12, { label: 'a' }), state())).toBe(false);
    expect(refreshForActivity(event('work_item.changed', 12, { priority: { old: 0, new: 1 } }), state())).toBe(false);
    expect(refreshForActivity(event('tool.used', 12), state())).toBe(false);
    expect(refreshForActivity(event('failed', 12), state())).toBe(true);
    expect(refreshForActivity(event('failed', 12, { session_state_transition: null }), state())).toBe(false);
    const failed = event('session.ended', 12, { reason: 'spawn_failed', session_state_transition: 'failed' });
    expect(refreshForActivity(failed, state())).toBe(false);
    expect(refreshForActivity({ ...failed, session_id: 'new' }, state())).toBe(true);
    expect(isActivityFailureCandidate(failed)).toBe(true);
    expect(isActivityFailureCandidate(event('turn.ended', 12, { reason: 'interrupt' }))).toBe(false);
  });
});

describe('desktop CI delivery from a Factory event stream', () => {
  it.each(['passing', 'failing'])('distinguishes a new red from a previous %s with the identical red snapshot', async previous => {
    const h = harness();
    const snapshot = state(23);
    snapshot.work_items[0].prs![0].ci = 'failing';
    let cursor = { epoch: 1, last_notified_seq: 20 };
    const afters: string[] = [];
    const historyClosed = vi.fn();
    function frames(events: FactoryNotificationEvent[]) {
      return events.map(e => `id: 1:${e.seq}\nevent: factory-event\ndata: ${JSON.stringify(e)}\n\n`).join('');
    }
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      if (headers.get('Authorization') !== 'Bearer demo') return new Response(null, { status: 401 });
      if (url.pathname.endsWith('/stream')) {
        const after = url.searchParams.get('after')!;
        afters.push(after);
        const data = after === '1:0'
          ? frames([ci(19, previous), event('turn.ended', 21), ci(22, 'failing')])
          : frames([event('turn.ended', 21), ci(22, 'failing'), ci(23, 'failing')]);
        const body = new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new TextEncoder().encode(data)); },
          cancel() { if (after === '1:0') historyClosed(); },
        });
        return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (url.pathname.endsWith('/state')) return Response.json(snapshot);
      if (url.pathname !== FACTORY_NOTIFIER_CURSOR_PATH) throw Error('Unexpected test request');
      if (init?.method === 'PUT') {
        if (headers.get(WINDOW_PROOF_HEADER) !== 'window') return new Response(null, { status: 403 });
        cursor = JSON.parse(String(init.body));
      }
      return Response.json(cursor);
    };
    const origin = 'http://127.0.0.1:26866';
    const stream = startFactoryNotifierStream({
      fetch,
      target: () => ({ origin, storeKey: 'local', generation: 'test',
        headers: { Authorization: 'Bearer demo', [WINDOW_PROOF_HEADER]: 'window' } }),
      onSnapshot: (state, after) => h.notifier.onSnapshot(state, after),
      onEvent: (event, readBefore) => h.notifier.onEvent(event, readBefore), refreshForEvent: refreshForActivity,
    });
    try {
      await vi.waitFor(() => expect(cursor.last_notified_seq).toBe(23), { interval: 10, timeout: 4_000 });
      expect(afters).toEqual(['1:20', '1:0']);
      await vi.waitFor(() => expect(historyClosed).toHaveBeenCalledOnce(), { interval: 10 });
      expect(h.post).toHaveBeenCalledTimes(previous === 'passing' ? 1 : 0);
    } finally {
      stream.stop();
    }
  });
});
