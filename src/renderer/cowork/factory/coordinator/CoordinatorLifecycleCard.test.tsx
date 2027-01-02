import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatorLifecycle } from '../../../../shared/factory-contract';
import { openFactoryAgentPage, openFactoryAgentTerminal } from '../agent/agentPage';
import type { ReplaceReason } from '../asks/types';
import { agent, snapshot } from '../inbox/inboxFixtures';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { CoordinatorLifecycleCard, restartCoordinator } from './CoordinatorLifecycleCard';
import { openMore, pickMore } from '../asks/askRowsTesting';

const host = vi.hoisted(() => ({ coordinatorLifecycle: vi.fn(), startsReplacements: vi.fn(), continueStoppedAgent: vi.fn(),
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
  replaceReason={replaceReason} agentName="coord-auth" harness="claude_code" disabled={false} onChanged={() => {}} onOpenPage={onOpenPage} />;
const show = (card: CoordinatorLifecycle, onOpenPage = vi.fn()) => render(cardView(card, onOpenPage));
async function click(name: string) {
  const button = screen.getByRole('button', { name });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}
const warning = { code: 'claude_below_2_1_337', level: 'warning', detail: { version: '2.1.300' } } as const;
const nothingAccepted = { acknowledged_warnings: [], skill_warning_revision: null, codex_checkouts: [] };
beforeEach(() => {
  vi.resetAllMocks();
  host.supportsHostedClaude.mockReturnValue(true);
  host.startsReplacements.mockReturnValue(true);
  host.preflight.mockResolvedValue([]);
  host.projectChecks.mockResolvedValue([]);
  host.previewStoppedAgent.mockResolvedValue({ agent: old, coordinator: null, revision: 'reviewed' });
  host.coordinatorLifecycle.mockResolvedValue(true);
  host.continueStoppedAgent.mockResolvedValue({ ok: true });
  host.promptStoppedCoordinator.mockResolvedValue({ ok: true });
});

describe('Coordinator lifecycle cards', () => {
  it('Keep this one closes the shown card, and Replace sends the checks it read, both launching nothing', async () => {
    show(replace);
    await click('Keep this one');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'cancel',
    }));
    await click('Replace');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenLastCalledWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'replace', accepted: nothingAccepted,
    }));
    expect(host.previewStoppedAgent).not.toHaveBeenCalled();
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('shows a warning on the offer before the click, and Replace anyway accepts that warning', async () => {
    host.preflight.mockResolvedValue([warning]);
    show(replace);
    expect(await screen.findByText(/Claude Code needs an update/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    await click('Replace anyway');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'replace', accepted: { ...nothingAccepted, acknowledged_warnings: [warning] },
    }));
  });

  it('turns Replace off on a shell that starts no successor, and says to update', async () => {
    host.startsReplacements.mockReturnValue(undefined);
    show(replace);
    expect(screen.getByRole('status')).toHaveTextContent('Update Cowork to replace the coordinator from here.');
    expect(screen.getByRole('button', { name: 'Replace' })).toBeDisabled();
    expect(host.preflight).not.toHaveBeenCalled();
    await click('Keep this one');
    expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: 'cancel' }));
  });

  it('says what an accepted Replace does with no buttons, while the note is written and while the new one starts', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(2026, 11, 1, 15, 0));
      const view = show({ ...replace, stage: 'writing' });
      const card = () => screen.getByRole('region');
      expect(card()).toHaveTextContent('Writing its note…');
      expect(card()).toHaveTextContent('Waiting for the coordinator to write its note and stop. The new coordinator starts as soon as it’s written.');
      expect(screen.queryAllByRole('button')).toEqual([]);
      view.rerender(cardView({ ...replace, stage: 'starting', note: { ...note, written_at: new Date(2026, 11, 1, 12, 44).toISOString() } }));
      expect(card()).toHaveTextContent('Starting the new coordinator…');
      expect(card()).toHaveTextContent('From its note, written today, 12:44 PM.');
      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(host.preflight).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('says why a held start failed, opens its note, and Retry starts it again from that note with nothing new accepted', async () => {
    const open = vi.fn();
    show({ ...replace, stage: 'held', note, hold: { code: 'launch_failed', go: null, reason: 'spawn_failed', checks: [] } }, open);
    const card = screen.getByRole('region', { name: "Couldn’t start the new coordinator: Claude Code didn't start." });
    expect(card).toHaveTextContent('The old coordinator ended after it wrote its note. Retry starts the new one from that note.');
    expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Open its note', 'Retry']);
    fireEvent.click(screen.getByRole('button', { name: 'Open its note' }));
    expect(open).toHaveBeenCalledExactlyOnceWith({ id: note.page_id, projectId: 'auth', title: 'Note' });
    await click('Retry');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'retry',
    }));
    expect(host.preflight).not.toHaveBeenCalled();
  });

  it('names a held start whose reason this window doesn’t know without the reason', () => {
    show({ ...replace, stage: 'held', note, hold: { code: 'go_refused', go: 'mindshub_cost_records_pending', reason: null, checks: [] } });
    expect(screen.getByRole('region', { name: 'Couldn’t start the new coordinator.' })).toBeVisible();
  });

  it('reads the checks again on a start a new warning held, and Replace anyway accepts the warning it shows', async () => {
    host.preflight.mockResolvedValue([warning]);
    show({ ...replace, stage: 'held', note, hold: { code: 'checks', go: null, reason: null, checks: [warning] } });
    expect(screen.getByRole('region', { name: 'A new warning came up after you clicked Replace.' })).toBeVisible();
    expect(await screen.findByText(/Claude Code needs an update/)).toBeVisible();
    await click('Replace anyway');
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: 'accept', accepted: { ...nothingAccepted, acknowledged_warnings: [warning] },
    }));
  });

  it.each([
    ['note_changed', 'The note changed after the old coordinator wrote it, so Replace started nothing.'],
    ['note_invalid', 'The note can’t start a new coordinator, so Replace started nothing.'],
  ] as const)('says on the Restart card why the Replace before it started nothing: %s', (refused, line) => {
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note, replace_refused: refused });
    expect(screen.getByRole('status')).toHaveTextContent(line);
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
    view.rerender(<CoordinatorLifecycleCard card={card} projectId="auth" replaceReason={null} agentName="coord-auth"
      harness="claude_code" disabled onChanged={() => {}} />);
    /* A window that opens no pages offers no Open its note. */
    const items = (await openMore()).getAllByRole('menuitem');
    expect(items.map(item => item.textContent)).toEqual(['Leave it stoppedReconnecting to Cowork…']);
    expect(items[0]).toHaveAttribute('aria-disabled', 'true');
  });

  it('opens the stopped note and restarts only the same session', async () => {
    const open = vi.fn();
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note }, open);
    await pickMore('Open its note');
    expect(open).toHaveBeenCalledExactlyOnceWith({ id: note.page_id, projectId: 'auth', title: 'Note' });
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(host.continueStoppedAgent).toHaveBeenCalledExactlyOnceWith('old', 'reviewed', []));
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
