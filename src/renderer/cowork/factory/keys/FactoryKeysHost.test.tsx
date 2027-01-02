import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState, type ReactNode } from 'react';
import { FactoryAskCard } from '../asks/FactoryAskCard';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, keptAsk, minutesAgo, queuedStart, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import { buildEntries, type InboxSnapshot } from '../inbox/inboxModel';
import { openCapture } from '../capture/captureStore';
import { FactoryKeysHost } from './FactoryKeysHost';
import { WorkItemActionsProvider, type WorkItemActions } from './workItemActions';

/* A computer and a project where a first agent's Start can launch. */
const host = vi.hoisted(() => ({
  supportsHostedClaude: () => true, preflight: async () => [], readMemory: async () => null, readPermission: async () => null, launch: vi.fn(),
  onOpened: () => () => {}, agents: async () => [],
}));
vi.mock('../../../platform/host', async importActual => ({
  ...await importActual<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [{ kind: 'repository', local_path: '/work/project' }] }) },
  projectResources: (project: { resources: unknown[] }) => project.resources,
}));
vi.mock('../capture/captureStore', async importActual => ({
  ...await importActual<typeof import('../capture/captureStore')>(), openCapture: vi.fn(),
}));

function fixture({
  active = true, page = true, actions = {}, state = snapshot({ work_items: [workItem(12)] }),
  children = <button>Content</button>, navigationKey, onOpenAsk, coordinator = false,
}: { active?: boolean; page?: boolean; actions?: WorkItemActions; state?: InboxSnapshot; children?: ReactNode; navigationKey?: string; onOpenAsk?: (ask: FactoryAsk) => void; coordinator?: boolean } = {}) {
  const inbox = { view: { kind: 'item' as const, id: workItemUuid(12) }, latest: buildEntries(state), load: { snapshot: state } };
  return <WorkItemActionsProvider value={actions}>
    <div data-factory-key-view={active ? '' : undefined}>{children}</div>
    <FactoryKeysHost pageVisible={page} coordinatorVisible={coordinator} inbox={inbox} navigationKey={navigationKey} onOpenAsk={onOpenAsk} />
    <button>Outside Factory</button>
  </WorkItemActionsProvider>;
}

