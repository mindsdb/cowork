import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authFetch } from '../../api';
import type { WorkItemPart } from '../workItems';
import { FactoryInboxMain, InboxSidebarSection, useFactoryInbox } from './FactoryInbox';
import { agent, ask, NOW, snapshot, workItem, workItemUuid } from './inboxFixtures';
import type { InboxSnapshot } from './inboxModel';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

class Stream extends EventTarget {
  static instances: Stream[] = [];
  onopen?: () => void;
  onerror?: () => void;
  close = vi.fn();
  constructor(readonly url: string) { super(); Stream.instances.push(this); }
  frame(kind: string, seq: number) {
    this.dispatchEvent(new MessageEvent('factory-event', { data: JSON.stringify({ kind, seq, data: {} }) }));
  }
}

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
let state: InboxSnapshot;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  Stream.instances = [];
  vi.stubGlobal('EventSource', Stream);
  vi.mocked(authFetch).mockImplementation(async (url: RequestInfo | URL) => {
    if (String(url).split('?')[0].endsWith('/factory/state')) return json(state);
    if (String(url).endsWith('/security/events')) return json({ events: [] });
    return new Response(JSON.stringify({ detail: 'not_found' }), { status: 404 });
  });
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function Window() {
  const inbox = useFactoryInbox({ enabled: true, storeKey: 'account-1', onOpen: () => {} });
  return <>
    <nav><InboxSidebarSection inbox={inbox} active envLines={[]} /></nav>
    <main><FactoryInboxMain inbox={inbox} /></main>
  </>;
}

function part(label: string, partState: WorkItemPart['state']): WorkItemPart {
  return {
    label, behavior: 'Behavior ' + label, repository_ids: [], low_hours: 1, high_hours: 2, session_id: null,
    branch: null, ticket_ref: null, state: partState, agent_step: null, failure: null,
  };
}

const sideBarRow = (id: string) =>
  screen.getByTestId('factory-inbox-groups').querySelector<HTMLElement>(`[data-work-item-id="${id}"]`)!;
const workItemsRow = (id: string) =>
  screen.getByTestId('factory-work-items').querySelector<HTMLElement>(`[data-work-item-id="${id}"]`)!;

/* The bar's segment states and the label, as one row draws them. */
function line(row: HTMLElement) {
  const bar = row.querySelector('.factory-progress-bar');
  return {
    segments: bar ? [...bar.querySelectorAll('i')].map(segment => segment.dataset.state) : null,
    bar: bar?.getAttribute('aria-label') ?? null,
    label: row.querySelector('.factory-progress-label')?.textContent ?? null,
  };
}

async function openStream() {
  await waitFor(() => expect(Stream.instances[0]).toBeDefined());
  await act(async () => { Stream.instances[0].onopen?.(); });
}

async function frame(next: InboxSnapshot, kind: string) {
  state = next;
  await act(async () => { Stream.instances[0].frame(kind, next.as_of_seq); });
}

/* Work item 12 on day one, a General work item, a PR review and a to-do. */
function dayOne(): InboxSnapshot {
  return snapshot({
    work_items: [
      workItem(12, { title: 'the login test fails one run in ten', flow_step: 'start_work', agent_step: null, session_ids: ['s12'] }),
      workItem(13, { title: 'How do we store user sessions today?', work_kind: 'general', flow_step: 'start_work', agent_step: null, session_ids: ['s13'] }),
      workItem(14, { title: 'Review cowork#812', work_kind: 'pr_review', flow_step: 'pr_review', agent_step: 'review', session_ids: ['p14'] }),
      workItem(15, { title: 'Rotate the deploy key', item_type: 'todo', state: 'draft', flow_step: null, agent_step: null, work_kind: 'ops' }),
    ],
    sessions: [
      agent('s12', workItemUuid(12), { name: 'Start work', flow_agent: 'start_work' }),
      agent('s13', workItemUuid(13), { name: 'Start work', flow_agent: 'start_work' }),
      agent('p14', workItemUuid(14), { name: 'PR review', flow_agent: 'pr_review' }),
    ],
  });
}

/* Work item 12 once Build starts, Plan having handed off. */
function onBuild(step: string | null, fields: Partial<InboxSnapshot['work_items'][number]> = {}, asks = false): InboxSnapshot {
  const next = dayOne();
  next.as_of_seq = 41;
  next.work_items[0] = { ...next.work_items[0], flow_step: 'build', agent_step: step, session_ids: ['s12', 'b12'], ...fields };
  next.sessions[0] = agent('s12', workItemUuid(12), { name: 'Start work', flow_agent: 'start_work', state: 'done', group: 'ended' });
  next.sessions.push(agent('b12', workItemUuid(12), asks ? { state: 'idle', group: 'idle' } : {}));
  if (asks) next.open_asks = [ask('plan-12', { kind: 'plan_review', session_id: 'b12' })];
  return next;
}

