import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemEvent } from '../../../../shared/factory-contract';
import { authFetch, fetchFactoryProjectConnections } from '../../api';
import { askProjectionKey, type FactoryAsk } from '../asks/types';
import { WorkItemActionsProvider, type WorkItemActions } from '../keys/workItemActions';
import { WorkItemDescription } from '../library/LibraryPage';
import type { WorkItemRepository } from '../workItems';
import { agent, ask, minutesAgo, snapshot, workItem, workItemUuid } from './inboxFixtures';
import { buildEntries, type InboxAgent, type InboxSnapshot, type InboxWorkItem } from './inboxModel';
import { createSavedStartOpeners, useSavedStartFrame } from './savedStartFrame';
import { useDescriptionChanges, useWorkItemPages } from './useWorkItemReads';
import { useWorkItemHistory } from './useWorkItemHistory';
import { useWorkItemControlCalls } from './WorkItemControls';
import { WorkItemPage } from './WorkItemPage';
import { WorkItemStageRow } from './WorkItemStageRow';

const settings = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../../api', () => ({ authFetch: vi.fn(), fetchFactoryProjectConnections: vi.fn(), submitAnswer: vi.fn(), BASE: 'http://localhost/api/v1' }));
vi.mock('./useWorkItemReads', () => ({ useWorkItemPages: vi.fn(), useDescriptionChanges: vi.fn() }));
vi.mock('./useWorkItemHistory', () => ({ useWorkItemHistory: vi.fn() }));
vi.mock('../library/LibraryPage', async importOriginal => ({
  ...await importOriginal<typeof import('../library/LibraryPage')>(), WorkItemDescription: vi.fn(() => <></>),
}));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => settings.open }));
/* The stage row draws the open asks it gets as its answers; the session
   window has its own tests. */
vi.mock('./WorkItemStageRow', () => ({
  WorkItemStageRow: vi.fn(({ answers }: { answers?: ReactNode }) => <div data-testid="stage-row">{answers}</div>),
}));
vi.mock('./WorkItemSession', () => ({ WorkItemSession: vi.fn(() => null) }));

const ID = workItemUuid(12);
const ROUTE = `http://localhost/api/v1/factory/work-items/${ID}`;

/* The sidecar's answers by method and route: each call takes the next
   answer queued for its route, and every other read answers 404. */
const answers = new Map<string, (() => Promise<Response>)[]>();
function serve(method: string, path: string, status: number, body: unknown) {
  queue(method, path, async () => Response.json(body, { status }));
}
function queue(method: string, path: string, answer: () => Promise<Response>) {
  const key = method + ' ' + ROUTE + path;
  answers.set(key, [...answers.get(key) ?? [], answer]);
}
function posts(path: string) {
  return vi.mocked(authFetch).mock.calls.filter(([url, init]) => url === ROUTE + path && init?.method === 'POST')
    .map(([, init]) => JSON.parse(String(init?.body)));
}

beforeEach(() => {
  answers.clear();
  vi.mocked(authFetch).mockImplementation(async (url: string, init?: RequestInit) => {
    const next = answers.get((init?.method ?? 'GET') + ' ' + url)?.shift();
    return next ? next() : new Response('{}', { status: 404 });
  });
  vi.mocked(useWorkItemPages).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
  vi.mocked(useDescriptionChanges).mockReturnValue({ value: [], failed: false, retry: vi.fn() });
  vi.mocked(fetchFactoryProjectConnections).mockResolvedValue({ connections: [], repository_connections: {}, linear_team: null });
});
/* Unmount first, so a menu that closes as the test ends renders no page
   with its reads reset. */
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const startWork = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', group: 'ended', state: 'done' });
const idleBuild = agent('build', ID, { name: 'build-3f9a', group: 'idle', state: 'idle' });
const runningBuild = agent('build', ID, { name: 'build-3f9a', group: 'working', state: 'working' });
const PR: InboxWorkItem['prs'][number] = {
  repo: 'northwind/app', number: 812, branch: 'b', session_id: 'build', linked_by: 'branch', merge_after: [], state: 'draft', ci: 'passing',
};

let seq = 0;
function event(kind: string, sessionId: string, data: Record<string, unknown>): WorkItemEvent {
  seq += 1;
  return { seq, kind, at: minutesAgo(30), session_id: sessionId, work_item_id: ID, harness: 'claude_code', source: 'window', data };
}
/* Build's Sign off, which opened no next-agent ask and marked continue_line,
   as when its draft PR is due (handoffs.sign_off_successor in cowork-server). */
const SIGN_OFF = [event('ask.opened', 'build', { ask_id: 'so-1', kind: 'sign_off' }),
  event('ask.answered', 'build', { ask_id: 'so-1', decision: 'sign_off', continue_line: true })];
/* Build's Sign off, then the hand-off after it: Review's next-agent ask,
   which the user answered Not now. */
const SIGNED_OFF = [...SIGN_OFF,
  event('ask.opened', 'build', { ask_id: 'next-0', kind: 'next_agent', session_id: 'build',
    handoff: { kind: 'next', flow_agent: 'build', report_written: true, redo_of: null } }),
  event('ask.answered', 'build', { ask_id: 'next-0', decision: 'not_now', pick: null })];

function handoffAsk(askId: string, kind: FactoryAsk['kind'], handoff: NonNullable<FactoryAsk['handoff']>['kind'], fields: Partial<FactoryAsk> = {}) {
  return ask(askId, { kind, session_id: 'build', work_item_id: ID, opened_seq: 30, summary: askId,
    handoff: { kind: handoff, flow_agent: 'build', report_written: true, note: null }, ...fields });
}

/* Build's skill declares a Design stop, which Build reports with a summary
   and the user approves with Continue. */
const DECLARED = [{ id: 'plan', label: null, kind: 'stop' }, { id: 'ux', label: 'Design', kind: 'stop' }, { id: 'code', label: null, kind: 'work' },
  { id: 'sign_off', label: null, kind: 'stop' }] as const;
const STEP_DUE = 'Build still has a step for you to approve.';
const designStop = (fields: Partial<FactoryAsk> = {}) => ask('stop-1', { kind: 'skill_stop', skill_step_id: 'ux', source: 'sidecar',
  session_id: 'build', work_item_id: ID, opened_seq: 30, summary: 'Approve the design?', ...fields });

/* The open asks as the page's rows draw them: with the identity attributes
   FactoryAskCard sets, focusable. */
function Cards({ asks }: { asks: readonly FactoryAsk[] }) {
  return <>{asks.map(open => <div key={open.ask_id} role="group" aria-label={open.summary} tabIndex={-1} data-factory-ask={open.ask_id}
    data-factory-opening={askProjectionKey(open)} data-factory-project={open.project_id} data-factory-ask-state={open.state}>{open.summary}</div>)}</>;
}

interface Scene {
  item?: Partial<InboxWorkItem>;
  sessions?: InboxAgent[];
  openAsks?: FactoryAsk[];
  /* The window's asks, such as one a Start's launch runs for. */
  windowAsks?: FactoryAsk[];
  events?: WorkItemEvent[];
  live?: boolean;
  actions?: WorkItemActions;
  /* The history's first events read hasn't answered yet. */
  unread?: boolean;
}

function element({ item = {}, sessions = [startWork, idleBuild], openAsks = [], windowAsks = [], events = [], live = true, actions = {}, unread = false }: Scene,
  asks = <Cards asks={openAsks} />) {
  const state: InboxSnapshot = snapshot({
    work_items: [workItem(12, { id: ID, title: 'Add retry to the sync job', work_kind: 'feature', flow_step: 'build',
      session_ids: sessions.map(row => row.session_id), ...item })],
    sessions, open_asks: openAsks,
  });
  vi.mocked(useWorkItemHistory).mockReturnValue({ events: unread ? [] : events, loaded: !unread, sends: [], comments: [], failed: false, commentsFailure: null, retry: vi.fn() });
  const load = { snapshot: state, loading: false, failed: false, stale: !live, live, retry: vi.fn(), fileRead: 1 };
  return <WorkItemActionsProvider value={actions}>
    <WorkItemPage entry={buildEntries(state)[0]} load={load} titleOf={() => undefined} models={undefined} asks={asks}
      inbox={{ asks: windowAsks, answer: vi.fn(), latest: [] }} />
  </WorkItemActionsProvider>;
}

