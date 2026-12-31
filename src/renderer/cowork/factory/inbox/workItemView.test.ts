import { describe, expect, it } from 'vitest';
import type { TraySendRow, TraySendRowNote, WorkItemComment, WorkItemEvent } from '../../../../shared/factory-contract';
import { agentStep, newestAgentOfStep } from '../../../../shared/factory-worktree';
import type { FactoryAsk } from '../asks/types';
import type { PageSummary, PageVersion } from '../library/pages';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { sessionOf } from '../subSessions/sessionFixtures';
import type { WorkItemPart } from '../workItems';
import { buildEntries, type InboxAgent, type InboxEntry, type SessionCost } from './inboxModel';
import {
  ACTIVITY_FILTERS, activityEntries, addedBlocks, agentGroups, blockLabelLines, costSummary, creatorAgent, inFilter, labelBlocks, partParents,
  pageAgent, plainLine, stageCardRows, ticketSource, versionAgent, wholeCents, wholeShares, workItemFindings, type ActivityEntry, type AddedBlock,
  type LabelPlace,
} from './workItemView';

const ID = workItemUuid(12);

/* A block an agent's version added, labeled at the start of `line`, the
   first copy of it in that version's body. */
const lineBlock = (line: string): AddedBlock => ({ quote: line, spot: { line, occurrence: 0, place: 'line' } });

/* "Add retry to the sync job": Plan done, Build waiting on its plan
   review, an Anton agent idle. */
const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done',
  launched_at: minutesAgo(80), state_since: minutesAgo(40) });
const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', launched_at: minutesAgo(40), state_since: minutesAgo(2),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } });
const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle',
  launched_at: minutesAgo(10), state_since: minutesAgo(3) });
const planAsk = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_at: minutesAgo(2) });

function entryOf(agents: InboxAgent[] = [startWork, build, anton], asks = [planAsk], fields: Partial<InboxEntry['item']> = {}): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { title: 'Add retry to the sync job', work_kind: 'feature', flow_step: 'build', agent_step: 'plan',
      notes_page_id: 'note', session_ids: agents.map(row => row.session_id), ...fields })],
    sessions: agents, open_asks: asks,
  }))[0];
}

function page(id: string, writer: string | null, updatedMinutesAgo: number, fields: Partial<PageSummary> = {}): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title: 'Page ' + id, path: id + '.md',
    writer_session_id: writer, writer_flow_agent: null, work_item_id: ID, work_item_title: 'Add retry to the sync job',
    head_version: 1, updated_at: minutesAgo(updatedMinutesAgo), read_at: null, asked: null, trashed_at: null,
    file_missing: false, ...fields };
}

/* The open asks as the Inbox snapshot holds them. */
const asksIn = (asks: FactoryAsk[]) => snapshot({ open_asks: asks });

/* Build's sign-off at `answeredMinutesAgo`, as the work item's events hold it. */
function signOffEvents(sessionId: string, answeredMinutesAgo: number): WorkItemEvent[] {
  return [
    { seq: 1, kind: 'ask.opened', at: minutesAgo(answeredMinutesAgo + 1), session_id: sessionId, work_item_id: ID, harness: 'claude_code',
      source: 'sidecar', data: { ask_id: 'so-' + sessionId, kind: 'sign_off' } },
    { seq: 2, kind: 'ask.answered', at: minutesAgo(answeredMinutesAgo), session_id: sessionId, work_item_id: ID, harness: 'claude_code',
      source: 'window', data: { ask_id: 'so-' + sessionId, decision: 'sign_off' } },
  ];
}

