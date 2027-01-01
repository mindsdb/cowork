import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { memo } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SubSessionOpening, SubSessionRefusal } from '../../../../shared/factory-contract';
import type { FactoryAgentInfo, LaunchResult } from '../../../../shared/factory-launch';
import { agent, snapshot, workItem, workItemUuid } from '../inbox/inboxFixtures';
import type { InboxAgent, InboxWorkItem } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { ChatSelection } from './ChatSelection';
import { useFindingsSession, useNewSession, type FindingsSession } from './newSession';
import { NewSessionProvider } from './NewSessionBox';
import { NewSessionMenu } from './NewSessionMenu';
import { sessionOf } from './sessionFixtures';
import { SessionStartLine } from './SessionStartLine';
import { SubSessionRefused } from './subSessionRequests';

const calls = vi.hoisted(() => ({ read: vi.fn(), start: vi.fn(), launch: vi.fn(), capture: vi.fn(), toast: vi.fn() }));
vi.mock('./subSessionRequests', async actual => ({
  ...await actual<typeof import('./subSessionRequests')>(), readSubSessionOpening: calls.read, startSubSession: calls.start,
}));
vi.mock('../capture/captureStore', async actual => ({ ...await actual<typeof import('../capture/captureStore')>(), openCapture: calls.capture }));
vi.mock('../../components/ui/Toast', async actual => ({ ...await actual<typeof import('../../components/ui/Toast')>(), useToastManager: () => ({ add: calls.toast }) }));
vi.mock('../projectSettings/FactoryProjectSettings', () => ({ useOpenFactoryProjectSettings: () => vi.fn() }));
vi.mock('../../code/api', () => ({ codingApi: { project: vi.fn(async () => ({ resources: [] })), models: vi.fn(async () => ({ items: [] })) }, projectResources: () => [] }));
vi.mock('../../../platform/host', async actual => ({
  ...await actual<typeof import('../../../platform/host')>(),
  factoryLaunch: { launch: calls.launch, supportsHostedClaude: () => true, supportsEngine: () => true, supportsMindsHub: () => true, preflight: async () => [],
    projectChecks: async () => [], readMemory: async () => null, agents: async () => [], onOpened: () => () => {} },
}));

const ID = workItemUuid(1);
const OPENING: SubSessionOpening = {
  root_agent: 'build', numbers: [1], forks: true, parent_conversation_empty: false, may_write: true, folder: 'worktrees', harness: 'claude_code',
  launch_mode: 'own_login', model: 'claude-opus-5-5', effort: 'high', ultracode: false,
};
const RECEIPT = { proposal_ask_id: 'ask-1', opened_seq: 7, work_item_id: ID };
const STARTED = { sessionId: 's1', workItemId: ID, name: 'session-1', flowAgent: 'sub_session' } as FactoryAgentInfo;
const build = agent('build', ID, { group: 'working', state: 'working' });
const onStarted = vi.fn();

