import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatorLifecycle } from '../../../../shared/factory-contract';
import { __resetDraftsForTests } from '../../lib/draftStore';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { ReplaceReason } from '../asks/types';
import { agent, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { CoordinatorLifecycleCard, restartCoordinator } from './CoordinatorLifecycleCard';
import { openMore, pickMore } from '../asks/askRowsTesting';

const host = vi.hoisted(() => ({ coordinatorLifecycle: vi.fn(), replaceCoordinator: vi.fn(), continueStoppedAgent: vi.fn(),
  supportsHostedClaude: vi.fn(), readMemory: vi.fn(), preflight: vi.fn(), projectChecks: vi.fn(),
  previewStoppedAgent: vi.fn(), promptStoppedCoordinator: vi.fn() }));
vi.mock('../../../platform/host', async original => ({
  ...await original<typeof import('../../../platform/host')>(), factoryLaunch: host,
}));
vi.mock('../../code/api', () => ({ codingApi: { project: vi.fn(async () => ({ resources: [] })) }, projectResources: () => [] }));
vi.mock('../agent/agentPage', async actual => ({
  ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn(), openFactoryAgentTerminal: vi.fn(),
}));
const note = { page_id: 'note-1', version: 2, markdown: 'Follow up with Build.', written_at: '2026-12-01T12:34:00Z',
  writer_name: 'coord-auth', writer_kind: 'session' as const, changed_since_stop: false };
const replace: CoordinatorLifecycle = { ask_id: 'ask-1', session_id: 'old', kind: 'coordinator_replace', stage: 'offer',
  note: null, stopped_at: null };
const old = { harness: 'claude_code', session_id: 'old', project_id: 'auth', flow_agent: 'coordinator', state: 'stopped', note };
const cardView = (card: CoordinatorLifecycle, onOpenPage = vi.fn(), replaceReason: ReplaceReason | null = null) => <CoordinatorLifecycleCard card={card} projectId="auth"
  replaceReason={replaceReason} storeKey="store" agentName="coord-auth" harness="claude_code" disabled={false} onChanged={() => {}} onOpenPage={onOpenPage} />;
const show = (card: CoordinatorLifecycle, onOpenPage = vi.fn()) => render(cardView(card, onOpenPage));
async function clickStart() {
  const start = screen.getByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  fireEvent.click(start);
}
beforeEach(() => {
  vi.resetAllMocks();
  __resetDraftsForTests();
  host.supportsHostedClaude.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.previewStoppedAgent.mockResolvedValue({ agent: old, coordinator: null, revision: 'reviewed' });
  host.coordinatorLifecycle.mockResolvedValue(true);
  host.continueStoppedAgent.mockResolvedValue({ ok: true });
  host.replaceCoordinator.mockResolvedValue({ ok: true });
  host.promptStoppedCoordinator.mockResolvedValue({ ok: true });
});

describe('Coordinator lifecycle cards', () => {
  it.each([['Replace', 'replace'], ['Keep this one', 'cancel']])('%s answers only the shown card and launches nothing', async (button, action) => {
    show(replace);
    expect(host.coordinatorLifecycle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action,
    }));
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
  });

  it('closes a Restart card with Leave it stopped, beside Restart, and restarts nothing', async () => {
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note });
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Restart', 'Leave it stopped', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Leave it stopped' }));
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'cancel',
    }));
    expect(host.previewStoppedAgent).not.toHaveBeenCalled();
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('names the pause, not a stop, on the Restart card of a coordinator that wrote its note', () => {
    const paused = agent('old', null, { name: 'coord-auth', flow_agent: 'coordinator', project_id: 'auth', group: 'stopped', state: 'stopped',
      line_code: 'stopped_wrote_note' });
    render(<InboxSnapshotProvider value={snapshot({ sessions: [paused] })}>
      {cardView({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note })}
    </InboxSnapshotProvider>);
    const card = screen.getByRole('region', { name: 'Restart the coordinator from its note?' });
    expect(card).toHaveTextContent('After it paused');
    expect(card).toHaveTextContent(/It paused .+\. A restart starts it again from its last note\./);
    expect(screen.getByRole('button', { name: 'Leave it paused' })).toBeVisible();
    expect(card).not.toHaveTextContent(/stopped/i);
  });

  it('stages independent note and start-line edits and spends the reviewed Start once', async () => {
    const coordinator = agent('old', null, { name: 'coord-auth', flow_agent: 'coordinator', project_id: 'auth' });
    render(<InboxSnapshotProvider value={snapshot({ sessions: [coordinator] })}>{cardView({ ...replace, stage: 'review', note })}</InboxSnapshotProvider>);
    expect(screen.getByText('Written by Coordinator', { exact: false })).toBeInTheDocument();
    const start = screen.getByRole('textbox', { name: 'Start line' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Updated note.' } });
    expect(start).toHaveValue('Updated note.');
    fireEvent.change(start, { target: { value: 'My start line.' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Saved note.' } });
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
    await clickStart();
    await waitFor(() => expect(host.replaceCoordinator).toHaveBeenCalledExactlyOnceWith('old', 'reviewed',
      [{ session_id: 'old', markdown: 'Saved note.' }], { ask_id: 'ask-1', project_id: 'auth', start_line: 'My start line.', launch: { harness: 'claude_code' } }));
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('keeps the reviewed start line across its own save and a changed warning, then acknowledges the current warning', async () => {
    const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } };
    host.replaceCoordinator.mockResolvedValueOnce({ ok: false, reason: 'launch_refused', refusal: { code: 'checks', checks: [warning] } });
    const review = { ...replace, stage: 'review' as const, note };
    const panel = show(review);
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Saved note.' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Start line' }), { target: { value: 'Separate start.' } });
    await clickStart();
    await screen.findByRole('button', { name: 'Start anyway' });
    const saved = { ...note, writer_kind: 'user' as const, version: 3, markdown: 'Saved note.' };
    host.previewStoppedAgent.mockResolvedValue({ agent: { ...old, note: saved }, coordinator: null, revision: 'saved' });
    panel.rerender(cardView({ ...review, note: saved }));
    expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveValue('Separate start.');
    expect(screen.queryByText(/Review the latest version/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start anyway' }));
    await waitFor(() => expect(host.replaceCoordinator).toHaveBeenLastCalledWith('old', 'saved', [], {
      ask_id: 'ask-1', project_id: 'auth', start_line: 'Separate start.', launch: { harness: 'claude_code', acknowledgedWarnings: [warning] },
    }));
    panel.rerender(cardView({ ...review, note: { ...saved, version: 4, writer_kind: 'external', markdown: 'Updated elsewhere.' } }));
    expect(screen.getByText(/Review the latest version/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Note' })).toHaveValue('Updated elsewhere.');
    expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveValue('Separate start.');
  });

  it('opens the successor terminal when the start requires a Codex trust step', async () => {
    host.replaceCoordinator.mockResolvedValue({ ok: false, reason: 'open_terminal', session_id: 'new' });
    const review = { ...replace, stage: 'review' as const, note };
    const panel = show(review);
    fireEvent.change(screen.getByRole('textbox', { name: 'Start line' }), { target: { value: 'Continue my reviewed work.' } });
    await clickStart();
    await waitFor(() => expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('new'));
    expect(screen.queryByRole('alert')).toBeNull();
    panel.unmount();
    show(review);
    expect(screen.getByRole('textbox', { name: 'Start line' })).toHaveValue('Continue my reviewed work.');
  });

  it.each(['open_agent', 'open_terminal'])('navigates on %s when restarting the incumbent', async reason => {
    host.continueStoppedAgent.mockResolvedValue({ ok: false, reason, session_id: 'old' });
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note });
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(reason === 'open_agent' ? openFactoryAgentPage : openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('old'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['unsent_text', 'Its Terminal holds text that wasn’t sent.'], ['terminal_busy', 'Its Terminal can’t take input now.'],
    ['prompt_unknown', 'Type “continue” in its Terminal to resume it.'],
  ])('says why a Restart typed nothing on %s, and opens the Terminal only on Open Terminal', async (reason, line) => {
    host.continueStoppedAgent.mockResolvedValue({ ok: false, reason, session_id: 'old' });
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note });
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(line);
    expect(openFactoryAgentTerminal).not.toHaveBeenCalled();
    /* Open Terminal takes Leave it stopped's place, which the ⋯ menu holds. */
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Restart', 'Open Terminal', '']);
    fireEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
    expect(openFactoryAgentTerminal).toHaveBeenCalledExactlyOnceWith('old');
    await pickMore('Leave it stopped');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledWith(expect.objectContaining({ session_id: 'old', action: 'cancel' })));
  });

  it('says in the ⋯ menu that Leave it stopped waits for the window to reconnect', async () => {
    host.continueStoppedAgent.mockResolvedValue({ ok: false, reason: 'unsent_text', session_id: 'old' });
    const card = { ...replace, kind: 'coordinator_restart' as const, stopped_at: note.written_at, note };
    const view = show(card);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await screen.findByRole('button', { name: 'Open Terminal' });
    view.rerender(<CoordinatorLifecycleCard card={card} projectId="auth" replaceReason={null} storeKey="store" agentName="coord-auth"
      harness="claude_code" disabled onChanged={() => {}} />);
    /* A window that opens no pages offers no Open its note. */
    const items = (await openMore()).getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Leave it stoppedReconnecting to Cowork…']);
    expect(items[0]).toHaveAttribute('aria-disabled', 'true');
  });

  it('a newer note invalidates the displayed edits', async () => {
    host.previewStoppedAgent.mockResolvedValue({ agent: { ...old, note: { ...note, version: 3 } }, coordinator: null, revision: 'new' });
    show({ ...replace, stage: 'review', note });
    await clickStart();
    await screen.findByRole('alert');
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
  });

  it('opens the stopped note and restarts only the same session', async () => {
    const open = vi.fn();
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note }, open);
    await pickMore('Open its note');
    expect(open).toHaveBeenCalledExactlyOnceWith({ id: note.page_id, projectId: 'auth', title: 'Note' });
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(host.continueStoppedAgent).toHaveBeenCalledExactlyOnceWith('old', 'reviewed', []));
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
    host.previewStoppedAgent.mockResolvedValue({ agent: { ...old, replacement: true }, coordinator: null });
    expect(await restartCoordinator('old', 'auth', note)).toBe('failed');
    expect(host.continueStoppedAgent).toHaveBeenCalledTimes(1);
  });

  it('says when the coordinator stopped, who wrote its note and when, and that the note changed since', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 4, 15, 0));
      const at = (hours: number, minutes: number) => new Date(2026, 11, 4, hours, minutes).toISOString();
      const restart: CoordinatorLifecycle = { ...replace, kind: 'coordinator_restart', stopped_at: at(14, 30), note: { ...note, written_at: at(11, 5) } };
      const coordinator = agent('old', null, { name: 'coord-auth', flow_agent: 'coordinator', project_id: 'auth' });
      const view = (card: CoordinatorLifecycle) => <InboxSnapshotProvider value={snapshot({ sessions: [coordinator] })}>{cardView(card)}</InboxSnapshotProvider>;
      const card = () => screen.getByRole('region', { name: 'Restart the coordinator from its note?' });
      const panel = render(view(restart));
      expect(card()).toHaveTextContent('It stopped today, 2:30 PM. A restart starts it again from its last note.');
      expect(card()).toHaveTextContent('Written by Coordinator · today, 11:05 AM');
      expect(card()).not.toHaveTextContent('Changed since then');
      panel.rerender(view({ ...restart, note: { ...note, version: 3, writer_kind: 'external', written_at: at(14, 45), changed_since_stop: true } }));
      expect(card()).toHaveTextContent('Edited outside Cowork · today, 2:45 PM');
      expect(card()).toHaveTextContent('Changed since then');
      panel.rerender(view({ ...restart, note: { ...note, version: 4, writer_kind: 'user', written_at: at(14, 50), changed_since_stop: true } }));
      expect(card()).toHaveTextContent('Edited by you · today, 2:50 PM');
      expect(host.previewStoppedAgent).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it.each([
    ['compacted', 'Its context filled up and was compacted.'],
    ['second_start', 'A second start found this project’s coordinator already running.'],
    ['proposed', 'The coordinator asked to be replaced.'],
    [null, 'When it’s stuck or its context is full'],
  ] as const)('says why Replace is offered: %s', (reason, text) => {
    render(cardView(replace, undefined, reason));
    const card = screen.getByRole('region', { name: 'Replace the coordinator?' });
    expect(card).toHaveTextContent(text);
    expect(card).toHaveTextContent('A new coordinator starts from the old one’s note, and the old one ends. Your work items don’t change.');
    if (reason) expect(card).not.toHaveTextContent('When it’s stuck or its context is full');
  });

  it('uses the user’s own prompt as the only input on direct Send', async () => {
    expect(await restartCoordinator('old', 'auth', note, 'Which agents are waiting?')).toBe('sent');
    expect(host.promptStoppedCoordinator).toHaveBeenCalledExactlyOnceWith('old', 'reviewed', 'Which agents are waiting?');
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });
});