describe('the agents grouped by state', () => {
  it('shows one group per state with agents, in order, with an ended agent and one beside the flow under Done', () => {
    const groups = agentGroups(entryOf(), asksIn([planAsk]), []);
    expect(groups.map(group => [group.group, group.dot])).toEqual([['needs_you', 'needs_you'], ['done', 'done']]);
    expect(groups.map(group => group.rows.map(row => row.agent.session_id))).toEqual([['build'], ['anton', 'start']]);
  });

  it('gives each row its time kind and its open asks, and no step', () => {
    const rows = agentGroups(entryOf(), asksIn([planAsk, ask('other', { kind: 'rule_proposal', session_id: 'build' })]), [])
      .flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.time, row.asks])).toEqual([
      ['build', 'waiting', 1], ['anton', 'done', 0], ['start', 'done', 0],
    ]);
    expect(rows.every(row => !('step' in row))).toBe(true);
  });

  it('times a running, a stopped and a failed agent with their own icons', () => {
    const running = agent('r', ID, { group: 'working', state: 'working' });
    const stopped = agent('s', ID, { group: 'stopped', state: 'stopped', state_since: minutesAgo(20) });
    const failed = agent('f', ID, { group: 'stopped', state: 'failed', state_since: minutesAgo(10) });
    const rows = agentGroups(entryOf([running, failed, stopped], []), null, []).flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.time, row.dot])).toEqual([
      ['r', 'running', 'working'], ['s', 'stopped', 'stopped'], ['f', 'failed', 'failed'],
    ]);
  });

  it('sorts each group as the Agents list does: the longest wait first, and the latest end first in Done', () => {
    const planDone = agent('plan', ID, { flow_agent: 'plan', group: 'ended', state: 'done', state_since: minutesAgo(400) });
    const buildDone = agent('built', ID, { flow_agent: 'start_work', group: 'ended', state: 'done', state_since: minutesAgo(140) });
    const older = agent('older', ID, { group: 'idle', state: 'idle', state_since: minutesAgo(50) });
    const newer = agent('newer', ID, { group: 'idle', state: 'idle', state_since: minutesAgo(5) });
    const groups = agentGroups(entryOf([planDone, newer, buildDone, older], []), null, []);
    expect(groups.map(group => group.rows.map(row => row.agent.session_id))).toEqual([['older', 'newer'], ['built', 'plan']]);
  });

  it("takes a part's step first, and the work item's step only for the newest agent of its current flow agent", () => {
    const older = agent('old-build', ID, { group: 'ended', state: 'done' });
    const entry = entryOf([older, build], []);
    expect(agentStep(entry.item, entry.agents, build)).toBe('plan');
    expect(agentStep(entry.item, entry.agents, older)).toBeNull();
    const withPart = { ...entry.item, parts: [{ label: 'A', behavior: 'b', state: 'running', session_id: 'old-build',
      ticket_ref: null, agent_step: 'code' } as InboxEntry['item']['parts'][number]] };
    expect(agentStep(withPart, entry.agents, older)).toBe('code');
  });

  it('names the newest agent of a flow step as its current agent, and none with no step or no agent of it', () => {
    const older = agent('old-build', ID, { group: 'ended', state: 'done' });
    expect(newestAgentOfStep({ flow_step: 'build' }, [startWork, older, build])).toBe(build);
    expect(newestAgentOfStep({ flow_step: 'build' }, [startWork, build, older])).toBe(older);
    expect(newestAgentOfStep({ flow_step: 'review' }, [startWork, build])).toBeUndefined();
    expect(newestAgentOfStep({ flow_step: null }, [startWork, build])).toBeUndefined();
  });

  it('lists every page of the work item but its description, newest first, whoever wrote it', () => {
    const pages = [page('a', 'build', 30), page('b', 'start', 50), page('c', 'build', 5), page('note', 'build', 1, { kind: 'user_story' }),
      page('d', null, 2), page('other', 'build', 1, { work_item_id: workItemUuid(13) }), page('gone', 'build', 1, { trashed_at: minutesAgo(1) })];
    const findings = workItemFindings(entryOf(), pages);
    expect(findings.map(row => row.page_id)).toEqual(['d', 'c', 'a', 'b']);
  });

  it("reads each row's state: Needs you, Working, Stopped, signed off with its time, or Done", () => {
    const working = agent('w', ID, { group: 'working', state: 'working' });
    const signed = agent('signed', ID, { flow_agent: 'build', group: 'ended', state: 'done' });
    const stopped = agent('s', ID, { group: 'stopped', state: 'stopped' });
    const failed = agent('f', ID, { group: 'stopped', state: 'failed' });
    /* A turn that ended partway: Build is the current stage, and no one signed it off. */
    const partway = agent('p', ID, { group: 'idle', state: 'idle' });
    /* An agent at its usage limit and one that waits outside Cowork, as for
       CI, still have work of their own. */
    const limit = agent('l', ID, { group: 'working', state: 'limit_reached' });
    const outside = agent('o', ID, { group: 'idle', state: 'waiting_outside' });
    const events = signOffEvents('signed', 5);
    const rows = agentGroups(entryOf([build, working, anton, stopped, failed, partway, startWork, limit, outside, signed], [planAsk],
      { done_stage_session: 'signed' }), asksIn([planAsk]), events)
      .flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.state]))).toEqual({
      build: { kind: 'needs_you' }, w: { kind: 'working' }, signed: { kind: 'signed_off', at: minutesAgo(5) }, anton: { kind: 'done' },
      s: { kind: 'stopped' }, f: { kind: 'stopped' }, p: { kind: 'stopped' }, start: { kind: 'done' }, l: { kind: 'working' }, o: { kind: 'working' },
    });
    expect(rows.find(row => row.agent === failed)?.dot).toBe('failed');
  });

  it('lists an idle Build under Done once its stage is signed off, and under Stopped before that', () => {
    const idle = agent('b', ID, { group: 'idle', state: 'idle' });
    const groupsOf = (doneStage: string | null) => {
      const entry = entryOf([idle], []);
      return agentGroups({ ...entry, item: { ...entry.item, done_stage_session: doneStage } }, null, []).map(group => group.group);
    };
    expect(groupsOf('b')).toEqual(['done']);
    expect(groupsOf(null)).toEqual(['stopped']);
  });

  it("reads Sent back for a stopped agent whose Send back's redo waits on the user's Start, and Stopped once it starts at once", () => {
    const stopped = agent('s', ID, { flow_agent: 'build', group: 'stopped', state: 'stopped' });
    const redo = (sentBack: 'starts' | 'waits') => ask('r1', { kind: 'next_agent', session_id: 's', work_item_id: ID,
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: sentBack } });
    const kind = (sentBack: 'starts' | 'waits') => agentGroups(entryOf([stopped], []), asksIn([redo(sentBack)]), [])
      .flatMap(group => group.rows)[0].state.kind;
    expect(kind('waits')).toBe('sent_back');
    expect(kind('starts')).toBe('stopped');
    /* It lists under Needs you, with its dot, as WI-SentBack-Strip draws it. */
    const groups = agentGroups(entryOf([stopped], []), asksIn([redo('waits')]), []);
    expect(groups.map(group => [group.group, group.rows.map(row => [row.dot, row.time])])).toEqual([['needs_you', [['needs_you', 'waiting']]]]);
  });

  const pausedFields = { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' } as const;

  it('lists a pausing agent under Working and a paused one under Stopped, each with its own words, mark and time', () => {
    const pausing = agent('g', ID, { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' });
    /* Its turn ended with background work left, before it wrote its note. */
    const unfinished = agent('u', ID, { group: 'idle', state: 'idle', line_code: 'stop_wrap_up_unfinished' });
    const paused = agent('p', ID, pausedFields);
    const noNote = agent('n', ID, { ...pausedFields, line_code: 'stopped_no_note' });
    const groups = agentGroups(entryOf([pausing, unfinished, paused, noNote], []), null, []);
    expect(groups.map(({ group, dot, rows }) => [group, dot, Object.fromEntries(rows.map(row => [row.agent.session_id, [row.state.kind, row.dot, row.time]]))])).toEqual([
      ['working', 'working', { g: ['pausing', 'pausing', 'running'], u: ['pausing', 'pausing', 'running'] }],
      ['stopped', 'stopped', { p: ['paused', 'paused', 'paused'], n: ['stopped', 'stopped', 'stopped'] }],
    ]);
  });

  it('reads Needs you for a pause that waits on an ask, and Sent back for a paused agent whose redo waits on Start', () => {
    const waiting = agent('w', ID, { group: 'needs_you', state: 'needs_you', line_code: 'stop_wrap_up_waits_ask' });
    const paused = agent('p', ID, { ...pausedFields, flow_agent: 'build' });
    const redo = ask('r1', { kind: 'next_agent', session_id: 'p', work_item_id: ID,
      handoff: { kind: 'next', flow_agent: 'build', report_written: true, sent_back: 'waits' } });
    const rows = agentGroups(entryOf([waiting, paused], []), asksIn([redo]), []).flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, [row.group, row.state.kind, row.dot, row.time]]))).toEqual({
      w: ['needs_you', 'needs_you', 'needs_you', 'waiting'], p: ['needs_you', 'sent_back', 'needs_you', 'waiting'],
    });
  });

  it('reads Stopped, not Signed off, for an agent that failed or stopped after its sign-off', () => {
    const failed = agent('f', ID, { flow_agent: 'review', group: 'ended', state: 'failed' });
    const stopped = agent('s', ID, { flow_agent: 'review', group: 'stopped', state: 'stopped' });
    const events = [...signOffEvents('f', 9), ...signOffEvents('s', 8)];
    const rows = agentGroups(entryOf([failed, stopped], []), null, events).flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.state.kind]))).toEqual({ f: 'stopped', s: 'stopped' });
  });

  it('reads no sign-off or Done before the history has loaded, and the rest as it does after', () => {
    const signed = agent('signed', ID, { flow_agent: 'build', group: 'ended', state: 'done' });
    const failed = agent('f', ID, { group: 'stopped', state: 'failed' });
    const rows = agentGroups(entryOf([build, anton, failed, signed], [planAsk], { done_stage_session: 'signed' }), asksIn([planAsk]), null).flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.state.kind]))).toEqual({
      build: 'needs_you', anton: 'unknown', signed: 'unknown', f: 'stopped',
    });
  });

  it('reads Needs you for an agent with an open question or sign-off before its row moves to Needs you', () => {
    const working = agent('w', ID, { group: 'working', state: 'working' });
    const review = agent('r', ID, { flow_agent: 'review', group: 'idle', state: 'idle' });
    const question = ask('q', { kind: 'question', session_id: 'w', work_item_id: ID });
    const signOff = ask('so', { kind: 'sign_off', session_id: 'r', work_item_id: ID,
      handoff: { kind: 'sign_off', flow_agent: 'review', report_written: true } });
    const rows = agentGroups(entryOf([working, review], [question, signOff]), asksIn([question, signOff]), [])
      .flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.state, row.asks])).toEqual([['r', { kind: 'needs_you' }, 1], ['w', { kind: 'needs_you' }, 1]]);
  });

  /* The sidecar holds an agent only for an open permission, question, plan
     review, sign-off or reaches-people ask with no page and no proposal. */
  it("reads an agent's own state while its open asks don't hold it, with one that ended without a hand-off stopped: an ended card, a next agent's card, a request to end or a page's question", () => {
    const review = agent('review', ID, { flow_agent: 'review', group: 'ended', state: 'done' });
    const signed = agent('signed', ID, { flow_agent: 'build', group: 'ended', state: 'done' });
    const closing = agent('closing', ID, { group: 'idle', state: 'idle' });
    const writer = agent('writer', ID, { group: 'working', state: 'working' });
    const asks = [
      ask('ended', { kind: 'next_agent', session_id: 'review', work_item_id: ID, handoff: { kind: 'ended', flow_agent: 'review', report_written: false } }),
      ask('next', { kind: 'next_agent', session_id: 'signed', work_item_id: ID, handoff: { kind: 'next', flow_agent: 'build', report_written: true } }),
      ask('close', { kind: 'session_close', session_id: 'closing', work_item_id: ID }),
      ask('page-question', { kind: 'question', session_id: 'writer', work_item_id: ID, page_id: 'pr-812' }),
    ];
    const rows = agentGroups(entryOf([review, closing, writer, signed], asks, { done_stage_session: 'signed' }), asksIn(asks), signOffEvents('signed', 4))
      .flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.state.kind]))).toEqual({
      review: 'stopped', signed: 'signed_off', closing: 'stopped', writer: 'working',
    });
  });

  /* The sidecar keeps a Plan's draft sign-off open when its process
     ends or fails, and the user can still sign it off. */
  it("reads Needs you, as its stage does, for a Plan that ended or failed with its draft's sign-off still open", () => {
    const ended = agent('ended', ID, { flow_agent: 'start_work', group: 'ended', state: 'done' });
    const failed = agent('failed', ID, { flow_agent: 'start_work', group: 'stopped', state: 'failed' });
    const drafts = ['ended', 'failed'].map(sessionId => ask('draft-' + sessionId, {
      kind: 'sign_off', session_id: sessionId, work_item_id: ID, handoff: { kind: 'sign_off', flow_agent: 'start_work', report_written: false },
    }));
    const rows = agentGroups(entryOf([ended, failed], drafts), asksIn(drafts), []).flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.state.kind]))).toEqual({ ended: 'needs_you', failed: 'needs_you' });
    const last = entryOf([ended], [drafts[0]], { flow_step: 'start_work', agent_step: 'sign_off' });
    expect(last.progress.segments[0]).toEqual({ agent: 'start_work', state: 'needs_you' });
  });

  it('times a row that waits elsewhere as a run, whichever group the sidecar files it in', () => {
    const limit = agent('l', ID, { group: 'working', state: 'limit_reached' });
    const outside = agent('o', ID, { group: 'idle', state: 'waiting_outside' });
    const working = agent('w', ID, { group: 'working', state: 'working' });
    const rows = agentGroups(entryOf([limit, outside, working], []), null, []).flatMap(group => group.rows);
    expect(Object.fromEntries(rows.map(row => [row.agent.session_id, row.time]))).toEqual({ l: 'running', o: 'running', w: 'running' });
  });
});

