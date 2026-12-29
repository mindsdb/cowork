import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';
import type { HostedAgentInfo } from '../../../../shared/factory-launch';
import type { LaunchCheck } from '../../../../shared/factory-launch-checks';
import type { WorktreeCall, WorktreePreview } from '../../../../shared/factory-worktree';
import { readFirstStart, readLaunchOpening } from '../start/firstStart';
import { WorkItemStartAsks } from '../start/WorkItemStartAsks';
import { createSavedStartOpeners, SavedStartFrameContext, type SavedStartOpeners } from './savedStartFrame';
import { workItemUuid } from './inboxFixtures';

const host = vi.hoisted(() => ({
  previewWorktree: vi.fn(async (): Promise<WorktreeCall<WorktreePreview>> => ({ kind: 'ok', value: {
    held_by: null, holder_session_id: null, holder_busy: false, holder_background: false, holder_state_since: null, uncommitted: [], ports: {},
  } })),
  supportsHostedClaude: () => true, supportsEngine: () => true, readMemory: async () => null,
  preflight: vi.fn<(harness?: string) => Promise<readonly LaunchCheck[]>>(async () => []),
  readPermission: vi.fn(async () => null),
  checkBranch: vi.fn(async () => ({ ok: false, error: 'unavailable' } as const)),
  heldSetup: vi.fn(), launch: vi.fn(), onOpened: vi.fn<(listener: (agent: HostedAgentInfo) => void) => () => void>(() => () => {}),
  agents: async () => [],
}));
vi.mock('../../../platform/host', async actual => ({ ...await actual<typeof import('../../../platform/host')>(), factoryLaunch: host }));
vi.mock('../../code/api', () => ({
  codingApi: { project: async () => ({ resources: [] }), models: async () => ({ items: [] }) },
  projectResources: () => [],
}));
vi.mock('../agent/agentPage', async actual => ({ ...await actual<typeof import('../agent/agentPage')>(), openFactoryAgentPage: vi.fn() }));
vi.mock('../start/firstStart', async actual => ({ ...await actual<typeof import('../start/firstStart')>(), readFirstStart: vi.fn(), readLaunchOpening: vi.fn() }));

const ID = workItemUuid(1);
const approved = {
  ask_id: 'start-1', work_item_id: ID, opened_seq: 10, original_opening: true, state: 'approved', flow_agent: 'start_work',
  work_kind: 'small_fix', pick: { model: 'opus', effort: 'high', ultracode: false }, session_id: null, opening: null,
} as const;

beforeEach(() => {
  vi.mocked(readLaunchOpening).mockReset().mockResolvedValue(null);
  vi.mocked(readFirstStart).mockReset().mockResolvedValue(approved);
  host.heldSetup.mockReset().mockResolvedValue(null);
  host.launch.mockReset();
  host.preflight.mockReset().mockResolvedValue([]);
});

const props = { asks: [], answer: vi.fn(), storeKey: 'owner', projectId: 'p1', workItemId: ID };

/* The opener registers in an effect, which can run after the holder is on the page. */
const openSavedStart = (openers: SavedStartOpeners) => waitFor(() => {
  let opened = false;
  act(() => { opened = openers.open('start-1', 10); });
  expect(opened).toBe(true);
});

it('draws a saved first Start as its row when no frame stands in its place', async () => {
  render(<WorkItemStartAsks {...props} />);
  expect(await screen.findByRole('group', { name: /^Start Scope\?/ })).toBeVisible();
});

it("draws no row in the frame's place, and the frame opens its picks, whose Start relaunches the approved go", async () => {
  const frame = { ...createSavedStartOpeners(), live: true };
  const onStarted = vi.fn();
  const agent = { workItemId: ID, sessionId: 'session-1' };
  host.launch.mockResolvedValue({ ok: true, agent });
  render(<SavedStartFrameContext.Provider value={frame}><WorkItemStartAsks {...props} onStarted={onStarted} /></SavedStartFrameContext.Provider>);
  /* The saved Start mounts once its read lands: its Details wait in their holder, with no row beside them. */
  await waitFor(() => expect(document.querySelector('.factory-ask-details__holder')).not.toBeNull());
  expect(screen.queryByRole('group', { name: /^Start Scope\?/ })).toBeNull();
  expect(frame.open('start-1', 9)).toBe(false);
  await openSavedStart(frame);
  const details = within(await screen.findByRole('dialog'));
  const start = await details.findByRole('button', { name: 'Start' });
  await waitFor(() => expect(start).toBeEnabled());
  await userEvent.click(start);
  await waitFor(() => expect(host.launch).toHaveBeenCalledExactlyOnceWith('start-1', undefined,
    expect.objectContaining({ expectedOpenedSeq: 10 })));
  await waitFor(() => expect(onStarted).toHaveBeenCalledExactlyOnceWith(ID, agent));
});

/* In the frame's place, the Details' Start is the Draft's one Start, so it
   waits on the Inbox's stream as the frame's own Start does. */
it("keeps the Details' Start off while the stream is down, and turns it on once the stream is back", async () => {
  const openers = createSavedStartOpeners();
  const tree = (live: boolean) => <SavedStartFrameContext.Provider value={{ ...openers, live }}>
    <WorkItemStartAsks {...props} />
  </SavedStartFrameContext.Provider>;
  const { rerender } = render(tree(false));
  await waitFor(() => expect(document.querySelector('.factory-ask-details__holder')).not.toBeNull());
  await openSavedStart(openers);
  // A loaded runner can take past findBy's 1 s default to open the Details.
  const details = within(await screen.findByRole('dialog', {}, { timeout: 5000 }));
  const start = await details.findByRole('button', { name: 'Start' }, { timeout: 5000 });
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(start).toBeDisabled();
  await userEvent.click(start);
  expect(host.launch).not.toHaveBeenCalled();
  rerender(tree(true));
  await waitFor(() => expect(details.getByRole('button', { name: 'Start' })).toBeEnabled());
});
