import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PageSummary } from '../library/pages';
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
  return { agent: agentRow, dot: 'working', step: null, asks: 0, time: 'running', findings: [], ...fields };
}

function finding(id: string, title: string): PageSummary {
  return { page_id: id, project_id: 'p1', project_name: 'general', kind: 'findings', title, path: id + '.md',
    writer_session_id: 'build', writer_flow_agent: null, work_item_id: ID, work_item_title: null, head_version: 1,
    updated_at: minutesAgo(30), read_at: null, asked: null, trashed_at: null, file_missing: false };
}

const build = agent('build', ID, { group: 'needs_you', state: 'needs_you', state_since: minutesAgo(2),
  pick: { model: 'claude-opus-5-5', effort: 'xhigh', ultracode: true } });
const codex = agent('codex', ID, { name: 'Review', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access', group: 'working',
  pick: { model: 'gpt-5.5', effort: 'high' } });
const anton = agent('anton', ID, { name: 'Answer', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle', pick: { model: 'claude-sonnet-5-5', effort: 'high' } });

const GROUPS: AgentGroupView[] = [
  { group: 'needs_you', dot: 'needs_you', rows: [row(build, { dot: 'needs_you', step: 'plan', asks: 1, time: 'waiting',
    findings: [finding('f2', 'Where the sync job retries'), finding('f1', 'Timeouts in the API client')] })] },
  { group: 'working', dot: 'working', rows: [row(codex)] },
  { group: 'idle', dot: 'idle', rows: [row(anton, { dot: 'idle', time: 'idle' })] },
];

function renderAgents(onOpenAgent = vi.fn(), onOpenFinding = vi.fn()) {
  render(<WorkItemAgents groups={GROUPS} models={undefined} onOpenAgent={onOpenAgent} onOpenFinding={onOpenFinding} />);
  return { onOpenAgent, onOpenFinding };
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
    const { container } = render(<WorkItemAgents groups={[]} models={undefined} onOpenAgent={vi.fn()} onOpenFinding={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('puts a group bar over each state, in order, with its count', () => {
    renderAgents();
    expect(screen.getAllByRole('button', { expanded: true }).map(bar => bar.querySelector('.factory-group-bar__name')?.textContent))
      .toEqual(['Needs you', 'Working', 'Idle']);
  });

  it("shows each agent's step and its chips by harness: Ultracode for Claude Code, access for Codex, no effort for Anton", () => {
    renderAgents();
    const buildRow = screen.getByRole('button', { name: /^Build · Plan · / });
    expect(buildRow.querySelector('.factory-row__context')).toHaveTextContent('Plan');
    expect(Array.from(buildRow.querySelectorAll('.factory-chip'), chip => chip.textContent))
      .toEqual(['Claude Code · Opus 5.5', 'XhighEffort: Xhigh, 4 of 5', 'Ultracode', '1 ask']);
    const codexRow = screen.getByRole('button', { name: /^Review · / });
    expect(within(codexRow).getByText('Full access')).toBeVisible();
    expect(within(codexRow).queryByText('Ultracode')).toBeNull();
    const antonRow = screen.getByRole('button', { name: /^Answer · / });
    expect(antonRow.querySelectorAll('.factory-chip')).toHaveLength(1);
    expect(buildRow.querySelector('.factory-time .sr-only')?.textContent).toMatch(/^Waiting /);
  });

  it('nests the findings under their writer in the order given, on the tree line', () => {
    renderAgents();
    const rows = Array.from(document.querySelectorAll('.factory-row'), node => node.getAttribute('aria-label'));
    expect(rows).toEqual([
      'Build · Plan · Claude Code · Opus 5.5 · Xhigh · Ultracode · 1 ask · Waiting 2 min', 'Where the sync job retries', 'Timeouts in the API client',
      'Review · Codex · GPT-5.5 · High · Full access · Running 31 min', 'Answer · Anton · Sonnet 5.5 · Idle 31 min',
    ]);
    expect(screen.getByRole('button', { name: 'Where the sync job retries' })).toHaveClass('factory-wi-finding');
  });

  /* The dense row's line (.factory-row__line in parts.css) holds the flex
     layout, so a finding's parts sit in it, past the tree line, or its title
     and time fall to separate lines. */
  it("lays a finding's icon, title and time out in one dense row line, indented past the tree line", () => {
    renderAgents();
    const finding = screen.getByRole('button', { name: 'Where the sync job retries' });
    const line = finding.querySelector(':scope > .factory-row__line');
    expect(line).not.toBeNull();
    expect(finding.children).toHaveLength(1);
    expect(Array.from(line?.children ?? [], child => child.getAttribute('class'))).toEqual([
      expect.stringContaining('factory-wi-finding__icon'), 'factory-row__context factory-wi-finding__title', 'factory-row__time',
    ]);
    const css = readFileSync(join(__dirname, 'work-item-page.css'), 'utf8');
    const start = css.indexOf('\n.factory-wi-finding > .factory-row__line {');
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(start, css.indexOf('\n}', start))).toContain('padding-left: 48px;');
  });

  it('opens an agent or a finding in this pane, and in the other pane with ⌘ or from the keyboard with Ctrl', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { onOpenAgent, onOpenFinding } = renderAgents();
    await user.click(screen.getByRole('button', { name: /^Build · Plan · / }));
    expect(onOpenAgent).toHaveBeenLastCalledWith(build, false);
    await user.keyboard('{Meta>}');
    await user.click(screen.getByRole('button', { name: 'Timeouts in the API client' }));
    await user.keyboard('{/Meta}');
    expect(onOpenFinding).toHaveBeenLastCalledWith(expect.objectContaining({ page_id: 'f1' }), true);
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
    expect(screen.queryByRole('button', { name: /^Build · Plan · / })).toBeNull();
  });
});