describe('sessions under their agents', () => {
  const working = agent('build', ID, { group: 'working', state: 'working' });

  it('nests each session under the agent it was started from, whatever its own state, and leaves it out of the group counts', () => {
    const idle = sessionOf('build', ID, [1], { group: 'idle', state: 'idle' });
    const groups = agentGroups(entryOf([working, idle, sessionOf('s1', ID, [1, 2])], []), null, []);
    expect(groups.map(({ group, rows }) => [group, rows.map(row => row.agent.session_id)])).toEqual([['working', ['build']]]);
    expect(groups[0].rows[0].sessions.map(row => [row.agent.session_id, row.parent.session_id, row.depth, row.state.kind]))
      .toEqual([['s1', 'build', 1, 'needs_you'], ['s2', 's1', 2, 'working']]);
  });

  it('reads Done once a session at rest sent its report', () => {
    const reported = sessionOf('build', ID, [1], { group: 'idle', state: 'idle',
      sub_session_report: { asked_at: null, to: 'parent', arrived_at: minutesAgo(1) } });
    expect(agentGroups(entryOf([working, reported], []), null, [])[0].rows[0].sessions[0].state.kind).toBe('done');
  });

  it("puts a part's sessions under the part", () => {
    const part = agent('part', ID, { part_label: 'a', group: 'working', state: 'working' });
    const [{ rows: [row] }] = agentGroups(entryOf([working, part, sessionOf('part', ID, [1])], []), null, []);
    expect(row.sessions).toEqual([]);
    expect(row.parts[0].sessions.map(session => session.agent.session_id)).toEqual(['s1']);
  });

  it('gives a session its own row in Time and cost and in the open asks', () => {
    const permission = ask('p', { kind: 'permission', session_id: 's1', work_item_id: ID });
    const entry = entryOf([working, sessionOf('build', ID, [1], { group: 'needs_you', state: 'needs_you' })], [permission]);
    expect(entry.asks).toEqual([]);
    expect(activityEntries(entry, [], []).filter(row => row.type === 'ask').map(row => row.key)).toEqual(['ask:p']);
  });
});

describe("a page's writer", () => {
  it('is its agent while the snapshot lists the session, else the name and flow agent the page recorded, else no one', () => {
    const agents = new Map([[build.session_id, build]]);
    expect(pageAgent(page('a', 'build', 1, { writer_name: 'build-2', writer_flow_agent: 'build' }), agents)).toBe(build);
    expect(pageAgent(page('b', 'gone', 1, { writer_name: 'review-12', writer_flow_agent: 'review' }), agents))
      .toEqual({ name: 'review-12', flow_agent: 'review' });
    expect(pageAgent(page('c', 'gone', 1, { writer_name: null, writer_flow_agent: 'review' }), agents))
      .toEqual({ name: 'review', flow_agent: 'review' });
    expect(pageAgent(page('d', 'gone', 1, { writer_name: 'Ask about retry limits', writer_flow_agent: null }), agents)).toBeUndefined();
  });

  it("names a finding's Activity entry by the same writer", () => {
    const gone = page('b', 'gone', 1, { writer_name: 'review-12', writer_flow_agent: 'review' });
    const entries = activityEntries(entryOf(), [gone], []);
    expect(entries.find(row => row.type === 'finding')?.agent).toEqual({ name: 'review-12', flow_agent: 'review' });
  });

  it.each([1, 2])('keeps a shared page with no agent contribution out of the findings activity at version %i', head_version => {
    const entry = entryOf();
    const shared = page('shared', null, 1, { head_version });
    const legacy = page('older-report', null, 2);
    const item = { ...entry.item, findings_page_id: shared.page_id };
    const comment = { ...send('s1', 'build', 1), page_id: shared.page_id };
    const entries = activityEntries({ ...entry, item }, [shared, legacy], [], undefined,
      { events: [], sends: [comment], comments: [] });
    expect(entries.filter(row => row.type === 'finding').map(row => row.page.page_id)).toEqual([legacy.page_id]);
    expect(entries.find(row => row.type === 'comment')?.page).toEqual({ on: 'page', title: shared.title });
  });

  it('dates a contributor’s last report independently of a later user or Linear save', () => {
    const entry = entryOf();
    const shared = page('shared', build.session_id, 1, { head_version: 3 });
    const item = { ...entry.item, findings_page_id: shared.page_id };
    const report: WorkItemEvent = { seq: 1, kind: 'report.written', at: minutesAgo(15), session_id: build.session_id,
      work_item_id: ID, harness: 'claude_code', source: 'sidecar', data: { page_id: shared.page_id, version: 1 } };
    const events = [report,
      { ...report, seq: 2, at: minutesAgo(10), data: { page_id: shared.page_id, version: 2 } },
      { ...report, seq: 3, at: minutesAgo(5), data: { page_id: 'another-page', version: 1 } }];
    const entries = activityEntries({ ...entry, item }, [shared], [], undefined, { events, sends: [], comments: [] });
    expect(entries.find(row => row.type === 'finding')).toMatchObject({ page: shared, agent: build, at: minutesAgo(10) });
  });

  it('never attributes the page update time to an agent while history loads', () => {
    const shared = page('shared', build.session_id, 1, { head_version: 3 });
    const entry = entryOf([build], [], { findings_page_id: shared.page_id });
    expect(activityEntries(entry, [shared], []).some(row => row.type === 'finding')).toBe(false);
  });
});

describe('the Stages card', () => {
  it("reads Done, the current agent's step while it needs you, and Not started", () => {
    expect(stageCardRows(entryOf())).toEqual([
      { agent: 'start_work', state: 'done', step: null, parts: null },
      { agent: 'build', state: 'needs_you', step: 'plan', parts: null },
      { agent: 'review', state: 'not_started', step: null, parts: null },
    ]);
  });
});