describe('the progress line', () => {
  beforeEach(() => { state = dayOne(); });

  it('draws the same bar and label for each work item in the side bar and in Work items', async () => {
    render(<Window />);
    await waitFor(() => expect(sideBarRow(workItemUuid(12))).toBeTruthy());
    for (const row of [sideBarRow(workItemUuid(12)), workItemsRow(workItemUuid(12))]) {
      expect(line(row)).toEqual({
        segments: ['working', 'not_started', 'not_started'], bar: 'Plan working, Build next, Review next', label: 'Plan',
      });
    }
    expect(line(sideBarRow(workItemUuid(13))).segments).toEqual(['working', 'not_started']);
    expect(line(workItemsRow(workItemUuid(13))).segments).toEqual(['working', 'not_started']);
    expect(line(sideBarRow(workItemUuid(14)))).toMatchObject({ segments: ['working'], label: 'PR review · Review' });
    expect(within(sideBarRow(workItemUuid(12))).getByRole('img', { name: 'Plan working, Build next, Review next' })).toBeVisible();
    expect(within(sideBarRow(workItemUuid(12))).getByText('Running 31 min')).toBeInTheDocument();
  });

  it('shows no bar on a to-do: the side bar names the agent its Start starts, and Work items its kind, "To-do" and the day it was added', async () => {
    render(<Window />);
    await waitFor(() => expect(sideBarRow(workItemUuid(15))).toBeTruthy());
    expect(line(sideBarRow(workItemUuid(15)))).toEqual({ segments: null, bar: null, label: 'Plan' });
    expect(line(workItemsRow(workItemUuid(15)))).toEqual({ segments: null, bar: null, label: null });
    expect(sideBarRow(workItemUuid(15))).toHaveTextContent(/added /);
    const row = within(workItemsRow(workItemUuid(15)));
    expect(row.getByText('Kind: Ops')).toHaveClass('sr-only');
    expect(row.getByText('To-do')).toHaveClass('factory-chip');
    expect(row.getByText(/^added /)).toBeVisible();
  });

  it("reads Build · Build plan within a second of the event that moves the flow to Build's plan, with Plan done", async () => {
    render(<Window />);
    await waitFor(() => expect(sideBarRow(workItemUuid(12))).toBeTruthy());
    await openStream();
    await frame(onBuild(null), 'work_item.changed');
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12)))).toMatchObject({ segments: ['done', 'working', 'not_started'], label: 'Build' }),
      { timeout: 1_000 });
    const started = performance.now();
    await frame({ ...onBuild('plan', {}, true), as_of_seq: 42 }, 'work_item.changed');
    await waitFor(() => expect(line(workItemsRow(workItemUuid(12)))).toEqual({
      segments: ['done', 'needs_you', 'not_started'], bar: 'Plan done, Build needs you, Review next', label: 'Build · Build plan',
    }), { timeout: 1_000 });
    expect(performance.now() - started).toBeLessThan(1_000);
    /* In the side bar, what the row waits for takes the step's place, and the bar names the step. */
    expect(line(sideBarRow(workItemUuid(12)))).toEqual({
      segments: ['done', 'needs_you', 'not_started'], bar: 'Build · Build plan. Plan done, Build needs you, Review next', label: null,
    });
    expect(sideBarRow(workItemUuid(12)).querySelector('.factory-progress-bar')).toHaveAttribute('title', 'Build · Build plan');
    /* The Work items row keeps its step and has no wait line. */
    expect(workItemsRow(workItemUuid(12)).querySelector('[data-wait-line]')).toBeNull();
    expect(workItemsRow(workItemUuid(12)).querySelector('.factory-progress-bar')).toHaveAttribute('title', 'Plan done, Build needs you, Review next');
  });

  it('changes the label in place while the pointer rests on the side bar, and moves no row', async () => {
    state = onBuild('plan');
    render(<Window />);
    await waitFor(() => expect(sideBarRow(workItemUuid(12))).toBeTruthy());
    await openStream();
    const groups = screen.getByTestId('factory-inbox-groups');
    const order = () => [...groups.querySelectorAll('[data-work-item-id]')].map(row => row.getAttribute('data-work-item-id'));
    const before = order();
    fireEvent.pointerEnter(groups);
    await frame({ ...onBuild('code'), as_of_seq: 42 }, 'work_item.changed');
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code'), { timeout: 1_000 });
    expect(order()).toEqual(before);
    expect(screen.queryByRole('button', { name: /update/ })).toBeNull();
  });

  /* As the WI-Pausing and WI-Paused boards draw the side bar: the word in the step's place, the mark in the dot's. */
  it("reads Build · Pausing, then Build · Paused, with the pause mark in the side bar's row alone, and keeps the step in Work items", async () => {
    render(<Window />);
    await openStream();
    const id = workItemUuid(12);
    const dot = () => sideBarRow(id).querySelector('.factory-dot')?.getAttribute('data-state');
    for (const [word, mark, row] of [
      ['Pausing', 'pausing', { group: 'working', state: 'stopping', line_code: 'stopping_turn' }],
      ['Paused', 'paused', { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' }],
    ] as const) {
      const next = onBuild('code');
      next.sessions = next.sessions.map(session => (session.session_id === 'b12' ? { ...session, ...row } : session));
      next.as_of_seq = word === 'Pausing' ? 41 : 42;
      await frame(next, 'session.state');
      await waitFor(() => expect(line(sideBarRow(id)).label).toBe('Build · ' + word));
      expect(dot()).toBe(mark);
      expect(line(sideBarRow(id)).bar).toBe(`Plan done, Build ${word.toLowerCase()}, Review next`);
      expect(line(workItemsRow(id)).label).toBe('Build · Code');
    }
  });

  it('counts parts from fixture part.state events, keeps the count when a part drops, and shows a failed part', async () => {
    state = onBuild('code', { parts: [part('a', 'running'), part('b', 'running')] });
    render(<Window />);
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code · 0 of 2 parts done'));
    await openStream();
    await frame({ ...onBuild('code', { parts: [part('a', 'done'), part('b', 'running')] }), as_of_seq: 42 }, 'part.state');
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code · 1 of 2 parts done'), { timeout: 1_000 });
    expect(line(workItemsRow(workItemUuid(12))).label).toBe('Build · Code · 1 of 2 parts done');
    await frame({ ...onBuild('code', { parts: [part('a', 'done'), part('b', 'dropped')] }), as_of_seq: 43 }, 'part.state');
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code · 1 of 2 parts done'), { timeout: 1_000 });
    await frame({ ...onBuild('code', { parts: [part('a', 'done'), part('b', 'failed')] }), as_of_seq: 44 }, 'part.state');
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code · 1 failed'), { timeout: 1_000 });
  });

  it('shows no parts count for a work item with no parts', async () => {
    state = onBuild('code');
    render(<Window />);
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code'));
    expect(sideBarRow(workItemUuid(12))).not.toHaveTextContent(/parts/);
  });

  it("shows no CI, finding or notes text, even with the work item's PRs failing CI, and only Work items names the PR", async () => {
    state = onBuild('code', {
      branch: 'tester/wi-12-login-flake',
      prs: [{ repo: 'mindsdb/cowork', number: 812, branch: 'tester/wi-12-login-flake', session_id: 'b12', linked_by: 'branch',
        merge_after: [], state: 'draft', ci: 'failing' }],
    });
    render(<Window />);
    await waitFor(() => expect(line(sideBarRow(workItemUuid(12))).label).toBe('Build · Code'));
    expect(sideBarRow(workItemUuid(12)).textContent).not.toMatch(/\bPRs?\b|812|\bCI\b|failing|\bdraft\b|last:|\bnotes\b|finding/);
    const row = workItemsRow(workItemUuid(12));
    expect(row).toHaveTextContent('PR #812');
    expect(row.textContent).not.toMatch(/\bCI\b|failing|\bdraft\b|last:|\bnotes\b|finding/);
  });

  it('reads every row the same after quitting and reopening', async () => {
    state = onBuild('plan', {}, true);
    const first = render(<Window />);
    await waitFor(() => expect(line(workItemsRow(workItemUuid(12))).label).toBe('Build · Build plan'));
    const rows = [workItemUuid(12), workItemUuid(13), workItemUuid(14), workItemUuid(15)];
    const shown = rows.map(id => [line(sideBarRow(id)), line(workItemsRow(id))]);
    first.unmount();
    Stream.instances = [];
    render(<Window />);
    await waitFor(() => expect(line(workItemsRow(workItemUuid(12))).label).toBe('Build · Build plan'));
    expect(rows.map(id => [line(sideBarRow(id)), line(workItemsRow(id))])).toEqual(shown);
    expect(line(sideBarRow(workItemUuid(13))).segments).toEqual(['working', 'not_started']);
  });
});
