import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import i18n from '../../../lib/i18n';
import { agent, minutesAgo, NOW, workItemUuid } from './inboxFixtures';
import type { InboxAgent } from './inboxModel';
import { agentTone, WorkItemAgents } from './WorkItemAgents';
import type { AgentGroupView, AgentRowView } from './workItemView';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

const ID = workItemUuid(12);

function row(agentRow: InboxAgent, fields: Partial<AgentRowView> = {}): AgentRowView {
  return { agent: agentRow, dot: 'working', state: { kind: 'working' }, asks: 0, time: 'running', ...fields };
}

const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', state_since: minutesAgo(2),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true, launch_mode: 'own_login' } });
const codex = agent('codex', ID, { name: 'Review', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access', group: 'working',
  pick: { model: 'gpt-5.5', effort: 'high' } });
const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle', pick: { model: 'claude-sonnet-5-5', effort: 'high' } });

const GROUPS: AgentGroupView[] = [
  { group: 'needs_you', dot: 'needs_you', rows: [row(build, { dot: 'needs_you', state: { kind: 'waiting' }, asks: 1, time: 'waiting' })] },
  { group: 'working', dot: 'working', rows: [row(codex)] },
  { group: 'idle', dot: 'idle', rows: [row(anton, { dot: 'idle', state: { kind: 'idle' }, time: 'idle' })] },
];

function renderAgents(onOpenAgent = vi.fn(), groups = GROUPS) {
  render(<WorkItemAgents groups={groups} models={undefined} onOpenAgent={onOpenAgent} />);
  return { onOpenAgent };
}

