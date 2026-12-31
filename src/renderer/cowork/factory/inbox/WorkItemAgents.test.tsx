import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../lib/i18n';
import type { ResumeResult } from '../../../../shared/factory-launch';
import type { WorkItemPart } from '../workItems';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import { clockTime } from './inboxLabels';
import type { InboxAgent } from './inboxModel';
import { WorkItemAgents } from './WorkItemAgents';
import { sessionOf } from '../subSessions/sessionFixtures';
import type { AgentGroupView, AgentRowView, PartRowView, SessionRowView } from './workItemView';

const { startAgain } = vi.hoisted(() => ({ startAgain: vi.fn<(sessionId: string) => Promise<ResumeResult>>() }));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: { startAgain },
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const ID = workItemUuid(12);

function row(agentRow: InboxAgent, fields: Partial<AgentRowView> = {}): AgentRowView {
  return { agent: agentRow, group: 'working', dot: 'working', state: { kind: 'working' }, asks: 0, time: 'running', parts: [], sessions: [], ...fields };
}

const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', state_since: minutesAgo(2),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } });
const codex = agent('codex', ID, { name: 'Review', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access', group: 'working',
  pick: { model: 'gpt-5.5', effort: 'high' } });
const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle', pick: { model: 'claude-sonnet-5-5', effort: 'high' } });

const GROUPS: AgentGroupView[] = [
  { group: 'needs_you', dot: 'needs_you', rows: [row(build, { dot: 'needs_you', state: { kind: 'needs_you' }, asks: 1, time: 'waiting' })] },
  { group: 'working', dot: 'working', rows: [row(codex)] },
  { group: 'stopped', dot: 'stopped', rows: [row(anton, { dot: 'stopped', state: { kind: 'stopped' }, time: 'stopped' })] },
];

function renderAgents(onOpenAgent = vi.fn(), groups = GROUPS) {
  render(<WorkItemAgents groups={groups} models={undefined} onOpenAgent={onOpenAgent} />);
  return { onOpenAgent };
}