describe('the Time and cost card', () => {
  const cost = (session: string, usd: number, seconds: number, fields: Partial<SessionCost> = {}): SessionCost => ({
    session_id: session, usd_priced: usd, unpriced_requests: 0, usd_list: null, working_seconds: seconds, served_by: [],
    cost_unavailable: false, ...fields });

  it("adds the agents' costs into the head, and their shares into 100", () => {
    const summary = costSummary(entryOf([build, startWork, anton], []), [cost('build', 3_100_000, 1800), cost('start', 620_000, 2280), cost('anton', 60_000, 120)]);
    expect(summary.usd).toBe(3_780_000);
    expect(summary.workSeconds).toBe(4200);
    expect(summary.rows.map(row => [row.usd, row.share])).toEqual([[3_100_000, 82], [620_000, 16], [60_000, 2]]);
    expect(summary.rows.reduce((sum, row) => sum + (row.usd ?? 0), 0)).toBe(summary.usd);
  });

  it('lists the costliest agent first', () => {
    const summary = costSummary(entryOf([startWork, anton, build], []), [cost('build', 3_100_000, 1800), cost('start', 620_000, 2280), cost('anton', 60_000, 120)]);
    expect(summary.rows.map(row => row.agent.session_id)).toEqual(['build', 'start', 'anton']);
  });

  it("shows no cost or share for an agent Cowork can't price, and leaves it out of the head", () => {
    const summary = costSummary(entryOf([build, anton], []), [cost('build', 1_000_000, 60), cost('anton', 0, 30, { cost_unavailable: true })]);
    expect(summary.usd).toBe(1_000_000);
    expect(summary.rows.map(row => [row.usd, row.share])).toEqual([[1_000_000, 100], [null, null]]);
  });

  it('rounds each cost to cents so the rows add up to the head line', () => {
    const third = agent('third', ID, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle' });
    const summary = costSummary(entryOf([build, startWork, third], []),
      [cost('build', 1_234_567, 60), cost('start', 1_234_567, 60), cost('third', 1_234_567, 60)]);
    expect(summary.usd).toBe(3_700_000);
    expect(summary.rows.map(row => row.usd)).toEqual([1_240_000, 1_230_000, 1_230_000]);
    expect(summary.rows.reduce((sum, row) => sum + (row.usd ?? 0), 0)).toBe(summary.usd);
    expect(wholeCents([4_999, 5_001])).toEqual([0, 10_000]);
  });

  it('rounds shares by largest remainder so they always add up to 100', () => {
    expect(wholeShares([1, 1, 1])).toEqual([34, 33, 33]);
    expect(wholeShares([0, 0])).toEqual([0, 0]);
    for (const amounts of [[3, 3, 3, 1], [7, 11, 13], [1, 2, 3, 4, 5, 6]]) {
      expect(wholeShares(amounts).reduce((sum, share) => sum + share, 0)).toBe(100);
    }
  });
});

describe('the Activity timeline', () => {
  const version = (n: number, actor: PageVersion['actor'], at: number): PageVersion => ({
    page_id: 'note', version: n, sha256: 'x', base_version: n - 1, actor, summary: null, restored_from: null, created_at: minutesAgo(at) });

  it('lists asks, launches, a finish, findings, agent description notes and the creation, newest first', () => {
    const entries = activityEntries(entryOf(), [page('c', 'build', 5)],
      [{ version: version(2, { kind: 'session', id: 'build' }, 12), blocks: [lineBlock('The API client already has a timeout.')] }]);
    expect(entries.map(row => row.key)).toEqual([
      'ask:plan', 'finding:c', 'launch:anton', 'description:2', 'finish:start', 'launch:build', 'launch:start', 'created',
    ]);
  });

  it('shows only its kind of entry under each filter, and every entry under All', () => {
    const entries = activityEntries(entryOf(), [page('c', 'build', 5)], [{ version: version(2, { kind: 'session', id: 'build' }, 12), blocks: [] }],
      undefined, { events: [launching(1, 'gone', 70, 'Review'), stopped(2, 'gone', 60), ended(3, 'gone', 59)], sends: [send('s1', 'build', 4)],
        comments: [todoComment('c1', 95)] });
    const kinds = (filter: Parameters<typeof inFilter>[1]) => entries.filter(row => inFilter(row, filter)).map(row => row.type);
    expect(ACTIVITY_FILTERS).toEqual(['all', 'asks', 'agents', 'findings', 'description', 'comments']);
    expect(kinds('asks')).toEqual(['ask']);
    expect(kinds('agents')).toEqual(['launch', 'finish', 'launch', 'finish', 'stop', 'launch', 'launch']);
    expect(kinds('findings')).toEqual(['finding']);
    expect(kinds('comments')).toEqual(['comment', 'todoComment']);
    expect(kinds('description')).toEqual(['description']);
    expect(kinds('all')).toHaveLength(entries.length);
  });

  it("adds each launch, Stop and end from the work item's events, with the end's agent ended without a hand-off", () => {
    const events = [
      launching(1, 'review', 70, 'Review', { model: 'gpt-5.5', effort: 'high' }, 'codex_engine'),
      stopped(2, 'review', 65),
      ended(3, 'review', 64),
      endedHandoff(4, 'review', 64),
      launching(5, 'review', 50, 'Review'),
      ended(6, 'review', 45),
    ];
    const entries = activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] });
    expect(entries.map(row => [row.type, row.key, 'agent' in row ? row.agent?.name : null])).toEqual([
      ['finish', 'end:6', 'Review'], ['launch', 'launch:5', 'Review'], ['end', 'end:3', 'Review'], ['stop', 'stop:2', 'Review'],
      ['launch', 'launch:1', 'Review'], ['created', 'created', undefined],
    ]);
    const first = entries.find(row => row.key === 'launch:1') as Extract<ActivityEntry, { type: 'launch' }>;
    expect(first.launched).toEqual({ harness: 'codex_engine', pick: { model: 'gpt-5.5', effort: 'high', launch_mode: null } });
  });

  /* WI-Linear-a-Activity: a Claude Code launch's chip names who pays,
     "Claude · your sign-in", from the path its event records, and from the
     row's pick when the event records none. */
  it("gives a launch the Claude path its event records, else its row's", () => {
    const signedIn = agent('build', ID, { pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'mindshub' } });
    const events = [
      launching(1, 'build', 70, 'Build', { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' }),
      launching(2, 'build', 50, 'Build', { model: 'claude-opus-5-5', effort: 'high' }),
      launching(3, 'build', 40, 'Build', { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'newer_path' }),
    ];
    const entries = activityEntries(entryOf([signedIn], []), [], [], undefined, { events, sends: [], comments: [] });
    const modeOf = (key: string) => (entries.find(row => row.key === key) as Extract<ActivityEntry, { type: 'launch' }>).launched.pick?.launch_mode;
    expect([modeOf('launch:1'), modeOf('launch:2'), modeOf('launch:3')]).toEqual(['own_login', 'mindshub', 'mindshub']);
  });

  it("counts one end per launch, and none for a conversation /clear, /resume or a fork starts again", () => {
    const events = [
      launching(1, 'build', 30, 'Build'), ended(2, 'build', 29, 'clear'), ended(3, 'build', 28, 'resume'), ended(4, 'build', 27, 'fork'),
      ended(5, 'build', 20), ended(6, 'build', 20, 'launcher_exit'), endedHandoff(7, 'build', 20),
    ];
    const entries = activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] });
    expect(entries.filter(row => row.type !== 'created').map(row => [row.type, row.key])).toEqual([['end', 'end:5'], ['launch', 'launch:1']]);
  });

  /* The launcher ends a launch that failed before its agent ran with a
     LaunchFailedReason, which cowork-server's agent_ended skips and
     session_state files as failed. */
  it('counts no finish for a launch that failed to start, and still counts a launcher end of an agent that ran', () => {
    const failed = { ...ended(2, 'build', 29, 'spawn_failed'), source: 'launcher' };
    const events = [launching(1, 'build', 30, 'Build'), failed, launching(3, 'build', 20, 'Build'), ended(4, 'build', 10, 'launcher_exit')];
    const entries = activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] });
    expect(entries.filter(row => row.type !== 'created').map(row => [row.type, row.key])).toEqual([
      ['finish', 'end:4'], ['launch', 'launch:3'], ['launch', 'launch:1'],
    ]);
    const failedAgent = agent('failed', ID, { name: 'Build', flow_agent: 'build', group: 'ended', state: 'failed',
      launched_at: minutesAgo(30), state_since: minutesAgo(29) });
    const fromSnapshot = activityEntries(entryOf([failedAgent], []), [], [], undefined,
      { events: [launching(1, 'failed', 30, 'Build'), { ...ended(2, 'failed', 29, 'worktree_failed'), source: 'launcher' }], sends: [], comments: [] });
    expect(fromSnapshot.map(row => row.key)).toEqual(['launch:1', 'created']);
  });

  /* ENG-5416's History lists the answered asks; Activity shows an ask only
     while it is open. */
  it("adds no entry for an answered ask's own events, a next agent's or a sign-off's", () => {
    const opened = (seq: number, kind: string, handoff: string) =>
      event(seq, 'ask.opened', 'build', 20, { kind, ask_id: 'ask-' + seq, handoff: { kind: handoff, session_id: 'build' } });
    const events = [
      launching(1, 'build', 30, 'Build'),
      opened(2, 'sign_off', 'sign_off'), event(3, 'ask.answered', 'build', 19, { ask_id: 'ask-2', decision: 'sign_off' }),
      opened(4, 'next_agent', 'next'), event(5, 'ask.answered', 'build', 18, { ask_id: 'ask-4', decision: 'start' }),
    ];
    const entries = activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] });
    expect(entries.map(row => row.key)).toEqual(['launch:1', 'created']);
  });

  /* An open ended card's own line would say again what its agent's end
     entry says, "Review ended without a hand-off", so Activity leaves the
     card out and keeps every other open ask. */
  describe('an open ended card', () => {
    const review = agent('review', ID, { name: 'Review', flow_agent: 'review', group: 'ended', state: 'done',
      launched_at: minutesAgo(30), state_since: minutesAgo(9) });
    const handoffAsk = (askId: string, sessionId: string, handoff: NonNullable<FactoryAsk['handoff']>['kind'], minutes: number) =>
      ask(askId, { kind: handoff === 'sign_off' ? 'sign_off' : handoff === 'plan' ? 'plan_review' : 'next_agent', session_id: sessionId,
        work_item_id: ID, opened_at: minutesAgo(minutes), handoff: { kind: handoff, flow_agent: 'review', report_written: false } });
    const endedCard = handoffAsk('ended-review', 'review', 'ended', 9);
    const others = [planAsk, handoffAsk('next', 'start', 'next', 3), handoffAsk('sign-off', 'build', 'sign_off', 4),
      handoffAsk('plan-handoff', 'build', 'plan', 5), handoffAsk('final', 'anton', 'final', 6)];
    const sessions = [startWork, build, anton, review];
    const askKeys = (entries: ActivityEntry[]) => entries.flatMap(row => (row.type === 'ask' ? [row.key] : []));

    it("is left out, and the agent's end without a hand-off and every other open ask stay", () => {
      const events = [launching(1, 'review', 30, 'Review'), ended(2, 'review', 9), endedHandoff(3, 'review', 9)];
      const entries = activityEntries(entryOf(sessions, [endedCard, ...others]), [], [], undefined, { events, sends: [], comments: [] });
      expect(askKeys(entries)).toEqual(['ask:plan', 'ask:next', 'ask:sign-off', 'ask:plan-handoff', 'ask:final']);
      const end = entries.find(row => row.key === 'end:2');
      expect(end && end.type === 'end' && end.agent).toBe(review);
      expect(entries.filter(row => row.type === 'end' || row.type === 'finish').map(row => [row.type, row.key]))
        .toEqual([['end', 'end:2'], ['finish', 'finish:start']]);
      expect(entries.filter(row => inFilter(row, 'asks'))).toHaveLength(others.length);
    });

    /* Before the history's first read answers, or when it fails, the
       snapshot's finish of the done agent is the end the card names. */
    it("reads the snapshot's finish of its agent as the end without a hand-off until the history holds the end", () => {
      const entries = activityEntries(entryOf(sessions, [endedCard, ...others]), [], []);
      expect(askKeys(entries)).toEqual(['ask:plan', 'ask:next', 'ask:sign-off', 'ask:plan-handoff', 'ask:final']);
      expect(entries.filter(row => row.type === 'end' || row.type === 'finish').map(row => [row.type, row.key]))
        .toEqual([['end', 'finish:review'], ['finish', 'finish:start']]);
      /* With no ended card open, the same done agent reads as finished. */
      const finished = activityEntries(entryOf(sessions, others), [], []);
      expect(finished.filter(row => row.type === 'end' || row.type === 'finish').map(row => [row.type, row.key]))
        .toEqual([['finish', 'finish:review'], ['finish', 'finish:start']]);
    });

    /* A Failed or Interrupted row stays so when its session ends, and the
       sidecar still opens its ended card, so the card says the agent ended,
       at the card's opening, and the row's state stays out of it. */
    it.each(['failed', 'interrupted'] as const)("reads an open ended card as the end of its %s agent until the history holds the end", state => {
      const stalled = { ...review, state, group: 'stopped' as const, state_since: minutesAgo(20) };
      const entries = activityEntries(entryOf([startWork, build, anton, stalled], [endedCard, ...others]), [], []);
      expect(askKeys(entries)).toEqual(['ask:plan', 'ask:next', 'ask:sign-off', 'ask:plan-handoff', 'ask:final']);
      const end = entries.find(row => row.key === 'finish:review');
      expect(end).toEqual({ type: 'end', key: 'finish:review', at: endedCard.opened_at, agent: stalled });
      /* With no ended card open, the snapshot adds no end for it. */
      const open = activityEntries(entryOf([startWork, build, anton, stalled], others), [], []);
      expect(open.some(row => row.key === 'finish:review')).toBe(false);
    });
  });

  it("names a description version's agent by its flow agent when the snapshot no longer lists it, else by its launch name", () => {
    const gone = { ...version(2, { kind: 'session', id: 'gone' }, 12), actor_name: 'review-3f9a', actor_flow_agent: 'review' as const };
    const agents = new Map([[build.session_id, build]]);
    expect(versionAgent(gone, agents)).toEqual({ name: 'review-3f9a', flow_agent: 'review' });
    expect(versionAgent(version(3, { kind: 'session', id: 'build' }, 5), agents)).toBe(build);
    expect(versionAgent({ ...version(4, { kind: 'session', id: 'gone' }, 5), actor_name: 'review-3f9a' }, agents)).toBeUndefined();
    const entries = activityEntries(entryOf([], []), [], [{ version: gone, blocks: [lineBlock('Added.')] }]);
    const description = entries.find(row => row.type === 'description');
    expect(description && description.type === 'description' && description.agent).toEqual({ name: 'review-3f9a', flow_agent: 'review' });
  });

  it("takes an agent's launches and finish from its events once they hold them, and from the snapshot until then", () => {
    const events = [launching(1, 'start', 80, 'Start work'), ended(2, 'start', 42)];
    const entries = activityEntries(entryOf(), [], [], undefined, { events, sends: [], comments: [] });
    expect(entries.map(row => row.key)).toEqual(['ask:plan', 'launch:anton', 'launch:build', 'end:2', 'launch:1', 'created']);
    const named = entries.find(row => row.key === 'end:2');
    expect(named && named.type === 'finish' && named.agent).toBe(startWork);
  });

  /* The comments route answers oldest first, by time and then id
     (list_comments in cowork-server's cowork/factory/todos.py), and only a
     to-do takes a comment, so a work item's comments predate its Start. */
  it("places each comment a to-do kept among the timeline's entries by its own time, and keeps the route's order at the same time", () => {
    const comments = [todoComment('c1', 95), todoComment('c2', 85), todoComment('c3', 85)];
    const entries = activityEntries(entryOf(), [], [], undefined, { events: [], sends: [send('s1', 'build', 4)], comments });
    expect(entries.map(row => row.key)).toEqual([
      'ask:plan', 'comment:s1', 'launch:anton', 'finish:start', 'launch:build', 'launch:start',
      'todoComment:c2', 'todoComment:c3', 'todoComment:c1', 'created',
    ]);
    const first = entries.find(row => row.key === 'todoComment:c1');
    expect(first && first.type === 'todoComment' && [first.at, first.comment]).toEqual([at(95), comments[0]]);
  });

  it("lists each send from the work item's pages as one comment by its agent, at the time it was sent", () => {
    const entries = activityEntries(entryOf(), [], [], undefined, { events: [], sends: [send('s1', 'build', 4), send('s2', 'gone', 6)], comments: [] });
    const comments = entries.filter(row => row.type === 'comment');
    expect(comments.map(row => [row.key, row.at, row.agent?.name])).toEqual([
      ['comment:s1', minutesAgo(4), 'Build'], ['comment:s2', minutesAgo(6), undefined],
    ]);
  });

  /* The window's Stop writes `stop.requested` from the window, and the
     `stopped` event's source says only when the Stop took. */
  const stops = (events: WorkItemEvent[]) => activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] })
    .flatMap(row => (row.type === 'stop' ? [[row.key, row.byYou]] : []));

  it("marks a Stop the window asked for as the user's, whether it took at once or the sidecar held it until the turn ended", () => {
    expect(stops([launching(1, 'build', 30, 'Build'), stopRequested(2, 'build', 26, 'a1'), stopped(3, 'build', 25, 'window', 'a1')]))
      .toEqual([['stop:3', true]]);
    /* A Stop held while the agent waited on an ask, or a pause's wrap-up, ends with a `stopped` from the sidecar. */
    expect(stops([launching(1, 'build', 30, 'Build'), stopRequested(2, 'build', 26, 'a1'), stopped(3, 'build', 20, 'sidecar', 'a1')]))
      .toEqual([['stop:3', true]]);
  });

  it('marks a Stop in org mode as the user\'s only when they asked for it', () => {
    const mine = [launching(1, 'build', 30, 'Build'), stopRequested(2, 'build', 26, 'a1'), stopped(3, 'build', 25, 'window', 'a1')]
      .map(row => ({ ...row, user_id: 'ana' }));
    const stop = mine[2];
    const byCam = [...mine.slice(0, 2).map(row => ({ ...row, source: 'sidecar' })), { ...stop, source: 'sidecar', data: { ...stop.data, stopped_by: 'cam' } }];
    const byYou = (events: WorkItemEvent[], reader: string | null) =>
      activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] }, reader)
        .flatMap(row => (row.type === 'stop' ? [row.byYou] : []));
    expect([byYou(mine, 'ana'), byYou(mine, 'cam'), byYou(mine, '')]).toEqual([[true], [false], [false]]);
    expect([byYou(byCam, 'ana'), byYou(byCam, 'cam')]).toEqual([[false], [true]]);
  });

  it('says whether the agent wrote its note before it stopped', () => {
    const wrote = stopped(2, 'build', 20, 'sidecar', 'a1');
    const events = [{ ...wrote, data: { ...wrote.data, wrote_note: true } }, stopped(3, 'build', 10),
      event(4, 'stopped', 'build', 5, { attempt_id: 'a4', how: 'now' })];
    const notes = activityEntries(entryOf([], []), [], [], undefined, { events, sends: [], comments: [] })
      .flatMap(row => (row.type === 'stop' ? [[row.key, row.wroteNote]] : []));
    expect(notes).toEqual([['stop:4', false], ['stop:3', false], ['stop:2', true]]);
  });

  it('marks no Stop as the user\'s without a window request for its own attempt and session', () => {
    expect(stops([launching(1, 'build', 30, 'Build'), stopped(2, 'build', 25, 'window', 'a1'), stopped(3, 'build', 20, 'sidecar', 'a2')]))
      .toEqual([['stop:3', false], ['stop:2', false]]);
    expect(stops([stopRequested(1, 'build', 26, 'a1', 'sidecar'), stopped(2, 'build', 25, 'sidecar', 'a1')])).toEqual([['stop:2', false]]);
    /* Another agent's go took an idle Build's branch folders: the sidecar
       asked for the Stop (_stop_and_transfer in cowork-server's
       branch_worktrees.py), and the Stop took at once, from the window. */
    expect(stops([stopRequested(1, 'build', 26, 'a1', 'sidecar'), stopped(2, 'build', 26, 'window', 'a1')])).toEqual([['stop:2', false]]);
    expect(stops([stopRequested(1, 'build', 26, 'a1'), stopped(2, 'build', 25, 'sidecar', 'a2')])).toEqual([['stop:2', false]]);
    expect(stops([stopRequested(1, 'review', 26, 'a1'), stopped(2, 'build', 25, 'sidecar', 'a1')])).toEqual([['stop:2', false]]);
  });

  it('names the page each comment was made on: a page the work item lists by its title, the description, or neither', () => {
    const findings = workItemFindings(entryOf(), [page('c', 'build', 5), page('t', 'build', 3, { trashed_at: minutesAgo(1) }),
      page('note', null, 2, { kind: 'user_story', title: 'Add retry to the sync job' })]);
    const sends = [{ ...send('s1', 'build', 4), page_id: 'c' }, send('s2', 'build', 5), { ...send('s3', 'build', 6), page_id: 't' },
      { ...send('s4', 'build', 7), page_id: 'elsewhere' }];
    const entries = activityEntries(entryOf(), findings, [], undefined, { events: [], sends, comments: [] });
    expect(entries.flatMap(row => (row.type === 'comment' ? [[row.key, row.page]] : []))).toEqual([
      ['comment:s1', { on: 'page', title: 'Page c' }], ['comment:s2', { on: 'description' }],
      ['comment:s3', { on: 'other' }], ['comment:s4', { on: 'other' }],
    ]);
  });

  it('names the agent that captured the work item, and no one when the user created it', () => {
    const captured = { ...entryOf().item, origin: { page_id: null, session_id: 'start', url: null, line: null } };
    const creator = creatorAgent(captured, [startWork, build]);
    expect(creator?.session_id).toBe('start');
    expect(creatorAgent(entryOf().item, [startWork, build])).toBeUndefined();
    expect(creatorAgent({ origin: { page_id: null, session_id: 'gone', url: null, line: null } }, [startWork])).toBeUndefined();
    const created = activityEntries(entryOf(), [], [], creator).find(row => row.type === 'created');
    expect(created && created.type === 'created' && created.agent?.session_id).toBe('start');
  });

  /* An agent's version that starts with the version before it is an append,
     so all the text after that version is one block. */
  it('takes the text an append added after the version before it as one block, whichever lines it repeats', () => {
    const quotes = (before: string, after: string) => addedBlocks(before, after).map(block => block.quote);
    expect(quotes('Retry the sync job.\n', 'Retry the sync job.\n\n- Build: keep the timeout.\n')).toEqual(['- Build: keep the timeout.']);
    expect(quotes('Same.', 'Same.')).toEqual([]);
    expect(quotes('', 'First words.\n\nMore words.')).toEqual(['First words.']);
    /* Appended text that goes on on the last line of the version before it counts that line. */
    expect(quotes('Fix', 'Fix the login.')).toEqual(['Fix the login.']);
  });

  /* A save that is no append, such as Sign off replacing an earlier signed
     draft, changes the lines between what both versions start with and what
     both end with, and those lines are one block. */
  it('takes the lines between the start and the end both versions share as one block, when a version is no append', () => {
    expect(addedBlocks('One.\n\nTwo.', 'Added first.\nIts second line.\n\nMore of it.\n\nOne.\n\nTwo.\n\nAdded last.').map(block => block.quote))
      .toEqual(['Added first.']);
    /* A replaced draft that shares its section headings with the old one is one block, with one label. */
    const before = 'Fix login\n\n## Story\n\nOld story.\n\n## Scope\n\nOld scope.';
    const after = 'Fix login\n\n## Story\n\nNew story.\n\n## Scope\n\nNew scope.';
    expect(addedBlocks(before, after)).toEqual([{ quote: 'New story.', spot: { line: 'New story.', occurrence: 0, place: 'line' } }]);
    /* A changed line the description also holds elsewhere is still labeled, on its own copy. */
    expect(addedBlocks('- Tests pass.\n\nOld.\n\nEnd.', '- Tests pass.\n\n- Tests pass.\n\nEnd.'))
      .toEqual([{ quote: '- Tests pass.', spot: { line: '- Tests pass.', occurrence: 1, place: 'line' } }]);
    /* A save that only removes lines adds no block. */
    expect(addedBlocks('One.\n\nTwo.\n\nThree.', 'One.\n\nThree.')).toEqual([]);
  });

  it('labels an added block on its first line that a label can go before, past a heading, a table or a fence, and after a task box', () => {
    const before = 'Retry the sync job.';
    const spot = (after: string) => addedBlocks(before, before + after).map(block => block.spot);
    expect(spot('\n\n## Review notes\n\nThe API retries twice.')).toEqual([{ line: 'The API retries twice.', occurrence: 0, place: 'line' }]);
    expect(spot('\n\n| a | b |\n| - | - |\n\n- Keep the timeout.')).toEqual([{ line: '- Keep the timeout.', occurrence: 0, place: 'line' }]);
    expect(spot('\n\n```\nretry()\n```\n\nIt waits a second.')).toEqual([{ line: 'It waits a second.', occurrence: 0, place: 'line' }]);
    expect(spot('\n\n- [ ] Check it\n- [x] Keep the timeout.')).toEqual([{ line: '- [ ] Check it', occurrence: 0, place: 'line' }]);
    const after = before + '\n\n## Review notes\n\nThe API retries twice.';
    const labeled = labelBlocks(after, addedBlocks(before, after).map(block => ({ ...block.spot, label: 'Build, 2 h ago:' })));
    expect(labeled.split('\n')).toEqual(['Retry the sync job.', '', '## Review notes', '', '**Build, 2 h ago:** The API retries twice.']);
  });

  /* A table, a code block or a heading has no line a label can go before.
     Its label goes on a blank line where it stands as a paragraph of its
     own: one under a heading, a rule, a closed fence or the description's
     start. Under a paragraph, a list or a quote, the label would run on
     into it, so a table takes its label in its first cell instead. */
  it('labels a block with no line that takes a label on the blank line above it, else in its first table cell', () => {
    const labelOf = (before: string, after: string) => {
      const blocks = addedBlocks(before, after);
      const labels = blocks.map(block => ({ ...block.spot, label: 'Review, 2 min ago:' }));
      return { blocks, labeled: labelBlocks(after, labels), lines: blockLabelLines(after, labels) };
    };
    const table = '| Check | Result |\n| - | - |\n| Unit tests | Pass |';
    /* Under a heading of its own. */
    const checks = labelOf('Retry the sync job.', 'Retry the sync job.\n\n## Checks\n\n' + table);
    expect(checks.blocks).toEqual([{ quote: '## Checks', spot: { line: '| Check | Result |', occurrence: 0, place: 'above' } }]);
    expect(checks.labeled.split('\n')).toEqual(['Retry the sync job.', '', '## Checks', '**Review, 2 min ago:**', ...table.split('\n')]);
    /* Under a heading the description ends with. */
    const headed = labelOf('## Checks', '## Checks\n\n' + table);
    expect(headed.labeled.split('\n')).toEqual(['## Checks', '**Review, 2 min ago:**', ...table.split('\n')]);
    /* Under a closed fence, a code block. */
    const fenced = labelOf('```\nlog\n```', '```\nlog\n```\n\n```\nretry()\n```');
    expect(fenced.blocks[0].spot).toEqual({ line: '```', occurrence: 2, place: 'above' });
    expect(fenced.labeled.split('\n')).toEqual(['```', 'log', '```', '**Review, 2 min ago:**', '```', 'retry()', '```']);
    /* At the description's start, a first version that is only a table. */
    expect(labelOf('', table).labeled.split('\n')[0]).toBe('| **Review, 2 min ago:** Check | Result |');
    /* Under a paragraph or a list item, a table takes the label in its first cell. */
    for (const head of ['Retry the sync job.', '- Keep the timeout.', '> Quoted.']) {
      const cell = labelOf(head, head + '\n\n' + table);
      expect(cell.blocks).toEqual([{ quote: '| Check | Result |', spot: { line: '| Check | Result |', occurrence: 0, place: 'cell' } }]);
      expect(cell.labeled.split('\n')).toEqual([head, '', '| **Review, 2 min ago:** Check | Result |', '| - | - |', '| Unit tests | Pass |']);
    }
    /* Under a paragraph or a list item, a code block or a lone heading has no place for a label in the
       Markdown, so the reader draws it before the block's first line, and the Markdown keeps its words.
       Activity quotes a code block's first line of code. */
    for (const head of ['Retry the sync job.', '- Keep the timeout.']) {
      const code = labelOf(head, head + '\n\n```\nretry()\n```');
      expect(code.blocks).toEqual([{ quote: 'retry()', spot: { line: '```', occurrence: 0, place: 'block' } }]);
      expect(code.labeled).toBe(head + '\n\n```\nretry()\n```');
      expect(code.lines).toEqual(new Map([[3, 'Review, 2 min ago:']]));
      const heading = labelOf(head, head + '\n\n## Only');
      expect(heading.blocks).toEqual([{ quote: '## Only', spot: { line: '## Only', occurrence: 0, place: 'block' } }]);
      expect(heading.labeled).toBe(head + '\n\n## Only');
      expect(heading.lines).toEqual(new Map([[3, 'Review, 2 min ago:']]));
    }
    /* The spot that comes first in the block wins between the blank line above a line and a table's first cell. */
    const tableFirst = 'Retry the sync job.\n\n' + table + '\n\n## X\n\n```\ncode\n```';
    const first = labelOf('Retry the sync job.', tableFirst);
    expect(first.blocks[0].spot).toEqual({ line: '| Check | Result |', occurrence: 0, place: 'cell' });
    expect(first.labeled.split('\n')).toEqual(tableFirst.replace('| Check', '| **Review, 2 min ago:** Check').split('\n'));
    expect(first.lines.size).toBe(0);
  });

  /* A line under the label that a paragraph takes in would join the label:
     indented code runs on, and a `---` underline turns the label into a
     heading. */
  it('keeps a label off the blank line above indented code or a heading underline', () => {
    const before = '## Log';
    expect(addedBlocks(before, before + '\n\n    retry()').map(block => block.spot)).toEqual([{ line: 'retry()', occurrence: 0, place: 'block' }]);
    expect(addedBlocks(before, before + '\n\n---').map(block => block.spot)).toEqual([{ line: '---', occurrence: 0, place: 'block' }]);
  });

  it("quotes an added line as its words, without Markdown marks or the label the entry already says", () => {
    expect(plainLine('- **Build, 12 min ago:** The API client already has a `timeout` setting.'))
      .toBe('The API client already has a timeout setting.');
    expect(plainLine('## Keep *every* retry')).toBe('Keep every retry');
    expect(plainLine('- [ ] Check it')).toBe('Check it');
    expect(plainLine('1. [x] **Build, 12 min ago:** Done it')).toBe('Done it');
    expect(plainLine('Plain words stay.')).toBe('Plain words stay.');
  });
});