describe('scoped Factory shortcuts', () => {
  it('passes each page control the current item ID and uses a to-do’s own Mark done', () => {
    const actions = {
      close: vi.fn(), drop: vi.fn(), remind: vi.fn(), rename: vi.fn(),
      priority: vi.fn(), due: vi.fn(), markDone: vi.fn(),
    };
    const view = render(fixture({ actions }));
    const content = screen.getByText('Content');
    for (const [key, method] of [['F2', 'rename'], ['p', 'priority'], ['d', 'due']] as const) {
      expect(fireEvent.keyDown(content, { key })).toBe(false);
      expect(actions[method]).toHaveBeenCalledExactlyOnceWith(workItemUuid(12));
    }
    for (const [key, method] of [['e', 'close'], ['x', 'drop'], ['z', 'remind']] as const) {
      expect(fireEvent.keyDown(content, { key })).toBe(false);
      expect(actions[method]).toHaveBeenCalledExactlyOnceWith([workItemUuid(12)]);
    }
    view.rerender(fixture({ actions, state: snapshot({ work_items: [workItem(12, { item_type: 'todo' })] }) }));
    /* S starts nothing: a to-do's Start is on its page's card. */
    expect(fireEvent.keyDown(content, { key: 's' })).toBe(true);
    fireEvent.keyDown(content, { key: 'e' });
    expect(actions.markDone).toHaveBeenCalledExactlyOnceWith(workItemUuid(12));
    expect(actions.close).toHaveBeenCalledTimes(1);
  });

  it('leaves unavailable page actions, reserved chords, repeats, and composition untouched', () => {
    const view = render(fixture());
    const content = screen.getByText('Content');
    for (const key of ['e', 'x', 'z', 's', '/', 'F2', 'p', 'd']) {
      expect(fireEvent.keyDown(content, { key })).toBe(true);
    }
    const close = vi.fn();
    view.rerender(fixture({ actions: { close } }));
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }]) {
      expect(fireEvent.keyDown(content, { key: 'e', ...modifiers })).toBe(true);
    }
    for (const key of ['b', 'k', 'n']) expect(fireEvent.keyDown(content, { key, metaKey: true })).toBe(true);
    expect(close).not.toHaveBeenCalled();
  });

  it('only listens in the active Factory view and keeps page shortcuts off the Library and side bar', () => {
    const actions = { close: vi.fn() };
    const view = render(fixture({ active: false, actions }));
    const content = screen.getByText('Content');
    expect(fireEvent.keyDown(content, { key: '?' })).toBe(true);
    expect(fireEvent.keyDown(content, { key: 'e' })).toBe(true);
    view.rerender(fixture({ actions, page: false }));
    expect(fireEvent.keyDown(content, { key: 'e' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByText('Outside Factory'), { key: '?' })).toBe(true);
    view.rerender(<>{fixture({ actions })}<aside data-factory-inbox-sidebar=""><button>Inbox row</button></aside></>);
    expect(fireEvent.keyDown(screen.getByText('Inbox row'), { key: 'e' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByText('Inbox row'), { key: '?' })).toBe(false);
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(actions.close).not.toHaveBeenCalled();
  });

  it('lets fields, nested editor content, the terminal, and an open dialog receive the key', () => {
    const close = vi.fn();
    const view = render(fixture({ actions: { close }, children: <>
      <input aria-label="Title" /><textarea aria-label="Notes" /><select aria-label="Choice" />
      <div contentEditable suppressContentEditableWarning><span>Description</span></div>
      <div className="xterm">Terminal</div>
    </> }));
    for (const target of [
      screen.getByLabelText('Title'), screen.getByLabelText('Notes'), screen.getByLabelText('Choice'),
      screen.getByText('Description'), screen.getByText('Terminal'),
    ]) expect(fireEvent.keyDown(target, { key: 'e' })).toBe(true);
    view.rerender(fixture({ actions: { close }, children: <><button>Content</button><div role="dialog" aria-modal="true">Choose</div></> }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'e' })).toBe(true);
    expect(close).not.toHaveBeenCalled();
  });

  it('keeps keys inside a focused nonmodal dialog and lets Factory use them elsewhere', () => {
    const close = vi.fn();
    render(fixture({ actions: { close }, children: <>
      <button>Content</button><div role="dialog"><button>End call</button></div>
    </> }));
    const endCall = screen.getByText('End call');
    endCall.focus();
    expect(fireEvent.keyDown(endCall, { key: 'e' })).toBe(true);
    expect(close).not.toHaveBeenCalled();
    const content = screen.getByText('Content');
    content.focus();
    expect(fireEvent.keyDown(content, { key: 'e' })).toBe(false);
    expect(close).toHaveBeenCalledExactlyOnceWith([workItemUuid(12)]);
  });

  it('only routes agent keys from the active pane and yields to the terminal', () => {
    const actions = { openAsk: vi.fn() };
    render(<>{fixture({ page: false, actions, state: snapshot({ open_asks: [ask('first')] }),
      children: <><button>Agent header</button><div className="xterm">Terminal</div></> })}
      <button>Other pane</button></>);
    expect(fireEvent.keyDown(screen.getByText('Other pane'), { key: 'a' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByText('Terminal'), { key: 'a' })).toBe(true);
    expect(fireEvent.keyDown(screen.getByText('Agent header'), { key: 'a' })).toBe(false);
    expect(actions.openAsk).toHaveBeenCalledTimes(1);
  });

  it('does not consume A for a card hidden by its parent', () => {
    const oldest = ask('hidden');
    render(fixture({ state: snapshot({ open_asks: [oldest] }), children: <>
      <button>Content</button><div style={{ display: 'none' }}>
        <FactoryAskCard ask={oldest} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
      </div>
    </> }));
    const content = screen.getByText('Content');
    content.focus();
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(true);
    expect(content).toHaveFocus();
  });

  it.each([
    { ask_id: 'previous-opening', storeEpoch: 4 },
    { ask_id: 'same-id', storeEpoch: 3 },
  ])('keeps focus when a mounted card reuses an opening sequence from a different ask or restored store ($ask_id, epoch $storeEpoch)', mounted => {
    const oldest = ask('same-id', { opened_seq: 7 });
    const state = snapshot({ epoch: 4, open_asks: [oldest] });
    render(fixture({ state, children: <><button>Content</button>
      <FactoryAskCard ask={{ ...oldest, ...mounted }} onAnswer={vi.fn()} onOpenTerminal={vi.fn()} />
    </> }));
    const content = screen.getByText('Content');
    content.focus();
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(true);
    expect(content).toHaveFocus();
  });

  it('navigates to the oldest open ask from the full snapshot, including a nonblocking ask, and keeps focus with none', () => {
    const older = ask('older', { kind: 'work_item_change', opened_seq: 1 });
    const later = ask('later', { opened_seq: 2 });
    const answered = ask('answered', { state: 'answered', opened_at: minutesAgo(20) });
    const openAsk = vi.fn();
    const view = render(fixture({ page: false, actions: { openAsk }, state: snapshot({ open_asks: [answered, later, older] }) }));
    const content = screen.getByText('Content');
    content.focus();
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(false);
    expect(openAsk).toHaveBeenCalledExactlyOnceWith(older);
    view.rerender(fixture({ page: false, actions: { openAsk } }));
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(true);
    expect(content).toHaveFocus();
    expect(openAsk).toHaveBeenCalledTimes(1);
  });

  it('skips the asks of a work item reminded later, as the open-ask count does', () => {
    const reminded = workItem(12, { snoozed_until: new Date(Date.now() + 3_600_000).toISOString() });
    const waiting = ask('waiting', { opened_seq: 1, work_item_id: workItemUuid(12) });
    const later = ask('later', { opened_seq: 2, work_item_id: workItemUuid(14) });
    const openAsk = vi.fn();
    const view = render(fixture({ page: false, actions: { openAsk }, state: snapshot({ work_items: [reminded, workItem(14)], open_asks: [waiting, later] }) }));
    const content = screen.getByText('Content');
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(false);
    expect(openAsk).toHaveBeenCalledExactlyOnceWith(later);
    /* A reminder that came due before the sidecar released it waits no more. */
    const due = workItem(12, { snoozed_until: new Date(Date.now() - 60_000).toISOString() });
    view.rerender(fixture({ page: false, actions: { openAsk }, state: snapshot({ work_items: [due, workItem(14)], open_asks: [waiting, later] }) }));
    fireEvent.keyDown(content, { key: 'a' });
    expect(openAsk).toHaveBeenLastCalledWith(waiting);
  });

  it("passes over a cut-off request, which no agent waits on any more", () => {
    const kept = keptAsk('kept', {}, { opened_seq: 1, work_item_id: workItemUuid(12) });
    const later = ask('later', { opened_seq: 2, work_item_id: workItemUuid(14) });
    const openAsk = vi.fn();
    const state = (open_asks: FactoryAsk[]) => snapshot({ work_items: [workItem(12), workItem(14)], open_asks });
    const view = render(fixture({ page: false, actions: { openAsk }, state: state([kept, later]) }));
    const content = screen.getByText('Content');
    fireEvent.keyDown(content, { key: 'a' });
    expect(openAsk).toHaveBeenCalledExactlyOnceWith(later);
    view.rerender(fixture({ page: false, actions: { openAsk }, state: state([kept]) }));
    expect(fireEvent.keyDown(content, { key: 'a' })).toBe(true);
    expect(openAsk).toHaveBeenCalledTimes(1);
  });

  it('passes over a next agent whose Start waits by itself for its folder, and opens it once it needs the user', () => {
    const queued = (fields: Parameters<typeof queuedStart>[0]) => ask('next', { kind: 'next_agent', opened_seq: 1, work_item_id: workItemUuid(12), queued_start: queuedStart(fields) });
    const later = ask('later', { opened_seq: 2, work_item_id: workItemUuid(14) });
    const openAsk = vi.fn();
    const state = (next: FactoryAsk) => snapshot({ work_items: [workItem(12), workItem(14)], open_asks: [next, later] });
    const view = render(fixture({ page: false, actions: { openAsk }, state: state(queued({})) }));
    const content = screen.getByText('Content');
    fireEvent.keyDown(content, { key: 'a' });
    expect(openAsk).toHaveBeenCalledExactlyOnceWith(later);
    const needs = queued({ waits_on: 'cut', needs_you: true });
    view.rerender(fixture({ page: false, actions: { openAsk }, state: state(needs) }));
    fireEvent.keyDown(content, { key: 'a' });
    expect(openAsk).toHaveBeenLastCalledWith(needs);
  });

  it('leaves Z alone on the page of a closed work item', () => {
    const remind = vi.fn();
    for (const state of ['done', 'dropped', 'combined'] as const) {
      const view = render(fixture({ actions: { remind }, state: snapshot({ work_items: [workItem(12, { state })] }) }));
      expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'z' })).toBe(true);
      view.unmount();
    }
    expect(remind).not.toHaveBeenCalled();
  });

  const proposal = ask('start-12', { kind: 'next_agent', opened_seq: 7, work_item_id: workItemUuid(12),
    proposal: { flow_agent: 'start_work', harness: 'claude_code', launch_mode: 'own_login', model: null, effort: null, ultracode: false,
      start_line: 'Start the work.', proposed_by_session_id: null, proposed_by_name: null } });
  const proposalState = snapshot({ epoch: 8, work_items: [workItem(12)], open_asks: [proposal] });
  const projection = <article tabIndex={-1} data-factory-ask="start-12" data-factory-project="p1" data-factory-opening="seq:7"
    data-factory-epoch="8" data-factory-ask-state="open" />;

  const workItemAsks: Record<string, FactoryAsk> = {
    proposal,
    question: { ...proposal, kind: 'question', source: 'mcp', expiry_effect: 'no_answer', proposal: null },
    'engine permission': { ...proposal, kind: 'permission', source: 'engine', harness: 'codex_engine', session_id: 'engine-12',
      expiry_effect: 'deny', proposal: null, grant: { type: 'command', command: 'curl -sI https://example.com', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } },
    'engine question': { ...proposal, kind: 'question', source: 'engine', harness: 'codex_engine', session_id: 'engine-12',
      expiry_effect: 'no_answer', proposal: null },
  };

  it.each(Object.keys(workItemAsks))('opens the oldest %s from Library and focuses its own work-item card', async kind => {
    const onOpenAsk = vi.fn();
    const state = { ...proposalState, open_asks: [workItemAsks[kind]] };
    const initial = { page: false, state, navigationKey: 'library', onOpenAsk };
    const view = render(fixture(initial));
    fireEvent.keyDown(screen.getByText('Content'), { key: 'a' });
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(workItemAsks[kind]);
    let mountProjection: () => void = () => {};
    function ArrivingCard() {
      const [loaded, setLoaded] = useState(false);
      mountProjection = () => setLoaded(true);
      return <><button>Content</button><aside role="dialog">Docked call</aside>{loaded && projection}</>;
    }
    view.rerender(fixture({ ...initial, page: true, navigationKey: workItemUuid(12), children: <ArrivingCard /> }));
    act(() => mountProjection());
    await waitFor(() => expect(screen.getByRole('article')).toHaveFocus());
    screen.getByText('Content').focus();
    view.rerender(fixture({ ...initial, page: true, navigationKey: workItemUuid(12), children: <ArrivingCard /> }));
    expect(screen.getByText('Content')).toHaveFocus();
  });

  it("opens the coordinator for the oldest ask when it has no work item, and focuses its card there", async () => {
    const pageQuestion = ask('page-question', { kind: 'question', session_id: 'coordinator-1', work_item_id: null, opened_seq: 7,
      answerable_in: ['inbox'], page_id: 'pg_plan', line: 9, item_key: 'q1', page_title: 'Release plan' });
    const onOpenAsk = vi.fn();
    const initial = { page: false, state: snapshot({ epoch: 8, open_asks: [pageQuestion] }), navigationKey: 'library', onOpenAsk };
    const view = render(fixture(initial));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(false);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(pageQuestion);
    view.rerender(fixture({ ...initial, coordinator: true, navigationKey: 'coordinator', children: <>
      <button>Content</button>
      <article tabIndex={-1} data-factory-ask="page-question" data-factory-project="p1" data-factory-opening="seq:7"
        data-factory-epoch="8" data-factory-ask-state="open" />
    </> }));
    await waitFor(() => expect(screen.getByRole('article')).toHaveFocus());
  });

  /* Each of a coordinator's requests has its entry in the Inbox's list (CoordinatorRequestSections). */
  it.each([
    ['permission', {}],
    ['Replace', { kind: 'coordinator_replace' as const }],
    ['change card', { kind: 'work_item_change' as const, answerable_in: ['inbox' as const] }],
  ])("focuses a coordinator's %s where the Inbox lists it, else opens its Chat and focuses it there", async (_name, fields) => {
    const request = ask('request', { session_id: 'coord-1', opened_seq: 7, ...fields });
    const sessions = [agent('coord-1', null, { flow_agent: 'coordinator' })];
    const entry = <article tabIndex={-1} data-factory-ask="request" data-factory-project="p1" data-factory-opening="seq:7"
      data-factory-epoch="8" data-factory-ask-state="open" />;
    const onOpenAsk = vi.fn();
    const listed = { page: false, state: snapshot({ epoch: 8, open_asks: [request], sessions }), navigationKey: 'inbox', onOpenAsk };
    const view = render(fixture({ ...listed, children: <><button>Content</button>{entry}</> }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(false);
    expect(screen.getByRole('article')).toHaveFocus();
    expect(onOpenAsk).not.toHaveBeenCalled();
    /* Off the list, A opens the coordinator, and focuses the request once its Chat shows it. */
    view.rerender(fixture({ ...listed, navigationKey: 'library' }));
    screen.getByText('Content').focus();
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(false);
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(request);
    view.rerender(fixture({ ...listed, coordinator: true, navigationKey: 'coordinator', children: <><button>Content</button>{entry}</> }));
    await waitFor(() => expect(screen.getByRole('article')).toHaveFocus());
  });

  it("passes over an older ask A can't reach, as a Replace whose note is being written, to a coordinator's request the Inbox lists", () => {
    const sessions = [agent('coord-1', null, { flow_agent: 'coordinator' })];
    const writing = ask('writing', { kind: 'coordinator_replace', session_id: 'coord-1', opened_seq: 6, opened_at: minutesAgo(10), coordinator_writing: true });
    const permission = ask('perm', { session_id: 'coord-1', opened_seq: 7, opened_at: minutesAgo(2) });
    const onOpenAsk = vi.fn();
    render(fixture({ page: false, navigationKey: 'inbox', onOpenAsk, state: snapshot({ epoch: 8, open_asks: [writing, permission], sessions }),
      children: <><button>Content</button><div tabIndex={-1} role="group" aria-label="perm" data-factory-ask="perm" data-factory-project="p1"
        data-factory-opening="seq:7" data-factory-epoch="8" data-factory-ask-state="open" /></> }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(false);
    expect(screen.getByRole('group', { name: 'perm' })).toHaveFocus();
    expect(onOpenAsk).not.toHaveBeenCalled();
  });

  it("leaves A alone for the ask of an agent that works on a work item, when the ask names none", () => {
    const onOpenAsk = vi.fn();
    const stray = ask('stray', { session_id: 'build-12', opened_seq: 7 });
    render(fixture({ page: false, navigationKey: 'library', onOpenAsk, state: snapshot({ work_items: [workItem(12)], open_asks: [stray],
      sessions: [agent('build-12', workItemUuid(12))] }) }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(true);
    expect(onOpenAsk).not.toHaveBeenCalled();
  });

  it('leaves A alone for an engine-shaped ask whose producer the snapshot doesn’t name', () => {
    const onOpenAsk = vi.fn();
    const unsourced = { ...workItemAsks['engine permission'], source: null };
    render(fixture({ page: false, state: { ...proposalState, open_asks: [unsourced] }, navigationKey: 'library', onOpenAsk }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'a' })).toBe(true);
    expect(onOpenAsk).not.toHaveBeenCalled();
  });

  it.each(['manual focus', 'new visit', 'new epoch', 'closed ask'])('abandons late proposal focus after %s', async change => {
    const onOpenAsk = vi.fn();
    const opened = { page: true, state: proposalState, navigationKey: 'work-item', onOpenAsk };
    const view = render(fixture({ ...opened, page: false, navigationKey: 'library' }));
    fireEvent.keyDown(screen.getByText('Content'), { key: 'a' });
    view.rerender(fixture(opened));
    if (change === 'manual focus') screen.getByText('Outside Factory').focus();
    if (change === 'new visit') view.rerender(fixture({ ...opened, page: false, navigationKey: 'library' }));
    if (change === 'new epoch') view.rerender(fixture({ ...opened, state: { ...proposalState, epoch: 9 } }));
    if (change === 'closed ask') view.rerender(fixture({ ...opened, state: { ...proposalState, open_asks: [] } }));
    view.rerender(fixture({ ...opened, children: projection }));
    await act(async () => {});
    expect(screen.getByRole('article')).not.toHaveFocus();
    expect(onOpenAsk).toHaveBeenCalledOnce();
  });

  /* A coordinator's later agent's card opens as a first agent's does, but its
     Start stays off: that agent starts from its work item's hand-off. */
  it.each([['build', false], ['start_work', true]] as const)('opens a %s proposal from A, with Start on only for a first agent', async (flowAgent, startable) => {
    const proposer = startable ? {} : { proposed_by_session_id: 'coord-1', proposed_by_name: 'coord-alpha' };
    const shown = { ...proposal, proposal: { ...proposal.proposal!, flow_agent: flowAgent, ...proposer } };
    const onOpenAsk = vi.fn();
    const initial = { page: false, state: { ...proposalState, open_asks: [shown] }, navigationKey: 'library', onOpenAsk };
    const view = render(fixture(initial));
    fireEvent.keyDown(screen.getByText('Content'), { key: 'a' });
    expect(onOpenAsk).toHaveBeenCalledExactlyOnceWith(shown);
    view.rerender(fixture({ ...initial, page: true, navigationKey: workItemUuid(12), children: <>
      <button>Content</button>
      <FactoryAskCard ask={{ ...shown, storeEpoch: 8 }} onAnswer={vi.fn(async () => {})} onOpenTerminal={vi.fn()} />
    </> }));
    const card = screen.getByRole('article');
    await waitFor(() => expect(card).toHaveFocus());
    const start = within(card).getByRole('button', { name: /^Start$/ });
    if (startable) {
      await waitFor(() => expect(start).toBeEnabled());
      expect(within(card).queryByRole('note')).toBeNull();
    } else {
      /* The checks and the project read have answered, as for the first agent. */
      await act(async () => {});
      expect(start).toBeDisabled();
      expect(within(card).getByRole('note')).toHaveTextContent(
        'Start turns on once the work item’s current agent hands off to Build.');
    }
  });

  it.each([1, undefined])('unfolds and focuses the current card and leaves the decision on Cmd+Enter (mounted epoch %s)', async storeEpoch => {
    const oldest = ask('one', { work_item_id: workItemUuid(12), grant: { type: 'command', command: 'make test', paths: [], hosts: [], arguments: [], patch: null, withheld: null, program: null, choices: [] } });
    const onAnswer = vi.fn(async () => {});
    render(fixture({ state: snapshot({ open_asks: [oldest] }), children: <>
      <button>Content</button>
      <FactoryAskCard ask={{ ...oldest, storeEpoch }} onAnswer={onAnswer} onOpenTerminal={vi.fn()} />
    </> }));
    const card = screen.getByRole('article');
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    fireEvent.keyDown(screen.getByText('Content'), { key: 'a' });
    expect(card).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeVisible();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onAnswer).not.toHaveBeenCalled();
    await act(async () => { fireEvent.keyDown(card, { key: 'Enter', metaKey: true }); });
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('one', { decision: 'allow_once' });
  });
});

describe('Capture keys', () => {
  afterEach(() => {
    vi.mocked(openCapture).mockClear();
    window.getSelection()?.removeAllRanges();
  });

  function selectText(element: HTMLElement) {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }

  it('opens Capture with C, from the view and from the side bar', () => {
    render(<>{fixture()}<aside data-factory-inbox-sidebar=""><button>Inbox row</button></aside></>);
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'c' })).toBe(false);
    expect(openCapture).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(fireEvent.keyDown(screen.getByText('Inbox row'), { key: 'C' })).toBe(false);
    expect(openCapture).toHaveBeenCalledTimes(2);
  });

  it('quotes the selected text with ⇧C, and opens as C does with nothing selected', () => {
    render(fixture({ children: <><button>Content</button><p>Run the login test 50 times before review</p></> }));
    const content = screen.getByText('Content');
    expect(fireEvent.keyDown(content, { key: 'C', shiftKey: true })).toBe(false);
    expect(openCapture).toHaveBeenLastCalledWith(undefined);
    selectText(screen.getByText('Run the login test 50 times before review'));
    expect(fireEvent.keyDown(content, { key: 'C', shiftKey: true })).toBe(false);
    expect(openCapture).toHaveBeenLastCalledWith({ quote: 'Run the login test 50 times before review', origin: null, sourceLabel: null });
  });

  it("quotes an agent's Chat with its session as the origin", () => {
    render(fixture({ children: <div data-session="sess-12" data-agent="build-12">
      <button>Content</button><p>The cookie parser throws</p>
    </div> }));
    selectText(screen.getByText('The cookie parser throws'));
    fireEvent.keyDown(screen.getByText('Content'), { key: 'C', shiftKey: true });
    expect(openCapture).toHaveBeenCalledExactlyOnceWith({
      quote: 'The cookie parser throws', origin: { page_id: null, session_id: 'sess-12', url: null, line: null },
      sourceLabel: 'From build-12’s chat',
    });
  });

  it('leaves C and ⇧C to a textarea, a terminal and the agent terminal that has focus', () => {
    render(fixture({ children: <>
      <textarea aria-label="Notes" />
      <div className="xterm"><button type="button">Terminal</button></div>
      <div className="factory-agent__terminal"><button type="button">Agent terminal</button></div>
    </> }));
    for (const target of [screen.getByLabelText('Notes'), screen.getByText('Terminal'), screen.getByText('Agent terminal')]) {
      target.focus();
      expect(target).toHaveFocus();
      expect(fireEvent.keyDown(target, { key: 'c' })).toBe(true);
      expect(fireEvent.keyDown(target, { key: 'C', shiftKey: true })).toBe(true);
    }
    expect(openCapture).not.toHaveBeenCalled();
  });

  it("does nothing outside Factory's view, with a modifier, or while a dialog is open", () => {
    const view = render(fixture({ active: false }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'c' })).toBe(true);
    view.rerender(fixture());
    expect(fireEvent.keyDown(screen.getByText('Outside Factory'), { key: 'c' })).toBe(true);
    for (const modifiers of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }]) {
      expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'c', ...modifiers })).toBe(true);
    }
    view.rerender(fixture({ children: <><button>Content</button><div role="dialog" aria-modal="true">Capture a to-do</div></> }));
    expect(fireEvent.keyDown(screen.getByText('Content'), { key: 'c' })).toBe(true);
    expect(openCapture).not.toHaveBeenCalled();
  });
});
