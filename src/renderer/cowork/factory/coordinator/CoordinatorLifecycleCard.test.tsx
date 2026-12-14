import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoordinatorLifecycle } from '../../../../shared/factory-contract';
import { CoordinatorLifecycleCard, restartCoordinator } from './CoordinatorLifecycleCard';

const host = vi.hoisted(() => ({ coordinatorLifecycle: vi.fn(), replaceCoordinator: vi.fn(), continueStoppedAgent: vi.fn(),
  previewStoppedAgent: vi.fn(), promptStoppedCoordinator: vi.fn() }));
vi.mock('../../../platform/host', () => ({ factoryLaunch: host }));
const note = { page_id: 'note-1', version: 2, markdown: 'Follow up with Build.', written_at: '2026-12-01T12:34:00Z',
  writer_name: 'coord-auth', writer_kind: 'session' as const, changed_since_stop: false };
const replace: CoordinatorLifecycle = { ask_id: 'ask-1', session_id: 'old', kind: 'coordinator_replace', stage: 'offer',
  note: null, stopped_at: null };
const old = { session_id: 'old', project_id: 'auth', flow_agent: 'coordinator', state: 'stopped', note };
const show = (card: CoordinatorLifecycle, onOpenPage = vi.fn()) => render(<CoordinatorLifecycleCard card={card} projectId="auth"
  agentName="coord-auth" disabled={false} onChanged={() => {}} onOpenPage={onOpenPage} />);
beforeEach(() => {
  vi.resetAllMocks();
  host.previewStoppedAgent.mockResolvedValue({ agent: old, coordinator: null, revision: 'reviewed' });
  host.coordinatorLifecycle.mockResolvedValue(true);
  host.continueStoppedAgent.mockResolvedValue({ ok: true });
  host.replaceCoordinator.mockResolvedValue({ ok: true });
  host.promptStoppedCoordinator.mockResolvedValue({ ok: true });
});

describe('Coordinator lifecycle cards', () => {
  it.each(['Replace', 'Cancel'])('%s answers only the shown card and launches nothing', async button => {
    show(replace);
    expect(host.coordinatorLifecycle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: button }));
    await waitFor(() => expect(host.coordinatorLifecycle).toHaveBeenCalledExactlyOnceWith({
      ask_id: 'ask-1', session_id: 'old', project_id: 'auth', action: button.toLowerCase(),
    }));
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
  });

  it('stages independent note and start-line edits and spends the reviewed Start once', async () => {
    show({ ...replace, stage: 'review', note });
    expect(screen.getByText('Written by coord-auth', { exact: false })).toBeInTheDocument();
    const start = screen.getByRole('textbox', { name: 'Start line' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Updated note.' } });
    expect(start).toHaveValue('Updated note.');
    fireEvent.change(start, { target: { value: 'My start line.' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Note' }), { target: { value: 'Saved note.' } });
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(host.replaceCoordinator).toHaveBeenCalledExactlyOnceWith('old', 'reviewed',
      [{ session_id: 'old', markdown: 'Saved note.' }], { ask_id: 'ask-1', project_id: 'auth', start_line: 'My start line.' }));
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });

  it('a newer note invalidates the displayed edits', async () => {
    host.previewStoppedAgent.mockResolvedValue({ agent: { ...old, note: { ...note, version: 3 } }, coordinator: null, revision: 'new' });
    show({ ...replace, stage: 'review', note });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await screen.findByRole('alert');
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
  });

  it('opens the stopped note and restarts only the same session', async () => {
    const open = vi.fn();
    show({ ...replace, kind: 'coordinator_restart', stopped_at: note.written_at, note }, open);
    fireEvent.click(screen.getByRole('button', { name: 'Open its note' }));
    expect(open).toHaveBeenCalledExactlyOnceWith({ id: note.page_id, projectId: 'auth', title: 'Note' }, false);
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(host.continueStoppedAgent).toHaveBeenCalledExactlyOnceWith('old', 'reviewed', []));
    expect(host.replaceCoordinator).not.toHaveBeenCalled();
    host.previewStoppedAgent.mockResolvedValue({ agent: { ...old, replacement: true }, coordinator: null });
    expect(await restartCoordinator('old', 'auth', note)).toBe(false);
    expect(host.continueStoppedAgent).toHaveBeenCalledTimes(1);
  });

  it('uses the user’s own prompt as the only input on direct Send', async () => {
    expect(await restartCoordinator('old', 'auth', note, 'Which agents are waiting?')).toBe(true);
    expect(host.promptStoppedCoordinator).toHaveBeenCalledExactlyOnceWith('old', 'reviewed', 'Which agents are waiting?');
    expect(host.continueStoppedAgent).not.toHaveBeenCalled();
  });
});