describe('the ticket', () => {
  const linear = { provider: 'linear' as const, ref: 'NW-128', url: 'https://linear.app/northwind/issue/NW-128' };
  const issue = { provider: 'github' as const, ref: 'northwind/app#7', url: 'https://github.com/northwind/app/issues/7' };
  const pr = { provider: 'github' as const, ref: 'northwind/app#2', url: 'https://github.com/northwind/app/pull/2' };

  it('is the first Linear source, else the first GitHub issue, and never a pull request', () => {
    expect(ticketSource({ sources: [pr, issue, linear] })).toBe(linear);
    expect(ticketSource({ sources: [pr, issue] })).toBe(issue);
    expect(ticketSource({ sources: [pr] })).toBeUndefined();
    expect(ticketSource({ sources: [] })).toBeUndefined();
  });
});

const at = (minutes: number) => minutesAgo(minutes);
function event(seq: number, kind: string, sessionId: string, minutes: number, data: Record<string, unknown> = {},
  harness: string | null = 'claude_code'): WorkItemEvent {
  return { seq, kind, at: at(minutes), session_id: sessionId, work_item_id: ID, harness, source: 'launcher', data };
}
function launching(seq: number, sessionId: string, minutes: number, name: string, pick: Record<string, unknown> = {},
  harness = 'claude_code'): WorkItemEvent {
  return event(seq, 'session.launching', sessionId, minutes, { name, flow_agent: name.toLowerCase(), mode: 'manual', ...pick }, harness);
}
/* A Stop's `stop.requested` event, as claim_stop in cowork-server's
   stop_commands.py writes it for the window's Stop: from the window, with the
   attempt's id. */
