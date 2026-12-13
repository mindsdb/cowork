import { describe, expect, it } from 'vitest';
import { agentStep } from '../../../../shared/factory-worktree';
import type { PageSummary, PageVersion } from '../library/pages';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxEntry, type SessionCost } from './inboxModel';
import {
  activityEntries, agentGroups, costSummary, creatorAgent, firstAddedLine, inFilter, plainLine, stepRows, ticketSource, wholeCents,
  wholeShares, workItemFindings,
} from './workItemView';

const ID = workItemUuid(12);

/* "Add retry to the sync job": Start work done, Build waiting on its plan
   review, an Anton agent idle. */
const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done',
  launched_at: minutesAgo(80), state_since: minutesAgo(40) });
const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', launched_at: minutesAgo(40), state_since: minutesAgo(2),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } });
const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle',
  launched_at: minutesAgo(10), state_since: minutesAgo(3) });
const planAsk = ask('plan', { kind: 'plan_review', session_id: 'build', work_item_id: ID, opened_at: minutesAgo(2) });

function entryOf(agents: InboxAgent[] = [startWork, build, anton], asks = [planAsk]): InboxEntry {
  return buildEntries(snapshot({
    work_items: [workItem(12, { title: 'Add retry to the sync job', work_kind: 'feature', flow_step: 'build', agent_step: 'plan',
      notes_page_id: 'note', session_ids: agents.map(row => row.session_id) })],
    sessions: agents, open_asks: asks,
  }))[0];
}

function page(id: string, writer: string | null, updatedMinutesAgo: number, fields: Partial<PageSummary> = {}): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title: 'Page ' + id, path: id + '.md',
    writer_session_id: writer, writer_flow_agent: null, work_item_id: ID, work_item_title: 'Add retry to the sync job',
    head_version: 1, updated_at: minutesAgo(updatedMinutesAgo), read_at: null, asked: null, trashed_at: null, purge_at: null,
    file_missing: false, ...fields };
}

describe('the agents grouped by state', () => {
  it('shows one group per state with agents, in the Agents list order, with ended read as Done', () => {
    const groups = agentGroups(entryOf(), [planAsk], []);
    expect(groups.map(group => [group.group, group.dot])).toEqual([['needs_you', 'needs_you'], ['idle', 'idle'], ['ended', 'done']]);
    expect(groups.map(group => group.rows.map(row => row.agent.session_id))).toEqual([['build'], ['anton'], ['start']]);
  });

  it('gives each row its time kind, its step and its open asks', () => {
    const rows = agentGroups(entryOf(), [planAsk, ask('other', { kind: 'rule_proposal', session_id: 'build' })], []).flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.time, row.step, row.asks])).toEqual([
      ['build', 'waiting', 'plan', 1], ['anton', 'idle', null, 0], ['start', 'done', null, 0],
    ]);
  });

  it('times a running, a stopped and a failed agent with their own icons', () => {
    const running = agent('r', ID, { group: 'working', state: 'working' });
    const stopped = agent('s', ID, { group: 'stopped', state: 'stopped' });
    const failed = agent('f', ID, { group: 'stopped', state: 'failed' });
    const rows = agentGroups(entryOf([running, stopped, failed], []), [], []).flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.time, row.dot])).toEqual([
      ['r', 'running', 'working'], ['s', 'stopped', 'stopped'], ['f', 'failed', 'failed'],
    ]);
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

  it("nests each finding under its writer, newest first, and leaves out the description and a page with no writer here", () => {
    const pages = [page('a', 'build', 30), page('b', 'start', 50), page('c', 'build', 5), page('note', 'build', 1, { kind: 'note' }),
      page('d', null, 2), page('other', 'build', 1, { work_item_id: workItemUuid(13) })];
    const findings = workItemFindings(entryOf(), pages);
    expect(findings.map(row => row.page_id)).toEqual(['d', 'c', 'a', 'b']);
    const rows = agentGroups(entryOf(), [], findings).flatMap(group => group.rows);
    expect(rows.map(row => [row.agent.session_id, row.findings.map(finding => finding.page_id)])).toEqual([
      ['build', ['c', 'a']], ['anton', []], ['start', ['b']],
    ]);
  });
});

