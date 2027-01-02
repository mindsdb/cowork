import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClaudeTrustWaitFolder } from '../../../../shared/factory-contract';
import type { FactoryMemoryReading } from '../../../../shared/factory-launch';
import { factoryLaunch } from '../../../platform/host';
import type { FactoryAsk } from '../asks/types';
import { agent, ask, minutesAgo, NOW, snapshot } from '../inbox/inboxFixtures';
import type { InboxAgent } from '../inbox/inboxModel';
import type { WorkspaceRoute } from '../workspace/workspaceModel';
import { CoordinatorNoProject, CoordinatorPage, coordinatorOf, type CoordinatorPageProps } from './CoordinatorPage';
import { harnessLine } from './LoadCard';

/* The session that owns the project's coordinator; null while the project has none. */
const owner = vi.hoisted(() => ({ id: 'coord' as string | null, loading: false, lifecycle: null as { kind: string } | null }));
vi.mock('./useCoordinator', () => ({
  useCoordinator: () => ({ load: owner.loading ? { status: 'loading' }
    : { status: 'loaded', coordinator: { coordinator: owner.id ? { session_id: owner.id } : null, lifecycle: owner.lifecycle } } }),
}));
const memory = vi.hoisted(() => ({ reading: null as FactoryMemoryReading | null }));
vi.mock('../useFactoryMemorySample', () => ({ useFactoryMemorySample: () => memory.reading }));
/* The Chat and the Terminal have their own suites (CoordinatorPanel.test.tsx,
   FactoryAgentTab's); here they say only what they were given. */
const chat = vi.hoisted(() => ({ openedFor: undefined as unknown, windowAsks: undefined as unknown }));
vi.mock('./CoordinatorPanel', () => ({
  CoordinatorChat: ({ projectName, openedFor, windowAsks }: { projectName: string; openedFor: unknown; windowAsks: unknown }) => {
    chat.openedFor = openedFor;
    chat.windowAsks = windowAsks;
    return <p>Chat for {projectName}</p>;
  },
}));
vi.mock('../agent/AgentMessages', () => ({
  AgentMessages: ({ name, openConversation }: { name: string; openConversation: () => void }) =>
    <button type="button" onClick={openConversation}>Peer history of {name}</button>,
}));
const terminal = vi.hoisted(() => ({ props: [] as Record<string, unknown>[] }));
vi.mock('../agent/FactoryAgentTab', () => ({
  FactoryAgentTab: (props: Record<string, unknown> & { onOpenChat: () => void }) => {
    terminal.props.push(props);
    return <>
      <p>Terminal of {String(props.sessionId)}</p>
      <button type="button" onClick={props.onOpenChat}>Open Chat</button>
    </>;
  },
}));

/* The question itself is tested beside it (ClaudeTrustWait.test.tsx), and
   Answer shows only where Cowork records Claude Code's trust: Cowork's
   desktop app, off Windows. */
vi.mock('../projects/ClaudeTrustWait', async (importOriginal) => ({
  ...await importOriginal<typeof import('../projects/ClaudeTrustWait')>(),
  ClaudeTrustWaitQuestion: ({ projectId, sessionId, agentName, onClose }: {
    projectId: string; sessionId: string; agentName: string; onClose: () => void;
  }) => <div role="dialog" aria-label={`Question for ${agentName}`} data-project={projectId} data-session={sessionId}>
    <button type="button" onClick={onClose}>Close question</button>
  </div>,
}));
vi.mock('../projects/useClaudeTrust', async (importOriginal) => ({
  ...await importOriginal<typeof import('../projects/useClaudeTrust')>(), recordsClaudeTrust: () => true,
}));

const coordinator = (fields: Partial<InboxAgent> = {}) => agent('coord', null, {
  name: 'coordinator', flow_agent: 'coordinator', group: 'needs_you', state: 'needs_you', line_code: 'needs_you',
  launched_at: minutesAgo(160), ...fields,
});
/* R6-Coordinator-Load's numbers: two Claude Code agents that need you, two
   Codex agents working, two idle Anton agents, and the coordinator. */
const board = (lead: InboxAgent = coordinator()) => [
  lead,
  agent('n1', 'w1', { group: 'needs_you', state: 'needs_you' }),
  agent('n2', 'w2', { group: 'needs_you', state: 'needs_you' }),
  agent('c1', 'w1', { harness: 'codex_engine' }),
  agent('c2', 'w3', { harness: 'codex_engine' }),
  agent('a1', 'w1', { harness: 'anton', group: 'idle', state: 'idle' }),
  agent('a2', 'w2', { harness: 'anton', group: 'idle', state: 'idle' }),
];