function stopRequested(seq: number, sessionId: string, minutes: number, attempt: string, source: 'window' | 'sidecar' = 'window'): WorkItemEvent {
  return { ...event(seq, 'stop.requested', sessionId, minutes, { attempt_id: attempt, how: 'now', interrupt_pending: false }), source };
}
/* A `stopped` event as cowork-server's stop_commands and session_stops write
   it: from the window when the Stop took at once, from the sidecar when the
   sidecar held the Stop until the turn ended, with its attempt's id. */
function stopped(seq: number, sessionId: string, minutes: number, source: 'window' | 'sidecar' = 'window', attempt = 'a' + seq): WorkItemEvent {
  return { ...event(seq, 'stopped', sessionId, minutes, { attempt_id: attempt, how: 'now', wrote_note: false }), source };
}
function ended(seq: number, sessionId: string, minutes: number, reason = 'prompt_input_exit'): WorkItemEvent {
  return event(seq, 'session.ended', sessionId, minutes, { reason });
}
function endedHandoff(seq: number, sessionId: string, minutes: number): WorkItemEvent {
  return event(seq, 'ask.opened', sessionId, minutes, { kind: 'next_agent', handoff: { kind: 'ended', session_id: sessionId } });
}
/* A comment the user wrote on the work item while it was a to-do, as the
   comments route serves it: no page and no writer. */
