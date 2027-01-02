import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuitAsk } from '../shared/factory-launch';

const launch = vi.hoisted(() => ({
  asks: new Set<(ask: QuitAsk) => void>(),
  closes: new Set<(id: string) => void>(),
  answerQuit: vi.fn<(id: string, quit: boolean) => Promise<void>>(async () => {}),
  quitAskShown: vi.fn<(id: string) => Promise<void>>(async () => {}),
}));
vi.mock('./platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('./platform/host')>(),
  factoryLaunch: {
    onQuitAsk: (listener: (ask: QuitAsk) => void) => {
      launch.asks.add(listener);
      return () => { launch.asks.delete(listener); };
    },
    onQuitAskClosed: (listener: (id: string) => void) => {
      launch.closes.add(listener);
      return () => { launch.closes.delete(listener); };
    },
    answerQuit: launch.answerQuit,
    quitAskShown: launch.quitAskShown,
  },
}));

import QuitConfirmHost from './QuitConfirmHost';

const ASK: QuitAsk = {
  id: 'quit-7',
  agents: [
    { flowAgent: 'build', name: 'build-12', workItemTitle: 'Fix invoice rounding', projectLabel: null },
    { flowAgent: 'review', name: 'review-12', workItemTitle: 'Add retry to the sync job', projectLabel: null },
    { flowAgent: 'coordinator', name: 'coord-engineering', workItemTitle: null, projectLabel: 'engineering' },
  ],
  stoppedCount: 0,
  kept: null,
};

function push(ask: QuitAsk) {
  act(() => { for (const listener of launch.asks) listener(ask); });
}

function withdraw(id: string) {
  act(() => { for (const listener of launch.closes) listener(id); });
}

beforeEach(() => {
  launch.asks.clear();
  launch.closes.clear();
  launch.answerQuit.mockClear();
  launch.quitAskShown.mockClear();
});

