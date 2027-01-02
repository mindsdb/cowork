import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TraySendRow, TraySendState } from '../../../../shared/factory-contract';
import type { QueuedText, SendQueueSnapshot } from '../../../../shared/factory-send-queue';
import { factoryLaunch } from '../../../platform/host';
import type { ArtifactViewerArtifact } from '../../components/artifact';
import { ListGroup } from '../../components/collection';
import { onFactoryAgentPageSelection, onOpenFactoryAgentPage } from '../agent/agentPage';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, NOW } from '../inbox/inboxFixtures';
import { dateTitle, dayLabel } from '../inbox/inboxLabels';
import type { InboxAgent, SessionCost } from '../inbox/inboxModel';
import { OpenTraySendsProvider } from '../library/openTraySends';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { sessionOf } from '../subSessions/sessionFixtures';
import { closeQueuedMenu, openQueuedMenu, pickQueuedAction } from '../../../../../tests/helpers/queuedActions';
import {
  AgentRow, attemptRowId, AttemptRow, changeCardCoordinators, CoordinatorRow, coordinatorsDot, type AgentRowProps, type AttemptRowProps,
} from './AgentRow';
import { agentWork } from '../inbox/stageState';

const cost: SessionCost = {
  session_id: 'n1', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: 3_400_000, working_seconds: 2520,
  served_by: [], cost_unavailable: false,
};

function rowOf(row: InboxAgent, props: Partial<AgentRowProps> = {}) {
  return <ListGroup aria-label="Agents">
    <AgentRow agent={row} work={agentWork(row, null, [])} step={null} attempts={[]} attemptsOpen={false} onToggleAttempts={vi.fn()} listId="agents" cost={undefined}
      showCost={false} ask={undefined} now={NOW} models={undefined} artifacts={[]} onEnd={vi.fn()} onDeleteRecords={vi.fn()} onOpenPage={vi.fn()} onOpenArtifact={vi.fn()} {...props} />
  </ListGroup>;
}

const build = agent('n1', '00000001-0000-4000-8000-000000000001', {
  name: 'build-1', group: 'needs_you', state: 'needs_you', line_code: 'needs_you', state_since: minutesAgo(17),
  pick: { model: 'claude-opus-5-5', effort: 'high', launch_mode: 'own_login' },
});
const review = agent('w1', '00000001-0000-4000-8000-000000000001', {
  name: 'review-1', flow_agent: 'review', harness: 'codex_engine', permission_mode: 'full_access',
  pick: { model: 'gpt-6.1-sol', effort: 'high' },
});
/* An Anton agent whose chat picked an effort, which its row leaves out. */
const answer = agent('a1', '00000001-0000-4000-8000-000000000001', {
  name: 'answer-1', flow_agent: 'answer', harness: 'anton', group: 'idle', state: 'idle', line_code: 'idle',
  state_since: minutesAgo(180), pick: { model: 'claude-sonnet-5-5', effort: 'medium' },
});

/* Base UI's Menu.Popup sets aria-labelledby to its trigger, which outranks
   the menu's own aria-label, so a screen reader names the menu after its
   trigger. */
const MENU_NAME = 'More for Build';

/* A row's name button, as a screen reader hears it: the agent, its state and
   time, its step, its line and its picks. */
const BUILD_NAME = /^Build · /;
const REVIEW_NAME = /^Review · /;
const PAUSE_HINT = 'Stops its turn, writes a note on where it is, then pauses. You can resume it any time.';
const STOP_HINT = 'Ends it at once, without a note.';
const RECORDS_LINE = 'Records deleted · its findings and PRs stay';

