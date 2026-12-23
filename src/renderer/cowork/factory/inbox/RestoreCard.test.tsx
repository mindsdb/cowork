import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RestoreCard as RestoreCardData } from '../../../../shared/factory-launch';

const requestResume = vi.hoisted(() => vi.fn<(id: string, options: { origin: string }) => Promise<boolean>>());
vi.mock('../resume/AgentResume', () => ({ useAgentResume: () => ({ requestResume, popover: null, pending: false }) }));
const launch = vi.hoisted(() => ({
  restoreCard: vi.fn<() => Promise<RestoreCardData | null>>(),
  dismissRestoreCard: vi.fn<() => Promise<void>>(async () => {}),
  cards: new Set<(card: RestoreCardData | null) => void>(),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: {
    restoreCard: launch.restoreCard,
    dismissRestoreCard: launch.dismissRestoreCard,
    onRestoreCard: (listener: (card: RestoreCardData | null) => void) => {
      launch.cards.add(listener);
      return () => { launch.cards.delete(listener); };
    },
  },
}));

import { onFactoryAgentPageSelection } from '../agent/agentPage';
import { RestoreCard, type RestoreNoticeAgent } from './RestoreCard';

function closedAt(hours: number, minutes: number): string {
  const day = new Date();
  day.setHours(hours, minutes, 0, 0);
  return day.toISOString();
}

const CARD: RestoreCardData = {
  closedAt: closedAt(21, 41),
  agentCount: 3,
  agents: [
    { sessionId: 's1', name: 'build-12', flowAgent: 'build', workItemTitle: 'Fix invoice rounding', projectLabel: null, back: 'back' },
    { sessionId: 's2', name: 'review-12', flowAgent: 'review', workItemTitle: 'Add retry to the sync job', projectLabel: null, back: 'back_idle' },
    { sessionId: 's3', name: 'coord-engineering', flowAgent: 'coordinator', workItemTitle: null, projectLabel: 'engineering', back: 'not_back' },
  ],
};

const LISTED: RestoreNoticeAgent = {
  name: 'build-12', flowAgent: 'build', workItemTitle: 'Fix invoice rounding', projectLabel: null, projectId: 'p', state: 'idle',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  requestResume.mockReset().mockResolvedValue(true);
  launch.restoreCard.mockReset().mockResolvedValue(null);
  launch.dismissRestoreCard.mockClear();
  launch.cards.clear();
});

