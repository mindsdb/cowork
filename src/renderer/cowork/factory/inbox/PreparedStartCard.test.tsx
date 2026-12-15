import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkItemSuggestion, WorkKind } from '../../../../shared/factory-contract';
import type { ResolvedStartPrefill } from '../start/firstStart';

const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, supportsEngine: () => false, readMemory: async () => null,
  preflight: vi.fn(async () => []), heldSetup: vi.fn(async () => null), launch: vi.fn(), onOpened: vi.fn(() => () => {}), agents: async () => [],
  readPermission: vi.fn(async () => null), checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../start/startRequest', async actual => ({ ...await actual<typeof import('../start/startRequest')>(), readStartPrefill: vi.fn() }));
vi.mock('../start/firstStart', async actual => ({
  ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(async () => null), readLaunchOpening: vi.fn(async () => null),
}));
vi.mock('../workItems', async actual => ({ ...await actual<typeof import('../workItems')>(), patchWorkItem: vi.fn() }));
vi.mock('../coordinator/askCoordinator', () => ({ askCoordinator: vi.fn() }));

import { askCoordinator } from '../coordinator/askCoordinator';
import { readStartPrefill } from '../start/startRequest';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { patchWorkItem } from '../workItems';
import { ask } from './inboxFixtures';
import type { FactoryAsk } from '../asks/types';
import { isPreparedStart } from './PreparedStartCard';