function page(scene: Scene = {}) {
  const view = render(element(scene));
  return { ...view, again: (next: Scene) => view.rerender(element(next)) };
}

/* What waits on the user, which leads the right side under Overview's document. */
const overview = () => screen.getByRole('region', { name: 'What needs you' });

describe('the choice after a denied draft PR', () => {
  const KEEPS = 'Build starts a new run on this branch. It keeps the commits and plans again before it codes.';
  const opening = { ask_id: 'draft-2', opened_seq: 27 };
  const denied = { ...opening, session_id: 'build' };
  const scene: Scene = { item: { prs: [PR], denied_draft_pr: denied }, events: SIGN_OFF };
  const review = () => within(overview()).getByRole('button', { name: 'Review without a PR' });
  const sendBack = () => within(overview()).getByRole('button', { name: 'Send back to Build' });
  const send = () => within(overview()).getByRole('button', { name: 'Run Build again' });

  it('waits for a live stream, then opens and focuses the Review ask without starting Review', async () => {
    const user = userEvent.setup();
    const { again } = page({ ...scene, live: false });
    expect(overview()).toHaveTextContent('Draft PR denied. Nothing was pushed.');
    expect(review()).toBeDisabled();
    expect(sendBack()).toBeDisabled();
    again(scene);
    expect(review()).toHaveAttribute('title', 'Review will check the local changes without a PR.');
    expect(sendBack()).toHaveAttribute('title', KEEPS);
    expect(screen.queryByRole('button', { name: 'Start Review' })).toBeNull();
    serve('POST', '/next-agent', 201, { ask_id: 'local-review' });
    await user.click(review());
    expect(posts('/next-agent')).toEqual([{ flow_agent: 'review', denied_draft_pr: opening }]);
    expect(review()).toBeDisabled();
    expect(sendBack()).toBeDisabled();
    const next = handoffAsk('local-review', 'next_agent', 'next', { summary: 'Start Review?' });
    again({ ...scene, openAsks: [next] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Start Review?' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Review without a PR' })).toBeNull();
    expect(overview()).toHaveTextContent('Review will check the local changes without a PR.');
    expect(posts('/next-agent')).toHaveLength(1);
    again({ events: SIGNED_OFF });
    expect(overview()).not.toHaveTextContent('Review will check the local changes without a PR.');
  });

  it('focuses the note, validates it in code points, and sends it only to the writer', async () => {
    const user = userEvent.setup();
    page(scene);
    await user.click(sendBack());
    const note = screen.getByRole('textbox', { name: 'What should Build change?' });
    expect(note).toHaveFocus();
    expect(note).toHaveAccessibleDescription(KEEPS);
    expect(screen.queryByRole('button', { name: 'Send back to Build' })).toBeNull();
    await user.type(note, '  ');
    expect(send()).toBeDisabled();
    await user.clear(note);
    await user.paste('🙂'.repeat(4001));
    expect(send()).toBeDisabled();
    expect(note).toHaveAccessibleDescription('Use 4,000 characters or fewer. ' + KEEPS);
    await user.clear(note);
    await user.paste('🙂'.repeat(4000));
    expect(send()).toBeEnabled();
    await user.clear(note);
    await user.type(note, 'Fix both failing tests.');
    serve('POST', '/next-agent', 201, { ask_id: 'redo' });
    await user.click(send());
    expect(posts('/next-agent')).toEqual([{ flow_agent: 'build', denied_draft_pr: { ...opening, note: 'Fix both failing tests.' } }]);
  });

  it('names Debug, which wrote the denied draft, and sends its note to Debug', async () => {
    const user = userEvent.setup();
    page({ ...scene, item: { ...scene.item, work_kind: 'debug', flow_step: 'debug' }, sessions: [startWork, { ...idleBuild, flow_agent: 'debug' }] });
    const opener = within(overview()).getByRole('button', { name: 'Send back to Debug' });
    expect(opener).toHaveAttribute('title', 'Debug starts a new run on this branch. It keeps the commits and plans again before it codes.');
    await user.click(opener);
    await user.type(screen.getByRole('textbox', { name: 'What should Debug change?' }), 'Fix the failing test.');
    serve('POST', '/next-agent', 201, { ask_id: 'redo' });
    await user.click(within(overview()).getByRole('button', { name: 'Run Debug again' }));
    expect(posts('/next-agent')).toEqual([{ flow_agent: 'debug', denied_draft_pr: { ...opening, note: 'Fix the failing test.' } }]);
  });

  it('cancels without sending and discards the previous note and refusal on a new opening', async () => {
    const user = userEvent.setup();
    const { again } = page(scene);
    await user.click(sendBack());
    await user.keyboard('Old note{Escape}');
    expect(sendBack()).toHaveFocus();
    expect(posts('/next-agent')).toEqual([]);
    await user.click(sendBack());
    const note = screen.getByRole('textbox', { name: 'What should Build change?' });
    expect(note).toHaveValue('');
    await user.type(note, 'Recheck this change.');
    serve('POST', '/next-agent', 409, { error: 'draft_pr_due' });
    await user.click(send());
    expect(await within(overview()).findByRole('alert')).toHaveTextContent('This draft PR request changed.');
    again({ events: SIGN_OFF, item: { denied_draft_pr: { ...denied, opened_seq: 57 } } });
    expect(within(overview()).queryByRole('alert')).toBeNull();
    await user.click(sendBack());
    expect(screen.getByRole('textbox', { name: 'What should Build change?' })).toHaveValue('');
    await user.click(within(overview()).getByRole('button', { name: 'Cancel' }));
    expect(sendBack()).toHaveFocus();
    expect(posts('/next-agent')).toHaveLength(1);
  });
});