function page(props: Partial<CoordinatorPageProps> & { rows?: InboxAgent[]; asks?: FactoryAsk[] } = {}) {
  const { rows = board(), asks = [], ...rest } = props;
  const load = { snapshot: snapshot({ sessions: rows, open_asks: asks }), loading: false, failed: false, stale: false, retry: vi.fn() };
  const all: CoordinatorPageProps = {
    route: { kind: 'coordinator', projectId: 'p1' }, projectId: 'p1', projectName: 'general', storeKey: 'account', serverOnline: true,
    inbox: { load, latest: [], asks: [], answer: vi.fn(), windowAsks: { subscribeStoreMoved: vi.fn() } } as unknown as CoordinatorPageProps['inbox'],
    models: undefined, active: true, focused: true, onOpenHarness: vi.fn(), onBack: vi.fn(), onOutcome: vi.fn(), ...rest,
  };
  return { ...render(<CoordinatorPage {...all} />), props: all };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  memory.reading = { level: 'normal', swap: '' };
  terminal.props = [];
  owner.id = 'coord';
  owner.loading = false;
  owner.lifecycle = null;
});
afterEach(() => { vi.useRealTimers(); });

describe("the coordinator's page", () => {
  it("draws its chat on the window's asks store, with no store of its own", () => {
    const view = page();
    expect(chat.windowAsks).toBe(view.props.inbox.windowAsks);
  });

  it('names the coordinator, its project and its state once, with no project picker and no effort chip in the title row', () => {
    page();
    const title = screen.getByRole('heading', { level: 1, name: 'Coordinator' }).parentElement!;
    expect(within(title).queryByRole('combobox')).toBeNull();
    expect(title).toHaveTextContent(/^CoordinatorgeneralNeeds you$/);
    expect(within(title).getByRole('status')).toHaveTextContent('Needs you');
    // The title row names the page's project, so a Send's start reads as this project's (ENG-5719).
    expect(within(title).getByText('general')).toHaveAttribute('title', 'general');
    expect(title.querySelector('.factory-dot')).toHaveAttribute('data-state', 'needs_you');
  });

  it('reads Needs you while its change card waits, after the coordinator ends too, and not once it is answered', () => {
    const change = ask('change', { kind: 'work_item_change', session_id: 'coord', answerable_in: ['inbox'], changes: [] });
    const view = page({ rows: board(coordinator({ group: 'working', state: 'working', line_code: 'working' })), asks: [change] });
    const status = () => within(screen.getByRole('heading', { level: 1, name: 'Coordinator' }).parentElement!).queryByRole('status');
    expect(status()).toHaveTextContent('Needs you');
    expect(status()).toHaveAttribute('data-state', 'needs_you');
    view.unmount();
    page({ rows: [coordinator({ group: 'ended', state: 'done' })], asks: [change] });
    expect(status()).toHaveTextContent('Needs you');
    cleanup();
    page({ rows: board(coordinator({ group: 'working', state: 'working', line_code: 'working' })),
      asks: [{ ...change, state: 'answered' }] });
    expect(status()).toHaveTextContent('Working');
  });

  it('opens the incumbent terminal while a newer coordinator row still exists', () => {
    page({ rows: [coordinator({ session_id: 'unconfirmed', launched_at: minutesAgo(1) }), coordinator()],
      route: { kind: 'coordinator', projectId: 'p1', section: 'terminal' } });
    expect(screen.getByText('Terminal of coord')).toBeVisible();
    expect(screen.queryByText('Terminal of unconfirmed')).toBeNull();
  });

  it('opens on Chat, shows the Terminal pill for a coordinator with a terminal, and keeps the Terminal alone in it', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Chat for general')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByText('Terminal of coord')).toBeVisible();
    expect(terminal.props.at(-1)).toMatchObject({ sessionId: 'coord', terminalAlone: true, active: true });
    await user.click(screen.getByRole('button', { name: 'Open Chat' }));
    expect(screen.getByText('Chat for general')).toBeVisible();
    expect(terminal.props.at(-1)).toMatchObject({ active: false });
  });

  it('consumes a coordinator Terminal request when the user chooses a pill', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ route: { kind: 'coordinator', projectId: 'p1', section: 'terminal' } });
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(terminal.props.at(-1)?.section).toBeUndefined();
  });

  it('opens the coordinator peer history and returns to its own conversation', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page({ route: { kind: 'coordinator', projectId: 'p1', section: 'messages' },
      rows: board(coordinator({ harness: 'anton', unread_mail: 2 })) });
    expect(screen.getByRole('tab', { name: 'Messages 2' })).toHaveAttribute('aria-selected', 'true');
    await user.click(screen.getByRole('button', { name: 'Peer history of Coordinator' }));
    expect(screen.getByText('Chat for general')).toBeVisible();
  });

  it('opens on Terminal for a Terminal open, and a later open picks its own section', () => {
    const view = page({ route: { kind: 'coordinator', projectId: 'p1', section: 'terminal' } });
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(terminal.props.at(-1)).toMatchObject({ section: 'terminal', active: true });
    const props = view.props;
    const chat: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1', section: 'chat' };
    view.rerender(<CoordinatorPage {...props} route={chat} />);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
  });

  it('tells its Chat which open came for a request: the chat section or a notification, never a plain open or a Terminal one', () => {
    const notification = { kind: 'coordinator' as const, projectId: 'p1', askId: 'replace' };
    const request: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1', section: 'chat' };
    const view = page({ route: request });
    expect(chat.openedFor).toBe(request);
    const notified: WorkspaceRoute = { kind: 'coordinator', projectId: 'p1', notification };
    view.rerender(<CoordinatorPage {...view.props} route={notified} />);
    expect(chat.openedFor).toBe(notified);
    for (const other of [{}, { section: 'terminal' as const }, { section: 'terminal' as const, notification }]) {
      view.rerender(<CoordinatorPage {...view.props} route={{ kind: 'coordinator', projectId: 'p1', ...other }} />);
      expect(chat.openedFor).toBeNull();
    }
  });

  it('offers no Terminal pill for a running coordinator with no terminal, such as an Anton one, or before its row loads', () => {
    const view = page({ rows: board(coordinator({ harness: 'anton' })) });
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    view.unmount();
    page({ rows: board().slice(1) });
    expect(screen.queryByRole('tab', { name: 'Terminal' })).toBeNull();
    expect(screen.getByText('Chat for general')).toBeVisible();
  });

  it('shows Chat and Terminal before a start, with one line in the Terminal, and the coordinator’s own Terminal once it starts', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    owner.id = null;
    const view = page({ rows: board().slice(1) });
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat', 'Terminal']);
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Chat for general')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Terminal' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveTextContent(/^The coordinator’s Terminal shows here once it starts\.$/);
    expect(terminal.props).toEqual([]);

    owner.id = 'coord';
    view.rerender(<CoordinatorPage {...view.props} inbox={{ ...view.props.inbox,
      load: { ...view.props.inbox.load, snapshot: snapshot({ sessions: board() }) } } as CoordinatorPageProps['inbox']} />);
    expect(screen.getByText('Terminal of coord')).toBeVisible();
    expect(screen.queryByText(/shows here once it starts/)).toBeNull();
  });

  it('shows no Terminal while the coordinator read is still out, for a project whose rows hold no coordinator', () => {
    owner.id = null;
    owner.loading = true;
    page({ rows: board().slice(1), route: { kind: 'coordinator', projectId: 'p1', section: 'terminal' } });
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Chat']);
    expect(screen.queryByText(/shows here once it starts/)).toBeNull();
  });

  it('opens on the waiting Terminal for a Terminal open before a start', () => {
    owner.id = null;
    page({ rows: board().slice(1), route: { kind: 'coordinator', projectId: 'p1', section: 'terminal' } });
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('The coordinator’s Terminal shows here once it starts.')).toBeVisible();
  });

  it("lists its properties: project, harness and model, effort, and how long it's been open", () => {
    page();
    const properties = screen.getByRole('region', { name: 'Properties' });
    expect(properties).toHaveTextContent('ProjectgeneralHarnessClaude · your sign-in · Opus 5.5Effort');
    expect(properties).toHaveTextContent('High');
    expect(properties).toHaveTextContent('Open for2 h 40 min');
  });

  it('wraps its harness and model onto a second line rather than cut them', () => {
    page();
    const properties = screen.getByRole('region', { name: 'Properties' });
    const harness = within(properties).getByText('Claude · your sign-in · Opus 5.5');
    expect(harness.tagName).toBe('DD');
    expect(harness).toHaveClass('factory-properties__wraps');
  });

  it('hides and shows its right panel from the pills row', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const toggle = screen.getByRole('button', { name: 'Details' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(toggle).toHaveAttribute('title', 'Details');
    expect(toggle).toHaveClass('btn', 'subtle', 'sm', 'icon', 'btn-toggle');
    await user.click(toggle);
    expect(screen.queryByRole('complementary', { name: 'Details' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('hides the toggle with the panel in a narrow pane, whichever stylesheet loads last', () => {
    /* happy-dom does no layout, so the rule is locked as written: two classes beat the display that .btn sets. */
    const css = readFileSync(resolve(process.cwd(), 'src/renderer/cowork/factory/coordinator/coordinator-page.css'), 'utf8');
    expect(css).toMatch(/@container \(max-width: 760px\) \{[^}]*\.factory-coordinator-page \.factory-coordinator-page__toggle \{\s*display: none;/);
  });
});

describe("the coordinator's page while a stop of its coordinator hasn't finished", () => {
  const lifecycle = vi.fn<NonNullable<typeof factoryLaunch.coordinatorLifecycle>>();
  beforeEach(() => {
    lifecycle.mockReset();
    factoryLaunch.coordinatorLifecycle = lifecycle;
  });
  afterEach(() => {
    delete factoryLaunch.coordinatorLifecycle;
    vi.restoreAllMocks();
  });

  const title = () => screen.getByRole('heading', { level: 1, name: 'Coordinator' }).parentElement!;
  const stopButton = () => within(title()).queryByRole('button', { name: 'Stop Coordinator' });
  /* The stop's line: the row under the title row. */
  const stopLine = () => title().parentElement!.querySelector<HTMLElement>(':scope > .factory-coordinator-page__stop-line');
  const stopping = (fields: Partial<InboxAgent> = {}) => coordinator({
    group: 'working', state: 'stopping', line_code: 'stopping_wrap_up', action_code: 'stop_now', ...fields,
  });
  const cause = (name: InboxAgent['line_args']['cause']) => ({ ...coordinator().line_args, cause: name });
  const click = (button: HTMLElement) => userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(button);
  /* The page again, with other rows in its snapshot and whatever else changed. */
  const show = (view: ReturnType<typeof page>, rows: InboxAgent[], props: Partial<CoordinatorPageProps> = {}) => view.rerender(
    <CoordinatorPage {...view.props} {...props} inbox={{ ...view.props.inbox,
      load: { ...view.props.inbox.load, snapshot: snapshot({ sessions: rows }) } } as CoordinatorPageProps['inbox']} />);
  const AUTH = { projectId: 'p2', projectName: 'auth', route: { kind: 'coordinator', projectId: 'p2' } } as const;

  it("shows Stop after the state's word and the pause's line whole under the title row, and Stop stops that coordinator and says so", async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    page({ rows: board(stopping()) });
    const state = within(title()).getByRole('status');
    expect(state).toHaveTextContent(/^Pausing$/);
    expect(state).toHaveAttribute('data-state', 'pausing');
    expect(state.querySelector('.factory-dot')).toHaveAttribute('data-state', 'pausing');
    expect(state.nextElementSibling).toBe(stopButton());
    expect(stopButton()).toHaveTextContent(/^Stop$/);
    expect(stopLine()).toHaveTextContent(/^Writing its note$/);
    expect(title().nextElementSibling).toBe(stopLine());
    /* The ink of a stop under way, as its Agents row draws the line. */
    expect(stopLine()).toHaveClass('text-[color:color-mix(in_srgb,var(--accent)_65%,var(--ink))]');
    expect(stopButton()).toBeEnabled();
    /* The button keeps its width while the switcher beside it gives way. */
    expect(stopButton()).toHaveClass('flex-none');
    await click(stopButton()!);
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
    expect(within(title()).getByText('Stop requested')).toHaveAttribute('role', 'status');
    expect(lifecycle).not.toHaveBeenCalled();
  });

  it("offers Stop with Ctrl+C once Esc didn't stop its turn, and says a refused stop failed", async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(false);
    page({ rows: board(stopping({ state: 'working', line_code: 'stop_force_offered', action_code: 'force_stop' })) });
    expect(stopLine()).toHaveTextContent('Esc didn’t stop the turn');
    await click(stopButton()!);
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', true, false);
    const failed = within(title()).getByRole('alert');
    expect(failed).toHaveTextContent('Cowork couldn’t request a stop. Try again.');
    expect(failed).toHaveAttribute('title', 'Cowork couldn’t request a stop. Try again.');
    expect(stopButton()).toBeEnabled();
  });

  it.each([
    ['dialog', 'Pause not finished: a dialog in its terminal keeps Cowork from asking for its note'],
    ['no_row', 'Pause not finished: Cowork can’t find its terminal to ask for its note'],
    ['not_typed', 'Pause not finished: Cowork couldn’t ask it for its note'],
  ] as const)('says Cowork could not ask the coordinator for its note because of %s, with Stop in the title row', (name, text) => {
    page({ rows: board(stopping({ line_code: 'stop_wrap_up_unfinished', line_args: cause(name) })) });
    expect(stopLine()).toHaveTextContent(new RegExp(`^${text}$`));
    expect(stopLine()).toHaveClass('text-ink-2');
    expect(within(title()).getByRole('status')).toHaveTextContent(/^Pausing$/);
    expect(stopButton()).toBeEnabled();
  });

  it('shows Stop for a pause that waits for a usage limit to end, whose line offers no action of its own', () => {
    page({ rows: board(stopping({ state: 'limit_reached', group: 'working', line_code: 'stop_wrap_up_waits_limit', action_code: null })) });
    expect(within(title()).getByRole('status')).toHaveTextContent(/^Pausing$/);
    expect(stopLine()).toHaveTextContent(/^Pauses when the usage limit ends$/);
    expect(stopButton()).toBeEnabled();
  });

  it('keeps Stop while the coordinator pauses and its change card waits on the user, which the title says first', () => {
    page({ rows: board(stopping()), asks: [ask('change', { kind: 'work_item_change', session_id: 'coord', answerable_in: ['inbox'], changes: [] })] });
    expect(within(title()).getByRole('status')).toHaveTextContent(/^Needs you$/);
    expect(stopButton()).toBeEnabled();
  });

  it('shows the line alone while a Stop is under way, and keeps the word it had', () => {
    page({ rows: board(stopping({ state: 'working', line_code: 'stopping_now', action_code: null })) });
    expect(title()).toHaveTextContent(/^CoordinatorgeneralWorking$/);
    expect(stopLine()).toHaveTextContent(/^Ending its turn…$/);
    expect(stopButton()).toBeNull();
  });

  it('reads Paused once the coordinator wrote its note, and Stopped after any other end', () => {
    for (const [line_code, word, mark] of [['stopped_wrote_note', 'Paused', 'paused'], ['stopped_no_note', 'Stopped', 'stopped']] as const) {
      const view = page({ rows: board(coordinator({ group: 'stopped', state: 'stopped', line_code })) });
      const state = within(title()).getByRole('status');
      expect(state).toHaveTextContent(new RegExp(`^${word}$`));
      expect(state).toHaveAttribute('data-state', mark);
      expect(state.querySelector('.factory-dot')).toHaveAttribute('data-state', mark);
      view.unmount();
    }
  });

  it("ends an accepted request with the coordinator, so its answer doesn't come back when it resumes and pauses again", async () => {
    vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = page({ rows: [stopping()] });
    await click(stopButton()!);
    expect(within(title()).getByText('Stop requested')).toBeVisible();
    show(view, [stopping({ group: 'stopped', state: 'stopped', action_code: null })]);
    show(view, [stopping()]);
    expect(within(title()).queryByText('Stop requested')).toBeNull();
  });

  it('draws neither a line nor a button for a coordinator that plainly works, waits or starts', () => {
    for (const fields of [
      { group: 'working', state: 'working', line_code: 'working' },
      { group: 'working', state: 'working', line_code: 'working', action_code: 'stop_now' },
      { group: 'needs_you', state: 'needs_you', line_code: 'needs_you' },
      { group: 'working', state: 'starting', line_code: 'starting' },
      { group: 'needs_you', state: 'limit_reached', line_code: 'limit_reached' },
      { group: 'stopped', state: 'stopped', line_code: 'stopped_wrote_note' },
    ] as const) {
      const view = page({ rows: board(coordinator(fields)) });
      expect(stopLine(), fields.line_code).toBeNull();
      expect(stopButton(), fields.line_code).toBeNull();
      expect(within(title()).getAllByRole('status'), fields.line_code).toHaveLength(1);
      view.unmount();
    }
  });

  it.each(['sending', 'requested'] as const)("starts another project's coordinator with no request of its own while this one's is %s", async sent => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow')
      .mockReturnValue(sent === 'sending' ? new Promise<boolean>(() => undefined) : Promise.resolve(true));
    const other = stopping({ session_id: 'coord-auth', project_id: 'p2' });
    const view = page({ rows: [stopping(), other] });
    await click(stopButton()!);
    if (sent === 'sending') expect(stopButton()).toHaveAttribute('aria-disabled', 'true');
    else expect(within(title()).getByText('Stop requested')).toBeVisible();

    owner.id = 'coord-auth';
    show(view, [stopping(), other], AUTH);
    expect(stopLine()).toHaveTextContent('Writing its note');
    expect(stopButton()).toBeEnabled();
    expect(within(title()).queryByText('Stop requested')).toBeNull();
    expect(stopNow).toHaveBeenCalledExactlyOnceWith('coord', false, true);
    await click(stopButton()!);
    expect(stopNow).toHaveBeenLastCalledWith('coord-auth', false, true);
  });

  it("starts a replacement coordinator in the same project with no request of its own", async () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockReturnValueOnce(new Promise<boolean>(() => undefined)).mockResolvedValue(true);
    const view = page({ rows: [stopping()] });
    await click(stopButton()!);
    expect(stopButton()).toHaveAttribute('aria-disabled', 'true');

    owner.id = 'coord-next';
    show(view, [stopping({ group: 'ended', state: 'done', line_code: 'done', action_code: null }), stopping({ session_id: 'coord-next' })]);
    expect(stopLine()).toHaveTextContent('Writing its note');
    expect(stopButton()).toBeEnabled();
    await click(stopButton()!);
    expect(stopNow).toHaveBeenLastCalledWith('coord-next', false, true);
    expect(within(title()).getByText('Stop requested')).toBeVisible();
  });

  it('draws neither the line, the button nor the request\'s answer once the coordinator ends', async () => {
    vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const view = page({ rows: [stopping()] });
    await click(stopButton()!);
    expect(within(title()).getByText('Stop requested')).toBeVisible();

    owner.id = null;
    show(view, [stopping({ group: 'ended', state: 'done', line_code: 'done', action_code: null })]);
    expect(title()).toHaveTextContent(/^Coordinatorgeneral$/);
    expect(stopLine()).toBeNull();
    expect(stopButton()).toBeNull();
    show(view, []);
    expect(title()).toHaveTextContent(/^Coordinatorgeneral$/);
  });

  it('sends no stop and no coordinator request when the window switches to another project', () => {
    const stopNow = vi.spyOn(factoryLaunch, 'stopNow').mockResolvedValue(true);
    const stop = vi.spyOn(factoryLaunch, 'stop').mockResolvedValue(true);
    const view = page({ rows: [stopping(), stopping({ session_id: 'coord-auth', project_id: 'p2' })] });
    owner.id = 'coord-auth';
    show(view, [stopping(), stopping({ session_id: 'coord-auth', project_id: 'p2' })], AUTH);
    expect(stopButton()).toBeEnabled();
    expect(stopNow).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(lifecycle).not.toHaveBeenCalled();
  });
});

describe("the coordinator's page while the coordinator waits to trust a folder", () => {
  const ANTON: ClaudeTrustWaitFolder = {
    kind: 'repository', target: 'res_anton', name: 'mindsdb/anton', folder: '/Users/me/wt/anton', library: false, working: true, answerable: true,
  };
  const DOCS: ClaudeTrustWaitFolder = {
    kind: 'extra_folder', target: '/Users/me/code/cowork/docs', name: 'docs', folder: '/Users/me/code/cowork/docs', library: false, working: false,
    answerable: false, inside: '/Users/me/code/cowork', inside_name: 'mindsdb/cowork',
  };
  const waiting = (trust_folder: ClaudeTrustWaitFolder | null, answerable_any = trust_folder?.answerable === true) => coordinator({
    state: 'waiting_on_trust', line_code: 'waiting_on_trust', action_code: 'open_terminal',
    line_args: { ...coordinator().line_args, trust_folder, more_folders: 16, answerable_any },
  });
  const title = () => screen.getByRole('heading', { level: 1, name: 'Coordinator' }).parentElement!;
  /* The wait's line: the row under the title row. */
  const waitLine = () => title().parentElement!.querySelector<HTMLElement>(':scope > .factory-coordinator-page__prompt-line');
  const user = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

  it("names the folder under the title row, with Answer, which opens the Project's question for the coordinator, and Open Terminal", async () => {
    page({ rows: board(waiting(ANTON)) });
    expect(title().nextElementSibling).toBe(waitLine());
    expect(waitLine()).toHaveTextContent(/^Needs you to trust mindsdb\/anton and 16 more foldersAnswerOpen Terminal$/);
    await user().click(within(waitLine()!).getByRole('button', { name: 'Answer whether Claude Code may work in mindsdb/anton' }));
    const dialog = screen.getByRole('dialog', { name: 'Question for Coordinator' });
    expect([dialog.dataset.project, dialog.dataset.session]).toEqual(['p1', 'coord']);
    await user().click(within(dialog).getByRole('button', { name: 'Close question' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user().click(within(waitLine()!).getByRole('button', { name: 'Open Terminal' }));
    expect(screen.getByRole('tab', { name: 'Terminal' })).toHaveAttribute('aria-selected', 'true');
    expect(within(waitLine()!).queryByRole('button', { name: 'Open Terminal' })).toBeNull();
  });

  it('keeps the question open after the coordinator gets past the prompt', async () => {
    const view = page({ rows: board(waiting(ANTON)) });
    await user().click(within(waitLine()!).getByRole('button', { name: /^Answer/ }));
    view.rerender(<CoordinatorPage {...view.props} inbox={{ ...view.props.inbox, load: { ...view.props.inbox.load,
      snapshot: snapshot({ sessions: board(coordinator({ group: 'working', state: 'starting', line_code: 'starting' })) }) } } as CoordinatorPageProps['inbox']} />);
    expect(waitLine()).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Question for Coordinator' })).toBeVisible();
  });

  it("sets a folder only its terminal answers in code type, with no Answer, and draws no line for a spawn that named no folder", () => {
    const view = page({ rows: board(waiting(DOCS)) });
    const path = within(waitLine()!).getByText('/Users/me/code/cowork/docs');
    expect(path.tagName).toBe('CODE');
    expect(waitLine()).toHaveTextContent(/^Needs you to trust \/Users\/me\/code\/cowork\/docs, inside mindsdb\/cowork, and 16 more foldersOpen Terminal$/);
    expect(within(waitLine()!).queryByRole('button', { name: /^Answer/ })).toBeNull();
    view.unmount();
    page({ rows: board(waiting(DOCS, true)) });
    expect(within(waitLine()!).getByRole('button', { name: 'Answer whether Claude Code may work in the folders Coordinator waits on' })).toBeVisible();
    cleanup();
    page({ rows: board(waiting(null)) });
    expect(waitLine()).toBeNull();
  });
});

describe("the coordinator's page for the window's project", () => {
  it('says No coordinator yet with its start card for a project with none, never a blank page', () => {
    owner.id = null;
    page({ rows: [], route: { kind: 'coordinator', projectId: 'p2' }, projectId: 'p2', projectName: 'auth' });
    expect(screen.getByText('Chat for auth')).toBeVisible();
  });
});

describe('the coordinator page with no project Cowork can run', () => {
  it("points to the side bar's project switcher, and draws no picker of its own", () => {
    render(<CoordinatorNoProject />);
    expect(screen.getByRole('heading', { level: 1, name: 'Coordinator' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Pick a project in the side bar to see its coordinator.');
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

describe('the Load card', () => {
  it('counts the agents that run, those that need you, and a line per harness, never the coordinator or idle agents', () => {
    page();
    const card = screen.getByRole('region', { name: 'Load' });
    expect(within(card).getByText('4 agents running')).toBeVisible();
    expect(within(card).getByText('2 need you')).toBeVisible();
    expect(within(card).getAllByRole('listitem').map(line => line.textContent)).toEqual([
      'Claude: 2 running, both need you', 'Codex · MindsHub: 2 running', 'Anton: none running',
    ]);
    expect(within(card).getByText(
      'Counts the agents that work or need you. Idle, paused and stopped agents and the coordinator don’t count.')).toBeVisible();
    expect(card).not.toHaveTextContent(/on this Mac/);
  });

  it('counts a working Anton agent on its line, so the lines add up to the headline', () => {
    page({ rows: [...board(), agent('a3', 'w3', { harness: 'anton' })] });
    expect(screen.getByText('5 agents running')).toBeVisible();
    expect(screen.getAllByRole('listitem').at(-1)).toHaveTextContent(/^Anton: 1 running$/);
  });

  it('opens the Agents list filtered to a harness from its line', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { props } = page();
    await user.click(screen.getByRole('button', { name: /^Codex · MindsHub: 2 running\. Show these agents/ }));
    expect(props.onOpenHarness).toHaveBeenCalledExactlyOnceWith('codex_engine');
    await user.click(screen.getByRole('button', { name: /^Anton: none running\. Show these agents/ }));
    expect(props.onOpenHarness).toHaveBeenLastCalledWith('anton');
  });

  it("lists the user's own Codex sign-in only while it runs an agent, and says none run on a quiet harness", () => {
    page({ rows: [coordinator(), agent('t1', 'w1', { harness: 'codex_tab' })] });
    expect(screen.getAllByRole('listitem').map(line => line.textContent)).toEqual([
      'Claude: none running', 'Codex · MindsHub: none running', 'Codex · your sign-in: 1 running', 'Anton: none running',
    ]);
    expect(screen.getByText('1 agent running')).toBeVisible();
    expect(screen.queryByText(/^\d+ needs? you/)).toBeNull();
  });

  it('names memory pressure with its three-step meter, and leaves it out with no reading', () => {
    memory.reading = { level: 'warning', swap: '' };
    const view = page();
    const line = screen.getByText('Memory pressure: warning').parentElement!;
    expect(line.querySelectorAll('.factory-load__meter i')).toHaveLength(3);
    expect(line.querySelectorAll('.factory-load__step--filled')).toHaveLength(2);
    view.unmount();
    memory.reading = null;
    page();
    expect(screen.queryByText(/Memory pressure/)).toBeNull();
  });

  it('words each harness line by how many of its agents need you, in two parts', () => {
    const t = (key: string, vars?: Record<string, unknown>) => `${key.split('.').pop()}${vars ? JSON.stringify(vars) : ''}`;
    const line = (running: number, waiting: number) => harnessLine(t, { harness: 'claude_code', running, waiting });
    expect(line(0, 0)).toEqual({ running: 'none', waiting: null });
    expect(line(3, 0)).toEqual({ running: 'running{"count":3}', waiting: null });
    expect(line(3, 1)).toEqual({ running: 'running{"count":3}', waiting: 'waitingSome{"waiting":1}' });
    expect(line(1, 1)).toEqual({ running: 'running{"count":1}', waiting: 'waitingOne' });
    expect(line(2, 2)).toEqual({ running: 'running{"count":2}', waiting: 'waitingBoth' });
    expect(line(3, 3)).toEqual({ running: 'running{"count":3}', waiting: 'waitingAll' });
  });

  it('draws only the waiting part of a harness line in the warning tone', () => {
    page();
    const waiting = screen.getByText('both need you');
    expect(waiting).toHaveClass('factory-load__needs-you');
    expect(waiting.parentElement).toHaveTextContent(/^2 running, both need you$/);
    for (const running of screen.getAllByText('2 running')) expect(running).not.toHaveClass('factory-load__needs-you');
  });

  it('folds and unfolds each card from its heading', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    page();
    const fold = screen.getByRole('button', { name: 'Load' });
    expect(fold).toHaveAttribute('aria-expanded', 'true');
    await user.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('4 agents running')).toBeNull();
    expect(screen.getByRole('region', { name: 'Properties' })).toHaveTextContent('Open for');
    await user.click(screen.getByRole('button', { name: 'Properties' }));
    expect(screen.getByRole('region', { name: 'Properties' })).not.toHaveTextContent('Open for');
    await user.click(fold);
    expect(screen.getByText('4 agents running')).toBeVisible();
  });
});

describe("a project's coordinator", () => {
  it('is the one that runs, or the newest that ended, and never another project\'s', () => {
    const ended = coordinator({ session_id: 'old', group: 'ended', state: 'done', launched_at: minutesAgo(10) });
    const runs = coordinator({ session_id: 'now', group: 'working', state: 'working', launched_at: minutesAgo(300) });
    const other = coordinator({ session_id: 'other', project_id: 'p2', group: 'working' });
    expect(coordinatorOf([ended, other, runs], 'p1')?.session_id).toBe('now');
    expect(coordinatorOf([ended, other], 'p1')?.session_id).toBe('old');
    expect(coordinatorOf([other], 'p1')).toBeUndefined();
  });
});

describe("the coordinator's note Resume in the title row", () => {
  const stopped = () => board(coordinator({ group: 'stopped', state: 'stopped', line_code: null, action_code: 'resume' }));
  const resume = () => within(screen.getByRole('heading', { level: 1, name: 'Coordinator' }).parentElement!)
    .queryByRole('button', { name: 'Resume Coordinator' });
  const pill = (name: string) => userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('tab', { name }));

  it('shows on every pill while no Restart card is on screen, and opens the note before anything continues', async () => {
    const read = vi.spyOn(factoryLaunch, 'previewStoppedAgent').mockResolvedValue({ revision: 'one', coordinator: null, agent: {
      session_id: 'coord', work_item_id: null, project_id: 'p1', flow_agent: 'coordinator', harness: 'claude_code', state: 'stopped',
      launch_seq: 5, turn_seq: 4, name: 'coordinator', hook_ready: true, harness_session_id: 'same', stopped_at: minutesAgo(10), pid: null,
      launch_mode: 'own_login', conversation_empty: false, input: 'continue', note: null } });
    const send = vi.spyOn(factoryLaunch, 'continueStoppedAgent').mockResolvedValue({ ok: true });
    try {
      page({ rows: stopped() });
      expect(resume()).toBeVisible();
      await pill('Terminal');
      expect(resume()).toBeVisible();
      await pill('Messages');
      expect(resume()).toBeVisible();
      await userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(resume()!);
      expect(await screen.findByRole('dialog', { name: 'Resume Coordinator' })).toBeVisible();
      expect(read).toHaveBeenCalledExactlyOnceWith('coord');
      expect(send).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("leaves Chat to the Restart card while it is on screen, and keeps Resume on the other pills", async () => {
    owner.lifecycle = { kind: 'coordinator_restart' };
    page({ rows: stopped() });
    expect(screen.getByRole('tab', { name: 'Chat' })).toHaveAttribute('aria-selected', 'true');
    expect(resume()).toBeNull();
    await pill('Terminal');
    expect(resume()).toBeVisible();
    await pill('Messages');
    expect(resume()).toBeVisible();
    await pill('Chat');
    expect(resume()).toBeNull();
  });

  it('shows on Chat beside a replacement card, which is no Restart card', () => {
    owner.lifecycle = { kind: 'coordinator_replace' };
    page({ rows: stopped() });
    expect(resume()).toBeVisible();
  });

  it('offers none while the coordinator runs', () => {
    page();
    expect(resume()).toBeNull();
  });
});