describe("the work item page's agents", () => {
  it.each([
    ['needs_you', 'needs_you', 'warning'],
    ['done', 'ended', 'success'],
    ['working', 'working', 'accent'],
    ['idle', 'idle', 'muted'],
    ['failed', 'ended', 'danger'],
  ] as const)('keeps the %s state with the %s group in the %s tone for the sidebar', (state, group, tone) => {
    expect(agentTone({ state, group })).toBe(tone);
  });

  it('draws nothing for a work item with no agents', () => {
    const { container } = render(<WorkItemAgents groups={[]} models={undefined} onOpenAgent={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('puts a group bar over each state, in order, with its count', () => {
    renderAgents();
    expect(screen.getAllByRole('button', { expanded: true }).map(bar => bar.querySelector('.factory-group-bar__name')?.textContent))
      .toEqual(['Needs you', 'Working', 'Idle']);
  });

  it("shows each agent's state in words in place of its step, and its chips by harness: Ultracode for Claude Code, access for Codex, no effort for Anton", () => {
    renderAgents();
    const buildRow = screen.getByRole('button', { name: /^Build · .* · Waiting on you · / });
    expect(buildRow.querySelector('.factory-row__context')).toBeEmptyDOMElement();
    expect(buildRow).not.toHaveTextContent('Build plan');
    expect(Array.from(buildRow.querySelectorAll('.factory-chip'), chip => chip.textContent))
      .toEqual(['Claude · your sign-in · Opus 5.5', 'XhighEffort: Xhigh, 4 of 5', 'Ultracode', '1 ask']);
    const codexRow = screen.getByRole('button', { name: /^Review · .* · Working · / });
    expect(within(codexRow).getByText('Full access')).toBeVisible();
    expect(within(codexRow).queryByText('Ultracode')).toBeNull();
    const antonRow = screen.getByRole('button', { name: /^Answer · .* · Idle · / });
    expect(antonRow.querySelectorAll('.factory-chip')).toHaveLength(1);
    expect(buildRow.querySelector('.factory-time .sr-only')?.textContent).toMatch(/^Waiting /);
  });

  it("lists one row per agent, named in the row's order: the agent, its chips' words, its state and its time", () => {
    renderAgents();
    expect(Array.from(document.querySelectorAll('.factory-row'), node => node.getAttribute('aria-label'))).toEqual([
      'Build · Claude · your sign-in · Opus 5.5 · Xhigh · Ultracode · 1 ask · Waiting on you · Waiting 2 min',
      'Review · Codex · MindsHub · GPT-5.5 · High · Full access · Working · Running 31 min', 'Answer · Anton · Sonnet 5.5 · Idle · Idle 31 min',
    ]);
  });

  /* The state sits in the slot before the time column, so it starts at the
     same place on every row, after the chips. */
  it.each([
    [{ kind: 'waiting' }, 'Waiting on you'],
    [{ kind: 'waiting_elsewhere' }, 'Waiting'],
    [{ kind: 'working' }, 'Working'],
    [{ kind: 'signed_off', at: minutesAgo(25) }, 'Signed off today, ' + new Date(Date.parse(minutesAgo(25))).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' })],
    [{ kind: 'idle' }, 'Idle'],
    [{ kind: 'done' }, 'Ended'],
    [{ kind: 'stopped' }, 'Stopped'],
    [{ kind: 'failed' }, 'Failed'],
    [{ kind: 'unknown' }, ''],
  ] as const)('reads %o as "%s" in the state column before the time', (state, words) => {
    renderAgents(vi.fn(), [{ group: 'idle', dot: 'idle', rows: [row(anton, { dot: 'idle', state, time: 'idle' })] }]);
    const line = document.querySelector('.factory-wi-agent > .factory-row__line') as HTMLElement;
    const column = line.querySelector('.factory-wi-agent__state') as HTMLElement;
    expect(column).toHaveTextContent(new RegExp('^' + words + '$'));
    expect(column.parentElement?.nextElementSibling).toHaveClass('factory-row__time');
    expect(line.querySelector('.factory-row__chips')?.compareDocumentPosition(column)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(column.getAttribute('data-state')).toBe(state.kind);
  });

  /* The row and the agent page's Sign-off step read one message, so they
     can't word the same sign-off two ways. */
  it("words a signed-off row with the agent page's Sign-off step message", () => {
    const english = i18n.getResource('en', 'factory', 'agent.signOffStep.signedOff');
    i18n.addResource('en', 'factory', 'agent.signOffStep.signedOff', 'Probe {time}');
    onTestFinished(() => { i18n.addResource('en', 'factory', 'agent.signOffStep.signedOff', english); });
    const at = minutesAgo(25);
    renderAgents(vi.fn(), [{ group: 'ended', dot: 'done', rows: [row(build, { dot: 'done', state: { kind: 'signed_off', at }, time: 'done' })] }]);
    expect(document.querySelector('.factory-wi-agent__state'))
      .toHaveTextContent('Probe today, ' + new Date(Date.parse(at)).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' }));
  });

  it('gives a sign-off its whole words and full date and time on hover, and the warning ink to a row that waits', () => {
    const at = minutesAgo(25);
    renderAgents(vi.fn(), [{ group: 'ended', dot: 'done', rows: [row(build, { dot: 'done', state: { kind: 'signed_off', at }, time: 'done' })] }]);
    const clock = new Date(at).toLocaleTimeString('en', { hour: 'numeric', minute: '2-digit' });
    expect(document.querySelector('.factory-wi-agent__state')).toHaveAttribute('title',
      `Signed off today, ${clock}\n${new Date(at).toLocaleString('en', { dateStyle: 'full', timeStyle: 'short' })}`);
    /* Any other state keeps its whole words on hover, which a long
       translation cuts in the 168px column. */
    renderAgents(vi.fn(), [{ group: 'needs_you', dot: 'needs_you', rows: [row(anton, { state: { kind: 'waiting' } })] }]);
    expect(document.querySelectorAll('.factory-wi-agent__state')[1]).toHaveAttribute('title', 'Waiting on you');
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const rule = (selector: string) => {
      const start = css.indexOf('\n' + selector + ' {');
      expect(start).toBeGreaterThan(-1);
      return css.slice(start, css.indexOf('\n}', start));
    };
    expect(rule('.factory-wi-agent__state')).toContain('width: 168px;');
    expect(rule('.factory-wi-agent__state[data-state="waiting"]')).toContain('color: var(--warning-text);');
  });

  /* NOW is Friday 4 December 2026 at noon. */
  it("shows an ended agent's day as dayLabel writes it, and every row's full date and time on hover", () => {
    const start = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done', state_since: minutesAgo(26 * 60) });
    const ended: AgentGroupView = { group: 'ended', dot: 'done', rows: [row(start, { dot: 'done', state: { kind: 'done' }, time: 'done' })] };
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

  it('opens an agent in this pane, and in the other pane with ⌘ or from the keyboard with Ctrl', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { onOpenAgent } = renderAgents();
    await user.click(screen.getByRole('button', { name: /^Build · .* · Waiting on you · / }));
    expect(onOpenAgent).toHaveBeenLastCalledWith(build, false);
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: /^Answer · / }));
    await user.keyboard('{/Meta}');
    expect(onOpenAgent).toHaveBeenLastCalledWith(anton, true);
    screen.getByRole('button', { name: /^Review · / }).focus();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onOpenAgent).toHaveBeenLastCalledWith(codex, true);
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
