import { describe, expect, it, vi } from 'vitest';
import type {
  FactoryNotificationEvent, FactoryNotificationSnapshot, NotificationAsk, NotificationWorkItem,
} from '../../shared/factory-notifications';
import { FactoryAskNotifier, type FactoryBanner, type FactoryBannerCallbacks } from './ask-notifier';
import { notificationLanguage } from './notification-language';

function ask(seq: number, fields: Partial<NotificationAsk> = {}): NotificationAsk {
  return { ask_id: 'ask-' + seq, opened_seq: seq, kind: 'permission', summary: 'Run command?',
    session_id: 's', project_id: 'general', work_item_id: 'w1', ...fields };
}

function state(seq: number, open_asks: NotificationAsk[], epoch = 1): FactoryNotificationSnapshot {
  return { epoch, as_of_seq: seq, open_asks,
    sessions: [{ session_id: 's', name: 'Build', work_item_id: 'w1' }],
    work_items: [{ id: 'w1', title: 'Retry sync' }, { id: 'w2', title: 'Repair login' }] };
}

function event(seq: number, kind: string, data: Record<string, unknown> = {}): FactoryNotificationEvent {
  return { seq, kind, data, project_id: 'general' };
}

function opened(row: NotificationAsk, extra: Record<string, unknown> = {}) {
  return event(row.opened_seq!, 'ask.opened', { ...row, grant: { command: 'make deploy' }, ...extra });
}

function desktop(locale = 'en') {
  let now = 10_000;
  let focused = false;
  let asksEnabled = true;
  let badgeEnabled = true;
  const banners: Array<FactoryBanner & FactoryBannerCallbacks & { close: ReturnType<typeof vi.fn> }> = [];
  const setBadge = vi.fn();
  const onFailed = vi.fn();
  const onAvailable = vi.fn();
  const open = vi.fn();
  const notifier = new FactoryAskNotifier({
    now: () => now, isFocused: () => focused, badgeEnabled: () => badgeEnabled, asksEnabled: () => asksEnabled,
    setBadge, onFailed, onAvailable, open,
    post: (banner, callbacks) => {
      const native = { ...banner, ...callbacks, close: vi.fn() };
      banners.push(native);
      return native;
    },
    translate: notificationLanguage(locale),
    projectName: id => id === 'general' ? 'Team Docs' : undefined,
  });
  return { notifier, banners, onFailed, onAvailable, setBadge, open,
    advance: (ms: number) => { now += ms; }, focus: (value: boolean) => { focused = value; },
    muteAsks: () => { asksEnabled = false; }, badgeEnabled: (value: boolean) => { badgeEnabled = value; } };
}

