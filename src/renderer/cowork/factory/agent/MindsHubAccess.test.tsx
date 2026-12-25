import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { HostedAgentInfo, MindsHubNotice, ResumeResult } from '../../../../shared/factory-launch';
import { MindsHubAccessNotice, useMindsHubAccess } from './MindsHubAccess';

const bridge = vi.hoisted(() => ({
  agents: vi.fn<() => Promise<readonly HostedAgentInfo[]>>(),
  mindshubNotices: vi.fn<() => Promise<readonly MindsHubNotice[]>>(),
  resumeAgent: vi.fn<(id: string, mode: string) => Promise<ResumeResult>>(),
  onOpened: () => () => {},
  onRelaunched: vi.fn<(listener: () => void) => () => void>(),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(), factoryLaunch: bridge,
}));

function Tab({ store }: { store: string }) {
  const access = useMindsHubAccess(store).get('build');
  return access && <MindsHubAccessNotice sessionId="build" access={access} />;
}

afterEach(() => vi.resetAllMocks());

it('shows a restore denial without a process and retries only the chosen payer', async () => {
  bridge.agents.mockResolvedValue([]);
  bridge.mindshubNotices.mockResolvedValue([{ sessionId: 'build', launchSeq: 2, reason: 'mindshub_cost_records_pending', launchMode: 'mindshub' }]);
  bridge.resumeAgent.mockResolvedValue({ ok: false, reason: 'mindshub_unavailable', detail: 'Reconnect and try again.' });
  render(<Tab store="org-one" />);
  const status = await screen.findByRole('status');
  expect(status).toHaveTextContent('Claude · MindsHub couldn’t start');
  expect(status).toHaveTextContent('record the model and cost of each request');
  expect(bridge.resumeAgent).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Reconnect and try again.');
  expect(bridge.resumeAgent).toHaveBeenCalledWith('build', 'mindshub');
  fireEvent.click(screen.getByRole('button', { name: 'Use your own sign-in' }));
  await waitFor(() => expect(bridge.resumeAgent).toHaveBeenLastCalledWith('build', 'own_login'));
});

/* A refusal other than MindsHub's own reads as the agent page's Resume
   line, which names what stopped it. */
it("says why a relaunch from the notice launched nothing, as the agent's page does", async () => {
  bridge.agents.mockResolvedValue([]);
  bridge.mindshubNotices.mockResolvedValue([{ sessionId: 'build', launchSeq: 2, reason: 'mindshub_cost_records_pending', launchMode: 'mindshub' }]);
  bridge.resumeAgent.mockResolvedValue({
    ok: false, reason: 'library_folder_overlaps_config', overlap: { libraryFolder: '/srv/notes', configFolder: '/srv/notes/claude' },
  });
  render(<Tab store="org-one" />);
  await screen.findByRole('status');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  const line = await screen.findByRole('alert');
  expect(line).toHaveTextContent('An agent keeps its settings in /srv/notes/claude, which is, holds or sits inside /srv/notes');
  bridge.resumeAgent.mockResolvedValue({ ok: false, reason: 'stale_launch' });
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t resume this agent.'));
});

it('names the failed personal import and labels both billing choices', async () => {
  bridge.agents.mockResolvedValue([]);
  bridge.mindshubNotices.mockResolvedValue([{ sessionId: 'build', launchSeq: 3, reason: 'Transcript unavailable.', launchMode: 'own_login' }]);
  bridge.resumeAgent.mockResolvedValue({ ok: true });
  render(<Tab store="org-one" />);
  expect(await screen.findByRole('status')).toHaveTextContent('Claude · your sign-in');
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Relaunch on MindsHub' }));
  await waitFor(() => expect(bridge.resumeAgent).toHaveBeenLastCalledWith('build', 'mindshub'));
  const personal = screen.getByRole('button', { name: 'Relaunch on your own sign-in' });
  await waitFor(() => expect(personal).toBeEnabled());
  fireEvent.click(personal);
  await waitFor(() => expect(bridge.resumeAgent).toHaveBeenLastCalledWith('build', 'own_login'));
});

it('refreshes on a saved-key change and removes the notice when the store changes', async () => {
  bridge.agents.mockResolvedValue([]);
  bridge.mindshubNotices.mockResolvedValue([]);
  const view = render(<Tab store="first" />);
  await waitFor(() => expect(bridge.onRelaunched).toHaveBeenCalledOnce());
  bridge.agents.mockResolvedValue([{ sessionId: 'build', mindsHubAccessEnded: true } as HostedAgentInfo]);
  await act(async () => bridge.onRelaunched.mock.calls[0][0]());
  expect(await screen.findByRole('status')).toHaveTextContent('MindsHub access ended: your sign-in or organization changed.');
  expect(screen.getByRole('button', { name: 'Relaunch on MindsHub' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  bridge.agents.mockResolvedValue([]);
  view.rerender(<Tab store="second" />);
  expect(screen.queryByRole('status')).toBeNull();
});