describe('RestoreCard', () => {
  it('draws nothing while main holds no card', async () => {
    const { container } = render(<RestoreCard />);
    await act(async () => {});
    expect(launch.restoreCard).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('says when Cowork closed and how many agents were open, in the plural and the singular', async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    const view = render(<RestoreCard />);
    expect(await screen.findByText(/^Cowork closed unexpectedly today, 9:41\sPM\. 3 agents were open\.$/)).toBeVisible();
    view.unmount();

    launch.restoreCard.mockResolvedValue({ ...CARD, agentCount: 1, agents: [CARD.agents[0]] });
    render(<RestoreCard />);
    expect(await screen.findByText(/^Cowork closed unexpectedly today, 9:41\sPM\. 1 agent was open\.$/)).toBeVisible();
  });

  it("names each agent by its kind with its work item or the coordinator's project, and marks the ones that came back", async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    render(<RestoreCard noticeAgent={() => LISTED} />);
    const rows = await screen.findAllByRole('listitem');
    expect(rows.map(row => row.textContent)).toEqual([
      'Build· Fix invoice roundingBack',
      'Review· Add retry to the sync jobBack, idle',
      'Coordinator· engineering',
    ]);
    expect(within(rows[2]).queryByText(/Back/)).toBeNull();
  });

  it('offers Continue for the restored interrupted step only and consumes its offer after a successful click', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: CARD.agents.map(agent => ({ ...agent, interrupted: true })) });
    render(<RestoreCard noticeAgent={() => ({ ...LISTED, state: 'interrupted', canResume: true })} />);
    const button = await screen.findByRole('button', { name: 'Continue' });
    expect(screen.getByText('It was in the middle of a step. Continue?')).toBeVisible();
    expect(requestResume).not.toHaveBeenCalled();
    requestResume.mockResolvedValueOnce(false);
    await userEvent.click(button);
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    await userEvent.click(button);
    expect(requestResume).toHaveBeenCalledWith('s1', { origin: 'restore', anchor: button });
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    expect(screen.getByText('Back')).toBeVisible();
  });

  it('removes the persisted offer once the current snapshot shows that the interrupted turn resumed elsewhere', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], interrupted: true }] });
    render(<RestoreCard noticeAgent={() => ({
      name: 'build-12', flowAgent: 'build', workItemTitle: 'Fix invoice rounding', projectLabel: null, projectId: 'p', state: 'working',
    })} />);
    expect(await screen.findByText('Back')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
  });

  /* A restored agent whose quit cut its step reads Idle with line
     `interrupted_step`, and its Continue stays; an Idle row with another
     line resumed its turn elsewhere. */
  it.each([
    ['interrupted_step', true],
    [null, false],
  ] as const)('keeps Continue for a listed Idle row with line %s: %s', async (lineCode, offered) => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], interrupted: true }] });
    render(<RestoreCard noticeAgent={() => ({
      ...LISTED, lineCode, canResume: true,
    })} />);
    expect(await screen.findByText('Build')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Continue' }) !== null).toBe(offered);
  });

  it('waits for a newer launch and then for the agent, even on a second try', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], previousLaunchSeq: 7, interrupted: true }] });
    const view = render(<RestoreCard />);
    const row = await screen.findByRole('listitem');
    const update = (fields: Partial<RestoreNoticeAgent>) => view.rerender(<RestoreCard noticeAgent={() => ({ ...LISTED, ...fields })} />);
    expect(row).toHaveTextContent('Checking…');
    expect(row).not.toHaveTextContent(/Back|Continue/);
    update({ launchSeq: 7, lineCode: 'interrupted_step', canResume: true });
    expect(row).toHaveTextContent('Checking…');
    update({ launchSeq: 8, state: 'starting' });
    expect(row).not.toHaveTextContent(/Back|Continue/);
    const open = vi.fn();
    const unsubscribe = onFactoryAgentPageSelection(open);
    try {
      await userEvent.click(screen.getByRole('button', { name: 'Open Terminal' }));
      expect(open).toHaveBeenCalledExactlyOnceWith('s1', true);
    } finally { unsubscribe(); }
    update({ launchSeq: 8, state: 'stopped', lineCode: 'not_back', canResume: true });
    expect(row).toHaveTextContent('Couldn’t come back');
    update({ launchSeq: 9, state: 'starting' });
    expect(row).toHaveTextContent('Starting…');
    expect(row).not.toHaveTextContent(/Back|Continue|Resume/);
    update({ launchSeq: 9, state: 'idle', lineCode: 'interrupted_step', canResume: true });
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
    update({ launchSeq: 9, state: 'working' });
    expect(row).toHaveTextContent('Back');
    update({ launchSeq: 9, state: null });
    expect(row).not.toHaveTextContent(/Back|Continue/);
  });

  it('follows a Codex restore that failed before spawning through a refused Resume and a successful one', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], previousLaunchSeq: 7, back: 'not_back' }] });
    const view = render(<RestoreCard />);
    const row = await screen.findByRole('listitem');
    const update = (fields: Partial<RestoreNoticeAgent>) => view.rerender(<RestoreCard noticeAgent={() => ({ ...LISTED, ...fields })} />);
    update({ launchSeq: 7, state: 'working' });
    expect(row).toHaveTextContent('Checking…');
    for (const launchSeq of [8, 9]) {
      update({ launchSeq, state: 'stopped', lineCode: 'not_back', canResume: true });
      await userEvent.click(screen.getByRole('button', { name: 'Resume Build' }));
      update({ launchSeq: launchSeq + 1, state: 'starting' });
      expect(row).toHaveTextContent('Starting…');
      expect(row).not.toHaveTextContent(/Back|Continue|Resume/);
    }
    update({ launchSeq: 10, state: 'idle' });
    expect(row).toHaveTextContent('Back');
    expect(requestResume).toHaveBeenCalledTimes(2);
  });

  it('keeps the refusal but removes Resume when the agent loses its records', async () => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [CARD.agents[0]] });
    const listed = (canResume: boolean): RestoreNoticeAgent => ({ ...LISTED, state: 'stopped', lineCode: 'not_back', canResume });
    const view = render(<RestoreCard noticeAgent={() => listed(true)} />);
    expect(await screen.findByRole('button', { name: 'Resume Build' })).toBeEnabled();
    view.rerender(<RestoreCard noticeAgent={() => listed(false)} />);
    expect(screen.getByText('Couldn’t come back')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
  });

  /* The card is saved as the processes start, so it holds `back` for an agent
     whose process then exited, and `interrupted` when its step was cut. */
  it.each(['back', 'back_idle', 'not_back'] as const)('says a listed agent that never came back couldn’t, with Resume and no Continue (card: %s)', async (back) => {
    launch.restoreCard.mockResolvedValue({ ...CARD, agents: [{ ...CARD.agents[0], back, interrupted: true }] });
    const listed = (state: 'stopped' | 'idle', lineCode: 'not_back' | null) => () => ({
      ...LISTED, state, lineCode, canResume: state === 'stopped',
    });
    const view = render(<RestoreCard noticeAgent={listed('stopped', 'not_back')} />);
    const button = await screen.findByRole('button', { name: 'Resume Build' });
    expect(screen.getByRole('listitem').textContent).toBe('Build· Fix invoice roundingCouldn’t come backResume');
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull();
    await userEvent.click(button);
    expect(requestResume).toHaveBeenCalledWith('s1', { origin: 'agents', anchor: button, agentName: 'Build' });
    expect(screen.getByRole('button', { name: 'Resume Build' })).toBeEnabled();

    view.rerender(<RestoreCard noticeAgent={listed('idle', null)} />);
    expect(screen.queryByText(/Couldn’t come back/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume Build' })).toBeNull();
  });

  it('hides on Dismiss and tells main, which changes no agent', async () => {
    launch.restoreCard.mockResolvedValue(CARD);
    const { container } = render(<RestoreCard />);
    await userEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    expect(launch.dismissRestoreCard).toHaveBeenCalledTimes(1);
    expect(container.textContent).toBe('');
  });

  it('follows a card main pushes, and keeps a pushed card over a read that answers after it', async () => {
    const read = deferred<RestoreCardData | null>();
    launch.restoreCard.mockReturnValue(read.promise);
    const { container } = render(<RestoreCard />);
    act(() => { for (const listener of launch.cards) listener(CARD); });
    expect(screen.getByText(/3 agents were open/)).toBeVisible();
    await act(async () => { read.resolve(null); await read.promise; });
    expect(screen.getByText(/3 agents were open/)).toBeVisible();

    act(() => { for (const listener of launch.cards) listener(null); });
    expect(container.textContent).toBe('');
  });

  it('stops listening when it unmounts', () => {
    const view = render(<RestoreCard />);
    expect(launch.cards.size).toBe(1);
    view.unmount();
    expect(launch.cards.size).toBe(0);
  });
});