describe("the work item page's agents", () => {
  it('draws nothing for a work item with no agents', () => {
    const { container } = render(<WorkItemAgents groups={[]} models={undefined} onOpenAgent={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('puts a group bar over each state, in order, with its count', () => {
    renderAgents();
    expect(screen.getAllByRole('button', { expanded: true }).map(bar => bar.querySelector('.factory-group-bar__name')?.textContent))
      .toEqual(['Needs you', 'Working', 'Paused or stopped']);
  });

  it("shows each agent's state in words in place of its step, and its chips by harness: Ultracode for Claude Code, access for Codex, no effort for Anton", () => {
    renderAgents();
    const buildRow = screen.getByRole('button', { name: /^Build · .* · Needs you · / });
    expect(buildRow.querySelector('.factory-row__context')).toBeEmptyDOMElement();
    expect(buildRow).not.toHaveTextContent('Build plan');
    expect(Array.from(buildRow.querySelectorAll('.factory-chip'), chip => chip.textContent))
      .toEqual(['Claude · your sign-in · Opus 5.5', 'XhighEffort: Xhigh, 4 of 5', 'Ultracode', '1 ask']);
    const codexRow = screen.getByRole('button', { name: /^Review · .* · Working · / });
    expect(within(codexRow).getByText('Full access')).toBeVisible();
    expect(within(codexRow).queryByText('Ultracode')).toBeNull();
    const antonRow = screen.getByRole('button', { name: /^Answer · .* · Stopped · / });
    expect(antonRow.querySelectorAll('.factory-chip')).toHaveLength(1);
    expect(buildRow.querySelector('.factory-time .sr-only')?.textContent).toMatch(/^Waiting /);
  });

  it("lists one row per agent, named in the row's order: the agent, its chips' words, its state and its time", () => {
    renderAgents();
    expect(Array.from(document.querySelectorAll('.factory-row'), node => node.getAttribute('aria-label'))).toEqual([
      'Build · Claude · your sign-in · Opus 5.5 · Xhigh · Ultracode · 1 ask · Needs you · Waiting 2 min',
      'Review · Codex · MindsHub · GPT-5.5 · High · Full access · Working · Running 31 min', 'Answer · Anton · Sonnet 5.5 · Stopped · Stopped today, ' + clockTime(anton.state_since, 'en'),
    ]);
  });

  /* The state sits in the slot before the time column, so it starts at the
     same place on every row, after the chips. */
  it.each([
    [{ kind: 'needs_you' }, 'Needs you'],
    [{ kind: 'working' }, 'Working'],
    [{ kind: 'signed_off', at: minutesAgo(25) }, 'Signed off today, ' + new Date(Date.parse(minutesAgo(25))).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })],
    [{ kind: 'done' }, 'Done'],
    [{ kind: 'pausing' }, 'Pausing'],
    [{ kind: 'paused' }, 'Paused'],
    [{ kind: 'stopped' }, 'Stopped'],
    [{ kind: 'sent_back' }, 'Sent back'],
    [{ kind: 'unknown' }, ''],
  ] as const)('reads %o as "%s" in the state column before the time', (state, words) => {
    renderAgents(vi.fn(), [{ group: 'stopped', dot: 'stopped', rows: [row(anton, { dot: 'stopped', state, time: 'stopped' })] }]);
    const line = document.querySelector('.factory-wi-agent > .factory-row__line') as HTMLElement;
    const column = line.querySelector('.factory-wi-agent__state') as HTMLElement;
    expect(column).toHaveTextContent(new RegExp('^' + words + '$'));
    expect(column.parentElement?.nextElementSibling).toHaveClass('factory-row__time');
    expect(line.querySelector('.factory-row__chips')?.compareDocumentPosition(column)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(column.getAttribute('data-state')).toBe(state.kind);
  });

  it("draws a paused row's mark and time as a pause", () => {
    renderAgents(vi.fn(), [{ group: 'stopped', dot: 'stopped', rows: [row(anton, { group: 'stopped', dot: 'paused', state: { kind: 'paused' }, time: 'paused' })] }]);
    const paused = screen.getByRole('button', { name: /^Answer · .* · Paused · Paused today, / });
    expect(paused.querySelector('.factory-dot')).toHaveAttribute('data-state', 'paused');
    expect(paused.querySelector('.factory-time svg')).toHaveClass('lucide-factory-pause');
  });

  /* The row and the agent page's Sign-off step read one message, so they
     can't word the same sign-off two ways. */
  it("words a signed-off row with the agent page's Sign-off step message", () => {
    const english = i18n.getResource('en', 'factory', 'agent.signOffStep.signedOff');
    i18n.addResource('en', 'factory', 'agent.signOffStep.signedOff', 'Probe {time}');
    onTestFinished(() => { i18n.addResource('en', 'factory', 'agent.signOffStep.signedOff', english); });
    const at = minutesAgo(25);
    renderAgents(vi.fn(), [{ group: 'done', dot: 'done', rows: [row(build, { dot: 'done', state: { kind: 'signed_off', at }, time: 'done' })] }]);
    expect(document.querySelector('.factory-wi-agent__state'))
      .toHaveTextContent('Probe today, ' + new Date(Date.parse(at)).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }));
  });

  it('gives a sign-off its whole words and full date and time on hover, and the warning ink to a row that waits', () => {
    const at = minutesAgo(25);
    renderAgents(vi.fn(), [{ group: 'done', dot: 'done', rows: [row(build, { dot: 'done', state: { kind: 'signed_off', at }, time: 'done' })] }]);
    const clock = new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    expect(document.querySelector('.factory-wi-agent__state')).toHaveAttribute('title',
      `Signed off today, ${clock}\n${new Date(at).toLocaleString('en', { dateStyle: 'full', timeStyle: 'short' })}`);
    /* Any other state keeps its whole words on hover, which a long
       translation cuts in the 168px column. */
    renderAgents(vi.fn(), [{ group: 'needs_you', dot: 'needs_you', rows: [row(anton, { state: { kind: 'needs_you' } })] }]);
    expect(document.querySelectorAll('.factory-wi-agent__state')[1]).toHaveAttribute('title', 'Needs you');
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf('\n' + selector + ' {');
      expect(start).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('\n}', start));
    };
    expect(rule('.factory-wi-agent__state')).toContain('width: 168px;');
    /* A redo that waits on the user's Start reads in the same ink. */
    expect(rule('.factory-wi-agent__state:is([data-state="needs_you"], [data-state="sent_back"])')).toContain('color: var(--warning-text);');
  });

  /* NOW is Friday 4 December 2026 at noon. */
  it("shows an ended agent's day as dayLabel writes it, and every row's full date and time on hover", () => {
    const start = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done', state_since: minutesAgo(26 * 60) });
    const ended: AgentGroupView = { group: 'done', dot: 'done', rows: [row(start, { dot: 'done', state: { kind: 'done' }, time: 'done' })] };
    renderAgents(vi.fn(), [...GROUPS, ended]);
    const buildTime = screen.getByRole('button', { name: /^Build · / }).querySelector('.factory-time');
    expect(buildTime?.getAttribute('title')).toMatch(/^Friday, December 4, 2026(?:,| at) 11:58\sAM$/);
    const startTime = screen.getByRole('button', { name: /^Plan · / }).querySelector('.factory-time');
    expect(startTime?.querySelector(':scope > span[aria-hidden="true"]')).toHaveTextContent(/^Thu, Dec 3$/);
    expect(startTime?.getAttribute('title')).toMatch(/^Thursday, December 3, 2026(?:,| at) 10:00\sAM$/);
  });

  /* Under 660px of list the chips take a line of their own, under the name. */
  it('moves the chips to a line of their own under 660px of list', () => {
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const start = css.indexOf('@container factory-wi-agents (width < 660px) {');
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('\n}', start));
    expect(block).toContain('.factory-wi-agent .factory-row__chips {\n    flex: 0 0 100%;\n    order: 5;');
    expect(block).toContain('flex-wrap: wrap;');
    expect(css).toContain('container: factory-wi-agents / inline-size;');
  });

  it('opens the selected agent with a click, a modified click or Ctrl+Enter', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { onOpenAgent } = renderAgents();
    await user.click(screen.getByRole('button', { name: /^Build · .* · Needs you · / }));
    expect(onOpenAgent).toHaveBeenLastCalledWith(build);
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: /^Answer · / }));
    await user.keyboard('{/Meta}');
    expect(onOpenAgent).toHaveBeenLastCalledWith(anton);
    screen.getByRole('button', { name: /^Review · / }).focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onOpenAgent).toHaveBeenLastCalledWith(codex);
  });

  it('folds a group from its bar', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderAgents();
    const bar = screen.getAllByRole('button', { expanded: true })[0];
    await user.click(bar);
    expect(bar).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: /^Build · / })).toBeNull();
  });
});

