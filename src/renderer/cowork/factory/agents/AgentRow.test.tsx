import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import { dateTitle } from '../inbox/inboxLabels';
import type { InboxAgent, SessionCost } from '../inbox/inboxModel';
import { OpenTraySendsProvider } from '../library/openTraySends';
import { createSendQueueStore, SendQueueStoreProvider } from '../queue/sendQueueStore';
import { closeQueuedMenu, openQueuedMenu, pickQueuedAction } from '../../../../../tests/helpers/queuedActions';
import {
  AgentRow, attemptRowId, AttemptRow, changeCardCoordinators, CoordinatorRow, coordinatorsDot, type AgentRowProps, type AttemptRowProps,
} from './AgentRow';
import { agentWork } from '../inbox/stageState';

const clock = (at: string) => new Intl.DateTimeFormat('en', { timeStyle: 'short' }).format(Date.parse(at));

const cost: SessionCost = {
  session_id: 'n1', usd_priced: 3_100_000, unpriced_requests: 0, usd_list: 3_400_000, working_seconds: 2520,
  served_by: [], cost_unavailable: false,
};

function rowOf(row: InboxAgent, props: Partial<AgentRowProps> = {}) {
  return <ListGroup aria-label="Agents">
    <AgentRow agent={row} work={agentWork(row, null, [])} step={null} attempts={[]} attemptsOpen={false} onToggleAttempts={vi.fn()} listId="agents" cost={undefined}
      showCost={false} asks={0} now={NOW} models={undefined} artifacts={[]} onEnd={vi.fn()} onDeleteRecords={vi.fn()} onOpenPage={vi.fn()} onOpenArtifact={vi.fn()} {...props} />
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
   time, its step and its picks. */
const BUILD_NAME = /^Build · /;
const REVIEW_NAME = /^Review · /;
const stateOf = (sessionId: string) => document.querySelector<HTMLElement>(`[data-session-id="${sessionId}"] .factory-agents__state`);

/* The declarations of agents-list.css's top-level rule for `selector`. */
const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/agents/agents-list.css'), 'utf8');
const rule = (selector: string) => new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[2] ?? '';

describe("a state column's room", () => {
  const LIMITED = 'factory-agents__state--limited';

  it("marks the state of an agent at a usage limit, whose time can outgrow the column, and no other row's", () => {
    const limited: InboxAgent = { ...build, state: 'limit_reached', line_code: 'limit_reached', state_since: minutesAgo(300), last_signal_at: minutesAgo(90) };
    const view = render(rowOf(limited));
    expect(stateOf('n1')).toHaveTextContent(/^Needs you · no news since /);
    expect(stateOf('n1')).toHaveClass(LIMITED);
    expect(stateOf('n1')).toHaveAttribute('title', dateTitle(minutesAgo(90), 'en'));
    view.rerender(rowOf(build));
    expect(stateOf('n1')).not.toHaveClass(LIMITED);
  });

  /* happy-dom does no layout, so the rules are locked as written. */
  it("lets that state grow past the column into the step's room, and keeps every other state at 190 px", () => {
    expect(rule('.factory-agents__state')).toMatch(/flex: none;\s+width: 190px;/);
    const limited = rule('.' + LIMITED);
    expect(limited).toMatch(/flex: 0 1 auto;/);
    expect(limited).toMatch(/(^|\s)width: auto;/);
    expect(limited).toMatch(/min-width: 190px;/);
    /* One class each, so the wider rule wins only by coming later. */
    expect(css.indexOf(`\n.${LIMITED} {`)).toBeGreaterThan(css.indexOf('\n.factory-agents__state {'));
    /* The step gives way, down to the earlier attempts' button. */
    expect(rule('.factory-agents__step')).toMatch(/flex: 1 1 0;/);
    expect(rule(`.${LIMITED} + .factory-agents__step`)).toMatch(/min-width: min-content;/);
    expect(rule(`.${LIMITED} + .factory-agents__step > .factory-agents__step-text`)).toMatch(/flex: 1 1 0;\s+width: 0;\s+max-width: max-content;/);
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
    expect(menu).toContain('className="data-[popup-open]:!bg-surface-2 data-[popup-open]:!text-ink"');
    const open = rule(`${ADD}[data-popup-open]:not(:hover)`);
    expect(open).toMatch(/background-color: transparent !important;/);
    /* The glyph brightens to the ink with the menu's own rule, as the board draws it. */
    expect(open).not.toMatch(/(^|[\s;{])color:/);
  });
});

describe('an Agents row', () => {
  it.each(['agent', 'coordinator'] as const)('shows mail as the only second line on a quiet %s', kind => {
    const quiet = agent('quiet', kind === 'coordinator' ? null : build.work_item_id, {
      flow_agent: kind === 'coordinator' ? 'coordinator' : 'build',
    });
    const row = (fields: Partial<InboxAgent>) => kind === 'agent' ? rowOf({ ...quiet, ...fields })
      : <ListGroup aria-label="The coordinator"><CoordinatorRow agent={{ ...quiet, ...fields }} now={NOW} models={undefined} /></ListGroup>;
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

  it('requests a section only from the explicit Open Terminal action', async () => {
    const open = vi.fn();
    render(rowOf({ ...build, action_code: 'open_terminal' }, { onOpenAgent: open }));
    await userEvent.click(screen.getByRole('button', { name: BUILD_NAME }));
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(open.mock.calls).toEqual([['n1'], ['n1', true]]);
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

  it('offers Delete records… for a stopped or ended agent, last in its menu, behind a divider', async () => {
    const onDeleteRecords = vi.fn();
    const stopped = { ...build, group: 'stopped' as const, state: 'stopped' as const, line_code: 'stopped' as const };
    const view = render(rowOf(stopped, { onDeleteRecords }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    const menu = await screen.findByRole('menu', { name: MENU_NAME });
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Open', 'End agent', 'Delete records…']);
    const divider = within(menu).getByRole('separator');
    const end = within(menu).getByRole('menuitem', { name: 'End agent' });
    const remove = within(menu).getByRole('menuitem', { name: 'Delete records…' });
    expect(end.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Delete records…' }));
    expect(onDeleteRecords).toHaveBeenCalledExactlyOnceWith(stopped);
    view.unmount();

    const ended = { ...build, group: 'ended' as const, state: 'done' as const, line_code: 'done' as const };
    render(rowOf(ended, { onDeleteRecords }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Build' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete records…' }));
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
    const item = await screen.findByRole('menuitem', { name: 'Delete records… (once it stops)' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menuitem', { name: 'Delete records…' })).toBeNull();
    await userEvent.click(item);
    expect(onDeleteRecords).not.toHaveBeenCalled();
  });

  it('says its records were deleted under the line that says how it ended, with "records deleted" once for its time and cost', () => {
    const failed: InboxAgent = {
      ...build, group: 'stopped', state: 'failed', line_code: 'failed_exit', state_since: minutesAgo(60), records_deleted: true,
      line_args: { exit_code: 1, background_tasks: 0, recurring_crons: 0, reason: null, until: null, cause: null, trust_folder: null, more_folders: 0, answerable_any: false }, conversation_count: 3,
    };
    const view = render(rowOf(failed, { cost }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    const ended = within(row).getByText('Failed: it exited with code 1');
    const records = within(row).getByText('Records deleted · its findings and PRs stay');
    expect(ended.compareDocumentPosition(records) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stateOf('n1')).toHaveTextContent(/^Stopped · records deleted$/);
    expect(row).not.toHaveTextContent(clock(minutesAgo(60)));

    /* With Show cost on, "records deleted" stands once, in the time's place,
       and the cost column stays empty: no cost and none of its notes. */
    view.rerender(rowOf(failed, { cost, showCost: true }));
    expect(within(row).getAllByText(/records deleted/i)).toHaveLength(2);
    expect(stateOf('n1')).toHaveTextContent(/^Stopped · records deleted$/);
    expect(row.querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
    expect(row).not.toHaveTextContent(/\$|conversations|served by|no price|cost unavailable/);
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
    const row = document.querySelector<HTMLElement>(`[data-session-id="${review.session_id}"]`)!;
    const records = within(row).getByText('Records deleted · its findings and PRs stay');
    expect(records).toHaveClass('text-ink-2');
    expect(stateOf(review.session_id)).toHaveTextContent(/^Working · records deleted$/);
    expect(row).not.toHaveTextContent(/\$|conversations|served by|no price|cost unavailable/);
    await userEvent.click(screen.getByRole('button', { name: 'More for Review' }));
    const menu = await screen.findByRole('menu', { name: 'More for Review' });
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent))
      .toEqual(['Open', 'Stop', 'Stop now', 'End agent', 'Delete records… (once it stops)']);
    const item = within(menu).getByRole('menuitem', { name: 'Delete records… (once it stops)' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item);
    expect(onDeleteRecords).not.toHaveBeenCalled();
  });

  it('holds "records deleted" in a deleted row\'s time place, after its state, with no button in the cell', () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped', records_deleted: true }));
    const cell = stateOf('n1')!;
    expect(cell).toHaveTextContent(/^Stopped · records deleted$/);
    expect(within(cell).queryAllByRole('button')).toEqual([]);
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

  it('draws its records line in the picks\' ink, as D-Delete does', () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped', records_deleted: true }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    const records = within(row).getByText('Records deleted · its findings and PRs stay');
    expect(records).toHaveClass('text-ink-2');
    expect(records).not.toHaveClass('text-ink-3');
  });

  it('keeps its one time in its state with Show cost on, and its cost alone in the cost column', () => {
    const view = render(rowOf(build, { cost }));
    expect(stateOf('n1')).toHaveTextContent(/^Needs you · 17 min$/);
    expect(screen.queryByText('$3.10')).toBeNull();
    view.rerender(rowOf(build, { cost, showCost: true }));
    expect(stateOf('n1')).toHaveTextContent(/^Needs you · 17 min$/);
    expect(screen.getByText('$3.10')).toHaveClass('factory-agents__cost');
    expect(document.querySelector('[data-session-id="n1"]')).not.toHaveTextContent('42 min');
  });

  it('puts its state after its name, then its buttons, its cost and its menu, in that order', () => {
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped', action_code: 'resume' }, { cost, showCost: true }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    const order = [
      within(row).getByRole('button', { name: BUILD_NAME }), stateOf('n1')!, within(row).getByRole('button', { name: 'Resume Build' }),
      screen.getByText('$3.10'), within(row).getByRole('button', { name: 'More for Build' }),
    ];
    for (let i = 1; i < order.length; i += 1) {
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('says its state as a word in the state\'s ink, then one time, with the full date and time on hover', () => {
    const cases: [Partial<InboxAgent>, RegExp, string][] = [
      [{ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, /^Needs you · 17 min$/, 'text-warning-text'],
      [{ group: 'working', state: 'working', line_code: 'working' }, /^Working · 17 min$/, 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]'],
      [{ group: 'idle', state: 'idle', line_code: 'idle' }, /^Stopped · 17 min$/, 'text-ink-2'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped' }, /^Stopped · 17 min$/, 'text-ink-2'],
      [{ group: 'stopped', state: 'failed', line_code: 'failed' }, /^Stopped · 17 min$/, 'text-danger'],
      [{ group: 'ended', state: 'done', line_code: 'done' }, /^Done · 17 min$/, 'text-ink-2'],
    ];
    for (const [fields, text, ink] of cases) {
      const view = render(rowOf({ ...build, ...fields }));
      expect(stateOf('n1')).toHaveTextContent(text);
      /* The word is no <b>: the dark theme draws bold text in the first ink, over the word's own. */
      expect(stateOf('n1')!.querySelector('b, strong')).toBeNull();
      expect(stateOf('n1')!.querySelector('.factory-agents__word')).toHaveClass(ink);
      expect(stateOf('n1')).toHaveAttribute('title',
        new Intl.DateTimeFormat('en', { dateStyle: 'full', timeStyle: 'short' }).format(Date.parse(build.state_since)));
      view.unmount();
    }
  });

  it('shows its step after its state, and nothing there for an agent that is no step', () => {
    const view = render(rowOf(build, { step: { kind: 'step', step: 'plan' } }));
    const row = () => document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row().querySelector('.factory-agents__step')).toHaveTextContent(/^Build plan$/);
    expect(within(row()).getByRole('button', { name: 'Build · Needs you · 17 min · Build plan · Claude · your sign-in · Opus 5.5' })).toBeVisible();
    view.rerender(rowOf(build, { step: { kind: 'signed_off' } }));
    expect(row().querySelector('.factory-agents__step')).toHaveTextContent(/^Signed off$/);
    view.rerender(rowOf(build, { step: null }));
    expect(row().querySelector('.factory-agents__step')).toHaveTextContent(/^$/);
    expect(within(row()).getByRole('button', { name: 'Build · Needs you · 17 min · Claude · your sign-in · Opus 5.5' })).toBeVisible();
  });

  it('shows its chips: harness and model, effort, Ultracode or the Codex access mode, and its asks', () => {
    const view = render(rowOf({ ...build, pick: { ...build.pick!, ultracode: true } }, { asks: 1 }));
    let row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText('Claude · your sign-in · Opus 5.5')).toBeVisible();
    expect(row).toHaveTextContent('High');
    expect(row).toHaveTextContent('Ultracode');
    expect(row).toHaveTextContent('1 ask');
    view.unmount();

    render(rowOf(review));
    row = document.querySelector<HTMLElement>(`[data-session-id="${review.session_id}"]`)!;
    expect(row).toHaveTextContent('Codex · MindsHub · GPT-6.1 Sol');
    expect(row).not.toHaveTextContent('Ultracode');
    expect(row).not.toHaveTextContent(/\d asks?\b/);
  });

  it('keeps one 40px line until something needs a second, which then holds it', () => {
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
      <CoordinatorRow agent={agent('coord', null, { flow_agent: 'coordinator', group: 'working', state: 'working', launched_at: minutesAgo(30) })}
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

  it("colors each state line by its state, as the boards do", () => {
    const lineOf = (fields: Partial<InboxAgent>, text: string) => {
      const view = render(rowOf({ ...build, group: 'stopped', state: 'stopped', ...fields }));
      const line = screen.getByText(text);
      view.unmount();
      return line;
    };
    expect(lineOf({ line_code: 'interrupted' }, 'Interrupted when Cowork closed, in the middle of a step')).toHaveClass('text-ink-2');
    expect(lineOf({ line_code: 'not_back', action_code: 'resume' }, 'Couldn’t come back')).toHaveClass('text-ink-2');
    expect(lineOf({ group: 'idle', state: 'idle', line_code: 'interrupted_step', action_code: 'resume' }, 'It was mid-turn. Continue?'))
      .toHaveClass('text-ink-2');
    expect(lineOf({ group: 'needs_you', state: 'waiting_on_trust', line_code: 'waiting_on_trust' },
      'Answer the trust prompt in its terminal')).toHaveClass('text-warning-text');
    expect(lineOf({ group: 'working', state: 'starting', line_code: 'starting' }, 'Starting…'))
      .toHaveClass('text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]');
    expect(lineOf({ line_code: 'failed_exit', line_args: { ...build.line_args, exit_code: 1 } },
      'Failed: it exited with code 1')).toHaveClass('text-danger');
  });

  it('draws what Cowork cannot see of an agent in light ink', () => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', watch_codes: ['chat_unavailable'] }));
    expect(screen.getByText('chat view unavailable')).toHaveClass('text-ink-2');
  });

  it("names an Anton agent by its kind over its work item, with Anton and its model and no effort", () => {
    render(rowOf(answer));
    const row = document.querySelector<HTMLElement>('[data-session-id="a1"]')!;
    expect(within(row).getByText('Answer')).toBeVisible();
    expect(within(row).getByText('Anton · Sonnet 5.5')).toBeVisible();
    expect(row).not.toHaveTextContent('Medium');
    expect(stateOf('a1')).toHaveTextContent(/^Stopped · 3 h$/);
  });

  it("names an Anton agent's MindsHub model by the name Cowork's composer gives it", () => {
    render(rowOf({ ...answer, pick: { model: 'gpt-sol-6-1', effort: 'high' } }, { models: [{ id: 'gpt-sol-6-1', name: 'GPT-6.1 Sol' }] }));
    const row = document.querySelector<HTMLElement>('[data-session-id="a1"]')!;
    expect(within(row).getByText('Anton · GPT-6.1 Sol')).toBeVisible();
    expect(row).not.toHaveTextContent(/GPT Sol 6 1|High/);
  });

  it('says when a deleted chat ended its agent', () => {
    render(rowOf({ ...answer, group: 'ended', state: 'done', line_code: 'chat_deleted', state_since: minutesAgo(20) }));
    const line = screen.getByText('Its chat was deleted');
    expect(line).toBeVisible();
    expect(line).toHaveClass('text-ink-2');
    expect(stateOf('a1')).toHaveTextContent(/^Done · 20 min$/);
  });

  it("says on its own line that a working agent started without Cowork's skills and tools, beside its watch line", () => {
    const line = 'Started without Cowork’s sideload flags, so Cowork sees its terminal only';
    const view = render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', tools_cause: 'sideload_flags',
      watch_codes: ['chat_unavailable'] }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText(line)).toHaveClass('text-ink-2');
    expect(within(row).getByText('chat view unavailable')).toBeVisible();
    expect(stateOf('n1')).toHaveTextContent(/^Working · 17 min$/);
    view.unmount();

    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    expect(screen.queryByText(line)).toBeNull();
  });

  it('sends the user to a trust prompt in its terminal once, with Open Terminal', () => {
    render(rowOf({
      ...build, state: 'waiting_on_trust', line_code: 'waiting_on_trust', watch_level: 'agent_list',
      watch_codes: ['asks_in_terminal', 'chat_unavailable'], action_code: 'open_terminal', watch_action_code: 'open_terminal',
    }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveTextContent('Answer the trust prompt in its terminal');
    expect(row).not.toHaveTextContent('Asks show in its terminal');
    expect(row).not.toHaveTextContent('unavailable');
    expect(within(row).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });

  it("sends the user to Claude Code's first-run setup in its terminal, not to a trust prompt", () => {
    render(rowOf({
      ...build, state: 'waiting_on_setup', line_code: 'waiting_on_setup', watch_level: 'agent_list',
      watch_codes: ['asks_in_terminal', 'chat_unavailable'], action_code: 'open_terminal', watch_action_code: 'open_terminal',
    }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveTextContent('Finish Claude Code’s setup in its terminal');
    expect(row).not.toHaveTextContent('trust');
    expect(row).not.toHaveTextContent('Asks show in its terminal');
    expect(within(row).getByRole('button', { name: 'Open Terminal' })).toBeVisible();
  });
});

describe("a Codex · your sign-in agent's row", () => {
  /* No hook has reached Cowork, so the sidecar holds the row below full watch. */
  const tab = agent('t1', '00000001-0000-4000-8000-000000000001', {
    name: 'build-2', harness: 'codex_tab', watch_level: 'none', pick: { model: null, effort: 'high' },
    watch_codes: ['asks_in_terminal', 'chat_unavailable', 'cost_unavailable'], watch_action_code: 'open_terminal',
  });

  it('names its harness, says asks show in its terminal, and opens its tab on Terminal', async () => {
    const open = vi.fn();
    render(rowOf(tab, { onOpenAgent: open }));
    const row = document.querySelector<HTMLElement>('[data-session-id="t1"]')!;
    expect(within(row).getByText('Codex · your sign-in')).toBeVisible();
    expect(row).toHaveTextContent('High');
    expect(within(row).getByText('Asks show in its terminal · chat view and cost unavailable')).toBeVisible();
    await userEvent.click(within(row).getByRole('button', { name: 'Open Terminal' }));
    expect(open).toHaveBeenCalledExactlyOnceWith('t1', true);
  });
});

describe("an Agents row's Stop now and Force stop", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  async function menuItems(name: string) {
    await userEvent.click(screen.getByRole('button', { name: `More for ${name}` }));
    const menu = await screen.findByRole('menu', { name: `More for ${name}` });
    return within(menu).queryAllByRole('menuitem').map(item => item.textContent);
  }

  it('reviews an eligible stopped agent through the note bridge and leaves deleted records alone', async () => {
    const peek = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue(null);
    const resume = vi.spyOn(factoryLaunch, 'resumeAgent');
    const stopped = { ...build, group: 'stopped' as const, state: 'stopped' as const, line_code: 'stopped' as const, launch_seq: 4 };
    const view = render(rowOf({ ...stopped, action_code: null }));
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
    view.rerender(rowOf({ ...stopped, action_code: 'resume' }));
    const button = screen.getByRole('button', { name: 'Resume Build' });
    expect(button.closest('.factory-agents__buttons')!.nextElementSibling).toBe(screen.getByRole('button', { name: 'More for Build' }).closest('.factory-agents__menu'));
    await userEvent.click(button);
    expect(peek).toHaveBeenCalledExactlyOnceWith('n1');
    expect(resume).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t resume this agent.');
    await userEvent.click(screen.getByRole('button', { name: 'Close notes' }));
    view.rerender(rowOf({ ...stopped, action_code: 'resume', records_deleted: true }));
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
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

  it('stops a working agent of either harness from its menu', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    expect(await menuItems('Build')).toEqual(['Open', 'Stop', 'Stop now', 'End agent', 'Delete records… (once it stops)']);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Stop now' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('n1', false, false);
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
    view.unmount();

    render(rowOf(review));
    await userEvent.click(screen.getByRole('button', { name: 'More for Review' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Stop now' }));
    expect(stop).toHaveBeenLastCalledWith('w1', false, false);
  });

  /* The sidecar delivers an Anton agent's wrap-up to its chat, so its menu
     offers Stop as every other agent's does. */
  it('offers an Anton agent Open, Stop, Stop now, End agent and a disabled Delete records… while it works, waits on the user or idles, and Stop now stops it', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    for (const [group, state] of [['working', 'working'], ['needs_you', 'needs_you'], ['idle', 'idle']] as const) {
      const view = render(rowOf({ ...answer, group, state, line_code: state }));
      expect(await menuItems('Answer'), state).toEqual(['Open', 'Stop', 'Stop now', 'End agent', 'Delete records… (once it stops)']);
      expect(screen.getByRole('menuitem', { name: 'Delete records… (once it stops)' }), state).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(screen.getByRole('menuitem', { name: 'Stop now' }));
      expect(stop).toHaveBeenLastCalledWith('a1', false, false);
      view.unmount();
    }
    expect(stop).toHaveBeenCalledTimes(3);

    const onEnd = vi.fn();
    const ended = render(rowOf({ ...answer, group: 'ended', state: 'done', line_code: 'chat_deleted' }, { onEnd }));
    expect(await menuItems('Answer')).toEqual(['Open', 'Delete records…']);
    ended.unmount();

    render(rowOf(answer, { onEnd }));
    await userEvent.click(screen.getByRole('button', { name: 'More for Answer' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'End agent' }));
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(answer);
  });

  it('offers no Stop now while a stop is under way, or once the agent stopped or ended', async () => {
    for (const [state, line_code] of [
      ['working', 'stopping_now'], ['needs_you', 'stop_pending_ask'], ['limit_reached', 'stop_pending_limit'],
      ['working', 'stop_force_offered'], ['stopping', 'stopping_now'], ['stopped', 'stopped'], ['done', 'done'],
      ['starting', 'starting'],
    ] as const) {
      const view = render(rowOf({ ...build, state, line_code }));
      expect(await menuItems('Build'), `${state} ${line_code}`).not.toContain('Stop now');
      view.unmount();
    }
  });

  it.each([
    ['stopped_then_sent', 'Stopped, then sent your next message'],
    ['stopped_then_peer_message', 'Stopped, then another session’s message came in'],
  ] as const)('takes a new Stop now after a stop that ended with %s', async (line_code, line) => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code }));
    expect(screen.getByText(line)).toBeVisible();
    expect(await menuItems('Build')).toContain('Stop now');
  });

  it("stops a stop waiting on the agent's tool now, from beside its line", async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, line_code: 'stop_pending_ask', action_code: 'stop_now' }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveTextContent('stops after this tool finishes');
    await userEvent.click(within(row).getByRole('button', { name: 'Stop now' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('n1', false, true);
  });

  it("offers Force stop beside the line once Esc didn't stop the turn, and says a refused stop failed", async () => {
    const stop = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC unavailable'));
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(row).toHaveTextContent("Stopping… Esc didn't stop the turn");
    const force = within(row).getByRole('button', { name: 'Force stop' });
    await userEvent.click(force);
    expect(screen.getByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    await userEvent.click(force);
    expect(stop.mock.calls).toEqual([['n1', true, false], ['n1', true, false]]);
    expect(screen.getByRole('alert')).toBeVisible();
  });
});

describe("an Agents row's Stop and its wrap-up lines", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  const STOP_HINT = 'Writes a note on where it is, then stops. You can resume it any time.';
  const PROGRESS_INK = 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]';

  async function openMenu(name = 'Build') {
    await userEvent.click(screen.getByRole('button', { name: `More for ${name}` }));
    return screen.findByRole('menu', { name: `More for ${name}` });
  }

  it.each([
    ['working', 'working'], ['idle', 'idle'], ['needs_you', 'needs_you'], ['needs_you', 'limit_reached'], ['idle', 'waiting_outside'],
  ] as const)('offers Stop before Stop now, with its hover text, in a %s row whose state is %s', async (group, state) => {
    render(rowOf({ ...build, group, state, line_code: state }));
    const menu = await openMenu();
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent).slice(0, 3)).toEqual(['Open', 'Stop', 'Stop now']);
    /* The row holds a hidden copy of the hint for Stop's description. */
    const shownHints = () => screen.getAllByText(STOP_HINT).filter(hint => !hint.hidden);
    expect(shownHints()).toEqual([]);
    await userEvent.hover(within(menu).getByText('Stop', { exact: true }));
    await waitFor(() => expect(shownHints()).toHaveLength(1));
    expect(shownHints()[0]).toBeVisible();
  });

  it("gives Stop's hint to keyboard and screen-reader users as the item's description", async () => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    const menu = await openMenu();
    expect(within(menu).getByRole('menuitem', { name: 'Stop' })).toHaveAccessibleDescription(STOP_HINT);
  });

  it('offers no Stop on a stopping, stopped, interrupted, failed, ended or starting row, nor while a wrap-up is under way', async () => {
    for (const [group, state, line_code] of [
      ['working', 'stopping', 'stopping_wrap_up'], ['stopped', 'stopped', 'stopped'], ['stopped', 'stopped', 'stopped_wrote_note'],
      ['stopped', 'interrupted', 'interrupted'], ['stopped', 'failed', 'failed'], ['ended', 'done', 'done'],
      ['working', 'starting', 'starting'], ['needs_you', 'needs_you', 'stop_wrap_up_waits_ask'],
      ['needs_you', 'limit_reached', 'stop_wrap_up_waits_limit'], ['idle', 'idle', 'stop_wrap_up_waits_draft'],
      ['idle', 'idle', 'stop_wrap_up_typed_not_sent'],
    ] as const) {
      const view = render(rowOf({ ...build, group, state, line_code }));
      const menu = await openMenu();
      expect(within(menu).queryByRole('menuitem', { name: 'Stop' }), `${state} ${line_code}`).toBeNull();
      expect(document.querySelector(`[data-session-id="n1"] [hidden]`), `${state} ${line_code}`).toBeNull();
      view.unmount();
    }
  });

  /* Its wrap-up already waits for the agent's work outside Cowork, and a second Stop would change nothing. */
  it.each([
    ['stop_wrap_up_unfinished', 'Wrap-up not finished: it set a wait before writing its note'],
    ['stop_wrap_up_waits_outside', 'Writes its note and stops when its wait ends'],
  ] as const)('offers Stop now and no second Stop on a waiting outside row whose line is %s', async (line_code, text) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'idle', state: 'waiting_outside', line_code, line_args: { ...build.line_args, cause: 'waiting_set' } }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText(text)).toHaveClass('text-ink-2');
    const menu = await openMenu();
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent).slice(0, 2)).toEqual(['Open', 'Stop now']);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop now' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, false);
  });

  it.each([
    ['stop_wrap_up_waits_draft', 'Wrap-up waits for your unsent text in its terminal'],
    ['stop_wrap_up_typed_not_sent', 'Wrap-up typed, not sent. Press Enter in its terminal, or use Stop now.'],
  ] as const)('reads the %s line in the ink of a stop under way, with Stop now beside it', async (line_code, text) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'idle', state: 'idle', line_code, action_code: 'stop_now' }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText(text)).toHaveClass(PROGRESS_INK);
    await userEvent.click(within(row).getByRole('button', { name: 'Stop now' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
  });

  it('asks the agent to write its note and stop, by its session id, and says the stop was requested', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working' }));
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('n1');
    expect(stopNow).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
  });

  it.each(['stopped', 'failed', 'interrupted', 'done'] as const)('drops "Stop requested" once the agent reads %s, and keeps it gone after a resume', async (state) => {
    vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const working = { ...build, group: 'working', state: 'working', line_code: 'working' } as const;
    const view = render(rowOf(working));
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Stop now' }));
    expect(screen.getByText('Stop requested')).toBeVisible();
    view.rerender(rowOf({ ...build, group: 'stopped', state, line_code: 'stopped', action_code: 'resume' }));
    expect(screen.queryByText('Stop requested')).toBeNull();
    view.rerender(rowOf(working));
    expect(screen.queryByText('Stop requested')).toBeNull();
  });

  it('asks a working Anton agent to write its note and stop, as any other agent', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    render(rowOf({ ...answer, group: 'working', state: 'working', line_code: 'working' }));
    const menu = await openMenu('Answer');
    expect(within(menu).getByRole('menuitem', { name: 'Stop' })).toHaveAccessibleDescription(STOP_HINT);
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledExactlyOnceWith('a1');
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
  });

  it('says a Stop desktop main refused, or could not send, failed', async () => {
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('IPC unavailable'));
    render(rowOf({ ...build, group: 'idle', state: 'idle', line_code: 'idle' }));
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const menu = await openMenu();
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'Stop' }));
      expect(screen.getByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    }
    expect(stop.mock.calls).toEqual([['n1'], ['n1']]);
  });

  it('reads "Stopping… writing its note" on a stopping row, in the ink of a stop under way, with Stop now beside it', async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText('Stopping… writing its note')).toHaveClass(PROGRESS_INK);
    await userEvent.click(within(row).getByRole('button', { name: 'Stop now' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
    expect(screen.getByRole('status')).toHaveTextContent('Stop requested');
  });

  it('offers Stop now beside a wrap-up that waits on an ask', () => {
    render(rowOf({ ...build, line_code: 'stop_wrap_up_waits_ask', action_code: 'stop_now' }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText('Wrap-up waits for this ask')).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Stop now' })).toBeVisible();
    expect(within(row).getByRole('button', { name: 'Stop now' })).not.toHaveClass('subtle');
  });

  it('says when an agent that wrote its note stopped, and when one stopped without a note', () => {
    const stoppedAt = minutesAgo(30);
    const view = render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', state_since: stoppedAt }));
    const row = () => document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row()).getByText(`Stopped today, ${clock(stoppedAt)} · wrote its note`)).toHaveClass('text-ink-2');
    view.unmount();

    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stopped_no_note', state_since: stoppedAt }));
    expect(within(row()).getByText('Stopped, no note')).toBeVisible();
  });

  it.each([
    ['background_tasks', 'Wrap-up not finished: it left background tasks running before writing its note'],
    ['recurring_crons', 'Wrap-up not finished: it scheduled a recurring task before writing its note'],
    ['waiting_set', 'Wrap-up not finished: it set a wait before writing its note'],
  ] as const)('says a wrap-up did not finish because of %s, and offers Stop now beside it', async (cause, text) => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    render(rowOf({ ...build, group: 'stopped', state: 'stopped', line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now',
      line_args: { ...build.line_args, cause } }));
    const row = document.querySelector<HTMLElement>('[data-session-id="n1"]')!;
    expect(within(row).getByText(text)).toBeVisible();
    await userEvent.click(within(row).getByRole('button', { name: 'Stop now' }));
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('n1', false, true);
  });
});

describe("an Anton row's page and artifacts", () => {
  const PROGRESS_INK = 'text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]';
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
  ])('reads "Wrote a page: <title> · Open" on its second line while it is %s, and Open shows the page', async (_state, anton) => {
    const onOpenPage = vi.fn();
    const onOpenAgent = vi.fn();
    render(rowOf(anton, { onOpenPage, onOpenAgent }));
    const open = within(row()).getByRole('button', { name: 'Open Retry limits in our other jobs' });
    const line = open.closest<HTMLElement>('.factory-agents__line')!;
    expect(line).toHaveTextContent(/^Wrote a page: Retry limits in our other jobs · Open$/);
    expect(line).toHaveClass(PROGRESS_INK);
    expect(line.closest('.factory-row__detail')).not.toBeNull();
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
    ['needs you', { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, null],
    ['starting', { group: 'working', state: 'starting', line_code: 'starting' }, 'Starting…'],
    ['stopping', { group: 'working', state: 'stopping', line_code: 'stopping_wrap_up' }, 'Stopping… writing its note'],
    ['stopped', { group: 'stopped', state: 'stopped', line_code: 'stopped_no_note' }, 'Stopped, no note'],
    ['interrupted', { group: 'stopped', state: 'interrupted', line_code: 'interrupted' },
      'Interrupted when Cowork closed, in the middle of a step'],
    /* The state reads Stopped, so the line says that it failed. */
    ['failed', { group: 'stopped', state: 'failed', line_code: 'failed' }, 'Failed'],
    ['ended', { group: 'ended', state: 'done', line_code: 'chat_deleted' }, 'Its chat was deleted'],
  ] as const)('keeps its own line, not the page, while it is %s', (_name, fields, text) => {
    render(rowOf({ ...working, ...fields }));
    expect(row()).not.toHaveTextContent('Wrote a page');
    /* With no artifact of its chat, it names none. */
    expect(row()).not.toHaveTextContent('Artifacts:');
    expect(within(row()).queryByRole('button', { name: 'Open Retry limits in our other jobs' })).toBeNull();
    if (text) expect(within(row().querySelector<HTMLElement>('.factory-row__detail')!).getByText(text)).toBeVisible();
    else expect(row().querySelector('.factory-row__detail')).toBeNull();
  });

  it("names no page on another harness's row", () => {
    render(rowOf({ ...build, group: 'working', state: 'working', line_code: 'working', latest_page: page }));
    expect(document.querySelector('[data-session-id="n1"]')).not.toHaveTextContent('Wrote a page');
  });

  it('links each artifact its chat made on a line of its own, under the page, and a link opens that artifact', async () => {
    const onOpenArtifact = vi.fn();
    const onOpenAgent = vi.fn();
    const dashboard = card(1, 'Sync dashboard');
    render(rowOf(working, { artifacts: [dashboard, card(2, 'Retry report')], onOpenArtifact, onOpenAgent }));
    const link = within(row()).getByRole('button', { name: 'Sync dashboard' });
    const line = link.closest<HTMLElement>('.factory-agents__line')!;
    expect(line).toHaveTextContent(/^Artifacts: Sync dashboard · Retry report$/);
    expect(line).toHaveClass('text-ink-2');
    const pageLine = within(row()).getByRole('button', { name: 'Open Retry limits in our other jobs' }).closest('.factory-agents__line')!;
    expect(pageLine).not.toBe(line);
    expect(pageLine.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(link);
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

  it('counts them on a button after the step, which names the rows it shows once they show and says whether they show', () => {
    const view = render(rowOf(build, { step: { kind: 'step', step: 'plan' }, attempts: attempts.slice(1) }));
    const one = screen.getByRole('button', { name: '1 earlier attempt' });
    expect(one).toHaveAttribute('aria-expanded', 'false');
    /* Closed, the rows aren't in the page, so the button names none. */
    expect(one).not.toHaveAttribute('aria-controls');
    expect(one.closest('.factory-agents__step')).toHaveTextContent(/^Build plan1 earlier attempt$/);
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

  it('draws an attempt as a nested row: its number, its state and time, why it was replaced, Open and its cost', async () => {
    const onOpenAgent = vi.fn();
    render(attemptOf({ end: { reason: 'sent_back', note: 'Keep the slow tests in their own job.' }, onOpenAgent, showCost: true,
      cost: { ...cost, session_id: 'b2', usd_priced: 410_000 } }));
    const row = document.querySelector<HTMLElement>('[data-session-id="b2"]')!;
    expect(row).toHaveAttribute('id', attemptRowId('agents', 'b2'));
    expect(row).toHaveClass('factory-agents__attempt');
    expect(row.querySelector('.factory-agents__state')).toHaveTextContent(/^Done · 9 min$/);
    expect(row.querySelector('.factory-agents__step')).toHaveTextContent(/^Sent back with a note“Keep the slow tests in their own job.”$/);
    expect(within(row).getByText('$0.41')).toHaveClass('factory-agents__cost');
    /* An attempt has no dot, no chips and no menu. */
    expect(row.querySelector('.factory-dot, .factory-row__chips')).toBeNull();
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
    expect(document.querySelector('[data-session-id="b2"] .factory-agents__step')).toHaveTextContent(new RegExp(`^${words}$`));
  });

  it('leaves the reason empty until the history says it, and the cost column empty with Show cost off or no cost', () => {
    const view = render(attemptOf());
    const row = () => document.querySelector<HTMLElement>('[data-session-id="b2"]')!;
    expect(row().querySelector('.factory-agents__step')).toHaveTextContent(/^$/);
    expect(row().querySelector('.factory-agents__cost')).toBeNull();
    view.rerender(attemptOf({ showCost: true }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2', cost_unavailable: true } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
    /* An attempt whose records the user deleted keeps no cost, as its row would. */
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2' } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^\$3\.10$/);
    view.rerender(attemptOf({ showCost: true, cost: { ...cost, session_id: 'b2' }, attempt: { agent: { ...second, records_deleted: true }, number: 2 } }));
    expect(row().querySelector('.factory-agents__cost')).toHaveTextContent(/^$/);
  });
});

describe("the coordinator's row", () => {
  const coordinator = (fields: Partial<InboxAgent>) => agent('coord', null, {
    name: 'coordinator', flow_agent: 'coordinator', pick: { model: 'claude-opus-5-5', launch_mode: 'own_login' }, launched_at: minutesAgo(160), ...fields,
  });
  /* The coordinator's line: its state and time, its project where a step
     would read, and its harness and model. */
  const expectLine = (project: string, picks: string, state: RegExp) => {
    const row = document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    expect(row.querySelector('.factory-agents__step')).toHaveTextContent(project);
    expect(within(row).getByText(picks)).toBeVisible();
    expect(stateOf('coord')).toHaveTextContent(state);
  };
  const detail = () => document.querySelector<HTMLElement>('[data-session-id="coord"] .factory-row__detail');
  const show = (row: InboxAgent) => render(<ListGroup aria-label="The coordinator">
    <CoordinatorRow agent={row} projectName={() => 'general'} now={NOW} models={undefined} onOpen={vi.fn()} />
  </ListGroup>);

  /* A coordinator whose project was deleted keeps the Claude path its pick
     stored, with no model and no effort, as the sidecar's row holds it. */
  it('names the Claude path of an ended coordinator whose project and model are gone', () => {
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow agent={coordinator({ group: 'ended', state: 'done', line_code: 'done',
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

  it('says asks show in its terminal at watch level telemetry, and Open Terminal opens its tab on Terminal', async () => {
    const opened = vi.fn();
    const stop = onFactoryAgentPageSelection(opened);
    const onOpen = vi.fn();
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow agent={coordinator({ harness: 'codex_tab', pick: { model: null }, watch_level: 'telemetry',
        watch_codes: ['asks_in_terminal', 'chat_unavailable'], watch_action_code: 'open_terminal' })}
        projectName={() => 'general'} now={NOW} models={undefined} onOpen={onOpen} />
    </ListGroup>);
    expectLine('The general project', 'Codex · your sign-in', /^Working · /);
    expect(screen.getByText('Asks show in its terminal · chat view unavailable')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    stop();
    expect(opened).toHaveBeenCalledExactlyOnceWith('coord', true);
    expect(onOpen).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /^Open the coordinator/ })).toBeVisible();
  });

  it('offers no Open Terminal at full watch', () => {
    show(coordinator({ harness: 'codex_tab', watch_level: 'full' }));
    expect(screen.queryByRole('button', { name: 'Open Terminal' })).toBeNull();
    expect(screen.queryByText(/Asks show in its terminal/)).toBeNull();
  });

  it('offers no Open while no coordinator panel can open it', () => {
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow agent={coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' })}
        projectName={() => 'general'} now={NOW} models={undefined} />
    </ListGroup>);
    expect(screen.getByText('Coordinator')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Open/ })).toBeNull();
  });

  it("names an Anton coordinator's MindsHub model by the name Cowork's composer gives it", () => {
    render(<ListGroup aria-label="The coordinator">
      <CoordinatorRow agent={coordinator({ harness: 'anton', group: 'idle', state: 'idle', line_code: 'idle',
        pick: { model: 'sonnet-5-5', effort: 'medium' } })} projectName={() => 'general'} now={NOW}
        models={[{ id: 'sonnet-5-5', name: 'Claude Sonnet 5.5' }]} />
    </ListGroup>);
    expectLine('The general project', 'Anton · Sonnet 5.5', /^Idle · /);
  });

  it('says its state and how long it has been in it, as any row does, and never how long it has been open', () => {
    const since = { state_since: minutesAgo(6) };
    const view = show(coordinator({ group: 'needs_you', state: 'needs_you', line_code: 'needs_you', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Needs you · 6 min$/);
    expect(detail()).toBeNull();
    view.unmount();

    show(coordinator({ group: 'working', state: 'working', line_code: 'working', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Working · 6 min$/);
    expect(document.querySelector('[data-session-id="coord"]')).not.toHaveTextContent(/open 2 h/);
  });

  it('asks to continue on a second line for a restored coordinator whose quit cut its step', () => {
    const since = { state_since: minutesAgo(2) };
    const restored = show(coordinator({ group: 'idle', state: 'idle', line_code: 'interrupted_step', action_code: 'resume', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Idle · 2 min$/);
    expect(detail()).toHaveTextContent(/^It was mid-turn\. Continue\?$/);
    restored.unmount();

    show(coordinator({ group: 'idle', state: 'idle', line_code: 'idle', ...since }));
    expect(detail()).toBeNull();
  });

  it('says how a stopped coordinator stopped on a second line, under its state and time', () => {
    const since = { state_since: minutesAgo(20) };
    const interrupted = show(coordinator({ group: 'stopped', state: 'interrupted', line_code: 'interrupted', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Stopped · 20 min$/);
    expect(detail()).toHaveTextContent(/^Interrupted when Cowork closed, in the middle of a step$/);
    interrupted.unmount();

    const plain = show(coordinator({ group: 'stopped', state: 'stopped', line_code: 'stopped', ...since }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Stopped · 20 min$/);
    expect(detail()).toBeNull();
    plain.unmount();

    const wrote = show(coordinator({ group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note', ...since }));
    expect(detail()).toHaveTextContent(/^Stopped today, .+ · wrote its note$/);
    wrote.unmount();

    /* A coordinator that has not stopped keeps its one line, whatever its state's own line says. */
    show(coordinator({ group: 'working', state: 'starting', line_code: 'starting', ...since }));
    expect(detail()).toBeNull();
  });

  describe("while a stop of it hasn't finished", () => {
    afterEach(() => { vi.restoreAllMocks(); });

    const stopping = (fields: Partial<InboxAgent>) => coordinator({ group: 'working', state: 'stopping', state_since: minutesAgo(3), ...fields });
    const row = () => document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    const cause = (name: InboxAgent['line_args']['cause']) => ({ ...coordinator({}).line_args, cause: name });

    it('shows the stop\'s line in the ink of a stop under way, with Stop now beside it, which stops it now and says so', async () => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(stopping({ line_code: 'stopping_wrap_up', action_code: 'stop_now' }));
      expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Working · 3 min$/);
      const line = within(detail()!).getByText('Stopping… writing its note');
      expect(line).toHaveClass('text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]');
      const button = within(line.parentElement!).getByRole('button', { name: 'Stop now' });
      expect(button).toBeEnabled();
      /* The button keeps its width beside a line longer than the row. */
      expect(button).toHaveClass('flex-none');
      await userEvent.click(button);
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
      expect(within(detail()!).getByRole('status')).toHaveTextContent('Stop requested');
    });

    it('keeps Stop now off while its request is out, and says a refused stop failed', async () => {
      let answer: (accepted: boolean) => void = () => undefined;
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockReturnValue(new Promise<boolean>(resolve => { answer = resolve; }));
      show(stopping({ line_code: 'stop_pending_ask', action_code: 'stop_now', state: 'needs_you', group: 'needs_you' }));
      const button = within(row()).getByRole('button', { name: 'Stop now' });
      await userEvent.click(button);
      expect(button).toBeDisabled();
      expect(stopNow).toHaveBeenCalledTimes(1);
      await act(async () => { answer(false); });
      expect(button).toBeEnabled();
      expect(within(detail()!).getByRole('alert')).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    });

    it("offers Force stop once Esc didn't stop its turn", async () => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(stopping({ state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' }));
      expect(detail()).toHaveTextContent("Stopping… Esc didn't stop the turn");
      await userEvent.click(within(row()).getByRole('button', { name: 'Force stop' }));
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', true, false);
    });

    it.each([
      ['dialog', 'Wrap-up not finished: a dialog in its terminal keeps Cowork from asking for its note'],
      ['no_row', 'Wrap-up not finished: Cowork can’t find its terminal to ask for its note'],
      ['not_typed', 'Wrap-up not finished: Cowork couldn’t ask it for its note'],
    ] as const)('says Cowork could not ask it for its note because of %s, with Stop now beside the line', async (name, text) => {
      const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
      show(stopping({ line_code: 'stop_wrap_up_unfinished', action_code: 'stop_now', line_args: cause(name) }));
      expect(within(detail()!).getByText(text)).toBeVisible();
      await userEvent.click(within(row()).getByRole('button', { name: 'Stop now' }));
      expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
    });

    it('shows a line that has no action, such as a wrap-up waiting on a usage limit, with no button', () => {
      show(stopping({ state: 'limit_reached', group: 'needs_you', line_code: 'stop_wrap_up_waits_limit', action_code: null }));
      expect(detail()).toHaveTextContent(/^Wrap-up waits for the usage limit to end$/);
      expect(within(row()).queryByRole('button', { name: /Stop now|Force stop/ })).toBeNull();
    });

    it('draws neither a line nor a button for a coordinator that plainly works, waits or starts', () => {
      for (const fields of [
        { group: 'working', state: 'working', line_code: 'working' },
        { group: 'working', state: 'working', line_code: 'working', action_code: 'stop_now' },
        { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' },
        { group: 'working', state: 'starting', line_code: 'starting' },
        { group: 'needs_you', state: 'limit_reached', line_code: 'limit_reached' },
      ] as const) {
        const view = show(coordinator(fields));
        expect(detail(), fields.line_code).toBeNull();
        expect(within(row()).queryByRole('button', { name: /Stop now|Force stop/ }), fields.line_code).toBeNull();
        view.unmount();
      }
    });

    it('keeps its line in place when the button beside it goes', () => {
      const props = { projectName: () => 'general', now: NOW, models: undefined, onOpen: vi.fn() };
      const view = render(<ListGroup aria-label="The coordinator">
        <CoordinatorRow agent={stopping({ line_code: 'stopping_wrap_up', action_code: 'stop_now' })} {...props} />
      </ListGroup>);
      const line = within(detail()!).getByText('Stopping… writing its note');
      view.rerender(<ListGroup aria-label="The coordinator">
        <CoordinatorRow agent={stopping({ line_code: 'stopping_wrap_up', action_code: null })} {...props} />
      </ListGroup>);
      expect(within(detail()!).getByText('Stopping… writing its note')).toBe(line);
      expect(within(row()).queryByRole('button', { name: 'Stop now' })).toBeNull();
    });
  });

  it('says its records were deleted, as Delete all leaves a coordinator, in place of its time and under its details', () => {
    const records = 'Records deleted · its findings and PRs stay';
    const stopped = show(coordinator({
      group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(20), records_deleted: true,
    }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Stopped · records deleted$/);
    expect(screen.getByText(records)).toHaveClass('text-ink-2');
    stopped.unmount();

    const interrupted = show(coordinator({
      group: 'stopped', state: 'interrupted', line_code: 'interrupted', state_since: minutesAgo(20), records_deleted: true,
    }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Stopped · records deleted$/);
    expect(detail()).toHaveTextContent('Interrupted when Cowork closed, in the middle of a step');
    expect(screen.getByText(records)).toBeVisible();
    interrupted.unmount();

    const working = show(coordinator({ group: 'working', state: 'working', line_code: 'working', records_deleted: true }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Working · records deleted$/);
    expect(screen.getByText(records)).toBeVisible();
    working.unmount();

    show(coordinator({ group: 'ended', state: 'done', line_code: 'done', records_deleted: true }));
    expectLine('The general project', 'Claude · your sign-in · Opus 5.5', /^Done · records deleted$/);
    expect(screen.getByText(records)).toBeVisible();
  });

  it('shows its state by its dot and its word, and draws no box', () => {
    const cases: [Partial<InboxAgent>, string, string][] = [
      [{ group: 'idle', state: 'idle', line_code: 'idle' }, 'Idle', 'idle'],
      [{ group: 'working', state: 'working', line_code: 'working' }, 'Working', 'working'],
      [{ group: 'stopped', state: 'stopped', line_code: 'stopped', state_since: minutesAgo(20) }, 'Stopped', 'stopped'],
      [{ group: 'ended', state: 'done', line_code: 'done' }, 'Done', 'done'],
      [{ group: 'needs_you', state: 'needs_you', line_code: 'needs_you' }, 'Needs you', 'needs_you'],
    ];
    for (const [fields, word, dot] of cases) {
      const view = show(coordinator(fields));
      const row = view.container.querySelector<HTMLElement>('[data-session-id="coord"]')!;
      expect(stateOf('coord')!.querySelector('.factory-agents__word')).toHaveTextContent(new RegExp(`^${word}$`));
      expect(row.querySelector('.factory-dot')).toHaveAttribute('data-state', dot);
      /* The coordinator's row draws as any row: no box, whatever its state. */
      expect(row.className).not.toMatch(/border|rounded|warning|bg-/);
      view.unmount();
    }
  });

  it('puts Open at the end of its row, which has no cost column and no menu', () => {
    show(coordinator({}));
    const row = document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    expect(within(row).getByRole('button', { name: 'Open' }).closest('.factory-agents__buttons')).toBe(row.querySelector('.factory-row__line')!.lastElementChild);
    /* Its buttons take the cost's and the menu's columns too, so its chips end where every other row's do. */
    expect(row.querySelector('.factory-row__line')!.lastElementChild).toHaveClass('factory-agents__buttons--end');
    expect(row.querySelector('.factory-agents__cost, .factory-agents__menu')).toBeNull();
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
      <CoordinatorRow agent={live} changeWaits projectName={() => 'general'} now={NOW} models={undefined} />
    </ListGroup>);
    const row = document.querySelector<HTMLElement>('[data-session-id="coord"]')!;
    expect(row.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
    /* The card waits on the user, so the working coordinator reads as waiting, in the warning ink. */
    expect(stateOf('coord')!.querySelector('.factory-agents__word')).toHaveTextContent(/^Needs you$/);
    expect(stateOf('coord')!.querySelector('.factory-agents__word')).toHaveClass('text-warning-text');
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
        <CoordinatorRow agent={agent('coord', null, { name: 'coordinator', flow_agent: 'coordinator' })} now={NOW} models={undefined} />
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

  it('says it works on the notes, counting from the send’s read time, in the progress tone', () => {
    render(withSends([traySend('s1', 'read', { read_at: minutesAgo(4) })], build));
    const line = screen.getByText('Working on your notes, from the tray · 4 min');
    expect(line).toHaveAttribute('data-tray-reading');
    expect(line.className).toContain('--accent');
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

  it('keeps a stop under way, with Stop now, over the tray line', () => {
    const stopping: InboxAgent = { ...build, group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now' };
    render(withSends([traySend('s1', 'read', { read_at: minutesAgo(4) })], stopping));
    expect(screen.queryByText(/from the tray/)).toBeNull();
    expect(screen.getByText('Stopping… writing its note')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Stop now' })).toBeVisible();
  });

  it('shows its normal text once no send to it is in `read`', () => {
    const limited: InboxAgent = { ...build, group: 'needs_you', state: 'limit_reached', line_code: 'limit_reached' };
    render(withSends([
      traySend('s1', 'answered', { read_at: minutesAgo(4) }),
      traySend('s2', 'needs_attention', { reason: 'writer_limited', read_at: minutesAgo(3) }),
      traySend('s3', 'read', { session_id: 'w1', read_at: minutesAgo(2) }),
    ], limited));
    expect(screen.queryByText(/from the tray/)).toBeNull();
    expect(screen.getByText('Hit a usage limit. It may go on by itself at the reset.')).toBeVisible();
  });
});