const WORK_ITEM = '3f9a1c2e-7b4d-4e21-9a0c-5d6e7f8a9b0c';
const row = (model: string, effort: string, ultracode = false): ResolvedStartPrefill => ({
  prefill: { harness: 'claude_code', launch_mode: 'own_login', model, effort, ultracode, mode: 'manual' }, prefill_source: 'kind_of_work_table',
});
/* The shipped rows: Small fix on Sonnet 5.5 at Medium, Debug on Opus 5.5 at Xhigh, and the user's defaults with no kind. */
const ROWS: Record<string, ResolvedStartPrefill> = {
  small_fix: row('claude-sonnet-5-5', 'medium'), debug: row('claude-opus-5-5', 'xhigh'), none: row('claude-sonnet-5-5', 'high'),
};
const MODELS = [{ id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }, { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' }];
const suggestion = (fields: Partial<WorkItemSuggestion> = {}): WorkItemSuggestion => ({
  work_kind: 'small_fix', model: null, depth: 'lean', reason: 'One flaky test.', coordinator_name: 'coord-auth',
  stored_at: '2026-12-15T14:00:00Z', ...fields,
});

/* Start work's first start, open with no go, as the Start box leaves it while the coordinator prepares the work item. */
function firstStart(kind: WorkKind | null, fields: Partial<FactoryAsk> = {}): FactoryAsk {
  return ask('start-1', {
    kind: 'next_agent', state: 'open', work_item_id: WORK_ITEM, opened_seq: 12, source: 'sidecar', handoff: null,
    proposal: { flow_agent: 'start_work', ...(kind && { work_kind: kind }), harness: 'claude_code', launch_mode: 'own_login', model: null,
      effort: null, ultracode: false, start_line: 'Start work on the work item.', proposed_by_session_id: null, proposed_by_name: null },
    ...fields,
  });
}

const answer = vi.fn();
function show(kind: WorkKind | null, held: WorkItemSuggestion | null, asks = [firstStart(kind)]) {
  return render(<WorkItemStartAsks asks={asks} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
    workItem={{ id: WORK_ITEM, project_id: 'p1', work_kind: kind, suggestion: held }} live />);
}
const card = () => screen.getByRole('region', { name: 'Start work' });
const kindPill = () => within(card()).getByRole('combobox', { name: 'Kind of work' });
const model = () => within(card()).getByRole('combobox', { name: 'Model' });
const effort = () => within(card()).getByRole('button', { name: 'Effort' });
const tagged = (pill: HTMLElement) => pill.querySelector('.factory-start__suggested') !== null;
const line = () => within(card()).queryByText('coord-auth suggests these picks');

beforeEach(() => {
  answer.mockReset().mockResolvedValue({ ok: true, agent: { sessionId: 's1', workItemId: WORK_ITEM } });
  vi.mocked(patchWorkItem).mockReset();
  vi.mocked(askCoordinator).mockReset();
  vi.mocked(readStartPrefill).mockReset().mockImplementation(async (_project, kind) => ROWS[kind ?? 'none']);
});

describe('Start work’s card on a prepared work item', () => {
  it('a. no kind picked: opens on the suggested kind’s row, tags the kind and the depth’s effort, and names the coordinator', async () => {
    show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    expect(kindPill()).toHaveTextContent(/^Small fixSuggested$/);
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(tagged(model())).toBe(false);
    expect(line()).toBeVisible();
    /* The card stands in for the ask's row. */
    expect(screen.queryByRole('group', { name: /Start work on the work item/ })).toBeNull();
  });

  it('b. Debug picked in the Start box: keeps Debug and its effort, and tags only the suggested model', async () => {
    show('debug', suggestion({ work_kind: 'small_fix', model: 'claude-sonnet-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet 5\.5Suggested$/));
    expect(kindPill()).toHaveTextContent(/^Debug$/);
    expect(effort()).toHaveTextContent(/^Xhigh$/);
    expect(line()).toBeVisible();
  });

  it.each([
    ['the coordinator suggested nothing', null],
    ['“Suggest each agent’s picks” is off, so the sidecar serves none', null],
  ])('c. %s: shows the row with no tag and no line', async (_label, held) => {
    show('small_fix', held);
    await waitFor(() => expect(effort()).toHaveTextContent(/^Medium$/));
    expect(kindPill()).toHaveTextContent(/^Small fix$/);
    expect(model()).toHaveTextContent(/^Sonnet 5\.5$/);
    expect(card().querySelectorAll('.factory-start__suggested')).toHaveLength(0);
    expect(line()).toBeNull();
  });

  it('marks only the model when the suggestion names only a model', async () => {
    show('small_fix', suggestion({ work_kind: null, model: 'claude-opus-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Opus 5\.5Suggested$/));
    expect(tagged(kindPill())).toBe(false);
    expect(effort()).toHaveTextContent(/^Medium$/);
    expect(tagged(effort())).toBe(false);
  });

  it('starts Start work only on the user’s Start, through the next-agent Start, on the picks it shows', async () => {
    show('debug', suggestion({ model: 'claude-sonnet-5-5', depth: null }));
    await waitFor(() => expect(model()).toHaveTextContent(/^Sonnet 5\.5Suggested$/));
    expect(answer).not.toHaveBeenCalled();
    await userEvent.click(within(card()).getByRole('button', { name: 'Start work' }));
    await waitFor(() => expect(answer).toHaveBeenCalledOnce());
    expect(answer).toHaveBeenCalledWith('start-1', { decision: 'start', opened_seq: 12, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'xhigh', ultracode: false, ask_first: true } });
    expect(patchWorkItem).not.toHaveBeenCalled();
  });

  it('lets the user change a pick before Start: the tag goes, and Start sends the change', async () => {
    const user = userEvent.setup();
    show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    await user.click(effort());
    await user.click(await screen.findByRole('menuitemradio', { name: /^High/ }));
    expect(effort()).toHaveTextContent(/^High$/);
    expect(line()).toBeVisible();
    await user.click(within(card()).getByRole('button', { name: 'Start work' }));
    /* The suggested kind is set first, which reopens the ask on Small fix, and the go waits for it. */
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledExactlyOnceWith(WORK_ITEM, { work_kind: 'small_fix' }));
    expect(answer).not.toHaveBeenCalled();
  });

  it('sends the go to the ask that reopened on the suggested kind', async () => {
    const view = show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    await userEvent.click(within(card()).getByRole('button', { name: 'Start work' }));
    await waitFor(() => expect(patchWorkItem).toHaveBeenCalledOnce());
    const reopened = firstStart('small_fix', { opened_seq: 13 });
    view.rerender(<WorkItemStartAsks asks={[reopened]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ id: WORK_ITEM, project_id: 'p1', work_kind: 'small_fix', suggestion: suggestion() }} live />);
    await waitFor(() => expect(answer).toHaveBeenCalledExactlyOnceWith('start-1', { decision: 'start', opened_seq: 13, memory_level: null,
      pick: { model: 'claude-sonnet-5-5', effort: 'low', ultracode: false, ask_first: true } }));
  });

  it('types nothing into the coordinator when the page opens or reads again', async () => {
    const view = show(null, suggestion());
    await waitFor(() => expect(effort()).toHaveTextContent(/^LowSuggested$/));
    view.rerender(<WorkItemStartAsks asks={[firstStart(null)]} answer={answer} storeKey="store-a" workItemId={WORK_ITEM} projectId="p1" models={MODELS}
      workItem={{ id: WORK_ITEM, project_id: 'p1', work_kind: null, suggestion: suggestion() }} live />);
    view.unmount();
    show(null, suggestion());
    await act(async () => { await Promise.resolve(); });
    expect(askCoordinator).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
  });

  /* A reopened ask after a failed launch keeps its row, which says why. */
  it.each([
    ['a failed launch', { launch_failure_reason: 'permission_changed' as const }, false],
    ['a hand-off', { handoff: { kind: 'next' as const } as FactoryAsk['handoff'] }, false],
    ['an answered ask', { state: 'answered' as const }, false],
    ['the Start box’s own open first start', {}, true],
  ])('takes %s as a prepared Start: %s', (_label, fields, prepared) => {
    expect(isPreparedStart(firstStart(null, fields))).toBe(prepared);
  });
});