function todoComment(id: string, minutes: number): WorkItemComment {
  return { id, work_item_id: ID, body: 'Comment ' + id, created_at: at(minutes) };
}
function send(id: string, sessionId: string, minutes: number, notes: TraySendRowNote[] = []): TraySendRow {
  return {
    send_id: id, page_id: 'note', project_id: 'p1', session_id: sessionId, agent_name: 'build-1', state: 'answered', reason: null,
    note_count: notes.length, created_at: at(minutes), updated_at: at(minutes), read_at: null, answered_at: null, resolved_at: null,
    reply: null, answered_version: null, closed: false, notes: [], work_item_id: ID, sent_notes: notes, sent_message: null,
  };
}

/* Agents repeat short status lines, such as "- Tests pass.". */
describe('an append whose lines the description already holds', () => {
  it('is one block, labeled on its own copy of the line, and quoted in Activity', () => {
    const v4 = 'Goal\n\n- Tests pass.';
    const v5 = v4 + '\n\n- Tests pass.';
    const blocks = addedBlocks(v4, v5);
    expect(blocks).toEqual([{ quote: '- Tests pass.', spot: { line: '- Tests pass.', occurrence: 1, place: 'line' } }]);
    expect(labelBlocks(v5, blocks.map(block => ({ ...block.spot, label: 'Review, 1 min ago:' }))))
      .toBe('Goal\n\n- Tests pass.\n\n- **Review, 1 min ago:** Tests pass.');
    const review: PageVersion = { page_id: 'note', version: 5, sha256: 'v5', base_version: 4, actor: { kind: 'session', id: 'build' },
      summary: null, restored_from: null, created_at: minutesAgo(1) };
    const entry = activityEntries(entryOf([], []), [], [{ version: review, blocks }]).find(row => row.type === 'description');
    expect(entry && entry.type === 'description' && entry.added).toBe('- Tests pass.');
  });

  it('stays one block, with one label, around a line the description holds', () => {
    const before = 'Notes\n\n- Tests pass.';
    const after = before + '\n\nBuild changed the retry.\n\n- Tests pass.\n\nAnd the backoff.';
    expect(addedBlocks(before, after).map(block => block.quote)).toEqual(['Build changed the retry.']);
  });
});

describe("the description's block labels", () => {
  const label = (line: string, occurrence = 0, place: LabelPlace = 'line') => ({ line, occurrence, place, label: 'Build, 12 min ago:' });

  it('puts each label in bold at the start of its block, after the list, quote and task marks, on the same line', () => {
    const body = 'Retry the sync job.\n\n- Keep the timeout.\n\n> 1. Log each wait.\n\n  Indented words.\n\n- [ ] Deploy it.';
    const labeled = labelBlocks(body, [label('- Keep the timeout.'), label('> 1. Log each wait.'), label('Indented words.'), label('- [ ] Deploy it.')]);
    expect(labeled.split('\n')).toEqual([
      'Retry the sync job.', '', '- **Build, 12 min ago:** Keep the timeout.', '', '> 1. **Build, 12 min ago:** Log each wait.', '',
      '  **Build, 12 min ago:** Indented words.', '', '- [ ] **Build, 12 min ago:** Deploy it.',
    ]);
    expect(labeled.split('\n')).toHaveLength(body.split('\n').length);
  });

  it("escapes the label's Markdown, so an agent's name reads as its words", () => {
    expect(labelBlocks('Added.', [{ line: 'Added.', occurrence: 0, place: 'line', label: '*Build* [x](y), 2 h ago:' }]))
      .toBe('**\\*Build\\* \\[x\\]\\(y\\), 2 h ago:** Added.');
    expect(labelBlocks('| a | b |', [{ line: '| a | b |', occurrence: 0, place: 'cell', label: 'Build | Review:' }]))
      .toBe('| **Build \\| Review:** a | b |');
  });

  /* Review appends a line Build appended before it: each label goes on its
     own agent's copy, by how many copies come before it. */
  it('labels the copy of a line its spot counts to, each copy with its own label', () => {
    const body = 'Goal\n\n- Tests pass.\n\n- Tests pass.';
    const labeled = labelBlocks(body, [
      { line: '- Tests pass.', occurrence: 1, place: 'line', label: 'Review, 1 min ago:' },
      { line: '- Tests pass.', occurrence: 0, place: 'line', label: 'Build, 5 min ago:' },
    ]);
    expect(labeled.split('\n')).toEqual(['Goal', '', '- **Build, 5 min ago:** Tests pass.', '', '- **Review, 1 min ago:** Tests pass.']);
  });

  it('labels a line once, outside a fenced block, and never a heading, a table, HTML, a lone task box, a rule or code', () => {
    const body = ['```', 'Added.', '```', 'Added.', 'Added.', '## Heading', '| a | b |', '<div>', '[ ] Task', '---', '    Code.'].join('\n');
    const labels = [label('Added.'), label('Added.', 1), label('Added.', 1), ...['## Heading', '| a | b |', '<div>', '[ ] Task', '---', 'Code.'].map(line => label(line))];
    expect(labelBlocks(body, labels).split('\n')).toEqual(
      ['```', 'Added.', '```', '**Build, 12 min ago:** Added.', 'Added.', '## Heading', '| a | b |', '<div>', '[ ] Task', '---', '    Code.']);
    expect(labelBlocks(body, [])).toBe(body);
  });

  /* A user's edit since the version can move what stands above a line, so
     a label goes above it only while it still stands as a paragraph of its
     own there. */
  it('puts a label above its line only where the blank line over it still starts a paragraph of its own', () => {
    const table = '| a | b |\n| - | - |';
    expect(labelBlocks('## Checks\n\n' + table, [label('| a | b |', 0, 'above')])).toBe('## Checks\n**Build, 12 min ago:**\n' + table);
    expect(labelBlocks('Words.\n\n' + table, [label('| a | b |', 0, 'above')])).toBe('Words.\n\n' + table);
    expect(labelBlocks('Words.\n' + table, [label('| a | b |', 0, 'above')])).toBe('Words.\n' + table);
  });
});