describe('the Start card', () => {
  const signedOff: Scene = { item: { prs: [PR] }, events: SIGNED_OFF };

  it("leads Overview once the current agent is signed off and idle, naming its PR and the sign-off, with Start Review", () => {
    page(signedOff);
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(overview().firstElementChild).toBe(card);
    expect(card).toHaveTextContent('Build is done. Review is next.');
    expect(card).toHaveTextContent('Build opened PR #812, and you signed it off. Start Review when you’re ready.');
    expect(card).toHaveClass('factory-ask-rows__list');
    /* The Start card keeps its lines tight: only the Close card's modifier gives them the board's margins. */
    expect(card).not.toHaveClass('factory-wi-start--close');
    const start = within(card).getByRole('button', { name: 'Start Review' });
    expect(start).toHaveClass('btn', 'primary', 'sm');
  });

  /* WI-Linear-a5-Start keeps each line to one line, cut with an ellipsis as
     the ask row's text is, and the row's text gives its cut words in its
     title. */
  it('keeps each of its lines to one line, cut with an ellipsis, with the whole line in its title', () => {
    page(signedOff);
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(card.querySelector('.factory-wi-start__head')).toHaveAttribute('title', 'Build is done. Review is next.');
    expect(card.querySelector('.factory-wi-start__line'))
      .toHaveAttribute('title', 'Build opened PR #812, and you signed it off. Start Review when you’re ready.');
    const css = readFileSync(join(__dirname, 'work-item-controls.css'), 'utf8');
    const start = css.indexOf('\n.factory-wi-start__head,\n.factory-wi-start__line {');
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf('\n}', start));
    for (const declaration of ['overflow: hidden;', 'text-overflow: ellipsis;', 'white-space: nowrap;', 'min-width: 0;']) {
      expect(rule).toContain(declaration);
    }
  });

  it('falls back to the plain line when the history holds no sign-off and the agent opened no PR', () => {
    page({ sessions: [startWork, agent('build', ID, { group: 'ended', state: 'done' })] });
    expect(screen.getByRole('group', { name: 'Next agent' })).toHaveTextContent('Start Review when you’re ready.');
    expect(screen.getByRole('group', { name: 'Next agent' })).not.toHaveTextContent('signed');
  });

  it('shows no card while the current agent runs, sits idle unsigned, or has a hand-off ask open, or once Review joined', () => {
    const { again } = page({ ...signedOff, sessions: [startWork, runningBuild] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    again({ item: { prs: [PR] } });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    again({ ...signedOff, openAsks: [handoffAsk('next-1', 'next_agent', 'next')] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    again({ ...signedOff, sessions: [startWork, idleBuild, agent('review', ID, { name: 'Review', flow_agent: 'review', state: 'starting' })] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
  });

  /* Build's Sign off left its draft PR due: the sidecar opens Review's ask
     once Build hands off itself, and refuses a Start of Review until then as
     draft_pr_due. */
  it("shows no card while Build's draft PR is due after its Sign off, and Start Review once Build handed off", () => {
    const { again } = page({ item: { prs: [PR] }, events: SIGN_OFF });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Review' })).toBeNull();
    again({ item: { prs: [PR] }, events: SIGN_OFF, sessions: [startWork, agent('build', ID, { name: 'build-3f9a', group: 'ended', state: 'done' })] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    again(signedOff);
    expect(screen.getByRole('group', { name: 'Next agent' }))
      .toHaveTextContent('Build opened PR #812, and you signed it off. Start Review when you’re ready.');
  });

  /* The user answered Start on Review's ask, so Review's saved Start row
     stands on the page until its launch, and the sidecar refuses a second
     Start as go_pending. */
  it("shows no card while the user's Start on the next agent waits for its launch", () => {
    const go = [event('ask.opened', 'build', { ask_id: 'next-5', kind: 'next_agent' }),
      event('ask.answered', 'build', { ask_id: 'next-5', decision: 'start', pick: { harness: 'claude_code', mode: 'manual' } })];
    page({ ...signedOff, events: [...SIGNED_OFF, ...go] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Review' })).toBeNull();
  });

  it('posts Review to the next-agent route and focuses the new ask once the stream brings its card', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 201, { ask_id: 'next-2' });
    const { again } = page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    await waitFor(() => expect(posts('/next-agent')).toEqual([{ flow_agent: 'review' }]));
    const next = handoffAsk('next-2', 'next_agent', 'next', { summary: 'Start Review?' });
    again({ ...signedOff, openAsks: [next] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Start Review?' })).toHaveFocus());
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
  });

  it('focuses the ask a 200 found open, even when its card mounts before the answer comes back', async () => {
    const user = userEvent.setup();
    let reply!: () => void;
    queue('POST', '/next-agent', () => new Promise(resolve => { reply = () => resolve(Response.json({ ask_id: 'next-3' }, { status: 200 })); }));
    const { again } = page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    await waitFor(() => expect(posts('/next-agent')).toHaveLength(1));
    again({ ...signedOff, openAsks: [handoffAsk('next-3', 'next_agent', 'next', { summary: 'Start Review?' })] });
    expect(screen.getByRole('group', { name: 'Start Review?' })).not.toHaveFocus();
    await act(async () => reply());
    await waitFor(() => expect(screen.getByRole('group', { name: 'Start Review?' })).toHaveFocus());
  });

  it("focuses the agent's other hand-off ask on a 409 ask_open", async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 409, { error: 'ask_open', ask_id: 'plan-1' });
    const { again } = page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    await waitFor(() => expect(posts('/next-agent')).toHaveLength(1));
    again({ ...signedOff, openAsks: [handoffAsk('plan-1', 'plan_review', 'plan', { summary: 'Approve the plan?' })] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Approve the plan?' })).toHaveFocus());
  });

  it.each([
    [409, { error: 'go_pending' }, 'Review is already starting.'],
    [409, { error: 'agent_running' }, 'Review is still running.'],
    [409, { error: 'sign_off_required' }, 'Sign off Plan’s draft before Review starts.'],
    /* The page's card waits while the draft PR is due (externalWriteDue), so only a
       Start that crossed Build's Sign off gets this. */
    [409, { error: 'draft_pr_due' }, 'Build is opening its draft PR first.'],
    /* The page's card waits while a declared stop does (startCard), so only a
       Start that crossed the stop gets this. */
    [409, { error: 'skill_stop_due' }, STEP_DUE],
    [409, { error: 'linear_ticket_due' },
      'Review waits for your ticket choice. Ask Plan to show the draft again, then choose Create the ticket or No ticket.'],
    [409, { error: 'not_open' }, 'This work item isn’t in progress.'],
    [404, { detail: 'work_item_not_found' }, 'This work item is gone.'],
    [409, { error: 'go_changed' }, 'Cowork didn’t start Review.'],
  ])('shows a %i %j refusal under the card, with no Retry', async (status, body, line) => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', status, body);
    page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
    expect(posts('/next-agent')).toHaveLength(1);
  });

  it("focuses the current agent's open stop on a 409 skill_stop_due, with no line", async () => {
    const user = userEvent.setup();
    let reply!: () => void;
    queue('POST', '/next-agent', () => new Promise(resolve => { reply = () => resolve(Response.json({ error: 'skill_stop_due' }, { status: 409 })); }));
    const { again } = page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    await waitFor(() => expect(posts('/next-agent')).toHaveLength(1));
    again({ ...signedOff, openAsks: [designStop()] });
    await act(async () => reply());
    await waitFor(() => expect(screen.getByRole('group', { name: 'Approve the design?' })).toHaveFocus());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* A done Build that never got its stop approved: the route refuses Review
     until the user approves it, and only another run reaches it. */
  it('says that Build has a step to approve and runs Build again, not Review, while a declared stop is unapproved', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 201, { ask_id: 'next-5' });
    const build = agent('build', ID, { name: 'build-3f9a', group: 'ended', state: 'done', stage_steps: DECLARED });
    const { again } = page({ sessions: [startWork, build] });
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(card.querySelector('.factory-wi-start__head')).toHaveTextContent(STEP_DUE);
    expect(card.querySelector('.factory-wi-start__line')).toHaveTextContent('Run Build again when you’re ready.');
    expect(screen.queryByRole('button', { name: 'Start Review' })).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Run Build again' }));
    await waitFor(() => expect(posts('/next-agent')).toEqual([{ flow_agent: 'build' }]));
    again({ sessions: [startWork, build], events: [event('ask.opened', 'build', { ask_id: 'stop-1', kind: 'skill_stop', skill_step_id: 'ux' }),
      event('ask.answered', 'build', { ask_id: 'stop-1', decision: 'continue_step' })] });
    expect(screen.getByRole('group', { name: 'Next agent' })).toHaveTextContent('Build is done. Review is next.');
  });

  it('offers Retry after a failure that a later try can fix, and posts again', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 500, { detail: 'boom' });
    serve('POST', '/next-agent', 201, { ask_id: 'next-4' });
    page(signedOff);
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t start Review.');
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts('/next-agent')).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('waits while the stream is down: Start Review is off and posts nothing', async () => {
    const user = userEvent.setup();
    const { again } = page({ ...signedOff, live: false });
    const start = screen.getByRole('button', { name: 'Start Review' });
    expect(start).toBeDisabled();
    await user.click(start);
    expect(posts('/next-agent')).toEqual([]);
    again(signedOff);
    expect(screen.getByRole('button', { name: 'Start Review' })).toBeEnabled();
  });

  it.each(['done', 'dropped', 'combined'] as const)('shows no Start card and no sign-off by hand on a %s work item', async state => {
    const user = userEvent.setup();
    const { again } = page({ ...signedOff, item: { prs: [PR], state }, sessions: [startWork, idleBuild] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByText('No agent yet.')).toBeNull();
    again({ ...signedOff, item: { prs: [PR], state }, sessions: [startWork, runningBuild] });
    await user.click(screen.getByRole('button', { name: 'More for this work item' }));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['RenameF2']);
  });
});

describe("the line in the Start card's place while the Linear ticket is due", () => {
  const LINE = 'Build waits for your ticket choice. Ask Plan to show the draft again, then choose Create the ticket or No ticket.';
  const idlePlan = agent('plan', ID, { name: 'plan-3f9a', flow_agent: 'start_work', group: 'idle', state: 'idle' });
  /* Plan's Sign off, whose answer left the ticket due, and the snapshot's
     word that it counts for Plan and that Build waits for the ticket. */
  const signed = [event('ask.opened', 'plan', { ask_id: 'so-plan', kind: 'sign_off' }),
    event('ask.answered', 'plan', { ask_id: 'so-plan', decision: 'sign_off', continue_line: true, linear_ticket_due: true })];
  const due: Scene = { item: { flow_step: 'start_work', takes_linear_ticket: true, start_sign_off: { session_id: 'plan', linear_ticket_due: true } },
    sessions: [idlePlan], events: signed };
  const ticketAsk = ask('ticket-1', { kind: 'reaches_people', session_id: 'plan', work_item_id: ID, summary: 'Create the Linear ticket',
    linear_write: { kind: 'ticket', team: 'ENG', priority: 0, title: 'Add retry', description: '' } });

  it('says that Build waits for the ticket and how to bring its card back, with no button', () => {
    page(due);
    const line = within(overview()).getByText(LINE);
    expect(line).toHaveClass('factory-wi-empty');
    expect(line).not.toHaveAttribute('role');
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(within(overview()).queryByRole('button')).toBeNull();
  });

  it('waits for the history, and leaves the words to the open ticket card and to a Plan that still runs', () => {
    const { again } = page({ ...due, unread: true });
    expect(screen.queryByText(LINE)).toBeNull();
    again({ ...due, openAsks: [ticketAsk] });
    expect(screen.queryByText(LINE)).toBeNull();
    again({ ...due, sessions: [{ ...idlePlan, group: 'working', state: 'working' }] });
    expect(screen.queryByText(LINE)).toBeNull();
    /* The user answered the card Not now. */
    again(due);
    expect(within(overview()).getByText(LINE)).toBeVisible();
  });

  it('gives its place to Start Build once the ticket is recorded, or once the work item can no longer take one', () => {
    const { again } = page(due);
    const counted = { session_id: 'plan', linear_ticket_due: false };
    again({ ...due, item: { flow_step: 'start_work', takes_linear_ticket: false, start_sign_off: counted,
      sources: [{ provider: 'linear', ref: 'ENG-12', url: 'https://linear.app/example/issue/ENG-12' }] } });
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start Build' })).toBeEnabled();
    again({ ...due, item: { flow_step: 'start_work', takes_linear_ticket: false, start_sign_off: counted } });
    expect(screen.queryByText(LINE)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start Build' })).toBeEnabled();
  });
});

describe("the Start card's run again", () => {
  const doneBuild = agent('build', ID, { name: 'build-3f9a', group: 'ended', state: 'done' });
  const doneReview = agent('review', ID, { name: 'review-5c1d', flow_agent: 'review', group: 'ended', state: 'done' });
  /* An agent's launch, its end, and the card the sidecar opened for an end
     with no hand-off (agent_ended in cowork-server's handoffs.py), as its
     ask.opened event carries the hand-off. */
  const endedEvents = (sessionId: string, flowAgent: string) => [
    event('session.launching', sessionId, { name: flowAgent, flow_agent: flowAgent, mode: 'manual' }),
    event('session.ended', sessionId, { reason: 'prompt_input_exit' }),
    event('ask.opened', sessionId, { ask_id: 'ended-1', kind: 'next_agent', session_id: sessionId,
      handoff: { kind: 'ended', flow_agent: flowAgent, report_written: false, redo_of: null } }),
  ];
  /* The card's Run again opened a next-agent ask that redoes the session,
     and the user answered it Not now, so nothing hands off. */
  const rerunNotNow = (sessionId: string, flowAgent: string) => [
    ...endedEvents(sessionId, flowAgent),
    event('ask.answered', sessionId, { ask_id: 'ended-1', decision: 'rerun', pick: null }),
    event('ask.opened', sessionId, { ask_id: 'next-1', kind: 'next_agent', session_id: sessionId,
      handoff: { kind: 'next', flow_agent: flowAgent, report_written: false, redo_of: sessionId } }),
    event('ask.answered', sessionId, { ask_id: 'next-1', decision: 'not_now', pick: null }),
  ];
  /* Review, the last agent of a Feature's flow, ended without a hand-off,
     as WI-Linear-a5-Rerun draws it. */
  const ended: Scene = { item: { flow_step: 'review' }, sessions: [startWork, doneBuild, doneReview], events: rerunNotNow('review', 'review') };
  /* An open hand-off ask of Review, as the stream brings it. */
  const reviewAsk = (askId: string, handoff: NonNullable<FactoryAsk['handoff']>['kind'], summary: string) =>
    handoffAsk(askId, 'next_agent', handoff, { summary, session_id: 'review',
      handoff: { kind: handoff, flow_agent: 'review', report_written: false, note: null } });

  it('reads "Review ended without a hand-off." over its run again line, with Run Review again', () => {
    page(ended);
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(overview().firstElementChild).toBe(card);
    expect(card.querySelector('.factory-wi-start__head')).toHaveTextContent('Review ended without a hand-off.');
    expect(card.querySelector('.factory-wi-start__head')).toHaveAttribute('title', 'Review ended without a hand-off.');
    expect(card.querySelector('.factory-wi-start__line')).toHaveTextContent('Run Review again when you’re ready.');
    expect(within(card).getByRole('button', { name: 'Run Review again' })).toHaveClass('btn', 'primary', 'sm');
  });

  it('posts Review to the next-agent route and focuses the run again it opened once the stream brings its card', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 201, { ask_id: 'next-2' });
    const { again } = page(ended);
    await user.click(screen.getByRole('button', { name: 'Run Review again' }));
    await waitFor(() => expect(posts('/next-agent')).toEqual([{ flow_agent: 'review' }]));
    again({ ...ended, openAsks: [reviewAsk('next-2', 'next', 'Start Review again?')] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Start Review again?' })).toHaveFocus());
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
  });

  it("focuses the agent's other hand-off ask on a 409 ask_open", async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 409, { error: 'ask_open', ask_id: 'ended-2' });
    const { again } = page(ended);
    await user.click(screen.getByRole('button', { name: 'Run Review again' }));
    await waitFor(() => expect(posts('/next-agent')).toHaveLength(1));
    again({ ...ended, openAsks: [reviewAsk('ended-2', 'ended', 'Review ended without a hand-off.')] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Review ended without a hand-off.' })).toHaveFocus());
  });

  it.each([
    [409, { error: 'agent_running' }, 'Review is still running.'],
    [409, { error: 'redo_session_unavailable' }, 'Review can’t run again: its last session’s records were deleted.'],
    [409, { error: 'wrong_agent' }, 'Review isn’t this work item’s current agent.'],
    [422, { error: 'invalid_agent' }, 'Review isn’t this work item’s current agent.'],
    [409, { error: 'go_pending' }, 'Review is already starting.'],
    [409, { error: 'not_open' }, 'This work item isn’t in progress.'],
  ])('shows a %i %j refusal under the card, with no Retry', async (status, body, line) => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', status, body);
    page(ended);
    await user.click(screen.getByRole('button', { name: 'Run Review again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(within(screen.getByRole('alert')).queryByRole('button')).toBeNull();
    expect(posts('/next-agent')).toHaveLength(1);
  });

  it("drops a line Build's Start Review left once the card offers Review again", async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 409, { error: 'go_pending' });
    const { again } = page({ sessions: [startWork, doneBuild] });
    await user.click(screen.getByRole('button', { name: 'Start Review' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Review is already starting.');
    again(ended);
    expect(screen.getByRole('group', { name: 'Next agent' })).toHaveTextContent('Review ended without a hand-off.');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('waits while the stream is down: Run Review again is off and posts nothing', async () => {
    const user = userEvent.setup();
    const { again } = page({ ...ended, live: false });
    const start = screen.getByRole('button', { name: 'Run Review again' });
    expect(start).toBeDisabled();
    await user.click(start);
    expect(posts('/next-agent')).toEqual([]);
    again(ended);
    expect(screen.getByRole('button', { name: 'Run Review again' })).toBeEnabled();
  });

  /* The ended card offers Run again, and Start for the agent after it, so
     the page keeps the card's Start as its one Start while it is open. */
  it('shows no Start card while the ended card is open, which offers its own Run again', () => {
    const card = reviewAsk('ended-1', 'ended', 'Review ended without a hand-off.');
    page({ ...ended, events: endedEvents('review', 'review'), openAsks: [card] });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run Review again' })).toBeNull();
    expect(screen.getByTestId('stage-row')).toContainElement(screen.getByRole('group', { name: 'Review ended without a hand-off.' }));
  });

  /* Build's ended card offered Rerun and Start Review. Once it closed with
     nothing handed off, the page still offers Review, so reaching Review
     never needs Build to run again. */
  it('offers Start Review once Build is done, after it ended without a hand-off and its card closed, and posts Review', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 201, { ask_id: 'next-3' });
    page({ sessions: [startWork, doneBuild], events: rerunNotNow('build', 'build') });
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(card).toHaveTextContent('Build is done. Review is next.');
    expect(within(card).queryByRole('button', { name: 'Run Build again' })).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Start Review' }));
    await waitFor(() => expect(posts('/next-agent')).toEqual([{ flow_agent: 'review' }]));
  });

  /* Before the history's first read answers, its events are empty, so a
     done Build would read as having no end, Start or go, and the card would
     offer Review though the history may hold a Start that waits. */
  it("shows no Start card until the history's first read answers", () => {
    const { again } = page({ sessions: [startWork, doneBuild], events: rerunNotNow('build', 'build'), unread: true });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start Review' })).toBeNull();
    again({ sessions: [startWork, doneBuild], events: rerunNotNow('build', 'build') });
    expect(screen.getByRole('button', { name: 'Start Review' })).toBeVisible();
  });

  /* Plan's run again reads the same line and button as any agent's. */
  it('runs Plan again on a work item with no kind, with the line and button any agent’s run again reads', async () => {
    const user = userEvent.setup();
    serve('POST', '/next-agent', 201, { ask_id: 'next-4' });
    page({ item: { work_kind: null, flow_step: 'start_work' }, sessions: [startWork], events: rerunNotNow('start', 'start_work') });
    const card = screen.getByRole('group', { name: 'Next agent' });
    expect(card.querySelector('.factory-wi-start__head')).toHaveTextContent('Plan ended without a hand-off.');
    expect(card.querySelector('.factory-wi-start__line')).toHaveTextContent('Run Plan again when you’re ready.');
    await user.click(within(card).getByRole('button', { name: 'Run Plan again' }));
    await waitFor(() => expect(posts('/next-agent')).toEqual([{ flow_agent: 'start_work' }]));
  });

  it.each(['done', 'dropped', 'combined'] as const)('shows no run again on a %s work item', state => {
    page({ ...ended, item: { flow_step: 'review', state } });
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run Review again' })).toBeNull();
  });
});

describe('the Close card', () => {
  const doneBuild = agent('build', ID, { name: 'build-3f9a', group: 'ended', state: 'done' });
  const idleReview = agent('review', ID, { name: 'review-5c1d', flow_agent: 'review', group: 'idle', state: 'idle' });
  const doneReview = agent('review', ID, { name: 'review-5c1d', flow_agent: 'review', group: 'ended', state: 'done' });
  const workingReview = agent('review', ID, { name: 'review-5c1d', flow_agent: 'review', group: 'working', state: 'working' });
  const REVIEW_SIGNED = [event('ask.opened', 'review', { ask_id: 'so-r', kind: 'sign_off' }),
    event('ask.answered', 'review', { ask_id: 'so-r', decision: 'sign_off' })];
  /* Review, the last agent of a Feature's flow, signed off and idle, as
     WI-Linear-a5-Rerun's close draws it, with the page's lifecycle Close. */
  const signedOff = (actions: WorkItemActions = { close: vi.fn() }): Scene => ({
    item: { flow_step: 'review' }, sessions: [startWork, doneBuild, idleReview], events: REVIEW_SIGNED, actions,
  });
  const card = () => screen.queryByRole('group', { name: 'Last agent' });

  it('leads Overview once the last agent is signed off, in the Start card\'s box, with a primary Close', () => {
    page(signedOff());
    const close = screen.getByRole('group', { name: 'Last agent' });
    expect(overview().firstElementChild).toBe(close);
    expect(close).toHaveClass('factory-ask-rows__list', 'factory-wi-start');
    expect(close.querySelector('.factory-wi-start__head')).toHaveTextContent('Review is signed off.');
    expect(close.querySelector('.factory-wi-start__head')).toHaveAttribute('title', 'Review is signed off.');
    expect(close.querySelector('.factory-wi-start__line')).toHaveTextContent('Close the work item when you’re ready.');
    expect(within(close).getByRole('button', { name: 'Close' })).toHaveClass('btn', 'primary', 'sm');
    expect(screen.queryByRole('group', { name: 'Next agent' })).toBeNull();
  });

  /* WI-Linear-a5-Rerun's close is 80px: its two lines keep the board
     paragraph's 13px margins inside the row's 7px 12px padding, with Close at
     the row's end. The Start card shares the box and keeps its lines tight,
     so only the Close card takes the modifier. */
  it('gives the Close card its board height in a modifier the Start card leaves out', () => {
    page(signedOff());
    const close = screen.getByRole('group', { name: 'Last agent' });
    expect(close).toHaveClass('factory-wi-start--close');
    const row = close.querySelector(':scope > .factory-ask-row')!;
    expect([...row.children].map(part => part.className.split(' ')[0])).toEqual(['factory-wi-start__text', 'btn']);
    const css = readFileSync(join(__dirname, 'work-item-controls.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (selector: string) => css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))?.[1];
    expect(rule('.factory-wi-start--close .factory-wi-start__text')).toMatch(/margin-block: 13px;/);
    /* The only rule the modifier adds: Close stays at the row's end, as Start does. */
    expect(css.match(/[^{}]*factory-wi-start--close[^{]*\{/g)?.map(selector => selector.trim())).toEqual(['.factory-wi-start--close .factory-wi-start__text {']);
    /* The row keeps the ask row's 7px 12px padding, which no rule of this sheet changes. */
    expect(readFileSync(join(__dirname, '../asks/ask-cards.css'), 'utf8')).toMatch(/\n\.factory-ask-row \{[^}]*padding: 7px 12px;/);
    expect(css).not.toMatch(/factory-wi-start[^{]*\{[^}]*padding/);
  });

  it('reads "Review ended." once the last agent ended with no sign-off of its own', () => {
    page({ ...signedOff(), sessions: [startWork, doneBuild, doneReview], events: [] });
    expect(card()?.querySelector('.factory-wi-start__head')).toHaveTextContent('Review ended.');
  });

  it('offers Close alongside the open Plan hand-off and sends its exact opening', async () => {
    const handoff = { session_id: 'start', sign_off_seq: 24, next_agent: 'build' as const, handoff_seq: 30 };
    const close = vi.fn();
    const open = handoffAsk('Start Build?', 'next_agent', 'next', { session_id: 'start',
      handoff: { kind: 'next', flow_agent: 'start_work', report_written: true } });
    page({ item: { flow_step: 'start_work', close_handoff: handoff }, sessions: [startWork], openAsks: [open], actions: { close }, unread: true });
    expect(screen.getByRole('group', { name: 'Start Build?' })).toBeVisible();
    await userEvent.click(within(card()!).getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledExactlyOnceWith([ID], handoff);
    expect(posts('/next-agent')).toEqual([]);
  });

  it('keeps Start Review beside Close after Not now and removes Close once its hand-off is gone', async () => {
    const handoff = { session_id: 'build', sign_off_seq: 12, next_agent: 'review' as const, handoff_seq: null };
    const close = vi.fn();
    const base: Scene = { events: SIGNED_OFF, actions: { close } };
    const { again } = page({ ...base, item: { prs: [PR], close_handoff: handoff } });
    expect(screen.getByRole('button', { name: 'Start Review' })).toBeVisible();
    await userEvent.click(within(card()!).getByRole('button', { name: 'Close' }));
    expect(close).toHaveBeenCalledExactlyOnceWith([ID], handoff);
    again({ ...base, item: { prs: [PR], close_handoff: null } });
    expect(card()).toBeNull();
    expect(screen.getByRole('button', { name: 'Start Review' })).toBeVisible();
  });

  it("runs the same lifecycle Close as the More menu's Close", async () => {
    const user = userEvent.setup();
    const lifecycle = { close: vi.fn(), drop: vi.fn() } satisfies WorkItemActions;
    page(signedOff(lifecycle));
    await user.click(within(card()!).getByRole('button', { name: 'Close' }));
    expect(lifecycle.close).toHaveBeenCalledExactlyOnceWith([ID], undefined);
    await user.click(screen.getByRole('button', { name: 'More for this work item' }));
    await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /^Close/ }));
    expect(lifecycle.close.mock.calls).toEqual([[[ID], undefined], [[ID]]]);
    expect(lifecycle.drop).not.toHaveBeenCalled();
  });

  it('waits while the stream is down: Close is off and says what it waits for', () => {
    page({ ...signedOff(), live: false });
    const close = within(card()!).getByRole('button', { name: 'Close' });
    expect(close).toBeDisabled();
    expect(close).toHaveAttribute('title', 'Close waits until Cowork reconnects.');
  });

  it('shows no card while the last agent runs, while a hand-off waits, before the last agent, or with no lifecycle Close', () => {
    const { again } = page({ ...signedOff(), sessions: [startWork, doneBuild, workingReview] });
    expect(card()).toBeNull();
    const ended = handoffAsk('ended-r', 'next_agent', 'ended', { session_id: 'review',
      handoff: { kind: 'ended', flow_agent: 'review', report_written: false, note: null } });
    again({ ...signedOff(), openAsks: [ended] });
    expect(card()).toBeNull();
    again({ actions: { close: vi.fn() }, events: SIGNED_OFF });
    expect(card()).toBeNull();
    expect(screen.getByRole('group', { name: 'Next agent' })).toBeVisible();
    again({ ...signedOff(), actions: {} });
    expect(card()).toBeNull();
  });

  /* Before the history's first read answers, its events are empty, so a
     done Review would read as ended with its hand-off, though the history
     may say it ended without one, which the run again follows. */
  it("shows no card until the history's first read answers", () => {
    const endedNoHandoff = [event('session.launching', 'review', { name: 'review', flow_agent: 'review', mode: 'manual' }),
      event('session.ended', 'review', { reason: 'prompt_input_exit' }),
      event('ask.opened', 'review', { ask_id: 'ended-r', kind: 'next_agent', session_id: 'review',
        handoff: { kind: 'ended', flow_agent: 'review', report_written: false, redo_of: null } }),
      event('ask.withdrawn', 'review', { ask_id: 'ended-r', reason: 'gone' })];
    const ended: Scene = { ...signedOff(), sessions: [startWork, doneBuild, doneReview], events: endedNoHandoff };
    const { again } = page({ ...ended, unread: true });
    expect(card()).toBeNull();
    again(ended);
    expect(card()).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Review again' })).toBeVisible();
    again(signedOff());
    expect(card()).toBeVisible();
  });

  it.each(['done', 'dropped', 'combined'] as const)('shows no card on a %s work item', state => {
    page({ ...signedOff(), item: { flow_step: 'review', state } });
    expect(card()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  });
});

describe('the More menu', () => {
  const actions = () => ({ close: vi.fn(), drop: vi.fn(), remind: vi.fn(), combine: vi.fn() }) satisfies WorkItemActions;

  async function openMenu() {
    await userEvent.click(screen.getByRole('button', { name: 'More for this work item' }));
    return screen.getByRole('menu');
  }
  const rows = (menu: HTMLElement) => Array.from(menu.querySelectorAll('[role="menuitem"], [role="separator"]'),
    row => (row.getAttribute('role') === 'separator' ? '—' : row.textContent));

  it('holds Rename, Remind me later, Combine and Versions of the page, then End and the stage, then Close and Drop, each with its key', async () => {
    const lifecycle = actions();
    page({ item: { notes_page_id: 'note' }, sessions: [startWork, runningBuild], actions: lifecycle });
    const menu = await openMenu();
    expect(rows(menu)).toEqual(['RenameF2', 'Remind me laterZ', 'Combine into another work item…', 'Versions of the page', '—',
      'End Build', '—', 'CloseE', 'DropX']);
    expect(within(menu).getByRole('menuitem', { name: /^Remind me later/ })).toHaveAttribute('title', 'Remind me later (Z)');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^Remind me later/ }));
    expect(lifecycle.remind).toHaveBeenCalledExactlyOnceWith([ID]);
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: /^Combine/ }));
    expect(lifecycle.combine).toHaveBeenCalledExactlyOnceWith([ID]);
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: /^Close/ }));
    expect(lifecycle.close).toHaveBeenCalledExactlyOnceWith([ID]);
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: /^Drop/ }));
    expect(lifecycle.drop).toHaveBeenCalledExactlyOnceWith([ID]);
  });

  /* The Details tab's Description card opens its Versions panel on the ask,
     and a later visit to Details opens none. */
  it('shows the Details tab with the Versions panel asked for from Versions of the page, and offers it only with a Description', async () => {
    const { again } = page({ item: { notes_page_id: 'note' } });
    /* The card's Description, not the Overview's document, which opens no panel. */
    const cardAsks = () => vi.mocked(WorkItemDescription).mock.calls.filter(([props]) => props.caption)
      .map(([props]) => props.versionsRequest ?? 0);
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: 'Versions of the page' }));
    expect(screen.getByRole('tab', { name: 'Details' })).toHaveAttribute('aria-selected', 'true');
    expect(cardAsks().at(-1)).toBe(1);
    await userEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    vi.mocked(WorkItemDescription).mockClear();
    await userEvent.click(screen.getByRole('tab', { name: 'Details' }));
    expect(cardAsks()).not.toHaveLength(0);
    expect(cardAsks().every(request => request === 0)).toBe(true);
    again({});
    expect(rows(await openMenu())).toEqual(['RenameF2']);
  });

  it('leaves out Remind me later and Combine until their actions exist, with one separator', async () => {
    const { close, drop } = actions();
    page({ sessions: [startWork, runningBuild], actions: { close, drop } });
    expect(rows(await openMenu())).toEqual(['RenameF2', '—', 'End Build', '—', 'CloseE', 'DropX']);
  });

  /* Every a5 board draws More with the short title "More". */
  it('names More for the work item, with the short tooltip the board draws', async () => {
    page();
    await userEvent.hover(screen.getByRole('button', { name: 'More for this work item' }));
    expect(await screen.findByText('More', { exact: true })).toBeInTheDocument();
  });

  /* Every a5 board draws the bell to More's left, "Remind me later (Z)". */
  it("puts the Remind me later bell to More's left once its action exists, and only on an open work item", async () => {
    const lifecycle = actions();
    const { again } = page({ actions: lifecycle });
    const bell = screen.getByRole('button', { name: 'Remind me later (Z)' });
    expect(bell).toHaveAttribute('title', 'Remind me later (Z)');
    expect(bell).toHaveAttribute('aria-keyshortcuts', 'Z');
    expect(bell.nextElementSibling).toBe(screen.getByRole('button', { name: 'More for this work item' }));
    expect(bell.parentElement).toHaveClass('factory-wi-title__actions');
    await userEvent.click(bell);
    expect(lifecycle.remind).toHaveBeenCalledExactlyOnceWith([ID]);
    again({ actions: { close: lifecycle.close } });
    expect(screen.queryByRole('button', { name: 'Remind me later (Z)' })).toBeNull();
    again({ actions: lifecycle, item: { state: 'done' } });
    expect(screen.queryByRole('button', { name: 'Remind me later (Z)' })).toBeNull();
  });

  it('opens the title field from Rename', async () => {
    page();
    await userEvent.click(within(await openMenu()).getByRole('menuitem', { name: /^Rename/ }));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Work item title' })).toHaveFocus());
  });

  it('keeps sign-off, Close and Drop off while the stream is down, and says what Close and Drop wait for', async () => {
    page({ sessions: [startWork, runningBuild], actions: actions(), live: false });
    const menu = await openMenu();
    for (const name of [/^End Build/, /^Close/, /^Drop/]) {
      expect(within(menu).getByRole('menuitem', { name })).toHaveAttribute('aria-disabled', 'true');
    }
    expect(within(menu).getByRole('menuitem', { name: /^Close/ })).toHaveAttribute('title', 'Close waits until Cowork reconnects.');
    expect(within(menu).getByRole('menuitem', { name: /^Drop/ })).toHaveAttribute('title', 'Drop waits until Cowork reconnects.');
    expect(within(menu).getByRole('menuitem', { name: /^Remind me later/ })).not.toHaveAttribute('aria-disabled');
  });

  it("offers no End for an idle agent, for Plan without Cowork's tools, or on a step with no sign-off", async () => {
    const { again } = page();
    expect(rows(await openMenu())).toEqual(['RenameF2']);
    await userEvent.keyboard('{Escape}');
    const noTools = agent('start', ID, { name: 'Start work', flow_agent: 'start_work', tools_cause: 'sideload_flags' });
    again({ item: { flow_step: 'start_work' }, sessions: [noTools] });
    expect(rows(await openMenu())).toEqual(['RenameF2']);
    await userEvent.keyboard('{Escape}');
    again({ item: { flow_step: 'start_work' }, sessions: [{ ...noTools, tools_cause: null }] });
    expect(rows(await openMenu())).toEqual(['RenameF2', '—', 'End Plan']);
    await userEvent.keyboard('{Escape}');
    again({ item: { work_kind: 'general', flow_step: 'answer' },
      sessions: [startWork, agent('anton', ID, { name: 'Answer', flow_agent: 'answer' })] });
    expect(rows(await openMenu())).toEqual(['RenameF2']);
  });
});

