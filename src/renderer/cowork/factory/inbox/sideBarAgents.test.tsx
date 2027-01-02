import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onOpenFactoryAgentPage } from '../agent/agentPage';
import { sessionOf } from '../subSessions/sessionFixtures';
import { agent, ask, minutesAgo, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, everyAsk, type InboxAgent, type InboxEntry, type InboxSnapshot } from './inboxModel';
import { SessionLine, SideBarAgentRow } from './SideBarAgentRow';
import { pauseOf, sideBarAgents, workingSessions } from './sideBarAgents';
import type { FactoryInbox } from './useFactoryInbox';

const ID = workItemUuid(1);
const build = agent('build', ID, { group: 'working', state: 'working' });
const permission = (sessionId: string) => ask(`ask-${sessionId}`, {
  work_item_id: sessionId === 'coord' ? null : ID, session_id: sessionId, opened_at: minutesAgo(2),
});
function store(sessions: InboxAgent[], asks: ReturnType<typeof ask>[] = [], item = {}): InboxSnapshot {
  return snapshot({ work_items: [workItem(1, { title: 'Add retry to the sync job', state: 'in_progress', ...item })], sessions, open_asks: asks });
}
const rowsOf = (value: InboxSnapshot) => sideBarAgents(value, buildEntries(value, NOW)).map(row => [row.group, row.agent?.session_id, row.ask?.ask_id ?? null]);

afterEach(() => vi.restoreAllMocks());