describe('the Steps card', () => {
  it("reads Done, the current agent's step while it waits on you, and Not started", () => {
    expect(stepRows(entryOf())).toEqual([
      { agent: 'start_work', state: 'done', step: null },
      { agent: 'build', state: 'waiting', step: 'plan' },
      { agent: 'review', state: 'not_started', step: null },
    ]);
  });
});

describe('the Time and cost card', () => {
  const cost = (session: string, usd: number, seconds: number, fields: Partial<SessionCost> = {}): SessionCost => ({
    session_id: session, usd_priced: usd, unpriced_requests: 0, usd_list: null, working_seconds: seconds, served_by: [],
    cost_unavailable: false, ...fields });

  it("adds the agents' costs into the head, and their shares into 100", () => {
    const summary = costSummary([build, startWork, anton], [cost('build', 3_100_000, 1800), cost('start', 620_000, 2280), cost('anton', 60_000, 120)]);
    expect(summary.usd).toBe(3_780_000);
    expect(summary.workSeconds).toBe(4200);
    expect(summary.rows.map(row => [row.usd, row.share])).toEqual([[3_100_000, 82], [620_000, 16], [60_000, 2]]);
    expect(summary.rows.reduce((sum, row) => sum + (row.usd ?? 0), 0)).toBe(summary.usd);
  });

  it('lists the costliest agent first', () => {
    const summary = costSummary([startWork, anton, build], [cost('build', 3_100_000, 1800), cost('start', 620_000, 2280), cost('anton', 60_000, 120)]);
    expect(summary.rows.map(row => row.agent.session_id)).toEqual(['build', 'start', 'anton']);
  });

  it("shows no cost or share for an agent Cowork can't price, and leaves it out of the head", () => {
    const summary = costSummary([build, anton], [cost('build', 1_000_000, 60), cost('anton', 0, 30, { cost_unavailable: true })]);
    expect(summary.usd).toBe(1_000_000);
    expect(summary.rows.map(row => [row.usd, row.share])).toEqual([[1_000_000, 100], [null, null]]);
  });

  it('rounds each cost to cents so the rows add up to the head line', () => {
    const third = agent('third', ID, { name: 'Review', flow_agent: 'review', group: 'idle', state: 'idle' });
    const summary = costSummary([build, startWork, third],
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
      [{ version: version(2, { kind: 'session', id: 'build' }, 12), added: 'The API client already has a timeout.' }]);
    expect(entries.map(row => row.key)).toEqual([
      'ask:plan', 'finding:c', 'launch:anton', 'description:2', 'finish:start', 'launch:build', 'launch:start', 'created',
    ]);
  });

  it('shows only its kind of entry under each filter, and every entry under All', () => {
    const entries = activityEntries(entryOf(), [page('c', 'build', 5)], [{ version: version(2, { kind: 'session', id: 'build' }, 12), added: null }]);
    const kinds = (filter: Parameters<typeof inFilter>[1]) => entries.filter(row => inFilter(row, filter)).map(row => row.type);
    expect(kinds('asks')).toEqual(['ask']);
    expect(kinds('agents')).toEqual(['launch', 'finish', 'launch', 'launch']);
    expect(kinds('findings')).toEqual(['finding']);
    expect(kinds('description')).toEqual(['description']);
    expect(kinds('all')).toHaveLength(entries.length);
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

  it("names the first line a version added that the version before it didn't hold", () => {
    expect(firstAddedLine('Retry the sync job.\n', 'Retry the sync job.\n\n- Build: keep the timeout.\n')).toBe('- Build: keep the timeout.');
    expect(firstAddedLine('Same.', 'Same.')).toBeNull();
  });

  it("quotes an added line as its words, without Markdown marks or the label the entry already says", () => {
    expect(plainLine('- **Build, 12 min ago:** The API client already has a `timeout` setting.'))
      .toBe('The API client already has a timeout setting.');
    expect(plainLine('## Keep *every* retry')).toBe('Keep every retry');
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