/* "Add retry to the sync job" split into parts: Build's own agent, and one
   agent per part, which its go named (part_label). */
describe("a split work item's parts", () => {
  const part = (label: string, fields: Partial<WorkItemPart> = {}): WorkItemPart => ({
    label, behavior: { a: 'Retry the fetch with backoff', b: 'Make the row write safe to repeat', c: 'Log each retry with its wait' }[label] ?? label,
    repository_ids: [], low_hours: 1, high_hours: 2, session_id: null, branch: null, ticket_ref: null, state: 'running', agent_step: null,
    failure: null, ...fields,
  });
  const buildOwn = agent('build', ID, { group: 'working', state: 'working', launched_at: minutesAgo(40),
    pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } });
  const partAgent = (label: string, fields: Partial<InboxAgent> = {}) => agent('build-' + label, ID, {
    part_label: label, launched_at: minutesAgo(30), pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: true, launch_mode: 'own_login' },
    ...fields,
  });
  const partA = partAgent('a', { group: 'working', state: 'working' });
  const partB = partAgent('b', { group: 'ended', state: 'done' });
  const partC = partAgent('c', { group: 'ended', state: 'done', state_since: minutesAgo(5) });

  function split(agents: InboxAgent[], parts: WorkItemPart[], asks: FactoryAsk[] = []): InboxEntry {
    return buildEntries(snapshot({
      work_items: [workItem(12, { title: 'Add retry to the sync job', work_kind: 'feature', flow_step: 'build', agent_step: 'code',
        session_ids: agents.map(row => row.session_id), parts })],
      sessions: agents, open_asks: asks,
    }))[0];
  }

  it("nests each part's agent under Build's own row, never in a group of its own", () => {
    const entry = split([startWork, buildOwn, partA, partB], [part('a', { session_id: 'build-a' }), part('b', { state: 'done' })]);
    const groups = agentGroups(entry, null, []);
    expect(groups.map(group => [group.group, group.rows.map(row => row.agent.session_id)])).toEqual([
      ['working', ['build']],
      ['done', ['start']],
    ]);
    const [buildRow] = groups[0].rows;
    expect(buildRow.parts.map(row => [row.label, row.agent.session_id, row.part?.behavior, row.state.kind])).toEqual([
      ['a', 'build-a', 'Retry the fetch with backoff', 'working'],
      ['b', 'build-b', 'Make the row write safe to repeat', 'done'],
    ]);
    expect(buildRow.parts.every(row => !row.runAgain && row.failure === null)).toBe(true);
    expect(groups[1].rows[0].parts).toEqual([]);
  });

  it("reads a failed part as Stopped with its reason and Run again, and as its agent again once Run again starts it", () => {
    const failed = part('c', { state: 'failed', failure: '2 tests fail on a 503', ticket_ref: 'NW-142' });
    const stopped = agentGroups(split([buildOwn, partA, partC], [part('a'), failed]), null, [])[0].rows[0].parts[1];
    expect(stopped).toMatchObject({ label: 'c', dot: 'stopped', state: { kind: 'stopped' }, time: 'stopped',
      failure: '2 tests fail on a 503', runAgain: true });
    expect(stopped.part?.ticket_ref).toBe('NW-142');
    const again = partAgent('c', { group: 'working', state: 'working' });
    const running = agentGroups(split([buildOwn, partA, again], [part('a'), failed]), null, [])[0].rows[0].parts[1];
    expect(running).toMatchObject({ state: { kind: 'working' }, dot: 'working', time: 'running', failure: null, runAgain: false });
  });

  it("offers Run again on a part's stopped agent while the work item lists none of its parts, as its go named it", () => {
    const stopped = partAgent('c', { group: 'stopped', state: 'stopped' });
    const [row] = agentGroups(split([buildOwn, stopped], []), null, [])[0].rows[0].parts;
    expect(row).toMatchObject({ label: 'c', part: undefined, state: { kind: 'stopped' }, failure: null, runAgain: true });
  });

  it('reads a paused part as Paused, with no reason and no Run again, and a failed one as Stopped with both', () => {
    const paused = partAgent('c', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' });
    const rowOf = (fields: Partial<WorkItemPart>) => agentGroups(split([buildOwn, paused], [part('c', fields)]), null, [])[0].rows[0].parts[0];
    expect(rowOf({})).toMatchObject({ group: 'stopped', state: { kind: 'paused' }, dot: 'paused', time: 'paused', failure: null, runAgain: false });
    expect(rowOf({ state: 'failed', failure: '2 tests fail on a 503' })).toMatchObject({ group: 'stopped', state: { kind: 'stopped' }, dot: 'stopped',
      time: 'stopped', failure: '2 tests fail on a 503', runAgain: true });
  });

  it("leaves a part's agent on its own row when the work item has no agent it can nest under", () => {
    const entry = split([startWork, partA], [part('a', { session_id: 'build-a' })]);
    expect(partParents(entry).size).toBe(0);
    expect(agentGroups(entry, null, []).flatMap(group => group.rows.map(row => row.agent.session_id))).toEqual(['build-a', 'start']);
  });

  it("counts the parts on the Stages card's Build row while it works, and not while it needs you", () => {
    const parts = [part('a'), part('b', { state: 'done' })];
    expect(stageCardRows(split([startWork, buildOwn, partA, partB], parts)).find(row => row.agent === 'build'))
      .toEqual({ agent: 'build', state: 'working', step: 'code', parts: { done: 1, failed: 0, total: 2 } });
    const waiting = { ...buildOwn, group: 'needs_you' as const, state: 'needs_you' as const };
    expect(stageCardRows(split([startWork, waiting, partA, partB], parts)).find(row => row.agent === 'build')?.parts).toBeNull();
  });

  it("lists Build once on Time and cost, with its parts' time and cost, and the shares still add up to 100", () => {
    const cost = (session: string, usd: number, seconds: number, fields: Partial<SessionCost> = {}): SessionCost => ({
      session_id: session, usd_priced: usd, unpriced_requests: 0, usd_list: null, working_seconds: seconds, served_by: [],
      cost_unavailable: false, ...fields });
    const entry = split([startWork, buildOwn, partA, partB, anton], [part('a', { session_id: 'build-a' }), part('b', { state: 'done' })]);
    const summary = costSummary(entry, [cost('start', 620_000, 2280), cost('build', 1_000_000, 600), cost('build-a', 1_500_000, 1200),
      cost('build-b', 600_000, 900, { cost_unavailable: true }), cost('anton', 60_000, 120)]);
    expect(summary.rows.map(row => [row.agent.session_id, row.usd, row.share, row.workSeconds])).toEqual([
      ['build', 2_500_000, 79, 2700], ['start', 620_000, 19, 2280], ['anton', 60_000, 2, 120],
    ]);
    expect(summary.rows.reduce((sum, row) => sum + (row.share ?? 0), 0)).toBe(100);
    expect(summary.usd).toBe(3_180_000);
    expect(summary.workSeconds).toBe(5100);
  });

  it('shows a work item with no parts as before: no nested rows, Stages with no count, one cost row per agent', () => {
    const entry = entryOf([startWork, build, anton]);
    expect(agentGroups(entry, null, []).flatMap(group => group.rows).every(row => row.parts.length === 0)).toBe(true);
    expect(stageCardRows(entry).every(row => row.parts === null)).toBe(true);
    expect(costSummary(entry, []).rows.map(row => row.agent.session_id)).toEqual(['start', 'build', 'anton']);
  });

  it("gives a part's agent its part's step, and never the work item's own, which Build's own agent reads", () => {
    const entry = split([buildOwn, partA, partB], [part('a', { session_id: 'build-a', agent_step: 'test' }), part('b')]);
    expect(agentStep(entry.item, entry.agents, partA)).toBe('test');
    expect(agentStep(entry.item, entry.agents, partB)).toBeNull();
    expect(agentStep(entry.item, entry.agents, buildOwn)).toBe('code');
    expect(newestAgentOfStep(entry.item, entry.agents)).toBe(entry.agents.find(row => row.session_id === 'build'));
  });
});