describe("a session's work item", () => {
  it.each([
    ['a permission it asks for', [sessionOf('build', ID, [1], { group: 'needs_you', state: 'needs_you' })], [permission('s1')]],
    ['a prompt in its terminal', [sessionOf('build', ID, [1], { group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust' })], []],
  ])('stays In progress with %s, which its own Needs you row shows', (_, sessions, asks) => {
    const value = store([build, ...sessions], asks);
    const [entry] = buildEntries(value, NOW);
    expect([entry.standing, entry.asks, entry.wait, entry.prompt]).toEqual(['in_progress', [], null, null]);
    expect(everyAsk(entry)).toEqual(entry.sessions[0].asks);
    expect(rowsOf(value)).toEqual([['needs_you', 's1', asks[0]?.ask_id ?? null]]);
    expect(workingSessions(entry)).toEqual([]);
  });

  it("still stands in Needs you for its own agent's ask", () => {
    const [entry] = buildEntries(store([{ ...build, group: 'needs_you', state: 'needs_you' }, sessionOf('build', ID, [1])], [permission('build')]), NOW);
    expect(entry.standing).toBe('needs_you');
    expect(workingSessions(entry).map(row => row.session_id)).toEqual(['s1']);
  });

  it("takes its session's row with it when it is reminded later", () => {
    const value = store([build, sessionOf('build', ID, [1], { group: 'needs_you', state: 'needs_you' })], [permission('s1')],
      { snoozed_until: new Date(NOW + 3_600_000).toISOString() });
    expect(rowsOf(value)).toEqual([]);
  });
});

describe("the pause a work item's own row shows", () => {
  const stopping = agent('build', ID, { group: 'working', state: 'stopping', line_code: 'stopping_turn' });
  const paused = agent('build', ID, { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' });
  const at = { flow_step: 'build', agent_step: 'code', session_ids: ['build'] } as const;
  const entryFor = (row: InboxAgent, item = {}, asks: ReturnType<typeof ask>[] = []) => buildEntries(store([row], asks, { ...at, ...item }), NOW)[0];

  it("is its current agent's: Pausing, then Paused, and none while it works or after a Stop", () => {
    expect([stopping, paused, build, { ...paused, line_code: 'stopped' as const }].map(row => pauseOf(entryFor(row)))).toEqual(['pausing', 'paused', null, null]);
  });

  it('is none while the work item waits on the user, once its stage is signed off or it closed, and while its next agent starts', () => {
    expect(pauseOf(entryFor({ ...stopping, group: 'needs_you', state: 'needs_you', line_code: 'stop_wrap_up_waits_ask' }, {}, [permission('build')]))).toBeNull();
    expect(pauseOf(entryFor(paused, { done_stage_session: 'build' }))).toBeNull();
    expect(pauseOf(entryFor(stopping, { state: 'done' }))).toBeNull();
    const start = { id: 's', agent: 'build', stage: 'checking', since: minutesAgo(0), asked: false, end: null, answers: [] } as unknown as InboxEntry['start'];
    expect(pauseOf({ ...entryFor(paused), start })).toBeNull();
  });

  it('is none for a work item with no agent yet', () => {
    expect(pauseOf(buildEntries(store([], [], { flow_step: null, agent_step: null }), NOW)[0])).toBeNull();
  });
});

describe("the coordinator's row", () => {
  const coordinator = (fields: Partial<InboxAgent>) => agent('coord', null, { name: 'Coordinator', flow_agent: 'coordinator', ...fields });

  it('stands in Needs you while it asks, in In progress while it works, and nowhere at rest', () => {
    expect(rowsOf(store([coordinator({ group: 'needs_you', state: 'needs_you' })], [permission('coord')]))).toEqual([['needs_you', 'coord', 'ask-coord']]);
    expect(rowsOf(store([coordinator({ group: 'working', state: 'working' })]))).toEqual([['in_progress', 'coord', null]]);
    expect(rowsOf(store([coordinator({ group: 'idle', state: 'idle' })]))).toEqual([]);
  });
});

describe('the rows', () => {
  const inbox = { listSnapshot: null, showNotification: vi.fn() } as unknown as FactoryInbox;

  it("names the session and its work item, says what it asks, and opens the session's page", async () => {
    const value = store([build, sessionOf('build', ID, [1], { group: 'needs_you', state: 'needs_you' })], [permission('s1')]);
    const [row] = sideBarAgents(value, buildEntries(value, NOW));
    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    render(<ul><SideBarAgentRow row={row} now={NOW} current={false} inbox={inbox} projectName={() => 'general'} /></ul>);
    const button = within(screen.getByRole('listitem')).getByRole('button');
    expect(button).toHaveTextContent('Session 1 · Add retry to the sync job');
    expect(within(button).getByText('Asks for your permission')).toHaveClass('text-accent-2', 'dark:text-cyan-300');
    await userEvent.click(button);
    expect(opened).toHaveBeenCalledWith('s1');
    stop();
  });

  it("opens the coordinator's Chat from its row", async () => {
    const value = store([agent('coord', null, { flow_agent: 'coordinator', group: 'working', state: 'working', project_id: 'p1' })]);
    const [row] = sideBarAgents(value, []);
    render(<ul><SideBarAgentRow row={row} now={NOW} current={false} inbox={inbox} projectName={() => 'general'} /></ul>);
    const button = screen.getByRole('button');
    expect(button).toHaveTextContent('Coordinator · general');
    await userEvent.click(button);
    expect(inbox.showNotification).toHaveBeenCalledWith({ kind: 'coordinator', projectId: 'p1', section: 'chat' });
  });

  it.each([
    ['Working', 'working', { state: 'working' as const }],
    ['Pausing', 'pausing', { state: 'stopping' as const, line_code: 'stopping_turn' as const }],
  ])("reads %s on a coordinator's row and draws that dot, and on a session's line", (word, dot, fields) => {
    const coordinator = agent('coord', null, { flow_agent: 'coordinator', group: 'working', project_id: 'p1', ...fields });
    const [row] = sideBarAgents(store([coordinator]), []);
    const { container } = render(<><SideBarAgentRow row={row} now={NOW} current={false} inbox={inbox} projectName={() => 'general'} />
      <SessionLine agent={sessionOf('build', ID, [1], { group: 'working', ...fields })} now={NOW} current={false} /></>);
    expect(container.querySelector('.factory-progress-label')).toHaveTextContent(new RegExp(`^${word}$`));
    expect([...container.querySelectorAll('.factory-dot')].map(mark => mark.getAttribute('data-state'))).toEqual([dot, dot]);
  });

  /* The line shows no state in words, so its mark says the one that isn't Working. */
  it.each([
    ['names the mark of a session that pauses', /^Pausing\s*Session 1\b/, { state: 'stopping' as const, line_code: 'stopping_turn' as const }],
    ['names no mark of a working session', /^Session 1\b/, { state: 'working' as const }],
  ])('%s to a screen reader', (_name, words, fields) => {
    render(<SessionLine agent={sessionOf('build', ID, [1], { group: 'working', ...fields })} now={NOW} current={false} />);
    expect(screen.getByRole('button')).toHaveAccessibleName(words);
  });

  it('draws a working session as one line', () => {
    render(<SessionLine agent={sessionOf('build', ID, [1])} now={NOW} current />);
    expect(screen.getByRole('button', { current: 'page' })).toHaveTextContent('Session 1');
  });
});