interface Page { sessions?: InboxAgent[]; item?: InboxWorkItem; sessionId?: string; active?: boolean }
function PageView({ sessions = [build], item = workItem(1), sessionId = 'build', active = true }: Page) {
  return <InboxSnapshotProvider value={snapshot({ sessions, work_items: [item] })}>
    <NewSessionProvider active={active} onStarted={onStarted}>
      <div data-factory-key-view=""><ChatSelection sessionId={sessionId} agentName="Build" active><p>The store sends an empty header.</p></ChatSelection></div>
      <NewSessionMenu sessionId={sessionId} />
    </NewSessionProvider>
  </InboxSnapshotProvider>;
}
function page(given: Page = {}) {
  const view = render(<PageView {...given} />);
  return { show: (next: Page) => view.rerender(<PageView {...given} {...next} />) };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const item = (name: string | RegExp) => screen.getByRole('menuitem', { name });
async function openFromMenu() {
  await userEvent.click(button('More actions'));
  await userEvent.click(item('New session'));
}
async function startWith(note = 'Find out when.') {
  await userEvent.type(await screen.findByLabelText('What should it do?'), note);
  await waitFor(() => expect(button(/^Start session/)).toBeEnabled());
  await userEvent.click(button(/^Start session/));
}
function select(end = 9) {
  const text = screen.getByText('The store sends an empty header.').firstChild!;
  act(() => {
    window.getSelection()!.setBaseAndExtent(text, 0, text, end);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.getSelection()?.removeAllRanges();
  calls.read.mockReset().mockResolvedValue(OPENING);
  calls.start.mockReset().mockResolvedValue(RECEIPT);
  calls.launch.mockReset().mockResolvedValue({ ok: true, agent: STARTED } satisfies LaunchResult);
});

afterEach(() => { vi.restoreAllMocks(); });

describe('the box that starts a session', () => {
  it('starts one from the More menu with a note, then moves to it', async () => {
    page();
    await openFromMenu();
    await startWith();
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(STARTED));
    expect(calls.start).toHaveBeenCalledWith(expect.objectContaining({
      parent_session_id: 'build', passage: null, note: 'Find out when.', model: 'claude-opus-5-5', effort: 'high', forks: true, may_write: true,
    }));
    expect(calls.launch).toHaveBeenCalledWith('ask-1', undefined, expect.objectContaining({ expectedOpenedSeq: 7 }));
    expect(screen.queryByLabelText('What should it do?')).toBeNull();
  });

  it.each([['Macintosh', '⌘↵'], ['X11; Linux x86_64', 'Ctrl+↵']])('shows the key that starts it on this computer (%s)', async (computer, key) => {
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(`Mozilla/5.0 (${computer})`);
    page();
    await openFromMenu();
    expect(await screen.findByText(key)).toBeInTheDocument();
    userAgent.mockRestore();
  });

  it.each<[Partial<SubSessionOpening>, string[]]>([
    [{}, ['Starts with Build’s conversation and its own copy of the branch’s latest commit. Build keeps working.']],
    [{ forks: false, may_write: false, harness: 'codex_engine', launch_mode: null }, ['Starts with Build’s findings, without Build’s conversation.', 'It can read files, but not change them.']],
    [{ may_write: false, folder: 'project_folders' }, ['Starts with Build’s conversation. Build keeps working.', 'It works in the same folder as Build.', 'It reads files. It asks you before it changes one.']],
  ])('says what it starts with (%o)', async (opening, lines) => {
    calls.read.mockResolvedValue({ ...OPENING, ...opening });
    page();
    await openFromMenu();
    for (const line of lines) expect(await screen.findByText(line)).toBeInTheDocument();
  });

  it.each([
    ['the sidecar’s read', () => calls.start.mockRejectedValue(new SubSessionRefused(409, 'folder_unavailable', 'fatal: No space left'))],
    ['the launch', () => calls.launch.mockResolvedValue({ ok: false, refusal: { code: 'launch_failed', reason: 'worktree_failed', git: 'fatal: No space left' } })],
  ])('shows Git’s own words when %s fails, and Retry sends a new start', async (_name, fail) => {
    fail();
    page();
    await openFromMenu();
    await startWith();
    expect(await screen.findByText('Session 1 didn’t start')).toBeInTheDocument();
    expect(screen.getByText('fatal: No space left')).toBeInTheDocument();
    calls.start.mockResolvedValue(RECEIPT);
    calls.launch.mockResolvedValue({ ok: true, agent: STARTED });
    await userEvent.click(button(/^Retry/));
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
    const [first, second] = calls.start.mock.calls.map(([request]) => request);
    expect(second).toEqual({ ...first, request_id: second.request_id });
    expect(second.request_id).not.toBe(first.request_id);
  });

  it('sends the same start again after a refusal that holds its go, with its words fixed', async () => {
    calls.launch.mockResolvedValueOnce({ ok: false, refusal: { code: 'go_refused', go: 'skill_warnings_changed' } });
    page();
    await openFromMenu();
    await startWith();
    await waitFor(() => expect(screen.getByLabelText('What should it do?')).toBeDisabled());
    await waitFor(() => expect(button(/^Start session/)).toBeEnabled());
    await userEvent.click(button(/^Start session/));
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
    expect(calls.start.mock.calls[1]).toEqual(calls.start.mock.calls[0]);
  });

  it('reads the agent again when it changed, and keeps the note', async () => {
    calls.start.mockRejectedValueOnce(new SubSessionRefused(409, 'opening_changed'));
    page();
    await openFromMenu();
    calls.read.mockResolvedValue({ ...OPENING, may_write: false });
    await startWith();
    expect(await screen.findByText(/^Build changed since you opened this/)).toBeInTheDocument();
    expect(await screen.findByText('It reads files. It asks you before it changes one.')).toBeInTheDocument();
    expect(screen.getByLabelText('What should it do?')).toHaveValue('Find out when.');
  });

  it('keeps the note when a press outside closes it', async () => {
    page();
    await openFromMenu();
    await userEvent.type(await screen.findByLabelText('What should it do?'), 'Half a thought');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByLabelText('What should it do?')).toBeNull());
    await openFromMenu();
    expect(await screen.findByLabelText('What should it do?')).toHaveValue('Half a thought');
  });

  it('says why it can’t open, and Retry reads again', async () => {
    calls.read.mockRejectedValueOnce(new Error('offline'));
    page();
    await openFromMenu();
    expect(await screen.findByText(/^Couldn’t start the session/)).toBeInTheDocument();
    await userEvent.click(button('Retry'));
    expect(await screen.findByText(/^Starts with Build’s conversation/)).toBeInTheDocument();
  });

  it.each<[SubSessionRefusal | 'unknown_session', boolean]>([
    ['folder_unavailable', true], ['opening_changed', true], ['start_request_conflict', true],
    ['too_deep', false], ['work_item_closed', false], ['work_item_not_started', false], ['coordinator', false], ['unsupported_pick', false],
    ['unknown_session', false],
  ])('offers Retry only where reading again can help (%s: %s)', async (reason, helps) => {
    calls.read.mockRejectedValue(new SubSessionRefused(reason === 'unknown_session' ? 404 : 409, reason));
    page();
    await openFromMenu();
    await waitFor(() => expect(document.querySelector('.factory-new-session__alert')).not.toBeNull());
    expect(screen.queryAllByRole('button', { name: 'Retry' })).toHaveLength(helps ? 1 : 0);
  });

  it('keeps one start running when the person leaves the page, then opens no box and moves nobody', async () => {
    let answer!: (receipt: typeof RECEIPT) => void;
    calls.start.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    const { show } = page();
    await openFromMenu();
    await startWith();
    show({ active: false });
    expect(screen.queryByLabelText('What should it do?')).toBeNull();
    show({ active: true });
    expect(screen.getByLabelText('What should it do?')).toBeDisabled();
    expect(button(/^Starting/)).toBeDisabled();
    show({ active: false });
    await act(async () => { answer(RECEIPT); });
    await waitFor(() => expect(calls.launch).toHaveBeenCalledOnce());
    show({ active: true });
    expect(screen.queryByLabelText('What should it do?')).toBeNull();
    expect(calls.start).toHaveBeenCalledOnce();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('says that a start failed after the person left its page', async () => {
    let fail!: (error: Error) => void;
    calls.start.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    const { show } = page();
    await openFromMenu();
    await startWith();
    show({ active: false });
    await act(async () => { fail(new SubSessionRefused(409, 'work_item_closed')); });
    expect(calls.toast).toHaveBeenCalledExactlyOnceWith({ title: 'Session 1 didn’t start', type: 'danger' });
  });

  it.each([
    ['its answer was lost', new DOMException('Too slow', 'TimeoutError'), true],
    ['the sidecar failed', new SubSessionRefused(500, null), true],
    ['the sidecar refused it', new SubSessionRefused(409, 'start_request_conflict'), false],
  ])('sends the same start again only when it may stand: %s', async (_name, error, same) => {
    calls.start.mockRejectedValueOnce(error);
    page();
    await openFromMenu();
    await startWith();
    await waitFor(() => expect(button(/^Start session/)).toBeEnabled());
    expect(screen.queryAllByRole('button', { name: 'Discard' })).toHaveLength(same ? 1 : 0);
    await userEvent.click(button(/^Start session/));
    await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
    const [first, second] = calls.start.mock.calls.map(([request]) => request.request_id);
    expect(second === first).toBe(same);
  });

  it('drops a held start at Discard, and for another passage, but not for the same one', async () => {
    calls.start.mockRejectedValue(new DOMException('Too slow', 'TimeoutError'));
    page();
    select();
    await userEvent.click(button('New session'));
    await startWith();
    const reopen = async (end: number) => {
      await userEvent.keyboard('{Escape}');
      select(end);
      await userEvent.click(button('New session'));
      return screen.findByLabelText('What should it do?');
    };
    await waitFor(() => expect(button('Discard')).toBeEnabled());
    expect(await reopen(9)).toBeDisabled();
    expect(await reopen(15)).toBeEnabled();
    expect(document.querySelector('.factory-new-session blockquote')).toHaveTextContent('The store sends');
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    await userEvent.click(button(/^Start session/));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    expect(screen.queryByLabelText('What should it do?')).toBeNull();
    await openFromMenu();
    expect(await screen.findByLabelText('What should it do?')).toHaveValue('');
  });

  it('draws the page behind it once for each open, not for each key', async () => {
    const drawn = vi.fn();
    const Reader = memo(() => {
      useNewSession('build');
      drawn();
      return null;
    });
    const value = snapshot({ sessions: [build], work_items: [workItem(1)] });
    render(<InboxSnapshotProvider value={value}>
      <NewSessionProvider active onStarted={onStarted}><Reader /><NewSessionMenu sessionId="build" /></NewSessionProvider>
    </InboxSnapshotProvider>);
    await openFromMenu();
    await screen.findByLabelText('What should it do?');
    const before = drawn.mock.calls.length;
    await userEvent.type(screen.getByLabelText('What should it do?'), 'Find out when.');
    expect(drawn).toHaveBeenCalledTimes(before);
  });
});

describe('where New session shows', () => {
  it.each<[string, Parameters<typeof page>[0], string]>([
    ['a closed work item', { item: workItem(1, { state: 'done' }) }, 'This work item is closed.'],
    ['a work item no agent started', { item: workItem(1, { state: 'draft' }) }, 'This work item hasn’t started yet.'],
    ['the tenth level', { sessions: [build, sessionOf('build', ID, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])], sessionId: 's10' }, 'Sessions go ten levels deep, so this one can’t start another.'],
  ])('is off with its reason on %s', async (_name, given, reason) => {
    page(given);
    await userEvent.click(button('More actions'));
    expect(item(/^New session/)).toHaveAttribute('aria-disabled', 'true');
    expect(item(/^New session/)).toHaveTextContent(reason);
  });

  it('isn’t offered for the coordinator', () => {
    page({ sessions: [{ ...build, flow_agent: 'coordinator' }] });
    select();
    expect(screen.queryByRole('button', { name: 'More actions' })).toBeNull();
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  describe('on a work item’s findings', () => {
    const plan = agent('plan', ID, { flow_agent: 'start_work' });
    function findings({ sessions = [plan, build], item = workItem(1), itemId = ID }: { sessions?: InboxAgent[]; item?: InboxWorkItem; itemId?: string | null } = {}) {
      const read = vi.fn<(session: FindingsSession | null) => void>();
      const Reader = () => { read(useFindingsSession(itemId)); return null; };
      render(<InboxSnapshotProvider value={snapshot({ sessions, work_items: [item] })}>
        <NewSessionProvider active onStarted={onStarted}><Reader /></NewSessionProvider>
      </InboxSnapshotProvider>);
      return read.mock.lastCall![0];
    }

    it.each([['plan', 'plan'], [null, 'build'], ['gone', 'build']])('starts from the words’ writer, else from the current agent (%s: %s)', async (writer, parent) => {
      const session = findings()!.from(writer);
      act(() => session.open(new DOMRect(), { text: 'It fails.', source: 'findings' }));
      await waitFor(() => expect(calls.read).toHaveBeenCalledWith(parent, expect.anything()));
    });

    it.each<[string, Parameters<typeof findings>[0], string]>([
      ['no agent', { sessions: [] }, 'This work item has no agent to start one from.'],
      ['no agent, once it is closed', { sessions: [], item: workItem(1, { state: 'done' }) }, 'This work item is closed.'],
    ])('is off with its reason with %s', (_name, given, reason) => {
      expect(findings(given)!.from(null).offReason).toBe(reason);
    });

    it('isn’t offered on another page', () => {
      expect(findings({ itemId: null })).toBeNull();
    });
  });
});

describe('text selected in a Chat', () => {
  it('offers New session over it, which quotes it', async () => {
    page();
    select();
    await userEvent.click(button('New session'));
    expect(await screen.findByLabelText('What should it do?')).toBeInTheDocument();
    expect(document.querySelector('.factory-new-session blockquote')).toHaveTextContent('The store');
    await startWith();
    await waitFor(() => expect(calls.start).toHaveBeenCalledWith(expect.objectContaining({ passage: { text: 'The store', source: 'chat' } })));
  });

  /* The selection's two lines, as the browser lays them out. */
  const lines = [new DOMRect(100, 50, 200, 16), new DOMRect(20, 72, 80, 16)];
  const rightClick = (clientX: number, clientY: number) => {
    const text = screen.getByText('The store sends an empty header.');
    fireEvent.pointerDown(text, { button: 2, clientX, clientY });
    return !fireEvent.contextMenu(text, { button: 2, clientX, clientY });
  };

  it('opens its menu only for a right-click over the text already selected', () => {
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue(lines as unknown as DOMRectList);
    page();
    /* macOS selects the word under the pointer between the press and the menu. */
    const text = screen.getByText('The store sends an empty header.');
    fireEvent.pointerDown(text, { button: 2, clientX: 150, clientY: 58 });
    select();
    expect(fireEvent.contextMenu(text, { button: 2, clientX: 150, clientY: 58 })).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect([rightClick(50, 58), rightClick(150, 95), rightClick(150, 80)]).toEqual([false, false, false]);
    expect(rightClick(60, 69)).toBe(true);
  });

  it('opens its menu from the keyboard, which presses nothing', () => {
    page();
    select();
    expect(fireEvent.contextMenu(screen.getByText('The store sends an empty header.'))).toBe(false);
  });

  it('is one Tab stop whose arrow keys move along it, and Esc gives the focus back', async () => {
    page();
    button('More actions').focus();
    select();
    const [first, second] = [button('New session'), button('To-do')];
    expect([first.tabIndex, second.tabIndex]).toEqual([0, -1]);
    act(() => first.focus());
    await userEvent.keyboard('{ArrowRight}');
    expect(second).toHaveFocus();
    expect([first.tabIndex, second.tabIndex]).toEqual([-1, 0]);
    await userEvent.keyboard('{ArrowRight}');
    expect(first).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(button('More actions')).toHaveFocus();
  });

  it('says why New session is off when the keyboard reaches it', async () => {
    page({ item: workItem(1, { state: 'done' }) });
    select();
    const off = button('New session');
    expect(off).toHaveAttribute('aria-disabled', 'true');
    act(() => off.focus());
    expect(await screen.findByText('This work item is closed.')).toBeInTheDocument();
    await userEvent.click(off);
    expect(screen.queryByLabelText('What should it do?')).toBeNull();
  });

  it('offers New session, To-do and Copy at a right-click on it, and leaves any other to desktop', async () => {
    vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue(lines as unknown as DOMRectList);
    page();
    expect(rightClick(150, 58)).toBe(false);
    select();
    expect(rightClick(150, 58)).toBe(true);
    expect((await screen.findAllByRole('menuitem')).map(entry => entry.textContent)).toEqual(['New session', 'To-do', expect.stringMatching(/^Copy/)]);
    await userEvent.click(item('To-do'));
    expect(calls.capture).toHaveBeenCalledWith(expect.objectContaining({ quote: 'The store', origin: expect.objectContaining({ session_id: 'build' }) }));
  });
});

describe('a session’s first line in its Chat', () => {
  const line = (fork_of: string | null, passage: string | null, note: string | null, sessionId = 's1') => {
    const session = sessionOf('build', ID, [1]);
    const row = { ...session, sub_session: { ...session.sub_session!, fork_of } };
    return render(<InboxSnapshotProvider value={snapshot({ sessions: [build, row], work_items: [workItem(1)] })}>
      <SessionStartLine sessionId={sessionId} agentName="Session 1" start={{ passage, note }} text={note} />
    </InboxSnapshotProvider>);
  };

  it.each([
    ['c1', 'The store', 'Session 1 started with Build’s conversation.'],
    [null, 'The store', 'Session 1 started with your selection and Build’s findings, without Build’s conversation.'],
    [null, null, 'Session 1 started with Build’s findings, without Build’s conversation.'],
  ])('says what it started with, over the person’s words (%s, %s)', (fork, passage, words) => {
    const { container } = line(fork, passage, 'Find **out** when.');
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(container.querySelector('blockquote')?.textContent ?? null).toBe(passage);
    expect(screen.getByText('Find **out** when.')).toBeInTheDocument();
  });

  it('stays the plain line for every other agent', () => {
    line('c1', 'The store', null, 'build');
    expect(screen.queryByText(/conversation/)).toBeNull();
    expect(document.querySelector('blockquote')).toBeNull();
  });
});