const rowEl = (sessionId = 'n1') => document.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`)!;
const partOf = (part: string, sessionId = 'n1') => rowEl(sessionId).querySelector<HTMLElement>(part);
const chipOf = (sessionId = 'n1') => partOf('.factory-state-chip', sessionId)!;
const timeOf = (sessionId = 'n1') => partOf('.factory-agents__time', sessionId)!;
/* What a row's state column says: its chip's word, then its one time. */
const stateOf = (sessionId = 'n1') => [chipOf(sessionId).textContent, timeOf(sessionId).textContent];
/* The row's own line, on its first line. */
const lineOf = (sessionId = 'n1') => partOf('.factory-row__line .factory-agents__line', sessionId);
/* The row's second line, or null while it has none. */
const detailOf = (sessionId = 'n1') => partOf('.factory-row__detail', sessionId);
/* The accessible names of the buttons in the row's button column. */
const buttonsOf = (sessionId = 'n1') => within(partOf('.factory-agents__act', sessionId)!).queryAllByRole('button')
  .map(button => button.getAttribute('aria-label'));

async function openMenu(name = 'Build') {
  await userEvent.click(screen.getByRole('button', { name: `More for ${name}` }));
  return screen.findByRole('menu', { name: `More for ${name}` });
}
/* A menu's items by their words, in order, with each divider as "-". */
const outline = (menu: HTMLElement) => [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')]
  .map(item => item.getAttribute('role') === 'separator' ? '-' : item.textContent);

/* The declarations of agents-list.css's top-level rule for `selector`. */
const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/agents/agents-list.css'), 'utf8');
const declarations = (selector: string, source: string, indent = '') =>
  new RegExp(`(^|\\n)${indent}${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(source)?.[2] ?? '';
const rule = (selector: string) => declarations(selector, css);
/* The same, inside the container rule for a list at most `width` px wide. */
function narrowRule(width: number, selector: string): string {
  const from = css.indexOf(`\n@container (max-width: ${width}px) {`);
  return from < 0 ? '' : declarations(selector, css.slice(from, css.indexOf('\n}', from)), '  ');
}

/* happy-dom does no layout, so the rules are locked as written. */
describe("a row's columns", () => {
  const LINE = '.factory-agents .factory-row__line';
  /* The columns every width keeps, in their order. */
  const COLUMNS = /grid-template-columns:\s+\[name\] [^[]+\[state\] [^[]+\[line\] [^;]+\[act\] \d+px \[menu\] \d+px;/;

  it('are one set on a 44 px line, with 84 px for the button and 26 px for the menu', () => {
    expect(rule(LINE)).toMatch(/display: grid;/);
    expect(rule(LINE)).toMatch(COLUMNS);
    expect(rule(LINE)).toMatch(/\[line\] minmax\(0, 1fr\) \[harness\] auto var\(--cost\) \[act\] 84px \[menu\] 26px;/);
    expect(rule(LINE)).toMatch(/(^|\s)height: 44px;/);
    /* Every row's button fills its column, and the menu's button is as wide as its own. */
    expect(rule('.factory-agents .factory-agents__act .btn')).toMatch(/(^|\s)width: 100%;/);
    expect(rule('.factory-agents .factory-agents__menu .btn.icon')).toMatch(/(^|\s)width: 26px;\s+height: 26px;/);
  });

  it('add the cost column to every row once any row shows one', () => {
    expect(rule(LINE)).toMatch(/--cost: ;/);
    expect(rule('.factory-agents:has(.factory-agents__cost) .factory-row__line')).toMatch(/--cost: \[cost\] 72px;/);
  });

  it.each([
    ['name', '.factory-agents .factory-row__name'],
    ['state', '.factory-agents__state'],
    ['line', '.factory-agents__context'],
    ['harness', '.factory-agents .factory-row__chips'],
    ['cost', '.factory-agents__cost'],
    ['act', '.factory-agents__act'],
    ['menu', '.factory-agents__menu'],
  ])('keep their place on a row that lacks a part, since the %s part names its column', (column, selector) => {
    expect(rule(selector)).toMatch(new RegExp(`(^|\\s)grid-column: ${column};`));
  });

  it('leave the boxes between the line and its parts out of the grid', () => {
    expect(rule('.factory-agents .factory-row__context')).toMatch(/display: contents;/);
    expect(rule('.factory-agents .factory-row__time')).toMatch(/display: none;/);
  });

  it('drop the harness label in a list up to 960 px wide, and keep the button and the menu', () => {
    expect(rule('.factory-agents')).toMatch(/container-type: inline-size;/);
    expect(narrowRule(960, LINE)).toMatch(COLUMNS);
    expect(narrowRule(960, LINE)).toMatch(/\[line\] minmax\(0, 1fr\) var\(--cost\) \[act\] 84px \[menu\] 26px;/);
    expect(narrowRule(960, '.factory-agents .factory-row__chips')).toMatch(/display: none;/);
  });

  it('drop the time and the step too in a list up to 680 px wide, and keep the button and the menu', () => {
    expect(narrowRule(680, LINE)).toMatch(COLUMNS);
    expect(narrowRule(680, LINE)).toMatch(/\[line\] minmax\(0, 1fr\) var\(--cost\) \[act\] 72px \[menu\] 26px;/);
    expect(narrowRule(680, '.factory-agents:has(.factory-agents__cost) .factory-row__line')).toMatch(/--cost: \[cost\] 48px;/);
    expect(narrowRule(680, '.factory-agents__time,\n  .factory-agents__context .factory-agents__step')).toMatch(/display: none;/);
    /* The narrower rule wins only by coming later. */
    expect(css.indexOf('@container (max-width: 680px)')).toBeGreaterThan(css.indexOf('@container (max-width: 960px)'));
  });
});

describe("a work item bar's +", () => {
  const ADD = '.factory-group-bar__action .btn.icon.factory-agents__add';

  /* happy-dom does no layout, so the rules are locked as written. */
  it('is a 26 px button, over the xxs size’s 22 px', () => {
    expect(rule(ADD)).toMatch(/width: 26px;\s+height: 26px;/);
    /* `.btn.icon.xxs` and `.btn.xxs` hold three classes at most, so four win wherever globals.css loads. */
    expect(ADD.match(/\./g)).toHaveLength(4);
  });

  it('takes no fill while its menu is open, over the fill every open menu trigger takes, and keeps the open trigger’s ink', () => {
    /* The rule it beats: Menu.tsx's !important Tailwind fill, at one class and one attribute. */
    const menu = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/components/ui/Menu.tsx'), 'utf8');
    expect(menu).toContain("'data-[popup-open]:!bg-surface-2 data-[popup-open]:!text-ink'");
    const open = rule(`${ADD}[data-popup-open]:not(:hover)`);
    expect(open).toMatch(/background-color: transparent !important;/);
    /* The glyph brightens to the ink with the menu's own rule, as the board draws it. */
    expect(open).not.toMatch(/(^|[\s;{])color:/);
  });
});

describe("Send report in a session's menu", () => {
  const asked = { sub_session_report: { asked_at: minutesAgo(1), to: 'parent' as const, arrived_at: null } };

  it.each<[string, Partial<InboxAgent>, string]>([
    ['it waits for an answer', { group: 'needs_you', state: 'needs_you' }, 'It’s waiting for your answer, so it can’t send a report.'],
    ['it isn’t running', { group: 'stopped', state: 'stopped' }, 'It isn’t running, so it can’t send a report.'],
    ['its report is on its way', asked, 'Waiting for its report'],
  ])('is off, with its reason, while %s', async (_name, fields, reason) => {
    render(rowOf(sessionOf('n1', build.work_item_id!, [1], fields), { parent: build }));
    const item = within(await openMenu('Session 1')).getByRole('menuitem', { name: /^Send report to Build/ });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveTextContent(reason);
  });
});

describe('an Agents row', () => {
  it.each(['agent', 'coordinator'] as const)('shows mail as the only second line on a quiet %s', kind => {
    const quiet = agent('quiet', kind === 'coordinator' ? null : build.work_item_id, {
      flow_agent: kind === 'coordinator' ? 'coordinator' : 'build',
    });
    const row = (fields: Partial<InboxAgent>) => kind === 'agent' ? rowOf({ ...quiet, ...fields })
      : <ListGroup aria-label="The coordinator"><CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={{ ...quiet, ...fields }} now={NOW} models={undefined} /></ListGroup>;
    const view = render(row({}));
    const detail = () => view.container.querySelector('.factory-row__detail');
    expect(detail()).toBeNull();
    view.rerender(row({ mail_badge: 'no_wait', unread_mail: 2 }));
    expect(detail()).toHaveTextContent('2 unread: it reads them when you start its turn');
    view.rerender(row({ woken_by: 'review-1', unread_mail: 2 }));
    expect(detail()).toHaveTextContent('2 unread messages');
    expect(detail()).toHaveTextContent('Woken by a message from review-1');
    view.rerender(row({ unread_mail: 1 }));
    expect(detail()).toHaveTextContent('1 unread message');
    view.rerender(row({ mail_badge: 'no_wait', unread_mail: 0 }));
    expect(detail()).toBeNull();
  });

  it("opens a Claude Code agent's page from its row and from Open in its menu", async () => {
    const opened = vi.fn();
    const stop = onOpenFactoryAgentPage(opened);
    render(rowOf(build));
    await userEvent.click(screen.getByRole('button', { name: BUILD_NAME }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    expect(await screen.findByRole('menu', { name: MENU_NAME })).toBeVisible();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Open' }));
    stop();
    expect(opened.mock.calls).toEqual([['n1'], ['n1']]);
  });

  it('opens a Codex engine row and its Open menu item in the same agent tab', async () => {
    const open = vi.fn();
    render(rowOf(review, { onOpenAgent: open }));
    await userEvent.click(screen.getByRole('button', { name: REVIEW_NAME }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Open' }));
    expect(open.mock.calls).toEqual([[review.session_id], [review.session_id]]);
  });

  it('requests a section only from Open Terminal, which is in its menu and never a button of the row', async () => {
    const open = vi.fn();
    render(rowOf({ ...build, action_code: 'open_terminal' }, { onOpenAgent: open }));
    expect(within(rowEl()).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: BUILD_NAME }));
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Open Terminal' }));
    expect(open.mock.calls).toEqual([['n1'], ['n1', true]]);
  });

  it('orders its menu: what it opens, then Pause and Stop, then End agent and Delete records…', async () => {
    render(rowOf({ ...review, watch_codes: ['asks_in_terminal'], watch_action_code: 'open_terminal' }));
    expect(outline(await openMenu('Review')))
      .toEqual(['Open', 'Open Terminal', '-', 'Pause', 'Stop', '-', 'End agent', 'Delete records… (once it pauses or stops)']);
  });

  it.each(['claude_code', 'codex_tab'] as const)('offers Open Terminal on a %s agent until it has ended', async harness => {
    const view = render(rowOf({ ...build, harness }));
    expect(outline(await openMenu())).toContain('Open Terminal');
    view.unmount();
    const paused = render(rowOf({ ...build, harness, state: 'stopped', group: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' }));
    expect(outline(await openMenu())).toContain('Open Terminal');
    paused.unmount();
    render(rowOf({ ...build, harness, state: 'done', group: 'ended', line_code: 'done' }));
    expect(outline(await openMenu())).not.toContain('Open Terminal');
  });

  it.each(['codex_engine', 'anton'] as const)('offers no Open Terminal on an agent of %s, whose page has none', async harness => {
    render(rowOf({ ...build, harness }));
    expect(outline(await openMenu())).not.toContain('Open Terminal');
  });

  it('offers End agent until the agent has ended', async () => {
    const onEnd = vi.fn();
    const view = render(rowOf(build, { onEnd }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(build);
    view.unmount();

    render(rowOf({ ...build, group: 'ended', state: 'done', line_code: 'done' }, { onEnd }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    const menu = await screen.findByRole('menu', { name: MENU_NAME });
    expect(within(menu).getByRole('menuitem', { name: 'Open' })).toBeVisible();
    expect(within(menu).queryByRole('menuitem', { name: 'End agent' })).toBeNull();
  });

  it('offers Delete records… for a stopped or ended agent, last in its menu', async () => {
    const onDeleteRecords = vi.fn();
    const stopped = { ...build, group: 'stopped' as const, state: 'stopped' as const, line_code: 'stopped' as const };
    const view = render(rowOf(stopped, { onDeleteRecords }));
    const menu = await openMenu();
    expect(outline(menu)).toEqual(['Open', 'Open Terminal', '-', 'End agent', 'Delete records…']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Delete records…' }));
    expect(onDeleteRecords).toHaveBeenCalledExactlyOnceWith(stopped);
    view.unmount();

    const ended = { ...build, group: 'ended' as const, state: 'done' as const, line_code: 'done' as const };
    render(rowOf(ended, { onDeleteRecords }));
    const endedMenu = await openMenu();
    expect(outline(endedMenu)).toEqual(['Open', '-', 'Delete records…']);
    await userEvent.click(within(endedMenu).getByRole('menuitem', { name: 'Delete records…' }));
    expect(onDeleteRecords).toHaveBeenLastCalledWith(ended);
  });

  it.each([
    ['needs you', build],
    ['working', { ...build, group: 'working' as const, state: 'working' as const, line_code: 'working' as const }],
    ['idle', { ...build, group: 'idle' as const, state: 'idle' as const, line_code: 'idle' as const }],
  ])('keeps Delete records… off while a %s agent runs, and says it waits until it stops', async (_name, running) => {
    const onDeleteRecords = vi.fn();
    render(rowOf(running, { onDeleteRecords }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    const item = await screen.findByRole('menuitem', { name: 'Delete records… (once it pauses or stops)' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: 'Delete records…' })).toBeNull();
    await userEvent.click(item);
    expect(onDeleteRecords).not.toHaveBeenCalled();
  });

  it('says its records were deleted in place of how it failed, with its elapsed time and no cost', () => {
    const failed: InboxAgent = {
      ...build, group: 'stopped', state: 'failed', line_code: 'failed_exit', state_since: minutesAgo(60), records_deleted: true,
      line_args: { ...build.line_args, exit_code: 1 }, conversation_count: 3,
    };
    const view = render(rowOf(failed, { cost }));
    expect(lineOf()).toHaveTextContent(new RegExp(`^${RECORDS_LINE}$`));
    expect(rowEl()).not.toHaveTextContent('Failed');
    expect(stateOf()).toEqual(['Stopped', '1 h']);

    /* With Show cost on, the cost column stays empty and no note names a cost. */
    view.rerender(rowOf(failed, { cost, showCost: true }));
    expect(within(rowEl()).getAllByText(/records deleted/i)).toHaveLength(1);
    expect(stateOf()).toEqual(['Stopped', '1 h']);
    expect(partOf('.factory-agents__cost')).toHaveTextContent(/^$/);
    expect(rowEl()).not.toHaveTextContent(/\$|conversations|served by|no price|unavailable/);
  });

  /* When a start applies the records marker of a store no process serves
     again, a quarantine bucket or the store of an organization the person
     left, that store's engine agent loses its Code task whatever its state,
     so if that store is ever served after all, it lists the agent still
     working with its records deleted. */
  it('draws a working engine agent whose records were deleted with its records line, and keeps Delete records… off', async () => {
    const onDeleteRecords = vi.fn();
    const working: InboxAgent = { ...review, group: 'working', state: 'working', line_code: 'working', records_deleted: true };
    render(rowOf(working, { cost: { ...cost, session_id: review.session_id }, showCost: true, onDeleteRecords }));
    expect(lineOf(review.session_id)).toHaveTextContent(new RegExp(`^${RECORDS_LINE}$`));
    expect(stateOf(review.session_id)).toEqual(['Working', '31 min']);
    expect(rowEl(review.session_id)).not.toHaveTextContent(/\$|conversations|served by|no price|unavailable/);
    const menu = await openMenu('Review');
    expect(outline(menu)).toEqual(['Open', '-', 'Pause', 'Stop', '-', 'End agent', 'Delete records… (once it pauses or stops)']);
    const item = within(menu).getByRole('menuitem', { name: 'Delete records… (once it pauses or stops)' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item);
    expect(onDeleteRecords).not.toHaveBeenCalled();
  });

  it("keeps a deleted row's elapsed time after its chip, with no button in the state column", () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped', records_deleted: true }));
    expect(stateOf()).toEqual(['Stopped', '17 min']);
    expect(within(partOf('.factory-agents__state')!).queryAllByRole('button')).toEqual([]);
  });

  it('offers no resume or continue on a stopped engine agent whose records were deleted', async () => {
    const stopped: InboxAgent = { ...review, group: 'stopped', state: 'stopped', line_code: 'stopped', records_deleted: true };
    render(rowOf(stopped, { onOpenAgent: vi.fn() }));
    const row = document.querySelector<HTMLElement>(`[data-session-id="${review.session_id}"]`)!;
    expect(within(row).getAllByRole('button')).toEqual([
      within(row).getByRole('button', { name: REVIEW_NAME }),
      within(row).getByRole('button', { name: 'More for Review' }),
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'More for Review' }));
    const menu = await screen.findByRole('menu', { name: 'More for Review' });
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open', 'End agent', 'Delete records…']);
  });

  it('keeps its one time in its state with Show cost on, and its cost alone in the cost column', () => {
    const view = render(rowOf(build, { cost }));
    expect(stateOf()).toEqual(['Needs you', '17 min']);
    expect(partOf('.factory-agents__cost')).toBeNull();
    view.rerender(rowOf(build, { cost, showCost: true }));
    expect(stateOf()).toEqual(['Needs you', '17 min']);
    expect(partOf('.factory-agents__cost')).toHaveTextContent(/^\$3\.10$/);
    expect(rowEl()).not.toHaveTextContent('42 min');
    expect(detailOf()).toBeNull();
  });

  it('reads "unavailable" in the cost column, with Show cost on, for a cost Cowork can’t count', () => {
    const uncounted = { ...cost, cost_unavailable: true };
    const view = render(rowOf(build, { cost: uncounted }));
    expect(rowEl()).not.toHaveTextContent('unavailable');
    view.rerender(rowOf(build, { cost: uncounted, showCost: true }));
    expect(partOf('.factory-agents__cost')).toHaveTextContent(/^unavailable$/);
    expect(detailOf()).toBeNull();
    /* The agent's own watch says so before its cost entry does. */
    view.rerender(rowOf({ ...build, watch_codes: ['cost_unavailable'] }, { cost, showCost: true }));
    expect(partOf('.factory-agents__cost')).toHaveTextContent(/^unavailable$/);
  });

  it("puts the cost's notes on a second line, with Show cost on alone", () => {
    const served = { ...cost, served_by: ['claude-opus-5-5', 'claude-sonnet-5-5'], unpriced_requests: 2 };
    const view = render(rowOf({ ...build, conversation_count: 3 }, { cost: served }));
    expect(detailOf()).toBeNull();
    view.rerender(rowOf({ ...build, conversation_count: 3 }, { cost: served, showCost: true }));
    expect([...detailOf()!.children].map(note => note.textContent))
      .toEqual(['3 conversations', 'served by Opus 5.5 and Sonnet 5.5', '2 requests have no price']);
  });

  it('puts its parts in one order: name, chip, time, step, line, harness label, cost, button, menu', () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume' },
      { cost, showCost: true, step: { kind: 'step', step: 'plan' } }));
    const row = within(rowEl());
    const order = [
      row.getByRole('button', { name: BUILD_NAME }), chipOf(), timeOf(), row.getByText('Build plan'), lineOf()!,
      row.getByText('Claude · your sign-in · Opus 5.5'), row.getByText('$3.10'), row.getByRole('button', { name: 'Resume Build' }),
      row.getByRole('button', { name: 'More for Build' }),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
      expect(partOf('.factory-row__line')).toContainElement(order[i]);
    }
  });

  it('says its state on a chip that holds its one dot, then one time, with the full date and time on hover', () => {
    /* Each state's word, its chip and its dot, which stays red on an agent that failed. */
    const cases: [Partial<InboxAgent>, string, string, string?][] = [
      [{ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, 'Needs you', 'needs_you'],
      [{ group: 'working', state: 'working', line_code: 'working' }, 'Working', 'working'],
      [{ group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }, 'Pausing', 'pausing'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Paused', 'paused'],
      [{ group: 'idle', state: 'idle', line_code: 'idle' }, 'Stopped', 'stopped'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped' }, 'Stopped', 'stopped'],
      [{ group: 'stopped', state: 'failed', line_code: 'failed' }, 'Stopped', 'stopped', 'failed'],
      [{ group: 'ended', state: 'done', line_code: 'done' }, 'Done', 'done'],
    ];
    for (const [fields, word, chip, dot = chip] of cases) {
      const view = render(rowOf({ ...build, ...fields }));
      expect(stateOf()).toEqual([word, '17 min']);
      expect(chipOf()).toHaveAttribute('data-state', chip);
      /* The chip has the row's one dot, so none leads the row. */
      expect(rowEl().querySelectorAll('.factory-dot')).toHaveLength(1);
      expect(chipOf().querySelector('.factory-dot')).toHaveAttribute('data-state', dot);
      expect(timeOf()).toHaveAttribute('title', dateTitle(build.state_since, 'en'));
      view.unmount();
    }
  });

  it("leads a usage limit's line with its last news once an hour passed without any, and keeps the elapsed time", () => {
    const limited: InboxAgent = { ...build, group: 'working', state: 'limit_reached', line_code: 'limit_reached', state_since: minutesAgo(300) };
    const view = render(rowOf({ ...limited, last_signal_at: minutesAgo(90) }));
    expect(lineOf()!.textContent)
      .toBe(`No news since ${dayLabel(minutesAgo(90), NOW, 'en')} · Hit a usage limit. It may go on by itself at the reset.`);
    expect(stateOf()).toEqual(['Working', '5 h']);
    expect(timeOf()).toHaveAttribute('title', dateTitle(minutesAgo(300), 'en'));
    view.rerender(rowOf({ ...limited, last_signal_at: minutesAgo(59) }));
    expect(lineOf()).toHaveTextContent(/^Hit a usage limit\. It may go on by itself at the reset\.$/);
    expect(stateOf()).toEqual(['Working', '5 h']);
  });

  it("shows its step before its line, and the chip's hover holds the time and the step for a narrow list", () => {
    const view = render(rowOf(build, { step: { kind: 'step', step: 'plan' } }));
    expect(partOf('.factory-agents__step')).toHaveTextContent(/^Build plan$/);
    expect(partOf('.factory-agents__step')!.nextElementSibling).toBe(lineOf());
    expect(chipOf().parentElement).toHaveAttribute('title', '17 min · Build plan');
    expect(within(rowEl()).getByRole('button', {
      name: 'Build · Needs you · 17 min · Build plan · Waits for your answer · Claude · your sign-in · Opus 5.5 · Effort: High',
    })).toBeVisible();
    view.rerender(rowOf(build, { step: null }));
    expect(partOf('.factory-agents__step')).toBeNull();
    expect(chipOf().parentElement).toHaveAttribute('title', '17 min');
    expect(within(rowEl()).getByRole('button', {
      name: 'Build · Needs you · 17 min · Waits for your answer · Claude · your sign-in · Opus 5.5 · Effort: High',
    })).toBeVisible();
  });

  it('says on its line that a step is signed off, or that it stopped or ended before the step was done', () => {
    const idle: InboxAgent = { ...build, group: 'idle', state: 'idle', line_code: 'idle' };
    const view = render(rowOf(idle, { work: 'done', step: { kind: 'signed_off' } }));
    expect(lineOf()).toHaveTextContent(/^Signed off$/);
    expect(partOf('.factory-agents__step')).toBeNull();
    view.rerender(rowOf(idle, { step: { kind: 'step', step: 'plan' } }));
    expect(lineOf()).toHaveTextContent(/^Its turn ended before the step was done$/);
    view.rerender(rowOf({ ...build, group: 'ended', state: 'done', line_code: 'done' }, { work: 'stopped', step: { kind: 'step', step: 'plan' } }));
    expect(lineOf()).toHaveTextContent(/^It ended before its work was done$/);
    expect(detailOf()).toBeNull();
  });

  it("names its harness and model on one label, whose hover holds the effort, Ultracode and a Codex agent's access", () => {
    const view = render(rowOf({ ...build, pick: { ...build.pick!, ultracode: true } }));
    const labels = () => [...view.container.querySelectorAll('.factory-chip')];
    expect(labels().map(label => [label.textContent, label.getAttribute('title')]))
      .toEqual([['Claude · your sign-in · Opus 5.5', 'Effort: High · Ultracode']]);
    expect(rowEl()).not.toHaveTextContent(/High|Ultracode/);
    view.rerender(rowOf(review));
    expect(labels().map(label => [label.textContent, label.getAttribute('title')]))
      .toEqual([['Codex · MindsHub · GPT-6.1 Sol', 'Effort: High · Full access']]);
    expect(rowEl(review.session_id)).not.toHaveTextContent(/High|Full access/);
  });

  it('counts no asks on the row of an agent that has one', () => {
    render(rowOf(build, { ask: ask('ask-1', { session_id: 'n1' }) }));
    expect(rowEl()).not.toHaveTextContent(/\d asks?\b/);
  });

  it('shows an ended agent in the All view with no harness label and no button, and its name and chip as on any row', async () => {
    const ended: InboxAgent = { ...build, group: 'ended', state: 'done', line_code: 'transcript_missing', action_code: 'resume' };
    const view = render(rowOf(ended));
    const looks = () => [chipOf().className, chipOf().textContent, screen.getByRole('button', { name: BUILD_NAME }).className, rowEl().className];
    const plain = looks();
    expect(buttonsOf()).toEqual(['Start new agent']);
    view.rerender(rowOf(ended, { quiet: true }));
    expect(looks()).toEqual(plain);
    expect(partOf('.factory-row__chips')).toBeNull();
    expect(buttonsOf()).toEqual([]);
    /* Its button's column stays, so its menu keeps its place. */
    expect(partOf('.factory-agents__act')!.nextElementSibling).toBe(partOf('.factory-agents__menu'));
    expect(screen.getByRole('button', { name: BUILD_NAME }).getAttribute('aria-label')).not.toMatch(/Claude/);
    expect(outline(await openMenu())).toEqual(['Open', '-', 'Delete records…']);
  });

  it('keeps one line until something needs a second, which then holds it', () => {
    const view = render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    expect(document.querySelector('[data-session-id="n1"]')).not.toHaveClass('factory-row--detail');
    view.unmount();
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', watch_codes: ['chat_unavailable'] }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveClass('factory-row--detail');
    expect(row.querySelector('.factory-row__detail')).toHaveTextContent('chat view unavailable');
  });

  it("grows a second line for a MindsHub access notice alone, on an agent's row and on the coordinator's", () => {
    const working = { ...build, group: 'working' as const, state: 'working' as const, line_code: 'working' as const };
    const view = render(rowOf(working, { mindsHubAccess: { kind: 'ended' } }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveClass('factory-row--detail');
    expect(within(row.querySelector<HTMLElement>('.factory-row__detail')!).getByRole('status'))
      .toHaveTextContent('MindsHub access ended: your sign-in or organization changed.');
    view.unmount();
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={agent('coord', null, { flow_agent: 'coordinator', group: 'working', state: 'working', launched_at: minutesAgo(30) })}
        mindsHubAccess={{ kind: 'ended' }} now={NOW} models={undefined} />
    </ListGroup>);
    const coordinator = document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    expect(coordinator).toHaveClass('factory-row--detail');
    expect(within(coordinator.querySelector<HTMLElement>('.factory-row__detail')!).getByRole('status'))
      .toHaveTextContent('MindsHub access ended');
  });

  it('offers Resume on an agent that couldn’t come back', () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'not_back', action_code: 'resume' }));
    expect(screen.getByText('Couldn’t come back')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume Build' })).toBeEnabled();
  });

  it('draws the line of every state in the second ink, on its one line', () => {
    expect(rule('.factory-agents__line')).toMatch(/(^|\s)color: var\(--ink-2\);/);
    const cases: [Partial<InboxAgent>, string][] = [
      [{ line_code: 'interrupted', state: 'interrupted' }, 'Interrupted when Cowork closed, in the middle of a step'],
      [{ line_code: 'not_back', action_code: 'resume' }, 'Couldn’t come back'],
      [{ group: 'idle', state: 'idle', line_code: 'interrupted_step', action_code: 'resume' }, 'It was mid-turn. Continue?'],
      [{ group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust' }, 'Answer the trust prompt in its terminal'],
      [{ group: 'working', state: 'starting', line_code: 'starting' }, 'Starting…'],
      [{ group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }, 'Writing its note'],
      [{ state: 'failed', line_code: 'failed_exit', line_args: { ...build.line_args, exit_code: 1 } }, 'Failed: it exited with code 1'],
      [{ line_code: 'stopped', records_deleted: true }, RECORDS_LINE],
    ];
    for (const [fields, text] of cases) {
      const view = render(rowOf({ ...build, group: 'stopped', state: 'stopped', ...fields }));
      expect(lineOf()!.textContent).toBe(text);
      /* No class of its own, so no state's line takes another ink, and the hover holds a line cut short. */
      expect(lineOf()!.className, text).toBe('factory-agents__line');
      expect(lineOf()).toHaveAttribute('title', text);
      expect(detailOf(), text).toBeNull();
      view.unmount();
    }
  });

  it('draws what Cowork cannot see of an agent in amber, on its second line', () => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', watch_codes: ['chat_unavailable'] }));
    expect(within(detailOf()!).getByText('chat view unavailable')).toHaveClass('text-warning-text');
  });

  it("names an Anton agent by its kind, with Anton and its model and no effort", () => {
    render(rowOf(answer));
    expect(within(rowEl('a1')).getByText('Answer')).toBeVisible();
    expect(within(rowEl('a1')).getByText('Anton · Sonnet 5.5')).toBeVisible();
    expect(within(rowEl('a1')).getByText('Anton · Sonnet 5.5')).not.toHaveAttribute('title');
    expect(rowEl('a1')).not.toHaveTextContent('Medium');
    expect(stateOf('a1')).toEqual(['Stopped', '3 h']);
  });

  it("names an Anton agent's MindsHub model by the name Cowork's composer gives it", () => {
    render(rowOf({ ...answer, pick: { model: 'gpt-sol-6-1', effort: 'high' } }, { models: [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }] }));
    const row = document.querySelector<HTMLElement>('[data-session-id="a1"]')!;
    expect(within(row).getByText('Anton · GPT-6.1 Sol')).toBeVisible();
    expect(row).not.toHaveTextContent(/GPT Sol 6 1|High/);
  });

  it('says when a deleted chat ended its agent', () => {
    render(rowOf({ ...answer, group: 'ended', state: 'done', line_code: 'chat_deleted', state_since: minutesAgo(20) }));
    expect(lineOf('a1')).toHaveTextContent(/^Its chat was deleted$/);
    expect(stateOf('a1')).toEqual(['Done', '20 min']);
  });

  it("says in amber that a working agent started without Cowork's skills and tools, beside its watch line", () => {
    const line = 'Started without Cowork’s sideload flags, so Cowork sees its terminal only';
    const view = render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', tools_cause: 'sideload_flags',
      watch_codes: ['chat_unavailable'] }));
    expect(within(detailOf()!).getByText(line)).toHaveClass('text-warning-text');
    expect(within(detailOf()!).getByText('chat view unavailable')).toBeVisible();
    expect(stateOf()).toEqual(['Working', '17 min']);
    view.unmount();

    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    expect(screen.queryByText(line)).toBeNull();
  });

  it.each([
    ['a trust prompt', 'waiting_on_trust', 'Answer the trust prompt in its terminal'],
    ["Claude Code's first-run setup, not a trust prompt,", 'waiting_on_setup', 'Finish Claude Code’s setup in its terminal'],
  ] as const)('sends the user to %s in its terminal once, which Answer and its menu open', async (_name, waiting, line) => {
    const open = vi.fn();
    render(rowOf({
      ...build, state: waiting, line_code: waiting, watch_level: 'agent_list',
      watch_codes: ['asks_in_terminal', 'chat_unavailable'], action_code: 'open_terminal', watch_action_code: 'open_terminal',
    }, { onOpenAgent: open }));
    expect(lineOf()!.textContent).toBe(line);
    expect(rowEl()).not.toHaveTextContent('Asks show in its terminal');
    expect(rowEl()).not.toHaveTextContent('unavailable');
    expect(detailOf()).toBeNull();
    await userEvent.click(within(rowEl()).getByRole('button', { name: 'Answer Build' }));
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Open Terminal' }));
    expect(open.mock.calls).toEqual([['n1', true], ['n1', true]]);
  });
});

describe("a Codex · your sign-in agent's row", () => {
  /* No hook has reached Cowork, so the sidecar holds the row below full watch. */
  const tab = agent('t1', '00000001-0000-4000-8000-000000000001', {
    name: 'build-2', harness: 'codex_tab', watch_level: 'none', pick: { model: null, effort: 'high' },
    watch_codes: ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'], watch_action_code: 'open_terminal',
  });

  it('names its harness, says asks show in its terminal, and opens its tab on Terminal from its menu', async () => {
    const open = vi.fn();
    render(rowOf(tab, { onOpenAgent: open }));
    expect(within(rowEl('t1')).getByText('Codex · your sign-in')).toHaveAttribute('title', 'Effort: High');
    expect(within(detailOf('t1')!).getByText('Asks show in its terminal · chat view and cost unavailable')).toHaveClass('text-warning-text');
    expect(within(rowEl('t1')).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Open Terminal' }));
    expect(open).toHaveBeenCalledExactlyOnceWith('t1', true);
  });
});

describe("an Agents row's one button", () => {
  it.each([
    ['needs the user', { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, ['Answer Build']],
    ['works', { group: 'working', state: 'working', line_code: 'working' }, ['Pause Build']],
    ['waits at a usage limit', { group: 'working', state: 'limit_reached', line_code: 'limit_reached' }, ['Pause Build']],
    ['pauses', { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }, ['Stop Build']],
    ['paused', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', action_code: 'resume' }, ['Resume Build']],
    ['failed', { group: 'stopped', state: 'failed', line_code: 'failed', action_code: 'resume' }, ['Resume Build']],
    ['starts', { group: 'working', state: 'starting', line_code: 'starting' }, []],
    ['is being stopped', { group: 'working', state: 'working', line_code: 'stopping_now' }, []],
    ['idles', { group: 'idle', state: 'idle', line_code: 'idle' }, []],
    ['ended', { group: 'ended', state: 'done', line_code: 'done' }, []],
  ] as const)('is the one its state calls for while the agent %s', (_name, fields, buttons) => {
    render(rowOf({ ...build, ...fields }));
    expect(buttonsOf()).toEqual(buttons);
  });
});

describe("an Agents row's Answer", () => {
  const planAsk = ask('ask-7', { kind: 'plan_review', session_id: 'n1', work_item_id: build.work_item_id });
  async function answerOf(fields: Partial<InboxAgent>, asked: FactoryAsk | undefined, withWorkItems = true) {
    const onOpenAgent = vi.fn();
    const onOpenWorkItem = vi.fn();
    render(rowOf({ ...build, ...fields }, { ask: asked, onOpenAgent, ...(withWorkItems && { onOpenWorkItem }) }));
    await userEvent.click(within(rowEl()).getByRole('button', { name: 'Answer Build' }));
    return { agent: onOpenAgent.mock.calls, workItem: onOpenWorkItem.mock.calls };
  }

  it("opens the agent's ask on its work item's page", async () => {
    expect(await answerOf({}, planAsk)).toEqual({ agent: [], workItem: [[build.work_item_id, 'ask-7']] });
  });

  it("opens the ask's page before the terminal the row says it could open", async () => {
    expect(await answerOf({ watch_action_code: 'open_terminal' }, planAsk)).toEqual({ agent: [], workItem: [[build.work_item_id, 'ask-7']] });
  });

  it("opens the terminal for a prompt that waits there, though the agent has an ask", async () => {
    expect(await answerOf({ state: 'waiting_on_approval', line_code: 'waiting_on_approval' }, planAsk)).toEqual({ agent: [['n1', true]], workItem: [] });
  });

  it('opens the terminal when the row says so and no ask has a work item', async () => {
    expect(await answerOf({ action_code: 'open_terminal' }, { ...planAsk, work_item_id: null })).toEqual({ agent: [['n1', true]], workItem: [] });
  });

  it("opens the agent's own page with no ask, or where the list can show no work item", async () => {
    expect(await answerOf({}, undefined)).toEqual({ agent: [['n1']], workItem: [] });
    cleanup();
    expect(await answerOf({}, planAsk, false)).toEqual({ agent: [['n1']], workItem: [] });
  });

  it.each([
    ['question', 'Asks you a question'],
    ['plan_review', 'Its plan is ready'],
    ['permission', 'Asks for your permission'],
    ['sign_off', 'Asks for your sign-off'],
  ] as const)('stands beside a line that says what a %s ask wants', (kind, line) => {
    render(rowOf(build, { ask: ask('ask-1', { kind, session_id: 'n1' }) }));
    expect(lineOf()!.textContent).toBe(line);
  });
});

describe("an Agents row's Resume and Stop", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('reviews an eligible stopped agent through the note bridge and leaves deleted records alone', async () => {
    const peek = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue(null);
    const resume = vi.spyOn(factoryLaunch, 'resumeAgent');
    const stopped = { ...build, group: 'stopped' as const, state: 'stopped' as const, line_code: 'stopped' as const, launch_seq: 4 };
    const view = render(rowOf({ ...stopped, action_code: null }));
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
    view.rerender(rowOf({ ...stopped, action_code: 'resume' }));
    const button = screen.getByRole('button', { name: 'Resume Build' });
    expect(button.closest('.factory-agents__act')!.nextElementSibling).toBe(screen.getByRole('button', { name: 'More for Build' }).closest('.factory-agents__menu'));
    await userEvent.click(button);
    expect(peek).toHaveBeenCalledExactlyOnceWith('n1');
    expect(resume).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    await userEvent.click(screen.getByRole('button', { name: 'Close notes' }));
    view.rerender(rowOf({ ...stopped, action_code: 'resume', records_deleted: true }));
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
  });

  it("keeps Resume in the menu while the row's button is Answer, and says there too why it launched nothing", async () => {
    const resume = vi.spyOn(factoryLaunch, 'resumeAgent').mockResolvedValue({ ok: false, reason: 'unavailable' });
    const asks: InboxAgent = { ...build, group: 'needs_you', state: 'failed', line_code: 'failed_exit', action_code: 'resume', launch_seq: 4 };
    const view = render(rowOf(asks, { work: 'needs_you' }));
    expect(screen.getByRole('button', { name: 'Answer Build' })).toBeVisible();
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Resume' }));
    expect(resume).toHaveBeenCalledExactlyOnceWith('n1');
    expect(await screen.findByRole('alert')).toBeVisible();
    view.rerender(rowOf({ ...asks, line_code: 'transcript_missing' }, { work: 'needs_you' }));
    expect(within(await openMenu()).getByRole('menuitem', { name: 'Start new agent' })).toBeVisible();
    view.rerender(rowOf({ ...asks, records_deleted: true }, { work: 'needs_you' }));
    expect(screen.queryByRole('menuitem', { name: /Resume|Start new agent/ })).toBeNull();
  });

  /* The row says why its Resume launched nothing, as the agent's page does
     (resumeFailedLine), so a Library folder over the agent's config folder
     names both folders here too. */
  it("says why an exited agent's Resume launched nothing", async () => {
    const overlap = { libraryFolder: '/Users/alex/notes', configFolder: '/Users/alex/notes/claude' };
    const resume = vi.spyOn(factoryLaunch, 'resumeAgent').mockResolvedValue({ ok: false, reason: 'library_folder_overlaps_config', overlap });
    render(rowOf({ ...build, group: 'stopped', state: 'failed', line_code: 'failed_exit', action_code: 'resume', launch_seq: 4 }));
    await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
    expect(resume).toHaveBeenCalledExactlyOnceWith('n1');
    const line = await screen.findByRole('alert');
    expect(line).toHaveTextContent('An agent keeps its settings in');
    expect(line).toHaveTextContent('notes/claude, which is, holds or sits inside');
    expect(line).not.toHaveTextContent('Couldn’t resume this agent.');
  });

  it('stops a working agent of either harness at once from its menu, and says so to a screen reader alone', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const pause = vi.spyOn(factoryLaunch, 'stop');
    const view = render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('n1', false, true);
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
    expect(screen.getByRole('status')).toHaveClass('sr-only');
    expect(detailOf()).toBeNull();
    view.unmount();

    render(rowOf(review));
    await userEvent.click(within(await openMenu('Review')).getByRole('menuitem', { name: 'Stop' }));
    expect(stop).toHaveBeenLastCalledWith('w1', false, true);
    expect(pause).not.toHaveBeenCalled();
  });

  /* The sidecar delivers an Anton agent's wrap-up to its chat, so its menu
     offers Pause as every other agent's does. */
  it('offers an Anton agent the same menu, with no Pause while it idles, and Stop stops it', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    for (const [group, state, controls] of [
      ['working', 'working', ['Pause', 'Stop']], ['needs_you', 'needs_you', ['Pause', 'Stop']], ['idle', 'idle', ['Stop']],
    ] as const) {
      const view = render(rowOf({ ...answer, group, state, line_code: state }));
      const menu = await openMenu('Answer');
      expect(outline(menu), state).toEqual(['Open', '-', ...controls, '-', 'End agent', 'Delete records… (once it pauses or stops)']);
      expect(within(menu).getByRole('menuitem', { name: 'Delete records… (once it pauses or stops)' }), state).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
      expect(stop).toHaveBeenLastCalledWith('a1', false, true);
      view.unmount();
    }
    expect(stop).toHaveBeenCalledTimes(3);

    const onEnd = vi.fn();
    const ended = render(rowOf({ ...answer, group: 'ended', state: 'done', line_code: 'chat_deleted' }, { onEnd }));
    expect(outline(await openMenu('Answer'))).toEqual(['Open', '-', 'Delete records…']);
    ended.unmount();

    render(rowOf(answer, { onEnd }));
    await userEvent.click(within(await openMenu('Answer')).getByRole('menuitem', { name: 'End agent' }));
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(answer);
  });

  it('offers neither Pause nor Stop while a Stop is under way, or once the agent stopped or ended', async () => {
    for (const [state, line_code] of [
      ['working', 'stopping_now'], ['needs_you', 'stop_pending_ask'], ['limit_reached', 'stop_pending_limit'],
      ['working', 'stop_force_offered'], ['stopped', 'stopped'], ['done', 'done'], ['starting', 'starting'],
    ] as const) {
      const view = render(rowOf({ ...build, state, line_code }));
      const items = outline(await openMenu());
      expect(items, `${state} ${line_code}`).not.toContain('Stop');
      expect(items, `${state} ${line_code}`).not.toContain('Pause');
      view.unmount();
    }
  });

  it.each([
    ['stopped_then_sent', 'Stopped, then sent your next message'],
    ['stopped_then_peer_message', 'Stopped, then another session’s message came in'],
  ] as const)('takes a new Pause or Stop after a stop that ended with %s', async (line_code, line) => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code }));
    expect(lineOf()!.textContent).toBe(line);
    expect(buttonsOf()).toEqual(['Pause Build']);
    expect(outline(await openMenu())).toEqual(expect.arrayContaining(['Pause', 'Stop']));
  });

  it("stops an agent whose Stop waits for the user's answer from its menu, beside Answer", async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, line_code: 'stop_pending_ask', action_code: 'stop_now' }));
    expect(lineOf()!.textContent).toBe('Waits for your answer · stops after you answer');
    expect(buttonsOf()).toEqual(['Answer Build']);
    const menu = await openMenu();
    expect(within(menu).queryByRole('menuitem', { name: 'Pause' })).toBeNull();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('n1', false, true);
  });

  it("stops with Ctrl+C from its button once Esc didn't stop the turn, and says a refused stop failed", async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC unavailable'));
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' }));
    expect(lineOf()!.textContent).toBe('Esc didn’t stop the turn');
    const force = within(rowEl()).getByRole('button', { name: 'Stop Build' });
    await userEvent.click(force);
    expect(within(detailOf()!).getByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    await userEvent.click(force);
    expect(stop.mock.calls).toEqual([['n1', true, false], ['n1', true, false]]);
    expect(screen.getByRole('alert')).toBeVisible();
  });
});

describe("an Agents row's Pause and its wrap-up lines", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const working: InboxAgent = { ...build, group: 'working', state: 'working', line_code: 'working' };
  /* A pause under way, as the sidecar's wrap-up leaves the row. */
  const pausing: InboxAgent = { ...build, group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' };

  it.each([
    ['working', 'working'], ['needs_you', 'needs_you'], ['working', 'limit_reached'], ['idle', 'waiting_outside'],
  ] as const)('offers Pause before Stop, each with its hover text, in a %s row whose state is %s', async (group, state) => {
    render(rowOf({ ...build, group, state, line_code: state }));
    const menu = await openMenu();
    expect(outline(menu).slice(0, 5)).toEqual(['Open', 'Open Terminal', '-', 'Pause', 'Stop']);
    /* The row holds hidden copies of the hints for the items' descriptions. */
    const shown = (hint: string) => screen.queryAllByText(hint).filter(copy => !copy.hidden);
    for (const [item, hint] of [['Pause', PAUSE_HINT], ['Stop', STOP_HINT]]) {
      expect(shown(hint)).toEqual([]);
      await userEvent.hover(within(menu).getByText(item, { exact: true }));
      await waitFor(() => expect(shown(hint)).toHaveLength(1));
      expect(shown(hint)[0]).toBeVisible();
    }
  });

  it('offers an idle agent Stop and no Pause, since it has no turn to end', async () => {
    render(rowOf({ ...build, group: 'idle', state: 'idle', line_code: 'idle' }));
    expect(outline(await openMenu()).slice(0, 5)).toEqual(['Open', 'Open Terminal', '-', 'Stop', '-']);
  });

  it("gives Pause's and Stop's hints to keyboard and screen-reader users as the items' descriptions", async () => {
    render(rowOf(working));
    const menu = await openMenu();
    expect(within(menu).getByRole('menuitem', { name: 'Pause' })).toHaveAccessibleDescription(PAUSE_HINT);
    expect(within(menu).getByRole('menuitem', { name: 'Stop' })).toHaveAccessibleDescription(STOP_HINT);
  });

  it('offers no Pause on a pausing, stopped, interrupted, failed, ended or starting row, and Stop on a pausing one alone', async () => {
    for (const [group, state, line_code, stops] of [
      ['working', 'stopping', 'stopping_turn', true], ['working', 'stopping', 'stopping_wrap_up', true], ['needs_you', 'needs_you', 'stop_wrap_up_waits_ask', true],
      ['working', 'limit_reached', 'stop_wrap_up_waits_limit', true], ['working', 'stopping', 'stop_wrap_up_waits_draft', true],
      ['working', 'stopping', 'stop_wrap_up_typed_not_sent', true],
      ['stopped', 'stopped', 'stopped', false], ['stopped', 'stopped', 'stopped_wrote_note', false],
      ['stopped', 'interrupted', 'interrupted', false], ['stopped', 'failed', 'failed', false], ['ended', 'done', 'done', false],
      ['working', 'starting', 'starting', false],
    ] as const) {
      const view = render(rowOf({ ...build, group, state, line_code }));
      const items = outline(await openMenu());
      expect(items, `${state} ${line_code}`).not.toContain('Pause');
      expect(items.includes('Stop'), `${state} ${line_code}`).toBe(stops);
      view.unmount();
    }
  });

  /* Its wrap-up already waits for the agent's work outside Cowork, and a second Pause would change nothing. */
  it.each([
    ['stop_wrap_up_unfinished', 'Pause not finished: it set a wait before writing its note'],
    ['stop_wrap_up_waits_outside', 'Writes its note and pauses when its wait ends'],
  ] as const)('offers Stop and no second Pause on a waiting outside row whose line is %s', async (line_code, text) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'idle', state: 'waiting_outside', line_code, line_args: { ...build.line_args, cause: 'waiting_set' } }));
    expect(lineOf()!.textContent).toBe(text);
    expect(stateOf()).toEqual(['Pausing', '17 min']);
    const menu = await openMenu();
    expect(outline(menu).slice(0, 5)).toEqual(['Open', 'Open Terminal', '-', 'Stop', '-']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
  });

  it.each([
    ['stopping_turn', null, 'Stopping its turn'],
    ['stopping_wrap_up', null, 'Writing its note'],
    ['stop_wrap_up_waits_draft', null, 'Pause waits for your unsent text in its terminal'],
    ['stop_wrap_up_typed_not_sent', null, 'The request for its note is typed, not sent. Press Enter in its terminal, or use Stop.'],
    ['stop_wrap_up_unfinished', 'background_tasks', 'Pause not finished: it left background tasks running before writing its note'],
    ['stop_wrap_up_unfinished', 'recurring_crons', 'Pause not finished: it scheduled a recurring task before writing its note'],
    ['stop_wrap_up_unfinished', 'waiting_set', 'Pause not finished: it set a wait before writing its note'],
    ['stop_wrap_up_unfinished', 'turn_running', 'Pause not finished: its turn is still running'],
    ['stop_wrap_up_unfinished', 'turn_dialog', 'Pause not finished: a dialog is open in its terminal'],
    ['stop_wrap_up_unfinished', 'turn_no_row', 'Pause not finished: Cowork can’t find its terminal'],
    ['stop_wrap_up_unfinished', 'note_running', 'Pause not finished: still writing its note'],
  ] as const)('reads Pausing with its line at %s (cause: %s), and its button stops it now', async (line_code, cause, text) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...pausing, line_code, line_args: { ...build.line_args, cause } }));
    expect(stateOf()).toEqual(['Pausing', '17 min']);
    expect(lineOf()!.textContent).toBe(text);
    expect(detailOf()).toBeNull();
    expect(buttonsOf()).toEqual(['Stop Build']);
    await userEvent.click(within(rowEl()).getByRole('button', { name: 'Stop Build' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
  });

  it.each(['button', 'menu'] as const)('asks the agent to write its note and pause, by its session id, from its %s, and says so to a screen reader alone', async (from) => {
    const pause = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const onOpenAgent = vi.fn();
    render(rowOf(working, { onOpenAgent }));
    await userEvent.click(from === 'button' ? within(rowEl()).getByRole('button', { name: 'Pause Build' })
      : within(await openMenu()).getByRole('menuitem', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledExactlyOnceWith('n1');
    expect(stopNow).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Pause requested');
    expect(screen.getByRole('status')).toHaveClass('sr-only');
    expect(detailOf()).toBeNull();
    expect(onOpenAgent).not.toHaveBeenCalled();
  });

  it('turns its Pause into Stop in place once the agent pauses, and a second press meant for Pause stops nothing', async () => {
    vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = render(rowOf(working));
    const button = within(rowEl()).getByRole('button', { name: 'Pause Build' });
    await userEvent.click(button);
    view.rerender(rowOf(pausing));
    expect(within(rowEl()).getByRole('button', { name: 'Stop Build' })).toBe(button);
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(stopNow).not.toHaveBeenCalled();
  });

  it.each(['stopped', 'failed', 'interrupted', 'done'] as const)('drops "Stop requested" once the agent reads %s, and keeps it gone after a resume', async (state) => {
    vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = render(rowOf(working));
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Stop' }));
    expect(screen.getByText('Stop requested')).toBeVisible();
    view.rerender(rowOf({ ...build, group: 'stopped', state, line_code: 'stopped', action_code: 'resume' }));
    expect(screen.queryByText('Stop requested')).toBeNull();
    view.rerender(rowOf(working));
    expect(screen.queryByText('Stop requested')).toBeNull();
  });

  it('asks a working Anton agent to write its note and pause, as any other agent', async () => {
    const pause = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    render(rowOf({ ...answer, group: 'working', state: 'working', line_code: 'working' }));
    const menu = await openMenu('Answer');
    expect(within(menu).getByRole('menuitem', { name: 'Pause' })).toHaveAccessibleDescription(PAUSE_HINT);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledExactlyOnceWith('a1');
    expect(screen.getByRole('status')).toHaveTextContent('Pause requested');
  });

  it('says on a second line that a Pause desktop main refused, or could not send, failed', async () => {
    const pause = vi.spyOn(factoryLaunch, 'stop').mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC unavailable'));
    render(rowOf(working));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Pause' }));
      expect(within(detailOf()!).getByRole('alert')).toHaveTextContent('Cowork couldn’t request a pause. Try again.');
    }
    expect(pause.mock.calls).toEqual([['n1'], ['n1']]);
  });

  it('keeps Answer on an agent whose pause waits on its ask, and says after the ask that it then pauses', () => {
    render(rowOf({ ...build, line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now' }, { ask: ask('ask-1', { kind: 'plan_review', session_id: 'n1' }) }));
    expect(stateOf()).toEqual(['Needs you', '17 min']);
    expect(lineOf()!.textContent).toBe('Its plan is ready · pauses after you answer');
    expect(buttonsOf()).toEqual(['Answer Build']);
  });

  it('reads Paused once the agent wrote its note, and Stopped for any other end of a stop', () => {
    const stopped: InboxAgent = { ...build, group: 'stopped', state: 'stopped', state_since: minutesAgo(30) };
    const view = render(rowOf({ ...stopped, line_code: 'stopped_wrote_note' }));
    expect([...stateOf(), lineOf()!.textContent]).toEqual(['Paused', '30 min', 'Wrote its note']);
    view.rerender(rowOf({ ...stopped, line_code: 'stopped_no_note' }));
    expect([...stateOf(), lineOf()!.textContent]).toEqual(['Stopped', '30 min', 'Stopped before it wrote its note']);
    view.rerender(rowOf({ ...stopped, line_code: 'stopped' }));
    expect([...stateOf(), lineOf()!.textContent]).toEqual(['Stopped', '30 min', 'Stopped before a clean pause']);
  });
});

describe("an Anton row's page and artifacts", () => {
  const page = { page_id: 'page-7', title: 'Retry limits in our other jobs' };
  const working = { ...answer, group: 'working' as const, state: 'working' as const, line_code: 'working' as const, latest_page: page };
  const row = () => document.querySelector<HTMLElement>('[data-session-id="a1"]')!;
  const card = (n: number, title: string): ArtifactViewerArtifact => ({
    id: n.toString(16).padStart(32, '0'), path: `/general/.anton/artifacts/${n}/index.html`, title, type: 'html-app',
    originConversationId: 'a1',
  });

  it.each([
    ['working', working],
    ['idle', { ...working, group: 'idle' as const, state: 'idle' as const, line_code: 'idle' as const }],
  ])('reads "Wrote a page: <title>" and Open on its one line while it is %s, and Open shows the page', async (_state, anton) => {
    const onOpenPage = vi.fn();
    const onOpenAgent = vi.fn();
    render(rowOf(anton, { onOpenPage, onOpenAgent }));
    const open = within(row()).getByRole('button', { name: 'Open Retry limits in our other jobs' });
    expect(open).toHaveTextContent(/^Open$/);
    expect(lineOf('a1')!.textContent).toBe('Wrote a page: Retry limits in our other jobs');
    expect(lineOf('a1')!.nextElementSibling).toBe(open);
    expect(detailOf('a1')).toBeNull();
    await userEvent.click(open);
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith({ id: 'page-7', title: 'Retry limits in our other jobs', projectId: 'p1' });
    /* Open is the row's own control, so the press opens no agent page. */
    expect(onOpenAgent).not.toHaveBeenCalled();
  });

  it('opens the same page with Cmd or Ctrl held', () => {
    const onOpenPage = vi.fn();
    render(rowOf(working, { onOpenPage }));
    fireEvent.click(within(row()).getByRole('button', { name: 'Open Retry limits in our other jobs' }), { metaKey: true });
    fireEvent.click(within(row()).getByRole('button', { name: 'Open Retry limits in our other jobs' }), { ctrlKey: true });
    expect(onOpenPage.mock.calls).toEqual(Array(2).fill([{ id: 'page-7', title: 'Retry limits in our other jobs', projectId: 'p1' }]));
  });

  it('keeps its one line while its session wrote no page', () => {
    render(rowOf({ ...working, latest_page: null }));
    expect(row()).not.toHaveTextContent('Wrote a page');
    expect(row().querySelector('.factory-row__detail')).toBeNull();
  });

  it.each([
    ['needs you', { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, 'Waits for your answer'],
    ['starting', { group: 'working', state: 'starting', line_code: 'starting' }, 'Starting…'],
    ['pausing', { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }, 'Writing its note'],
    ['paused', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Wrote its note'],
    ['stopped', { group: 'stopped', state: 'stopped', line_code: 'stopped_no_note' }, 'Stopped before it wrote its note'],
    ['interrupted', { group: 'stopped', state: 'interrupted', line_code: 'interrupted' },
      'Interrupted when Cowork closed, in the middle of a step'],
    /* The state reads Stopped, so the line says that it failed. */
    ['failed', { group: 'stopped', state: 'failed', line_code: 'failed' }, 'Failed'],
    ['ended', { group: 'ended', state: 'done', line_code: 'chat_deleted' }, 'Its chat was deleted'],
  ] as const)('keeps its own line, not the page, while it is %s', (_name, fields, text) => {
    render(rowOf({ ...working, ...fields }));
    expect(lineOf('a1')!.textContent).toBe(text);
    expect(row()).not.toHaveTextContent('Wrote a page');
    /* With no artifact of its chat, it names none. */
    expect(row()).not.toHaveTextContent('Artifacts:');
    expect(within(row()).queryByRole('button', { name: 'Open Retry limits in our other jobs' })).toBeNull();
    expect(detailOf('a1')).toBeNull();
  });

  it("names no page on another harness's row", () => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', latest_page: page }));
    expect(document.querySelector('[data-session-id="n1"]')).not.toHaveTextContent('Wrote a page');
  });

  it('links each artifact its chat made on its second line, under the page, and a link opens that artifact', async () => {
    const onOpenArtifact = vi.fn();
    const onOpenAgent = vi.fn();
    const dashboard = card(1, 'Sync dashboard');
    render(rowOf(working, { artifacts: [dashboard, card(2, 'Retry report')], onOpenArtifact, onOpenAgent }));
    expect(lineOf('a1')).toHaveTextContent(/^Wrote a page: Retry limits in our other jobs$/);
    expect(detailOf('a1')).toHaveTextContent(/^Artifacts: Sync dashboard · Retry report$/);
    await userEvent.click(within(detailOf('a1')!).getByRole('button', { name: 'Sync dashboard' }));
    expect(onOpenArtifact).toHaveBeenCalledExactlyOnceWith(dashboard);
    expect(onOpenAgent).not.toHaveBeenCalled();
  });

  it('grows a second line for its artifacts alone, and keeps its menu button when the line comes', () => {
    const view = render(rowOf({ ...working, latest_page: null }));
    const menu = screen.getByRole('button', { name: 'More for Answer' });
    menu.focus();
    expect(row().querySelector('.factory-row__detail')).toBeNull();
    view.rerender(rowOf({ ...working, latest_page: null }, { artifacts: [card(1, 'Sync dashboard')] }));
    expect(row().querySelector('.factory-row__detail')).toHaveTextContent(/^Artifacts: Sync dashboard$/);
    expect(screen.getByRole('button', { name: 'More for Answer' })).toBe(menu);
    expect(menu).toHaveFocus();
  });
});

describe("a step's earlier attempts", () => {
  const first = agent('b1', build.work_item_id, { name: 'build-1', group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(14) });
  const second = agent('b2', build.work_item_id, { name: 'build-2', group: 'ended', state: 'done', line_code: 'done', state_since: minutesAgo(9) });
  const attempts = [{ agent: second, number: 2 }, { agent: first, number: 1 }];
  const attemptOf = (props: Partial<AttemptRowProps> = {}) => <ListGroup aria-label="Agents">
    <AttemptRow attempt={attempts[0]} work="done" stepTitle="Build" end={null} listId="agents" cost={undefined} showCost={false} now={NOW} {...props} />
  </ListGroup>;

  it('offers no button on a step that ran once', () => {
    render(rowOf(build));
    expect(screen.queryByRole('button', { name: /earlier attempt/ })).toBeNull();
  });

  it("counts them on a link at its line's end, which names the rows it shows once they show and says whether they show", () => {
    const view = render(rowOf(build, { step: { kind: 'step', step: 'plan' }, attempts: attempts.slice(1) }));
    const one = screen.getByRole('button', { name: '1 earlier attempt' });
    expect(one).toHaveAttribute('aria-expanded', 'false');
    /* Closed, the rows aren't in the page, so the button names none. */
    expect(one).not.toHaveAttribute('aria-controls');
    expect([...partOf('.factory-agents__context')!.children].map(part => part.textContent))
      .toEqual(['Build plan', 'Waits for your answer', '1 earlier attempt']);
    view.rerender(rowOf(build, { attempts, attemptsOpen: true }));
    const two = screen.getByRole('button', { name: '2 earlier attempts' });
    expect(two).toHaveAttribute('aria-expanded', 'true');
    expect(two).toHaveAttribute('aria-controls', `${attemptRowId('agents', 'b2')} ${attemptRowId('agents', 'b1')}`);
  });

  it('opens and closes them from the button, which does not open the agent', async () => {
    const onToggleAttempts = vi.fn();
    const onOpenAgent = vi.fn();
    render(rowOf(build, { attempts, onToggleAttempts, onOpenAgent }));
    await userEvent.click(screen.getByRole('button', { name: '2 earlier attempts' }));
    expect(onToggleAttempts).toHaveBeenCalledOnce();
    expect(onOpenAgent).not.toHaveBeenCalled();
  });

  it('draws an attempt as a nested row: its number, its state and time, why it was replaced, its cost and Open', async () => {
    const onOpenAgent = vi.fn();
    render(attemptOf({ end: { reason: 'sent_back', note: 'Keep the slow tests in their own job.' }, onOpenAgent, showCost: true,
      cost: { ...cost, session_id: 'b2', usd_priced: 410_000 } }));
    const row = rowEl('b2');
    expect(row).toHaveAttribute('id', attemptRowId('agents', 'b2'));
    expect(row).toHaveClass('factory-agents__attempt');
    expect(stateOf('b2')).toEqual(['Done', '9 min']);
    expect(lineOf('b2')!.textContent).toBe('Sent back with a note “Keep the slow tests in their own job.”');
    expect(partOf('.factory-agents__cost', 'b2')).toHaveTextContent(/^\$0\.41$/);
    /* An attempt has no harness label and no menu, and its columns hold their places. */
    expect(partOf('.factory-row__chips', 'b2')).toBeNull();
    expect(partOf('.factory-agents__menu', 'b2')).toBeEmptyDOMElement();
    expect(partOf('.factory-agents__act', 'b2')!.nextElementSibling).toBe(partOf('.factory-agents__menu', 'b2'));
    expect(within(row).getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual([
      'Build · Attempt 2 · Done · 9 min · Sent back with a note · $0.41', 'Open attempt 2 of Build, read-only',
    ]);
    await userEvent.click(within(row).getByRole('button', { name: 'Open attempt 2 of Build, read-only' }));
    await userEvent.click(within(row).getByRole('button', { name: /^Build · Attempt 2/ }));
    expect(onOpenAgent.mock.calls).toEqual([['b2'], ['b2']]);
  });

  it.each([
    ['no_handoff', 'No hand-off'], ['run_again', 'Run again'], ['sent_back', 'Sent back with a note'],
  ] as const)('reads %s as "%s", with no note', (reason, words) => {
    render(attemptOf({ end: { reason, note: null } }));
    expect(lineOf('b2')!.textContent).toBe(words);
  });

  it('leaves the reason empty until the history says it, and the cost column empty with no cost, and says a cost it can’t count is unavailable', () => {
    const view = render(attemptOf());
    const row = () => rowEl('b2');
    expect(lineOf('b2')).toBeNull();
    expect(row().querySelector('.factory-agents__cost')).toBeNull();
    view.rerender(attemptOf({ showCost: true }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2', cost_unavailable: true } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^unavailable$/);
    /* An attempt whose records the user deleted keeps no cost, as its row would. */
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2' } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^\$3\.10$/);
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2' }, attempt: { agent: { ...second, records_deleted: true }, number: 2 } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
  });

  it('says after why it was replaced that its records were deleted', () => {
    const deleted = { agent: { ...second, records_deleted: true }, number: 2 };
    const view = render(attemptOf({ attempt: deleted, end: { reason: 'no_handoff', note: null } }));
    expect(lineOf('b2')!.textContent).toBe('No hand-off · ' + RECORDS_LINE);
    expect(within(rowEl('b2')).getByRole('button', { name: /^Build · Attempt 2/ })).toHaveAccessibleName(expect.stringContaining(RECORDS_LINE));
    view.rerender(attemptOf({ attempt: deleted }));
    expect(lineOf('b2')!.textContent).toBe(RECORDS_LINE);
  });
});

describe("the coordinator's row", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const coordinator = (fields: Partial<InboxAgent>) => agent('coord', null, {
    name: 'coordinator', flow_agent: 'coordinator', pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' }, launched_at: minutesAgo(160), ...fields,
  });
  /* The coordinator's line: its state and time, its project where a step
     would read, and its harness and model. */
  const expectLine = (project: string, picks: string, state: [word: string, time: string]) => {
    expect(partOf('.factory-agents__step', 'coord')).toHaveTextContent(project);
    expect(within(rowEl('coord')).getByText(picks)).toBeVisible();
    expect(stateOf('coord')).toEqual(state);
  };
  const detail = () => detailOf('coord');
  const ownLine = () => lineOf('coord')?.textContent ?? null;
  const show = (row: InboxAgent) => render(<ListGroup aria-label="The coordinator">
    <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={row} projectName={() => 'general'} now={NOW} models={undefined} onOpen={vi.fn()} />
  </ListGroup>);

  /* A coordinator whose project was deleted keeps the Claude path its pick
     stored, with no model and no effort, as the sidecar's row holds it. */
  it('names the Claude path of an ended coordinator whose project and model are gone', () => {
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={coordinator({ group: 'ended', state: 'done', line_code: 'done',
        pick: { model: null, effort: null, launch_mode: 'own_login' } })}
        projectName={() => undefined} now={NOW} models={undefined} onOpen={vi.fn()} />
    </ListGroup>);
    const row = document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    expect(within(row).getByText('Claude · your sign-in')).toBeVisible();
  });

  it('names the missing-transcript coordinator action as a new start', () => {
    show(coordinator({ group: 'ended', state: 'done', action_code: 'resume', line_code: 'transcript_missing' }));
    expect(screen.getByRole('button', { name: 'Start new agent' })).toBeVisible();
  });

  it('says asks show in its terminal at watch level telemetry, and Open Terminal in its menu opens its tab on Terminal', async () => {
    const opened = vi.fn();
    const stop = onFactoryAgentPageSelection(opened);
    const onOpen = vi.fn();
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={coordinator({ harness: 'codex_tab', pick: { model: null }, watch_level: 'telemetry',
        watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal' })}
        projectName={() => 'general'} now={NOW} models={undefined} onOpen={onOpen} />
    </ListGroup>);
    expectLine('The general project', 'Codex · your sign-in', ['Working', '31 min']);
    expect(within(detail()!).getByText('Asks show in its terminal · chat view unavailable')).toHaveClass('text-warning-text');
    expect(within(rowEl('coord')).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    await userEvent.click(within(await openMenu('Coordinator')).getByRole('menuitem', { name: 'Open Terminal' }));
    stop();
    expect(opened).toHaveBeenCalledExactlyOnceWith('coord', true);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Open the coordinator/ })).toBeVisible();
  });

  it('offers Open Terminal at full watch too, since its page has a Terminal', async () => {
    show(coordinator({ harness: 'codex_tab', watch_level: 'full' }));
    expect(outline(await openMenu('Coordinator'))).toContain('Open Terminal');
    expect(screen.queryByText(/Asks show in its terminal/)).toBeNull();
  });

  it('offers no Open while no coordinator panel can open it, and Answer opens its terminal', async () => {
    const onOpenAgent = vi.fn();
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' })}
        projectName={() => 'general'} now={NOW} models={undefined} onOpenAgent={onOpenAgent} />
    </ListGroup>);
    expect(screen.getByText('Coordinator')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Open/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Answer Coordinator' }));
    expect(onOpenAgent).toHaveBeenCalledExactlyOnceWith('coord', true);
    expect(outline(await openMenu('Coordinator'))).toEqual(['Open Terminal', '-', 'Pause', 'Stop', '-', 'End agent', 'Delete records… (once it pauses or stops)']);
  });

  it('opens its own page from Answer, or its terminal when the row says so', async () => {
    const onOpen = vi.fn();
    const onOpenAgent = vi.fn();
    const needsYou = coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' });
    const rowWith = (row: InboxAgent) => <ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={row} asks={[ask('ask-1', { session_id: 'coord', kind: 'question' })]} now={NOW} models={undefined}
        onOpen={onOpen} onOpenAgent={onOpenAgent} />
    </ListGroup>;
    const view = render(rowWith(needsYou));
    expect(ownLine()).toBe('Asks you a question');
    await userEvent.click(screen.getByRole('button', { name: 'Answer Coordinator' }));
    expect([onOpen.mock.calls, onOpenAgent.mock.calls]).toEqual([[['coord']], []]);
    view.rerender(rowWith({ ...needsYou, action_code: 'open_terminal' }));
    await userEvent.click(screen.getByRole('button', { name: 'Answer Coordinator' }));
    expect([onOpen.mock.calls, onOpenAgent.mock.calls]).toEqual([[['coord']], [['coord', true]]]);
  });

  it("names an Anton coordinator's MindsHub model by the name Cowork's composer gives it", () => {
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={coordinator({ harness: 'anton', group: 'idle', state: 'idle', line_code: 'idle',
        pick: { model: 'sonnet-5-5', effort: 'medium' } })} projectName={() => 'general'} now={NOW}
        models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }]} />
    </ListGroup>);
    expectLine('The general project', 'Anton · Sonnet 5.5', ['Idle', '31 min']);
  });

  it('says its state and how long it has been in it, as any row does, and never how long it has been open', () => {
    const since = { state_since: minutesAgo(6) };
    const view = show(coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', ['Needs you', '6 min']);
    expect(ownLine()).toBe('Waits for your answer');
    expect(detail()).toBeNull();
    view.unmount();

    show(coordinator({ group: 'working', state: 'working', line_code: 'working', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', ['Working', '6 min']);
    expect(ownLine()).toBeNull();
    expect(rowEl('coord')).not.toHaveTextContent(/open 2 h/);
  });

  it('asks to continue on its line, with Resume, for a restored coordinator whose quit cut its step', () => {
    const since = { state_since: minutesAgo(2) };
    const restored = show(coordinator({ group: 'idle', state: 'idle', line_code: 'interrupted_step', action_code: 'resume', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', ['Idle', '2 min']);
    expect(ownLine()).toBe('It was mid-turn. Continue?');
    expect(buttonsOf('coord')).toEqual(['Resume Coordinator']);
    expect(detail()).toBeNull();
    restored.unmount();

    show(coordinator({ group: 'idle', state: 'idle', line_code: 'idle', ...since }));
    expect(ownLine()).toBeNull();
    expect(buttonsOf('coord')).toEqual([]);
  });

  it('says on its line how it stopped, or that it starts, and never on a second line', () => {
    for (const [fields, word, line] of [
      [{ group: 'stopped', state: 'interrupted', line_code: 'interrupted' }, 'Stopped', 'Interrupted when Cowork closed, in the middle of a step'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped' }, 'Stopped', 'Stopped before a clean pause'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Paused', 'Wrote its note'],
      [{ group: 'working', state: 'starting', line_code: 'starting' }, 'Working', 'Starting…'],
    ] as const) {
      const view = show(coordinator({ ...fields, state_since: minutesAgo(20) }));
      expectLine('The general project', 'Claude · your sign-in · Opus 5.5', [word, '20 min']);
      expect(ownLine()).toBe(line);
      expect(detail(), line).toBeNull();
      view.unmount();
    }
  });

  it('shows no Pause button while it works, and holds Pause and Stop in its menu, which send them', async () => {
    const pause = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    show(coordinator({ group: 'working', state: 'working', line_code: 'working' }));
    expect(buttonsOf('coord')).toEqual([]);
    const menu = await openMenu('Coordinator');
    expect(outline(menu)).toEqual(['Open', 'Open Terminal', '-', 'Pause', 'Stop', '-', 'End agent', 'Delete records… (once it pauses or stops)']);
    expect(within(menu).getByRole('menuitem', { name: 'Pause' })).toHaveAccessibleDescription(PAUSE_HINT);
    expect(within(menu).getByRole('menuitem', { name: 'Stop' })).toHaveAccessibleDescription(STOP_HINT);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledExactlyOnceWith('coord');
    expect(stopNow).not.toHaveBeenCalled();
    await userEvent.click(within(await openMenu('Coordinator')).getByRole('menuitem', { name: 'Stop' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
  });

  it('ends from its menu until it has ended, and deletes its records once it stopped or ended', async () => {
    const onEnd = vi.fn();
    const onDeleteRecords = vi.fn();
    const rowWith = (row: InboxAgent) => <ListGroup aria-label="The coordinator">
      <CoordinatorRow agent={row} now={NOW} models={undefined} onOpen={vi.fn()} onEnd={onEnd} onDeleteRecords={onDeleteRecords} />
    </ListGroup>;
    const stopped = coordinator({ group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume' });
    const view = render(rowWith(stopped));
    await userEvent.click(within(await openMenu('Coordinator')).getByRole('menuitem', { name: 'End agent' }));
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(stopped);
    await userEvent.click(within(await openMenu('Coordinator')).getByRole('menuitem', { name: 'Delete records…' }));
    expect(onDeleteRecords).toHaveBeenCalledExactlyOnceWith(stopped);
    view.rerender(rowWith(coordinator({ group: 'ended', state: 'done', line_code: 'done' })));
    expect(outline(await openMenu('Coordinator'))).toEqual(['Open', '-', 'Delete records…']);
  });

  describe("while a pause or a Stop of it hasn't finished", () => {
    const pausing = (fields: Partial<InboxAgent>) => coordinator({
      group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now', state_since: minutesAgo(3), ...fields,
    });
    const row = () => rowEl('coord');
    const cause = (name: InboxAgent['line_args']['cause']) => ({ ...coordinator({}).line_args, cause: name });

    it('reads Pausing with its line, and Stop stops it now and says so to a screen reader alone', async () => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(pausing({}));
      expectLine('The general project', 'Claude · your sign-in · Opus 5.5', ['Pausing', '3 min']);
      expect(ownLine()).toBe('Writing its note');
      const button = within(row()).getByRole('button', { name: 'Stop Coordinator' });
      expect(button).toBeEnabled();
      await userEvent.click(button);
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
      expect(within(row()).getByRole('status')).toHaveTextContent('Stop requested');
      expect(within(row()).getByRole('status')).toHaveClass('sr-only');
      expect(detail()).toBeNull();
    });

    it('keeps Stop off while its request is out, and says on a second line that a refused stop failed', async () => {
      let answer: (accepted: boolean) => void = () => undefined;
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockReturnValue(new Promise<boolean>(resolve => { answer = resolve; }));
      show(pausing({}));
      const button = within(row()).getByRole('button', { name: 'Stop Coordinator' });
      await userEvent.click(button);
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveFocus();
      expect(stopNow).toHaveBeenCalledTimes(1);
      await act(async () => { answer(false); });
      expect(button).toBeEnabled();
      expect(within(detail()!).getByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    });

    it("stops with Ctrl+C from its button once Esc didn't stop its turn", async () => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(pausing({ state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' }));
      expect(ownLine()).toBe('Esc didn’t stop the turn');
      await userEvent.click(within(row()).getByRole('button', { name: 'Stop Coordinator' }));
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', true, false);
    });

    it.each([
      ['dialog', 'Pause not finished: a dialog in its terminal keeps Cowork from asking for its note'],
      ['no_row', 'Pause not finished: Cowork can’t find its terminal to ask for its note'],
      ['not_typed', 'Pause not finished: Cowork couldn’t ask it for its note'],
    ] as const)('says Cowork could not ask it for its note because of %s, with Stop as its button', async (name, text) => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(pausing({ line_code: 'stop_wrap_up_unfinished', line_args: cause(name) }));
      expect(ownLine()).toBe(text);
      await userEvent.click(within(row()).getByRole('button', { name: 'Stop Coordinator' }));
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
    });

    it('offers Stop on a pause that waits on a usage limit, though its line names no action', () => {
      show(pausing({ state: 'limit_reached', line_code: 'stop_wrap_up_waits_limit', action_code: null }));
      expect(stateOf('coord')).toEqual(['Pausing', '3 min']);
      expect(ownLine()).toBe('Pauses when the usage limit ends');
      expect(buttonsOf('coord')).toEqual(['Stop Coordinator']);
    });

    it('shows no Pause or Stop button on a coordinator that plainly works, waits or starts', () => {
      for (const [fields, buttons] of [
        [{ group: 'working', state: 'working', line_code: 'working' }, []],
        [{ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, ['Answer Coordinator']],
        [{ group: 'working', state: 'starting', line_code: 'starting' }, []],
        [{ group: 'working', state: 'limit_reached', line_code: 'limit_reached' }, []],
      ] as const) {
        const view = show(coordinator(fields));
        expect(buttonsOf('coord'), fields.line_code).toEqual(buttons);
        expect(detail(), fields.line_code).toBeNull();
        view.unmount();
      }
    });

    it('keeps its line in place when its button goes', () => {
      const props = { projectName: () => 'general', now: NOW, models: undefined, onOpen: vi.fn() };
      const forced = pausing({ state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' });
      const view = render(<ListGroup aria-label="The coordinator"><CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={forced} {...props} /></ListGroup>);
      const line = lineOf('coord');
      expect(buttonsOf('coord')).toEqual(['Stop Coordinator']);
      view.rerender(<ListGroup aria-label="The coordinator"><CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={{ ...forced, action_code: null }} {...props} /></ListGroup>);
      expect(lineOf('coord')).toBe(line);
      expect(ownLine()).toBe('Esc didn’t stop the turn');
      expect(buttonsOf('coord')).toEqual([]);
    });
  });

  it('says its records were deleted, as Delete all leaves a coordinator, in place of its own line and beside its elapsed time', () => {
    for (const [fields, word] of [
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped' }, 'Stopped'],
      [{ group: 'stopped', state: 'interrupted', line_code: 'interrupted' }, 'Stopped'],
      [{ group: 'working', state: 'working', line_code: 'working' }, 'Working'],
      [{ group: 'ended', state: 'done', line_code: 'done' }, 'Done'],
    ] as const) {
      const view = show(coordinator({ ...fields, state_since: minutesAgo(20), records_deleted: true }));
      expectLine('The general project', 'Claude · your sign-in · Opus 5.5', [word, '20 min']);
      expect(ownLine(), fields.state).toBe(RECORDS_LINE);
      expect(detail(), fields.state).toBeNull();
      view.unmount();
    }
  });

  it('shows its state on a chip with its dot and its word, and draws no box', () => {
    const cases: [Partial<InboxAgent>, string, string][] = [
      [{ group: 'idle', state: 'idle', line_code: 'idle' }, 'Idle', 'idle'],
      [{ group: 'working', state: 'working', line_code: 'working' }, 'Working', 'working'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(20) }, 'Stopped', 'stopped'],
      [{ group: 'ended', state: 'done', line_code: 'done' }, 'Done', 'done'],
      [{ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, 'Needs you', 'needs_you'],
    ];
    for (const [fields, word, dot] of cases) {
      const view = show(coordinator(fields));
      expect(chipOf('coord')).toHaveTextContent(new RegExp(`^${word}$`));
      expect([...rowEl('coord').querySelectorAll('.factory-dot')].map(shown => shown.getAttribute('data-state'))).toEqual([dot]);
      /* The coordinator's row draws as any row: no box, whatever its state. */
      expect(rowEl('coord').className).not.toMatch(/border|rounded|warning|bg-/);
      view.unmount();
    }
  });

  it('ends its row with its button and its menu on the columns of every other row, and has no cost column', () => {
    show(coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }));
    expect(partOf('.factory-row__line', 'coord')!.lastElementChild).toBe(partOf('.factory-agents__menu', 'coord'));
    expect(partOf('.factory-agents__act', 'coord')!.nextElementSibling).toBe(partOf('.factory-agents__menu', 'coord'));
    expect(partOf('.factory-agents__cost', 'coord')).toBeNull();
    /* Open is in its menu. */
    expect(within(rowEl('coord')).queryByRole('button', { name: 'Open' })).toBeNull();
  });

  it("gives the Coordinator group bar the dot of the coordinator that most needs the user", () => {
    const of = (id: string, group: InboxAgent['group']) => agent(id, null, { flow_agent: 'coordinator', group, state: group === 'ended' ? 'done' : group });
    expect(coordinatorsDot([of('c1', 'idle'), of('c2', 'needs_you')])).toBe('needs_you');
    expect(coordinatorsDot([of('c1', 'idle'), of('c2', 'working'), of('c3', 'stopped')])).toBe('working');
    expect(coordinatorsDot([of('c1', 'stopped'), of('c2', 'idle')])).toBe('stopped');
  });

  it("lights the project's coordinator, live or last ended, while its change card waits", () => {
    const change = (project: string, state: FactoryAsk['state'] = 'open') =>
      ask('change-' + project, { kind: 'work_item_change', project_id: project, state, answerable_in: ['inbox'] });
    const live = coordinator({ group: 'working', state: 'working', line_code: 'working' });
    const ended = agent('old', null, { flow_agent: 'coordinator', project_id: 'p2', group: 'ended', state: 'done' });
    const lit = changeCardCoordinators([live, ended], [change('p1'), change('p2'), change('p3'), change('p1', 'answered')]);
    expect([...lit]).toEqual(['coord', 'old']);
    expect(coordinatorsDot([live], lit)).toBe('needs_you');
    expect(changeCardCoordinators([live], [change('p1', 'answered')]).size).toBe(0);
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={live} changeWaits asks={[change('p1')]} projectName={() => 'general'} now={NOW} models={undefined} />
    </ListGroup>);
    /* The card waits on the user, so the working coordinator reads as waiting, and its line names the card. */
    expect(chipOf('coord')).toHaveAttribute('data-state', 'needs_you');
    expect(chipOf('coord')).toHaveTextContent(/^Needs you$/);
    expect(lineOf('coord')).toHaveTextContent(/^Suggests a change$/);
    expect(buttonsOf('coord')).toEqual(['Answer Coordinator']);
  });

  it("opens its page for its change card, also when its other asks show in its terminal", async () => {
    const onOpen = vi.fn();
    const onOpenAgent = vi.fn();
    const change = ask('change-p1', { kind: 'work_item_change', project_id: 'p1', state: 'open', answerable_in: ['inbox'] });
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={coordinator({ group: 'working', state: 'working', line_code: 'working', watch_action_code: 'open_terminal' })}
        changeWaits asks={[change]} projectName={() => 'general'} now={NOW} models={undefined} onOpen={onOpen} onOpenAgent={onOpenAgent} />
    </ListGroup>);
    await userEvent.click(screen.getByRole('button', { name: 'Answer Coordinator' }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith('coord');
    expect(onOpenAgent).not.toHaveBeenCalled();
  });
});

describe("an agent's queue under its row", () => {
  const OLDER = 'rec_' + 'a'.repeat(32);
  const NEWER = 'rec_' + 'b'.repeat(32);
  const queued = (id: string, sessionId: string, text: string): QueuedText => ({
    kind: 'text', id, sessionId, agentName: 'Build', box: 'dock', text, reason: 'no_input_state', queuedAt: '2026-12-09T10:00:00Z',
  });
  /* A window store whose snapshot holds `queue`. */
  function storeWith(queue: SendQueueSnapshot) {
    return createSendQueueStore({ type: vi.fn(), act: vi.fn(), snapshot: vi.fn(async () => queue), onChanged: () => () => {} });
  }
  const settle = () => act(() => new Promise<void>(resolve => { setTimeout(resolve, 0); }));

  it('reads "Queued for {agent}:" under the row, oldest first, with buttons that take the pointer above the row', async () => {
    const store = storeWith({
      queues: [{ sessionId: 'n1', agentName: 'Build', items: [queued(OLDER, 'n1', 'also log the wait'), queued(NEWER, 'n1', 'and the backoff')] }],
      returned: [],
    });
    const open = vi.fn();
    render(<SendQueueStoreProvider value={store}>{rowOf(build, { onOpenAgent: open })}</SendQueueStoreProvider>);
    await settle();
    const list = screen.getByRole('region', { name: 'Queued for Build:' });
    expect(list).toHaveClass('factory-agents__queue');
    expect(list.closest('[data-session-id]')).toHaveAttribute('data-session-id', 'n1');
    expect(within(list).getAllByRole('listitem').map(row => row.dataset.queuedId)).toEqual([OLDER, NEWER]);
    /* The menu's edge and its divider run no item. */
    const menu = await openQueuedMenu(within(list).getAllByRole('listitem')[0]);
    fireEvent.click(menu);
    fireEvent.click(within(menu).getByRole('separator'));
    await closeQueuedMenu();
    expect(open).not.toHaveBeenCalled();
    await pickQueuedAction(within(list).getAllByRole('listitem')[0], 'Edit');
    expect(open).not.toHaveBeenCalled();
    expect(within(list).getByRole('textbox', { name: 'Queued text for Build' })).toHaveValue('also log the wait');
  });

  /* Below full watch the item waits for the turn's end, or after a sidecar
     restart for the tab to read idle, in the row's own cause words. */
  it.each([
    ['a watch cause', { watch_level: 'agent_list', watch_cause: 'trust_declined' },
      'Waits until Build’s turn ends.'],
    ['a sidecar restart', { watch_level: 'none', watch_cause: 'sidecar_restarted' },
      'Waits until Build is idle in its tab with no dialog: Cowork restarted while it ran.'],
    ['full watch', { watch_level: 'full', watch_cause: null }, 'Waits until Build can take text.'],
  ] as const)('says why a no_input_state item waits under a row at %s', async (_label, fields, line) => {
    const store = storeWith({ queues: [{ sessionId: 'n1', agentName: 'Build', items: [queued(OLDER, 'n1', 'also log the wait')] }], returned: [] });
    render(<SendQueueStoreProvider value={store}>{rowOf({ ...build, ...fields })}</SendQueueStoreProvider>);
    await settle();
    const list = screen.getByRole('region', { name: 'Queued for Build:' });
    expect(within(list).getByText(line)).toBeVisible();
  });

  it("shows no queue under a row whose tab holds none, and the coordinator's own under its row", async () => {
    const store = storeWith({
      queues: [{ sessionId: 'coord', agentName: 'Coordinator', items: [queued(OLDER, 'coord', 'check the release notes')] }],
      returned: [],
    });
    render(<SendQueueStoreProvider value={store}>
      {rowOf(build)}
      <ListGroup aria-label="The coordinator">
        <CoordinatorRow onEnd={vi.fn()} onDeleteRecords={vi.fn()} agent={agent('coord', null, { name: 'coordinator', flow_agent: 'coordinator' })} now={NOW} models={undefined} />
      </ListGroup>
    </SendQueueStoreProvider>);
    await settle();
    const list = screen.getByRole('region', { name: 'Queued for Coordinator:' });
    expect(list.closest('[data-session-id]')).toHaveAttribute('data-session-id', 'coord');
    expect(screen.getAllByRole('region', { name: /^Queued for/ })).toEqual([list]);
  });
});

describe('an Agents row while the agent reads a tray send', () => {
  function traySend(id: string, state: TraySendState, more: Partial<TraySendRow> = {}): TraySendRow {
    return {
      send_id: id, page_id: 'pg', project_id: 'p1', session_id: 'n1', agent_name: 'build-1', state, reason: null, note_count: 2,
      created_at: minutesAgo(9), updated_at: minutesAgo(4), read_at: null, answered_at: null, resolved_at: null, reply: null,
      answered_version: null, closed: false, notes: [], work_item_id: null, sent_notes: [], sent_message: null, ...more,
    };
  }
  /* The window's open sends, as the store answers them. */
  function withSends(sends: TraySendRow[], row: InboxAgent) {
    const store = { subscribe: () => () => {}, getState: () => sends };
    return <OpenTraySendsProvider value={store}>{rowOf(row)}</OpenTraySendsProvider>;
  }
  const idle: InboxAgent = { ...build, group: 'idle', state: 'idle', line_code: 'idle' };

  const working: InboxAgent = { ...build, group: 'working', state: 'working', line_code: 'working' };

  it('says it works on the notes, counting from the send’s read time, on its one line', () => {
    render(withSends([traySend('s1', 'read', { read_at: minutesAgo(4) })], working));
    expect(lineOf()!.textContent).toBe('Working on your notes, from the tray · 4 min');
    expect(detailOf()).toBeNull();
  });

  it.each([
    ['needs the user', { ...build }, 'Waits for your answer'],
    ['pauses', { ...build, group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }, 'Writing its note'],
    ['paused', { ...build, group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }, 'Wrote its note'],
    ['is being stopped', { ...working, line_code: 'stopping_now' }, 'Ending its turn…'],
    ['failed', { ...build, group: 'stopped', state: 'failed', line_code: 'failed' }, 'Failed'],
  ] as [string, InboxAgent, string][])('keeps its own line over the tray line while the agent %s', (_name, row, line) => {
    render(withSends([traySend('s1', 'read', { read_at: minutesAgo(4) })], row));
    expect(lineOf()!.textContent).toBe(line);
    expect(screen.queryByText(/from the tray/)).toBeNull();
  });

  it('follows the send alone, never the writer’s own state', () => {
    render(withSends([traySend('s1', 'read', { read_at: minutesAgo(12) })], idle));
    expect(screen.getByText('Working on your notes, from the tray · 12 min')).toBeVisible();
  });

  it('takes the place of the page an Anton agent wrote last', () => {
    const page = { page_id: 'page-7', title: 'Retry limits in our other jobs' };
    const anton: InboxAgent = { ...answer, group: 'working', state: 'working', line_code: 'working', latest_page: page };
    render(withSends([traySend('s1', 'read', { session_id: 'a1', read_at: minutesAgo(4) })], anton));
    expect(screen.getByText('Working on your notes, from the tray · 4 min')).toBeVisible();
    expect(screen.queryByText(/Wrote a page/)).toBeNull();
  });

  it('shows its normal text once no send to it is in `read`', () => {
    const limited: InboxAgent = { ...build, group: 'working', state: 'limit_reached', line_code: 'limit_reached' };
    render(withSends([
      traySend('s1', 'answered', { read_at: minutesAgo(4) }),
      traySend('s2', 'needs_attention', { reason: 'writer_limited', read_at: minutesAgo(3) }),
      traySend('s3', 'read', { session_id: 'w1', read_at: minutesAgo(2) }),
    ], limited));
    expect(screen.queryByText(/from the tray/)).toBeNull();
    expect(screen.getByText('Hit a usage limit. It may go on by itself at the reset.')).toBeVisible();
  });
});