describe("a split Build's parts under its row", () => {
  const part = (label: string, fields: Partial<WorkItemPart> = {}): WorkItemPart => ({
    label, behavior: { a: 'Retry the fetch with backoff', b: 'Make the row write safe to repeat', c: 'Log each retry with its wait' }[label] ?? label,
    repository_ids: [], low_hours: 1, high_hours: 2, session_id: 'build-' + label, branch: null, ticket_ref: null, state: 'running',
    agent_step: null, failure: null, ...fields,
  });
  const partRow = (label: string, fields: Partial<PartRowView> = {}, agentFields: Partial<InboxAgent> = {}): PartRowView => ({
    agent: agent('build-' + label, ID, { part_label: label, launch_seq: 2, state_since: minutesAgo(12),
      pick: { model: 'claude-opus-5-5', effort: 'high', ultracode: true, launch_mode: 'own_login' }, ...agentFields }),
    group: 'working', dot: 'working', state: { kind: 'working' }, asks: 0, time: 'running', label, part: part(label), failure: null, runAgain: false, sessions: [], ...fields,
  });
  const stopped = (ticket: string | null) => partRow('c', {
    group: 'stopped', dot: 'stopped', state: { kind: 'stopped' }, time: 'stopped', failure: '2 tests fail on a 503', runAgain: true,
    part: part('c', { state: 'failed', failure: '2 tests fail on a 503', ticket_ref: ticket }),
  }, { group: 'ended', state: 'done', pick: { model: 'claude-opus-5-5', effort: 'medium', launch_mode: 'own_login' } });
  const split = (parts: PartRowView[]): AgentGroupView[] => [
    { group: 'needs_you', dot: 'needs_you', rows: [row(build, { dot: 'needs_you', state: { kind: 'needs_you' }, time: 'waiting', parts })] },
  ];

  it('nests "Build a" and "Build b" under Build with their lines and effort, and no harness or Ultracode chip', () => {
    renderAgents(vi.fn(), split([
      partRow('a'),
      partRow('b', { dot: 'done', state: { kind: 'done' }, time: 'done' }, { pick: { model: 'claude-opus-5-5', effort: 'medium', launch_mode: 'own_login' } }),
    ]));
    const rows = Array.from(document.querySelectorAll('.factory-row'));
    expect(rows.map(node => node.querySelector('.factory-row__name')?.textContent)).toEqual(['Build', 'Build a', 'Build b']);
    expect(rows.map(node => node.classList.contains('factory-wi-part'))).toEqual([false, true, true]);
    const [, a, b] = rows;
    expect(a.querySelector('.factory-wi-part__line')?.textContent).toBe('Retry the fetch with backoff');
    expect(Array.from(a.querySelectorAll('.factory-chip'), chip => chip.textContent)).toEqual(['HighEffort: High, 3 of 5']);
    expect(Array.from(b.querySelectorAll('.factory-chip'), chip => chip.textContent)).toEqual(['MediumEffort: Medium, 2 of 5']);
    expect(a.querySelector('.factory-wi-part__run-again, .factory-wi-part__failure')).toBeNull();
    expect(b.getAttribute('aria-label')).toBe('Build b · Make the row write safe to repeat · Medium · Done · Done 11:48 AM');
  });

  it("puts a part's sub-issue before its behavior, and its reason and Run again on a line of their own", () => {
    renderAgents(vi.fn(), split([stopped('NW-142')]));
    const c = document.querySelector('.factory-wi-part')!;
    expect(c.querySelector('.factory-wi-part__ticket')?.textContent).toBe('NW-142');
    expect(c.querySelector('.factory-wi-part__line')?.textContent).toBe('NW-142Log each retry with its wait');
    expect(c.querySelector('.factory-wi-part__break')).not.toBeNull();
    expect(c.querySelector('.factory-wi-agent__state')?.textContent).toBe('Stopped');
    expect(c.querySelector('.factory-wi-part__failure')?.textContent).toBe('2 tests fail on a 503');
    expect(c.getAttribute('aria-label')).toMatch(/^Build c · NW-142 · Log each retry with its wait · Medium · Stopped · 2 tests fail on a 503 · /);
  });

  it('keeps the reason on the part\'s line when the part has no sub-issue', () => {
    renderAgents(vi.fn(), split([stopped(null)]));
    const c = document.querySelector('.factory-wi-part')!;
    expect(c.querySelector('.factory-wi-part__break')).toBeNull();
    expect(c.querySelector('.factory-wi-part__failure')?.textContent).toBe('2 tests fail on a 503');
  });

  it("starts the part's agent again from Run again, without opening its page, and keeps the button off until its new launch", async () => {
    startAgain.mockReset().mockResolvedValue({ ok: true });
    const { onOpenAgent } = renderAgents(vi.fn(), split([stopped(null)]));
    const button = screen.getByRole('button', { name: 'Run again' });
    await userEvent.click(button);
    expect(startAgain).toHaveBeenCalledWith('build-c');
    expect(onOpenAgent).not.toHaveBeenCalled();
    expect(button).toBeDisabled();
  });

  it("says why Run again started nothing, beside the button", async () => {
    startAgain.mockReset().mockResolvedValue({ ok: false, reason: 'not_found' });
    renderAgents(vi.fn(), split([stopped(null)]));
    await userEvent.click(screen.getByRole('button', { name: 'Run again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t start this agent.');
    expect(screen.getByRole('button', { name: 'Run again' })).toBeEnabled();
  });

  it('draws the connector from Build down to each part, and the reason in the danger ink', () => {
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const lines = readFileSync(join(__dirname, '../subSessions/session-tree.css'), 'utf8');
    expect(lines).toMatch(/\.factory-nest__elbow \{[^}]*border-left: 1px solid var\(--line-2\);/);
    expect(lines).toMatch(/\.factory-nest__elbow \{[^}]*border-bottom-left-radius: 6px;/);
    /* A part's dot sits 26px past its parent's. */
    expect(css).toMatch(/\.factory-wi-nested > \.factory-row__line \{\s*padding-left: calc\(22px \+ var\(--nest-level\) \* 26px\);/);
    expect(css).toMatch(/\.factory-wi-part__failure,\s*\.factory-wi-part__refusal \{[^}]*color: var\(--danger-text\);/);
    expect(css).toMatch(/\.factory-wi-part__ticket \{[^}]*color: var\(--factory-link-ink\);[^}]*font-family: var\(--font-mono\);/);
  });
});

describe('sessions under their agent', () => {
  it('names the agent a session started from past the fifth level', () => {
    const chain = Array.from({ length: 6 }, (_, at) => sessionOf(at === 0 ? 'codex' : `s${at}`, ID, [at + 1]));
    const sessions = chain.map((session, at): SessionRowView => ({
      ...row(session), depth: at + 1, parent: at === 0 ? codex : chain[at - 1],
    }));
    const { container } = render(<WorkItemAgents groups={[{ group: 'working', dot: 'working', rows: [row(codex, { sessions })] }]}
      models={undefined} onOpenAgent={vi.fn()} />);
    const nested = [...container.querySelectorAll<HTMLElement>('.factory-wi-nested')];
    expect(nested.map(element => element.style.getPropertyValue('--nest-level'))).toEqual(['1', '2', '3', '4', '5', '5']);
    expect(nested[4]).not.toHaveTextContent('Started from');
    expect(nested[5]).toHaveTextContent('Session 6');
    expect(nested[5]).toHaveTextContent('Started from Session 5');
  });
});
