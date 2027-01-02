import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { agent, ask, minutesAgo, snapshot } from '../inbox/inboxFixtures';
import type { LineCode } from '../inbox/inboxModel';
import { InboxSnapshotProvider } from '../inbox/inboxSnapshot';
import { readCoordinator } from './coordinatorApi';
import { CoordinatorLifecycleRow } from './CoordinatorLifecycleRow';

vi.mock('./coordinatorApi', async actual => ({ ...await actual<typeof import('./coordinatorApi')>(), readCoordinator: vi.fn() }));

it.each<[string, string, LineCode]>([
  ['Paused', 'Leave it paused', 'stopped_wrote_note'],
  ['Stopped', 'Leave it stopped', 'stopped_no_note'],
])("reads %s on a Restart, with %s, as the coordinator's row does", async (word, leave, line_code) => {
  vi.mocked(readCoordinator).mockResolvedValue({ project_id: 'p1', name: 'general', coordinator: null, replies: [], started: [], lifecycle: {
    ask_id: 'restart', session_id: 'coord-1', kind: 'coordinator_restart', stage: 'offer', stopped_at: minutesAgo(30), note: null } });
  const coordinator = agent('coord-1', null, { flow_agent: 'coordinator', group: 'stopped', state: 'stopped', line_code });
  render(<InboxSnapshotProvider value={snapshot({ sessions: [coordinator] })}>
    <CoordinatorLifecycleRow ask={ask('restart', { kind: 'coordinator_restart', session_id: 'coord-1' })} current readKey="1" agentName="Coordinator"
      onOpenChat={() => {}} />
  </InboxSnapshotProvider>);
  expect(await screen.findByText(new RegExp(`^${word} `))).toBeVisible();
  expect(screen.getByRole('button', { name: leave })).toBeEnabled();
});