describe('QuitConfirmHost', () => {
  it('renders nothing until main asks', () => {
    const { container } = render(<QuitConfirmHost />);
    expect(container.textContent).toBe('');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("names each open agent by its kind with its work item, or the coordinator's project, and no harness, model or effort", async () => {
    render(<QuitConfirmHost />);
    push(ASK);
    const dialog = within(await screen.findByRole('dialog', { name: 'Quit Cowork?' }));
    expect(dialog.getByText('3 agents are open. They come back when you reopen Cowork.')).toBeVisible();
    const items = dialog.getAllByRole('listitem').map(item => item.textContent);
    expect(items).toEqual([
      'Build · Fix invoice rounding',
      'Review · Add retry to the sync job',
      'Coordinator · engineering',
    ]);
    expect(dialog.queryByText(/Claude Code|Opus|xhigh/)).toBeNull();
    expect(dialog.getByRole('list')).toHaveClass('list-disc', 'gap-[3px]', 'pl-[18px]', 'text-[13px]', 'text-ink');
  });

  it('says one agent in the singular', async () => {
    render(<QuitConfirmHost />);
    push({ id: 'quit-1', agents: [ASK.agents[0]], stoppedCount: 0, kept: null });
    expect(await screen.findByText('1 agent is open. It comes back when you reopen Cowork.')).toBeVisible();
  });

  it('counts the stopped agents below the ones that come back, in the singular and the plural', async () => {
    render(<QuitConfirmHost />);
    push({ ...ASK, stoppedCount: 1 });
    const dialog = within(await screen.findByRole('dialog', { name: 'Quit Cowork?' }));
    expect(dialog.getByText('3 agents are open. They come back when you reopen Cowork.')).toBeVisible();
    expect(dialog.getAllByRole('listitem')).toHaveLength(3);
    expect(dialog.getByText('1 paused or stopped agent stays as it is.')).toBeVisible();

    push({ ...ASK, id: 'quit-8', stoppedCount: 2 });
    expect(await dialog.findByText('2 paused or stopped agents stay as they are.')).toBeVisible();
  });

  it('promises no return when every agent is stopped', async () => {
    render(<QuitConfirmHost />);
    push({ id: 'quit-1', agents: [], stoppedCount: 2, kept: null });
    const dialog = within(await screen.findByRole('dialog', { name: 'Quit Cowork?' }));
    expect(dialog.getByText('2 paused or stopped agents stay as they are.')).toBeVisible();
    expect(dialog.queryByText(/come back/)).toBeNull();
    expect(dialog.queryByRole('list')).toBeNull();
  });

  it("counts what waits on the agents' pages after the quit, with only its non-zero parts, in the singular and the plural", async () => {
    render(<QuitConfirmHost />);
    push({ ...ASK, kept: { plans: 2, questions: 1, requests: 0 } });
    const dialog = within(await screen.findByRole('dialog', { name: 'Quit Cowork?' }));
    expect(dialog.getByText('2 plans and a question need you. They’ll wait on their agents’ pages.')).toBeVisible();

    push({ ...ASK, id: 'quit-8', kept: { plans: 0, questions: 0, requests: 1 } });
    expect(await dialog.findByText('A draft PR or Linear request needs you. It’ll wait on its agent’s page.')).toBeVisible();

    push({ ...ASK, id: 'quit-9', kept: { plans: 1, questions: 3, requests: 2 } });
    expect(await dialog.findByText(
      'A plan, 3 questions, and 2 draft PR or Linear requests need you. They’ll wait on their agents’ pages.')).toBeVisible();
  });

  it('shows no count line when main sends none', async () => {
    render(<QuitConfirmHost />);
    push(ASK);
    const dialog = within(await screen.findByRole('dialog', { name: 'Quit Cowork?' }));
    expect(dialog.queryByText(/needs? you/)).toBeNull();
  });

  it('tells main it drew the dialog, by the ask id, each time main pushes the ask', async () => {
    render(<QuitConfirmHost />);
    expect(launch.quitAskShown).not.toHaveBeenCalled();
    push(ASK);
    await screen.findByRole('dialog', { name: 'Quit Cowork?' });
    expect(launch.quitAskShown).toHaveBeenCalledExactlyOnceWith('quit-7');
    /* A second quit pushes the same ask again. */
    push({ ...ASK });
    expect(launch.quitAskShown).toHaveBeenCalledTimes(2);
    expect(launch.quitAskShown).toHaveBeenLastCalledWith('quit-7');
    expect(launch.answerQuit).not.toHaveBeenCalled();
  });

  it('focuses Quit, and answers the ask by its id with a yes', async () => {
    render(<QuitConfirmHost />);
    push(ASK);
    const quit = await screen.findByRole('button', { name: 'Quit' });
    await waitFor(() => expect(quit).toHaveFocus());
    await userEvent.click(quit);
    expect(launch.answerQuit).toHaveBeenCalledExactlyOnceWith('quit-7', true);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('answers no on Cancel and on the X', async () => {
    render(<QuitConfirmHost />);
    push(ASK);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(launch.answerQuit).toHaveBeenCalledExactlyOnceWith('quit-7', false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    push({ ...ASK, id: 'quit-8' });
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(launch.answerQuit).toHaveBeenLastCalledWith('quit-8', false);
    expect(launch.answerQuit).toHaveBeenCalledTimes(2);
  });

  it('closes the dialog when main withdraws its ask, as after the timeout, and keeps it for another id', async () => {
    render(<QuitConfirmHost />);
    push(ASK);
    expect(await screen.findByRole('dialog', { name: 'Quit Cowork?' })).toBeVisible();
    withdraw('quit-6');
    expect(screen.getByRole('dialog', { name: 'Quit Cowork?' })).toBeVisible();
    withdraw('quit-7');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(launch.answerQuit).not.toHaveBeenCalled();
  });

  it('stops listening when it unmounts', () => {
    const view = render(<QuitConfirmHost />);
    expect(launch.asks.size).toBe(1);
    expect(launch.closes.size).toBe(1);
    view.unmount();
    expect(launch.asks.size).toBe(0);
    expect(launch.closes.size).toBe(0);
  });
});