describe('Factory ask notifications in desktop main', () => {
  it('posts one ask immediately, replaces its banner within ten seconds and resolves the combined click against open cards', () => {
    const d = desktop();
    const first = ask(1), second = ask(2, { work_item_id: 'w2' });
    d.notifier.onSnapshot(state(1, [first]));
    d.notifier.onEvent(opened(first));
    expect(d.banners[0]).toMatchObject({ title: 'Retry sync', body: 'Build asks to run make deploy' });
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'agent', workItemId: 'w1', sessionId: 's', storeEpoch: 1, openedSeq: 1, askId: first.ask_id });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    const writes = d.setBadge.mock.calls.length;
    d.banners[0].shown();
    expect(d.setBadge).toHaveBeenCalledTimes(writes + 1);
    d.advance(9_999);
    d.notifier.onSnapshot(state(2, [first, second]));
    d.notifier.onEvent(opened(second));
    expect(d.banners[0].close).toHaveBeenCalledOnce();
    expect(d.banners[1]).toMatchObject({ title: '2 asks from 2 work items', body: 'Retry sync, Repair login' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.banners[1].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: true });
    d.notifier.onSnapshot(state(5, []));
    d.banners[1].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: false });
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    const late = ask(6);
    d.advance(10_001);
    d.notifier.onSnapshot(state(6, [late]));
    d.notifier.onEvent(opened(late));
    expect(d.banners.at(-1)?.title).toBe('Retry sync');
    expect(d.banners[1].close).not.toHaveBeenCalled();
  });

  it('opens lifecycle offers in Chat, groups projects in the Inbox and updates the Dock dot for a draft being written', () => {
    const d = desktop();
    const first = ask(1, { kind: 'coordinator_replace', session_id: 'old', work_item_id: null });
    const second = ask(2, { kind: 'coordinator_restart', session_id: 'other', project_id: 'other', work_item_id: null });
    d.notifier.onSnapshot(state(1, [first]));
    d.notifier.onEvent(opened(first));
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'general', section: 'chat' }));
    d.notifier.onSnapshot(state(2, [first, second]));
    d.notifier.onEvent(opened(second));
    d.banners[1].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: true });
    d.notifier.onSnapshot(state(3, [{ ...first, coordinator_writing: true }]));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.onSnapshot(state(4, [first]));
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('uses one notification and one Dock dot for a coordinator proposal, including after adding another row', () => {
    const d = desktop();
    const proposal = ask(8, { kind: 'work_item_change', session_id: 'coord', agent_name: 'Coordinator', work_item_id: null });
    const changes = ['priority', 'combine', 'split'];
    d.notifier.onSnapshot(state(8, [proposal]));
    d.notifier.onEvent(opened(proposal, { changes }));
    d.notifier.onSnapshot(state(9, [proposal]));
    d.notifier.onEvent(event(9, 'ask.opened', { ...proposal, changes: [...changes, 'priority'] }));
    expect(d.banners).toHaveLength(1);
    expect(d.banners[0].title).toBe('Coordinator · Team Docs');
    d.banners[0].click();
    /* The change card shows in the coordinator's Chat, so its click opens there. */
    expect(d.open).toHaveBeenCalledWith({ kind: 'coordinator', projectId: 'general', storeEpoch: 1, openedSeq: 8, askId: proposal.ask_id,
      sessionId: 'coord', section: 'chat' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.notifier.onEvent(event(10, 'ask.withdrawn', { ask_id: '[redacted]', opened_seq: 8 }));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
  });

  /* The Inbox lists a coordinator's request to end with the requests that no
     work item's row carries, so the Dock counts it. No agent's request to end
     posts a banner. */
  it("lights the Dock dot for a coordinator's request to end with no banner, and leaves a work item agent's out", () => {
    const d = desktop();
    const ending = ask(3, { kind: 'session_close', session_id: 'coord', work_item_id: null, summary: 'End coord-general?' });
    const owned = ask(4, { kind: 'session_close', summary: 'End build-1?' });
    const bySession = ask(5, { kind: 'session_close', work_item_id: null, summary: 'End build-1?' });
    d.notifier.onSnapshot(state(3, [ending]));
    d.notifier.onEvent(opened(ending));
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.notifier.onSnapshot(state(5, [owned, bySession]));
    d.notifier.onEvent(opened(owned));
    d.notifier.onEvent(opened(bySession));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    expect(d.banners).toHaveLength(0);
  });

  it('titles an ask on a work item the snapshot does not list by its short ID, and lands on the full ID', () => {
    const d = desktop();
    const itemId = '3f9a1c2e-7b4d-4c1a-9e2f-5a6b7c8d9e0f';
    const unlisted = ask(11, { session_id: null, kind: 'next_agent', work_item_id: itemId });
    d.notifier.onSnapshot(state(11, [unlisted]));
    d.notifier.onEvent(opened(unlisted));
    expect(d.banners[0].title).toBe('3f9a1c2e');
    d.banners[0].click();
    expect(d.open).toHaveBeenCalledWith({ kind: 'work-item', workItemId: itemId, storeEpoch: 1, openedSeq: 11, askId: unlisted.ask_id });
  });

  /* The window opens a marked ask in the agent's Chat without waiting for its
     own first snapshot (useFactoryInbox's showNotification). */
  it.each([
    ['an Anton agent', { work_item_id: 'w1' }, { kind: 'agent', workItemId: 'w1', sessionId: 's', anton: true }],
    ['an Anton coordinator', { work_item_id: null, session_id: 'coord' },
      { kind: 'coordinator', projectId: 'general', sessionId: 'coord', anton: true }],
  ] as const)("marks %s's question as Anton's from the ask's own row", (_, fields, target) => {
    const d = desktop();
    const question = ask(3, { kind: 'question', source: 'anton_stream', harness: 'anton', ...fields });
    d.notifier.onSnapshot(state(3, [question]));
    d.notifier.onEvent(opened(question));
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ ...target, storeEpoch: 1, openedSeq: 3, askId: question.ask_id });
  });

  /* A Linear tool opens its card itself, so the ask's source isn't Anton's
     stream. Anton's Chat shows the card. */
  it('marks the Linear card of an Anton agent, and no other ask its tools open', () => {
    const d = desktop();
    const write = { kind: 'ticket', team: 'ENG', priority: 2, title: 'Fix the flaky login test', description: 'CI fails.' };
    const ticket = ask(3, { kind: 'reaches_people', source: 'mcp', harness: 'anton', summary: 'Create the Linear ticket' });
    d.notifier.onSnapshot(state(3, [ticket]));
    d.notifier.onEvent(opened(ticket, { grant: null, linear_write: write }));
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'agent', workItemId: 'w1', sessionId: 's', anton: true,
      storeEpoch: 1, openedSeq: 3, askId: ticket.ask_id });
    const others = [[4, { harness: 'anton' }, null], [5, { harness: 'claude_code' }, write]] as const;
    for (const [seq, row, linear] of others) {
      const other = ask(seq, { kind: 'reaches_people', source: 'mcp', summary: 'Post to the team channel?', ...row });
      d.advance(15_000);
      d.notifier.onSnapshot(state(seq, [other]));
      d.notifier.onEvent(opened(other, { grant: null, ...(linear && { linear_write: linear }) }));
      d.banners.at(-1)?.click();
      expect(d.open).toHaveBeenLastCalledWith({ kind: 'agent', workItemId: 'w1', sessionId: 's', storeEpoch: 1, openedSeq: seq, askId: other.ask_id });
    }
  });

  it.each([
    ['an MCP question on an Anton row', { source: 'mcp', harness: 'anton' }],
    ["an Anton stream's question from another harness", { source: 'anton_stream', harness: 'claude_code' }],
  ])("leaves %s unmarked", (_, fields) => {
    const d = desktop();
    const question = ask(3, { kind: 'question', ...fields });
    d.notifier.onSnapshot(state(3, [question]));
    d.notifier.onEvent(opened(question));
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'agent', workItemId: 'w1', sessionId: 's', storeEpoch: 1, openedSeq: 3, askId: question.ask_id });
  });

  it('keeps focus, category preferences and the Dock switch independent', () => {
    const d = desktop();
    const first = ask(1), next = ask(2);
    d.focus(true);
    d.notifier.onSnapshot(state(1, [first]));
    d.notifier.onEvent(opened(first));
    expect(d.banners).toEqual([]);
    expect(d.open).not.toHaveBeenCalled();
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.focus(false);
    d.muteAsks();
    d.badgeEnabled(false);
    d.notifier.refreshBadge();
    d.notifier.onSnapshot(state(2, [first, next]));
    d.notifier.onEvent(opened(next));
    expect(d.banners).toEqual([]);
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.badgeEnabled(true);
    d.notifier.refreshBadge();
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('resumes without posting closed, Auto-answered or duplicated openings, and matches a reopened ID by generation', () => {
    const d = desktop();
    const old = ask(5), reopened = ask(10, { ask_id: old.ask_id });
    d.notifier.onSnapshot(state(11, [reopened]));
    d.notifier.onEvent(opened(old));
    d.notifier.onEvent(event(6, 'ask.answered', { opened_seq: 5, answered_in: 'auto' }));
    expect(d.banners).toHaveLength(0);
    d.notifier.onEvent(opened(reopened, { ask_id: '[redacted]' }));
    d.notifier.onEvent(opened(reopened));
    expect(d.banners).toHaveLength(1);
    d.notifier.onEvent(event(12, 'ask.withdrawn', { ask_id: reopened.ask_id, opened_seq: 5 }));
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.notifier.onEvent(event(13, 'ask.expired', { opened_seq: 10 }));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.onSnapshot(state(12, [reopened]));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    const restored = ask(2);
    d.notifier.onSnapshot(state(2, [restored], 2));
    expect(d.banners).toHaveLength(1);
    d.banners[0].click();
    expect(d.open).not.toHaveBeenCalled();
    const fresh = ask(3);
    d.notifier.onSnapshot(state(3, [restored, fresh], 2));
    d.notifier.onEvent(opened(fresh));
    expect(d.banners).toHaveLength(2);
    expect(d.banners[1].title).toBe('Retry sync');
  });

  it('lights the Dock dot for a kept card and posts no banner for it', () => {
    const d = desktop();
    const kept = ask(1, { kind: 'kept_ask', summary: 'Which database should the export read?' });
    d.notifier.onSnapshot(state(1, [kept]));
    d.notifier.onEvent(opened(kept));
    expect(d.banners).toHaveLength(0);
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('keeps rule cards, outside edits and routine events quiet and hides secret question text', () => {
    const d = desktop();
    const rule = ask(1, { kind: 'rule_proposal' }), edit = ask(2, { kind: 'memory_change' });
    d.notifier.onSnapshot(state(3, [rule, edit]));
    d.notifier.onEvent(opened(rule));
    d.notifier.onEvent(opened(edit));
    d.notifier.onEvent(event(3, 'turn.ended'));
    expect(d.banners).toHaveLength(0);
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    const secret = ask(4, { kind: 'question', secret: true, summary: 'Private question' });
    d.notifier.onSnapshot(state(4, [secret]));
    d.notifier.onEvent(opened(secret));
    expect(d.banners[0].body).toBe('Build needs you');
  });

  it("names a draft PR ask's asker by its kind, its branch and repository, and falls back to its summary without them", () => {
    const d = desktop();
    /* The session's own name, which the Activity line never shows. */
    const named = (seq: number, asks: NotificationAsk[]) => ({ ...state(seq, asks),
      sessions: [{ session_id: 's', name: 'build-3f9a1c2e', work_item_id: 'w1', flow_agent: 'build' }] });
    const draft = ask(1, { kind: 'reaches_people', summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?' });
    const draftPr = { repo: 'mindsdb/cowork', head: 'jdoe/ENG-123-login-flake', base: 'staging', title: 'Fix the flaky login test',
      body: 'Waits for the cookie.', merge_after: [], agent: 'build' };
    d.notifier.onSnapshot(named(1, [draft]));
    d.notifier.onEvent(opened(draft, { grant: null, draft_pr: draftPr }));
    expect(d.banners[0].body).toBe('Build asks to push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork');
    const review = ask(2, { kind: 'reaches_people', summary: 'Push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork into staging?' });
    d.advance(15_000);
    d.notifier.onSnapshot(named(2, [review]));
    /* The tool's own ask carries its grant, and the Depends-On lines after the body. */
    d.notifier.onEvent(opened(review, { grant: { type: 'mcp_tool', tool_name: 'mcp__cowork__pr_create_draft', command: null, paths: [], hosts: [] },
      draft_pr: { ...draftPr, agent: 'review', published_body_tail: '\n\nDepends-On: https://github.com/mindsdb/cowork-server/pull/12' } }));
    expect(d.banners.at(-1)?.body).toBe('Review asks to push jdoe/ENG-123-login-flake and open a draft PR on mindsdb/cowork');
    /* A draft PR the window's card would refuse, such as one whose head isn't
       text or whose agent never calls the tool, reads as the summary. */
    for (const [seq, refused] of [[3, { ...draftPr, head: 7 }], [4, { ...draftPr, agent: 'answer' }]] as const) {
      const people = ask(seq, { kind: 'reaches_people', summary: 'Post to the team channel?' });
      d.advance(15_000);
      d.notifier.onSnapshot(named(seq, [people]));
      d.notifier.onEvent(opened(people, { grant: null, draft_pr: refused }));
      expect(d.banners.at(-1)?.body).toBe('Build: Post to the team channel?');
    }
    expect(d.banners).toHaveLength(4);
  });

  /* The sidecar writes a Linear ask's summary in English alone. */
  it.each([
    ['a ticket', 'start_work', { kind: 'ticket', team: 'ENG', priority: 2, title: 'Fix the flaky login test', description: 'CI fails.' },
      'Plan asks to create this work item’s Linear ticket'],
    ['the sub-issues', 'build', { kind: 'sub_issues', team: 'ENG', priority: 2, parent: 'ENG-12', parts: [{ label: 'a', title: 'Parser', description: '' }] },
      'Build asks to create ENG-12’s sub-issues in Linear'],
    ['an update', 'review', { kind: 'update', team: 'ENG', issue: 'ENG-12', changes: [{ label: 'status', before: 'Todo', after: 'Done' }] },
      'Review asks to update ENG-12 in Linear'],
    ['an update whose preview lost its issue', 'review', { kind: 'update', team: 'ENG' }, 'Review asks to reach other people'],
    ['a write this build does not know', 'review', { kind: 'comment', team: 'ENG', issue: 'ENG-12' }, 'Review asks to reach other people'],
    ['a write whose preview was cut to plain text', 'review', '{"kind": "update", "team": "ENG", …', 'Review asks to reach other people'],
  ])("words a Linear ask for %s by its kind and its agent's, not by the sidecar's summary", (_, flowAgent, write, body) => {
    const d = desktop();
    const linear = ask(1, { kind: 'reaches_people', source: 'mcp', harness: 'claude_code', summary: 'Write to Linear' });
    d.notifier.onSnapshot({ ...state(1, [linear]), sessions: [{ session_id: 's', name: 'review-3f9a1c2e', work_item_id: 'w1', flow_agent: flowAgent }] });
    d.notifier.onEvent(opened(linear, { grant: null, linear_write: write }));
    expect(d.banners[0].body).toBe(body);
  });

  /* The sidecar gives a Codex tab's Plan mode question the tool's name as its
     summary, and the question itself shows in Codex's Terminal. */
  it.each([
    ['en', 'Build: Codex asks a question in its Terminal'],
    ['de', 'Build: Codex stellt in seinem Terminal eine Frage'],
  ])("heads a Codex tab's Plan mode question as its card does in %s, not by its tool's name", (locale, body) => {
    const d = desktop(locale);
    const question = ask(1, { kind: 'question', source: 'hook', harness: 'codex_tab', summary: 'request_user_input' });
    d.notifier.onSnapshot(state(1, [question]));
    d.notifier.onEvent(opened(question));
    expect(d.banners[0].body).toBe(body);
  });

  /* A Claude Code agent's own plan and question name their tool in the
     summary, so the banner reads them as their card's heading does. */
  describe('a Claude Code agent’s own plan and question', () => {
    const hook = { source: 'hook', harness: 'claude_code', agent_name: 'build-12' } as const;
    const parser = { text: 'Which parser?', options: [{ label: 'streaming' }, { label: 'batch' }], multi_select: false, is_other: true };
    const parts = { text: 'Which parts?', options: [{ label: 'parser' }, { label: 'fixture' }], multi_select: true, is_other: true };

    function banner(row: NotificationAsk, data: Record<string, unknown>, flowAgent?: string, item: Partial<NotificationWorkItem> = {}) {
      const d = desktop();
      const sessions = flowAgent ? [{ session_id: 's', name: 'build-12', work_item_id: 'w1', flow_agent: flowAgent }] : [];
      const snapshot = state(row.opened_seq!, [row]);
      d.notifier.onSnapshot({ ...snapshot, sessions, work_items: [{ ...snapshot.work_items[0], ...item }, ...snapshot.work_items.slice(1)] });
      d.notifier.onEvent(opened(row, data));
      expect(d.banners).toHaveLength(1);
      return d.banners[0].body;
    }

    it.each<[string, string | undefined, Partial<NotificationWorkItem>, string]>([
      ['Build’s plan', 'build', {}, 'Build’s plan is ready'],
      ['Review’s plan at its Fix plan step', 'review', { flow_step: 'review', agent_step: 'fix_plan' }, 'Review’s fix plan is ready'],
      ['Review’s plan at its part’s Fix plan step', 'review',
        { flow_step: 'build', agent_step: 'implement', parts: [{ label: 'parser', state: 'running', session_id: 's', agent_step: 'fix_plan' }] },
        'Review’s fix plan is ready'],
      ['Review’s plan at another step', 'review', { flow_step: 'review', agent_step: 'verify' }, 'Review’s plan is ready'],
      ['Review’s plan while the work item is at another agent', 'review', { flow_step: 'build', agent_step: 'fix_plan' },
        'Review’s plan is ready'],
      ['Review’s plan with no step known', 'review', {}, 'Review’s plan is ready'],
      ['the coordinator’s plan', 'coordinator', {}, 'Coordinator’s plan is ready'],
      ['the plan of an agent the snapshot doesn’t list', undefined, {}, 'A plan is ready'],
    ])('reads %s by its ready line, never ExitPlanMode', (_, flowAgent, item, body) => {
      const plan = ask(1, { kind: 'plan_review', summary: 'ExitPlanMode', ...hook });
      expect(banner(plan, { plan: '# Plan\n\n1. Split the parser.' }, flowAgent, item)).toBe(body);
    });

    it.each([
      ['plan', { kind: 'plan_review', summary: 'ExitPlanMode' }, { plan: '# Plan' }, 'Session 2’s plan is ready'],
      ['question', { kind: 'question', summary: 'AskUserQuestion' }, { questions: [parser] }, 'Session 2: Which parser?'],
    ] as const)('names a session’s %s by its number, since a work item can have several', (_, fields, data, body) => {
      const d = desktop();
      const own = ask(1, { ...hook, ...fields, session_id: 'n2', agent_name: 'session-3f9a1c2e-2' });
      d.notifier.onSnapshot({ ...state(1, [own]),
        sessions: [{ session_id: 'n2', name: 'session-3f9a1c2e-2', work_item_id: 'w1', flow_agent: 'sub_session' }] });
      d.notifier.onEvent(opened(own, data));
      expect(d.banners.map(row => row.body)).toEqual([body]);
    });

    it.each([
      ['the newest Review on the work item', 'review-new', 'Review’s fix plan is ready'],
      ['an older Review on the same work item', 'review-old', 'Review’s plan is ready'],
    ])('gives the work item’s Fix plan step to %s alone', (_, sessionId, body) => {
      const d = desktop();
      const plan = ask(1, { kind: 'plan_review', summary: 'ExitPlanMode', ...hook, session_id: sessionId });
      const snapshot = state(1, [plan]);
      /* The work item lists the older Review. The newer one names the work
         item but isn't listed yet, so it comes last, though the snapshot's
         sessions hold it first. */
      d.notifier.onSnapshot({ ...snapshot,
        sessions: [{ session_id: 'review-new', name: 'review-2', work_item_id: 'w1', flow_agent: 'review' },
          { session_id: 'review-old', name: 'review-1', work_item_id: 'w1', flow_agent: 'review' }],
        work_items: [{ ...snapshot.work_items[0], session_ids: ['review-old'], flow_step: 'review', agent_step: 'fix_plan' }] });
      d.notifier.onEvent(opened(plan, { plan: '# Plan' }));
      expect(d.banners.map(row => row.body)).toEqual([body]);
    });

    it('keeps the summary of Cowork’s own plan, which carries a hand-off', () => {
      const plan = ask(1, { kind: 'plan_review', summary: 'Build’s plan', ...hook, source: 'window' });
      expect(banner(plan, { handoff: { kind: 'plan', flow_agent: 'build', report_written: false } }, 'build'))
        .toBe('Build’s plan');
    });

    it.each([
      ['its one question’s text', [parser], 'Build: Which parser?'],
      ['a count of several questions', [parser, parts], 'Build: 2 questions'],
    ])('reads %s, never AskUserQuestion', (_, questions, body) => {
      const question = ask(1, { kind: 'question', summary: 'AskUserQuestion', ...hook });
      expect(banner(question, { questions }, 'build')).toBe(body);
    });

    /* A question the Inbox can't answer, such as one whose multi-select option
       label holds ", ", goes to the tab alone, and the sidecar keeps its
       questions for display, a blank text included. */
    const checks = { text: 'Which checks run?', options: [{ label: 'Lint, format' }, { label: 'Unit tests' }], multi_select: true, is_other: false };
    it.each([
      ['a question only its tab can answer by its text', { questions: [checks] }, 'Build: Which checks run?'],
      ['a question with a blank text as asked in its Terminal', { questions: [{ ...checks, text: ' ' }] },
        'Build: Claude Code asks a question in its Terminal'],
      ['a question its preview carries no question for as asked in its Terminal', {},
        'Build: Claude Code asks a question in its Terminal'],
    ])('reads %s, never AskUserQuestion', (_, data, body) => {
      const question = ask(1, { kind: 'question', summary: 'AskUserQuestion', ...hook });
      expect(banner(question, data, 'build')).toBe(body);
    });

    it('names the agent by its kind where the summary opens with its session name', () => {
      const changes = ask(1, { kind: 'work_item_change', summary: 'build-12 proposes 2 changes to your work items', ...hook });
      expect(banner(changes, {}, 'build')).toBe('Build proposes 2 changes to your work items');
    });

    it('reads a question of more than one line by its first line, in plain text', () => {
      const long = 'Add **this** initiative to `Context`?\n\n### First-time setup\n\n- **Outcome:** Run it once.';
      const own = ask(1, { kind: 'question', summary: 'AskUserQuestion', ...hook });
      expect(banner(own, { questions: [{ ...parser, text: long }] }, 'build')).toBe('Build: Add this initiative to Context?');
      const asked = ask(1, { kind: 'question', summary: long, ...hook, source: 'mcp' });
      expect(banner(asked, {}, 'build')).toBe('Build: Add this initiative to Context?');
    });

    it('words the Terminal line in the window’s language, and keeps the session name of an agent the snapshot doesn’t list', () => {
      const d = desktop('de');
      const question = ask(1, { kind: 'question', summary: 'AskUserQuestion', ...hook });
      d.notifier.onSnapshot(state(1, [question]));
      d.notifier.onEvent(opened(question, { questions: [{ ...checks, text: '' }] }));
      expect(d.banners[0].body).toBe('build-12: Claude Code stellt in seinem Terminal eine Frage');
    });

    /* As its card's heading reads it (approvalLine). */
    it('names an Anton approval’s file as it is and drops only its backticks, and leaves any other question as written', () => {
      const anton = { kind: 'question', source: 'anton_stream', harness: 'anton', agent_name: 'build-12' } as const;
      const write = ask(1, { ...anton, summary: 'delete_file on `github` (path="src/__init__.py")', expiry_effect: 'deny' });
      expect(banner(write, {}, 'build')).toBe('Build: delete_file on github (path="src/__init__.py")');
      const question = ask(1, { ...anton, summary: 'Which `db`?', expiry_effect: 'model_told' });
      expect(banner(question, {}, 'build')).toBe('Build: Which `db`?');
      const engine = ask(1, { ...anton, source: 'engine', harness: 'codex_engine', summary: 'Run `npm test`?', expiry_effect: 'deny' });
      expect(banner(engine, {}, 'build')).toBe('Build: Run `npm test`?');
    });

    it('keeps the summary of a form an MCP server asks for, which names the server', () => {
      const form = ask(1, { kind: 'question', summary: 'github asks for a reviewer', ...hook });
      expect(banner(form, { questions: [] }, 'build')).toBe('Build: github asks for a reviewer');
    });

    it.each([
      ['plan', { kind: 'plan_review', summary: 'ExitPlanMode' }, { plan: '# Plan' }],
      ['question', { kind: 'question', summary: 'AskUserQuestion' }, { questions: [parser] }],
    ] as const)('shows only who needs the user on a secret %s', (_, fields, data) => {
      expect(banner(ask(1, { ...fields, ...hook, secret: true }), data, 'build')).toBe('Build needs you');
    });
  });

  it('posts a Next agent ask only once and takes Next agent and findings questions to their work item', () => {
    const d = desktop();
    const next = ask(1, { kind: 'next_agent' });
    d.notifier.onSnapshot(state(1, [next]));
    d.notifier.onEvent(opened(next, { proposal: { flow_agent: 'review' } }));
    d.notifier.onEvent(event(2, 'step_done'));
    expect(d.banners).toHaveLength(1);
    expect(d.banners[0].body).toBe('Build is done. Review is next.');
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'work-item', workItemId: 'w1', storeEpoch: 1, openedSeq: 1, askId: next.ask_id });
    const finding = ask(3, { kind: 'question', page_id: 'findings' });
    d.advance(15_000);
    d.notifier.onSnapshot(state(3, [finding]));
    d.notifier.onEvent(opened(finding));
    d.banners[1].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'work-item', workItemId: 'w1', storeEpoch: 1, openedSeq: 3, askId: finding.ask_id });
  });

  it('drops a grouped legacy opening when a new snapshot reuses its ID at another time', () => {
    const d = desktop();
    const a = ask(1, { opened_seq: null, opened_at: 'first' });
    const b = ask(2, { opened_seq: null, opened_at: 'second' });
    d.notifier.onSnapshot(state(2, [a, b]));
    d.notifier.onEvent(event(1, 'ask.opened', { ask_id: a.ask_id, opened_at: 'first' }));
    d.notifier.onEvent(event(2, 'ask.opened', { ask_id: b.ask_id, opened_at: 'second' }));
    d.notifier.onSnapshot(state(5, [{ ...a, opened_at: 'replacement' }]));
    d.banners[1].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: false });
  });

  it('distinguishes an initial Start and a failed launch retry from a handoff', () => {
    const d = desktop();
    const proposal = { flow_agent: 'start_work', launch_mode: 'own_login', harness: 'claude_code' };
    for (const seq of [1, 2]) {
      const card = ask(seq, { ask_id: 'start', kind: 'next_agent', session_id: null,
        launch_failure_reason: seq === 2 ? 'spawn_failed' : undefined });
      d.notifier.onSnapshot(state(seq, [card]));
      d.notifier.onEvent(opened(card, { proposal }));
      d.advance(10_001);
    }
    expect(d.banners.map(n => n.body)).toEqual(['Plan', 'Couldn’t start this agent. Try again.']);
  });

  it.each(['work_kind_changed', 'repositories_changed'])('raises no failure body for a reopen from the person\'s own edit (%s)', (reason) => {
    const d = desktop();
    const card = ask(1, { ask_id: 'start', kind: 'next_agent', session_id: null, launch_failure_reason: reason });
    d.notifier.onSnapshot(state(1, [card]));
    d.notifier.onEvent(opened(card, { proposal: { flow_agent: 'start_work', launch_mode: 'own_login', harness: 'claude_code' } }));
    d.advance(10_001);
    expect(d.banners.map(n => n.body)).toEqual(['Plan']);
  });

  it.each(['spawn_failed', 'worktree_failed'])('keeps the failure body for a real launch failure (%s)', (reason) => {
    const d = desktop();
    const card = ask(1, { ask_id: 'start', kind: 'next_agent', session_id: null, launch_failure_reason: reason });
    d.notifier.onSnapshot(state(1, [card]));
    d.notifier.onEvent(opened(card, { proposal: { flow_agent: 'start_work', launch_mode: 'own_login', harness: 'claude_code' } }));
    d.advance(10_001);
    expect(d.banners.map(n => n.body)).toEqual(['Couldn’t start this agent. Try again.']);
  });

  /* Fix my PR's first agent is Review, so its Start reads as a first Start;
     a Review with no session on any other kind reads as a hand-off. */
  it.each([['pr_fix', 'Review'], ['feature', 'Agent is done. Review is next.']] as const)("names a Review proposal on %s as %s", (workKind, body) => {
    const d = desktop();
    const card = ask(1, { ask_id: 'start', kind: 'next_agent', session_id: null });
    d.notifier.onSnapshot(state(1, [card]));
    d.notifier.onEvent(opened(card, { proposal: { flow_agent: 'review', work_kind: workKind, launch_mode: 'own_login', harness: 'claude_code' } }));
    d.advance(10_001);
    expect(d.banners.map(n => n.body)).toEqual([body]);
  });

  it('names the coordinator that proposed an agent, on its work item, and keeps the Dock dot lit', () => {
    const d = desktop();
    const proposal = { harness: 'claude_code', launch_mode: 'own_login', proposed_by_session_id: 'coord-1' };
    const later = ask(1, { ask_id: 'propose-build', kind: 'next_agent', session_id: null, agent_name: null, summary: 'Build' });
    const first = ask(2, { ask_id: 'propose-start', kind: 'next_agent', session_id: null, agent_name: null, summary: 'Start work',
      work_item_id: 'w2' });
    const unnamed = ask(3, { ask_id: 'propose-review', kind: 'next_agent', session_id: null, agent_name: null, summary: 'Review' });
    const coordinator = { session_id: 'coord-1', name: 'alpha coordinator', work_item_id: null, flow_agent: 'coordinator' };
    const snapshot = (seq: number, open: NotificationAsk[]) => ({ ...state(seq, open), sessions: [...state(seq, open).sessions, coordinator] });

    d.notifier.onSnapshot(snapshot(1, [later]));
    d.notifier.onEvent(opened(later, { proposal: { ...proposal, flow_agent: 'build', proposed_by_name: 'coord-alpha' } }));
    expect(d.banners[0]).toMatchObject({ title: 'Retry sync', body: 'Coordinator proposes Build' });
    d.banners[0].click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'work-item', workItemId: 'w1', storeEpoch: 1, openedSeq: 1, askId: 'propose-build' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);

    d.advance(10_001);
    d.notifier.onSnapshot(snapshot(2, [later, first]));
    d.notifier.onEvent(opened(first, { proposal: { ...proposal, flow_agent: 'start_work', proposed_by_name: 'coord-alpha' } }));
    expect(d.banners[1]).toMatchObject({ title: 'Repair login', body: 'Coordinator proposes Plan' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);

    /* The launch name may be missing; the coordinator's kind still names it. */
    d.advance(10_001);
    d.notifier.onSnapshot(snapshot(3, [later, first, unnamed]));
    d.notifier.onEvent(opened(unnamed, { proposal: { ...proposal, flow_agent: 'review', proposed_by_name: null } }));
    expect(d.banners[2].body).toBe('Coordinator proposes Review');
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('keeps an exact burst count and a short preview and finds the last remaining member', () => {
    const d = desktop();
    const asks = Array.from({ length: 100 }, (_, idx) => ask(idx + 1, { work_item_id: 'work-' + idx }));
    d.notifier.onSnapshot(state(100, asks));
    for (const card of asks) d.notifier.onEvent(opened(card));
    const last = d.banners.at(-1)!;
    expect(last.title).toBe('100 asks from 100 work items');
    expect(last.body).toBe('work-0, work-1, work-2…');
    d.notifier.onSnapshot(state(101, [asks[99]]));
    last.click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: true });
    d.notifier.onSnapshot(state(102, []));
    last.click();
    expect(d.open).toHaveBeenLastCalledWith({ kind: 'inbox', needsYou: false });
  });

  it('clears the Dock dot while the only ask waits on a work item reminded later, and lights it once the reminder clears', () => {
    const d = desktop();
    d.notifier.onSnapshot({ ...state(4, [ask(4)]),
      work_items: [{ id: 'w1', title: 'Retry sync', snoozed_until: '2026-12-15T09:00:00Z' }] });
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.onEvent({ ...event(5, 'work_item.changed', { snoozed_until: { old: '2026-12-15T09:00:00Z', new: null } }), work_item_id: 'w1' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.notifier.onEvent({ ...event(6, 'work_item.changed', { snoozed_until: { old: null, new: '2026-12-16T09:00:00Z' } }), work_item_id: 'w1' });
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.onEvent({ ...event(7, 'work_item.changed', { title: { old: 'Retry sync', new: 'Retry the sync' } }), work_item_id: 'w1' });
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
  });

  /* The sidecar releases a reminder that came due a few seconds after its
     time, and the Dock takes its asks from the due time, as the window does. */
  it('lights the Dock dot for a work item whose reminder came due before the sidecar released it', () => {
    const d = desktop();
    const due = new Date(15_000).toISOString();
    d.notifier.onSnapshot({ ...state(4, [ask(4)]),
      work_items: [{ id: 'w1', title: 'Retry sync', snoozed_until: new Date(9_000).toISOString() }] });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    d.notifier.onEvent({ ...event(5, 'work_item.changed', { snoozed_until: { old: null, new: due } }), work_item_id: 'w1' });
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.advance(5_000);
    d.notifier.onSnapshot({ ...state(6, [ask(4)]), work_items: [{ id: 'w1', title: 'Retry sync', snoozed_until: due }] });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    /* An event that arrives after its reminder came due, as on a stream that caught up late, takes nothing away. */
    d.notifier.onEvent({ ...event(7, 'work_item.changed', { snoozed_until: { old: null, new: new Date(12_000).toISOString() } }), work_item_id: 'w1' });
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('writes the Dock once while asks wait, clears it after the last answer, and does both again for a new ask', () => {
    const d = desktop();
    const first = ask(1), second = ask(2);
    d.notifier.onSnapshot(state(1, [first]));
    d.notifier.onSnapshot(state(2, [first, second]));
    d.notifier.onEvent(event(3, 'ask.answered', { opened_seq: 1 }));
    expect(d.setBadge.mock.calls).toEqual([[true]]);
    d.notifier.onEvent(event(4, 'ask.answered', { opened_seq: 2 }));
    expect(d.setBadge.mock.calls).toEqual([[true], [false]]);
    d.notifier.onSnapshot(state(5, [ask(5)]));
    d.notifier.onEvent(event(6, 'ask.answered', { opened_seq: 5 }));
    expect(d.setBadge.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it('shows the failure notice once and keeps the Dock clear through later changes', () => {
    const d = desktop();
    const first = ask(1);
    d.notifier.onSnapshot(state(1, [first]));
    d.notifier.onEvent(opened(first));
    d.banners[0].failed();
    d.banners[0].failed();
    d.banners[0].shown();
    expect(d.onFailed).toHaveBeenCalledOnce();
    const second = ask(2);
    d.notifier.onSnapshot(state(2, [first, second]));
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.onEvent(opened(second));
    d.banners[1].shown();
    d.banners[0].failed();
    expect(d.onAvailable).toHaveBeenCalledOnce();
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
  });

  it('returns the Dock dot when macOS allows notifications again, and notifies a later failure', () => {
    const d = desktop();
    const first = ask(1);
    const second = ask(2);
    d.notifier.onSnapshot(state(2, [first, second]));
    d.notifier.onEvent(opened(first));
    d.banners[0].failed();
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
    d.notifier.permissionRestored();
    expect(d.setBadge).toHaveBeenLastCalledWith(true);
    expect(d.onAvailable).not.toHaveBeenCalled();
    d.advance(60_000);
    d.notifier.onEvent(opened(second));
    d.banners[1].failed();
    expect(d.onFailed).toHaveBeenCalledTimes(2);
    expect(d.setBadge).toHaveBeenLastCalledWith(false);
  });

  it('leaves the Dock alone when nothing had failed', () => {
    const d = desktop();
    d.notifier.onSnapshot(state(1, [ask(1)]));
    const writes = d.setBadge.mock.calls.length;
    d.notifier.permissionRestored();
    expect(d.setBadge).toHaveBeenCalledTimes(writes);
  });
});