/* More's End Build ends Build's stage: it opens Build's sign-off by hand. */
describe('sign-off by hand', () => {
  const running: Scene = { sessions: [startWork, runningBuild] };

  async function signOff() {
    await userEvent.click(screen.getByRole('button', { name: 'More for this work item' }));
    await userEvent.click(screen.getByRole('menuitem', { name: /^End Build/ }));
  }

  it('posts a sign-off to the gate and focuses the ask it opened once its card mounts', async () => {
    serve('POST', '/gate', 201, { gate_ask_id: 'so-2' });
    const { again } = page(running);
    await signOff();
    await waitFor(() => expect(posts('/gate')).toEqual([{ kind: 'sign_off' }]));
    again({ ...running, openAsks: [handoffAsk('so-2', 'sign_off', 'sign_off', { summary: 'Sign off Build?' })] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Sign off Build?' })).toHaveFocus());
  });

  it("offers no sign-off once the user signed the agent off, since the gate refuses a second", async () => {
    page({ ...running, events: SIGNED_OFF });
    await userEvent.click(screen.getByRole('button', { name: 'More for this work item' }));
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['RenameF2']);
  });

  it("focuses the agent's open hand-off ask from the snapshot on a 409 gate_open", async () => {
    serve('POST', '/gate', 409, { detail: 'gate_open' });
    const plan = handoffAsk('plan-2', 'plan_review', 'plan', { summary: 'Approve the plan?' });
    const other = ask('perm-1', { session_id: 'build', work_item_id: ID, summary: 'Run npm test?' });
    page({ ...running, openAsks: [other, plan] });
    await signOff();
    await waitFor(() => expect(screen.getByRole('group', { name: 'Approve the plan?' })).toHaveFocus());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* An agent's step_done can open its own sign-off or plan as the click
     lands, so the 409 can come before the stream brings that ask. */
  it('waits for the hand-off ask that the stream brings after a 409 gate_open, and focuses it with no line', async () => {
    serve('POST', '/gate', 409, { detail: 'gate_open' });
    const { again } = page(running);
    await signOff();
    await waitFor(() => expect(posts('/gate')).toHaveLength(1));
    await new Promise(resolve => setTimeout(resolve, 120));
    again({ ...running, openAsks: [handoffAsk('plan-3', 'plan_review', 'plan', { summary: 'Approve the plan?' })] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Approve the plan?' })).toHaveFocus());
    await new Promise(resolve => setTimeout(resolve, 1200));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* A gate_open with no hand-off ask in the snapshot waits about a second
     for one before it says the next agent is starting. */
  it.each([
    [{ detail: 'gate_open' }, 409, 'The agent after Build is already starting.'],
    [{ detail: 'signed_off' }, 409, 'Build is already signed off.'],
    [{ detail: 'wrong_agent' }, 409, 'Build isn’t this work item’s current agent.'],
    [{ detail: 'invalid_argument' }, 422, 'Build has no sign-off step.'],
    /* Build hasn't reported the step yet, so there is no card to go to. */
    [{ detail: 'skill_stop_due' }, 409, STEP_DUE],
  ])('shows the refusal %j with no Retry', async (body, status, line) => {
    serve('POST', '/gate', status, body);
    page(running);
    await signOff();
    const alert = await screen.findByRole('alert', {}, { timeout: 3_000 });
    expect(alert).toHaveTextContent(line);
    expect(within(alert).queryByRole('button')).toBeNull();
  });

  it("focuses the agent's open stop on a 409 skill_stop_due, and never says the next agent is starting", async () => {
    serve('POST', '/gate', 409, { detail: 'skill_stop_due' });
    const other = ask('perm-1', { session_id: 'build', work_item_id: ID, summary: 'Run npm test?' });
    page({ ...running, openAsks: [other, designStop()] });
    await signOff();
    await waitFor(() => expect(screen.getByRole('group', { name: 'Approve the design?' })).toHaveFocus());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('drops the line about a step to approve once the agent reports it, and keeps it away after the approval', async () => {
    serve('POST', '/gate', 409, { detail: 'skill_stop_due' });
    const { again } = page(running);
    await signOff();
    expect(await screen.findByRole('alert')).toHaveTextContent(STEP_DUE);
    again({ ...running, openAsks: [designStop()] });
    expect(screen.queryByRole('alert')).toBeNull();
    again(running);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* The stage row holds the asked card in its Answer popover, which draws
     nothing to focus while it is closed, so the call asks for it by name. */
  it("asks the stage row for the stop's card while its popover is closed, once for each click", async () => {
    serve('POST', '/gate', 409, { detail: 'skill_stop_due' });
    serve('POST', '/gate', 409, { detail: 'skill_stop_due' });
    const scope = { current: document.createElement('article') };
    const frame = createSavedStartOpeners();
    const calls = renderHook(() => useWorkItemControlCalls({ workItemId: ID, live: true, scope, frame,
      snapshot: snapshot({ sessions: [runningBuild], open_asks: [designStop()] }) }));
    expect(calls.result.current.answerRequest).toBeNull();
    act(() => calls.result.current.signOff(runningBuild));
    await waitFor(() => expect(calls.result.current.answerRequest).toEqual({ askId: 'stop-1' }));
    const first = calls.result.current.answerRequest;
    expect(calls.result.current.notice).toBeNull();
    await waitFor(() => expect(calls.result.current.busy).toBeNull());
    act(() => calls.result.current.signOff(runningBuild));
    await waitFor(() => expect(calls.result.current.answerRequest).not.toBe(first));
    expect(calls.result.current.answerRequest).toEqual({ askId: 'stop-1' });
  });

  it('offers Retry after a failure that a later try can fix', async () => {
    serve('POST', '/gate', 503, {});
    serve('POST', '/gate', 201, { gate_ask_id: 'so-3' });
    page(running);
    await signOff();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Couldn’t open Build’s sign-off.');
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts('/gate')).toHaveLength(2));
  });
});

describe("a Draft's frame", () => {
  const draft: Scene = { item: { state: 'draft', flow_step: 'start_work', agent_step: null, work_kind: 'small_fix' }, sessions: [] };
  const record = (fields: Record<string, unknown>) => ({ ask_id: 'first-1', work_item_id: ID, opened_seq: 3, original_opening: true,
    work_kind: 'small_fix', flow_agent: 'start_work', pick: { model: null, effort: null, ultracode: false }, state: 'approved',
    session_id: null, opening: null, ...fields });

  /* The saved first Start that WorkItemStartAsks keeps, as it registers with the frame. */
  function SavedStart({ open }: { open: () => void }) {
    const frame = useSavedStartFrame();
    useLayoutEffect(() => frame?.register('first-1', 3, open), [frame, open]);
    return <span data-testid="framed">{frame ? 'framed' : 'row'}</span>;
  }

  it('stands where the saved Start was, in the empty collection frame in the session window\'s place, with a primary Start', () => {
    render(element(draft, <SavedStart open={vi.fn()} />));
    const frame = screen.getByText('No agent yet.').closest('.rounded-card') as HTMLElement;
    expect(frame).toHaveClass('border-line');
    expect(frame.closest('.factory-wi__session')).not.toBeNull();
    expect(within(frame).getByText('Start shows Plan’s picks first.')).toBeVisible();
    expect(within(frame).getByRole('button', { name: 'Start' })).toHaveClass('btn', 'primary');
    expect(screen.getByTestId('framed')).toHaveTextContent('framed');
  });

  it('names the first agent of the kind, and shows on no work item an agent joined', () => {
    const { rerender } = render(element({ ...draft, item: { ...draft.item, work_kind: 'pr_review', flow_step: 'pr_review' } }, <SavedStart open={vi.fn()} />));
    expect(screen.getByText('Start shows PR review’s picks first.')).toBeVisible();
    rerender(element({ ...draft, sessions: [agent('start', ID, { flow_agent: 'start_work', state: 'starting' })] }, <SavedStart open={vi.fn()} />));
    expect(screen.queryByText('No agent yet.')).toBeNull();
    expect(screen.getByTestId('framed')).toHaveTextContent('row');
  });

  it("reads the first start and opens the approved one's picks through the saved Start", async () => {
    serve('GET', '/first-start', 200, record({}));
    const open = vi.fn();
    render(element(draft, <SavedStart open={open} />));
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(open).toHaveBeenCalledOnce());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  /* A failed launch or a change of kind opens the first-start ask again,
     whose row leads Overview with its own Start, so the page keeps one. */
  it('leaves once the first-start ask is open again, and focuses that ask once its card mounts', async () => {
    serve('GET', '/first-start', 200, record({ state: 'open' }));
    const { again } = page(draft);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(vi.mocked(authFetch).mock.calls.some(([url]) => url === ROUTE + '/first-start')).toBe(true));
    const first = ask('first-1', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, summary: 'Start Plan?' });
    again({ ...draft, openAsks: [first] });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Start Plan?' })).toHaveFocus());
    expect(screen.queryByText('No agent yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });

  /* The ask closes with its answer, and Plan joins once its launch made its
     session. The saved Start keeps its place, so its open Details stay. */
  it("hides its Start while this window's Start launches, and shows it again when no agent joined", () => {
    const launching = ask('first-1', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, state: 'answered', submitting: true,
      proposal: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false, start_line: '',
        repositories: [], work_kind: 'small_fix', proposed_by_session_id: null, proposed_by_name: null } });
    const { rerender } = render(element({ ...draft, windowAsks: [launching] }, <SavedStart open={vi.fn()} />));
    expect(screen.queryByText('No agent yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(vi.mocked(WorkItemStageRow).mock.lastCall?.[0].starting).toBe('start_work');
    expect(screen.getByTestId('framed')).toHaveTextContent('framed');
    rerender(element(draft, <SavedStart open={vi.fn()} />));
    expect(screen.getByText('No agent yet.')).toBeVisible();
  });

  it('draws no frame on a Draft whose first-start ask is open', () => {
    const first = ask('first-1', { kind: 'next_agent', work_item_id: ID, opened_seq: 3, summary: 'Start Plan?' });
    page({ ...draft, openAsks: [first] });
    expect(screen.queryByText('No agent yet.')).toBeNull();
    expect(screen.getByRole('group', { name: 'Start Plan?' })).toBeVisible();
  });

  it('names Plan on a Draft with no kind yet, which Plan picks', async () => {
    serve('GET', '/first-start', 500, {});
    page({ ...draft, item: { ...draft.item, work_kind: null } });
    expect(screen.getByText('Start shows Plan’s picks first.')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t open Plan’s picks.');
  });

  it('says Plan is starting when a Draft with no kind yet has used its first start', async () => {
    serve('GET', '/first-start', 200, record({ state: 'used', session_id: 's1', work_kind: null }));
    page({ ...draft, item: { ...draft.item, work_kind: null } });
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Plan is starting.');
  });

  it.each([
    [200, record({ state: 'used', session_id: 's1' }), 'Plan is starting.', false],
    [404, {}, 'Cowork can’t find this work item’s first start.', false],
    [500, {}, 'Couldn’t open Plan’s picks.', true],
    [200, record({}), 'Couldn’t open Plan’s picks.', true],
  ])('shows a %i read %j as its own line', async (status, body, line, retry) => {
    serve('GET', '/first-start', status, body);
    page(draft);
    await userEvent.click(screen.getByRole('button', { name: 'Start' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(line);
    expect(within(alert).queryByRole('button', { name: 'Retry' }) !== null).toBe(retry);
  });

  it('waits while the stream is down', async () => {
    page({ ...draft, live: false });
    expect(screen.getByRole('button', { name: 'Start' })).toBeDisabled();
  });
});

describe('the account line', () => {
  const cowork: WorkItemRepository = { resource_id: 'r-cowork', repo: 'mindsdb/cowork', base_branch: 'main', branch_created_at: null,
    tier_key: 'github.com/mindsdb/cowork' };
  const ambiguous = { connections: [{ provider: 'github' as const, name: 'alpha' }, { provider: 'github' as const, name: 'beta' }],
    repository_connections: { 'r-cowork': null }, linear_team: null };

  it("leads Overview as the warning row, and its link opens the Project's settings on the repository's picker", async () => {
    vi.mocked(fetchFactoryProjectConnections).mockResolvedValue(ambiguous);
    page({ item: { repositories: [cowork] }, sessions: [startWork, runningBuild] });
    const line = await screen.findByText('mindsdb/cowork has no GitHub connection.');
    const row = line.closest('li') as HTMLElement;
    expect(row).toHaveClass('factory-launch-checks__check', 'factory-permission__row');
    expect(row).toHaveAttribute('data-level', 'warning');
    expect(overview().firstElementChild).toBe(row.parentElement);
    expect(fetchFactoryProjectConnections).toHaveBeenCalledWith('p1', expect.any(AbortSignal));
    await userEvent.click(within(row).getByRole('button', { name: 'Pick one in Project settings' }));
    expect(settings.open).toHaveBeenCalledExactlyOnceWith('p1', { repositoryId: 'r-cowork' });
  });

  it('shows no line on a 403, and reads nothing for a closed work item or one with no repositories', async () => {
    vi.mocked(fetchFactoryProjectConnections).mockRejectedValue(Object.assign(new Error('refused'), { status: 403 }));
    const { again } = page({ item: { repositories: [cowork] } });
    await waitFor(() => expect(fetchFactoryProjectConnections).toHaveBeenCalledOnce());
    expect(screen.queryByText(/has no GitHub connection/)).toBeNull();
    vi.mocked(fetchFactoryProjectConnections).mockReset().mockResolvedValue(ambiguous);
    again({ item: { repositories: [cowork], state: 'done' } });
    again({ item: { repositories: [] } });
    expect(fetchFactoryProjectConnections).not.toHaveBeenCalled();
    expect(screen.queryByText(/has no GitHub connection/)).toBeNull();
  });
});
