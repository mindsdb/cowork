import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StopAllDialog } from './StopAllDialog';

const launch = vi.hoisted(() => ({
  stopAll: vi.fn<() => Promise<boolean>>(async () => true),
  stopAllNow: vi.fn<() => Promise<boolean>>(async () => true),
}));
vi.mock('../../../platform/host', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/host')>(),
  factoryLaunch: { stopAll: launch.stopAll, stopAllNow: launch.stopAllNow },
}));

const onClose = vi.fn();

beforeEach(() => {
  launch.stopAll.mockImplementation(async () => true);
  launch.stopAllNow.mockImplementation(async () => true);
});
afterEach(() => { vi.resetAllMocks(); });

async function shown() {
  render(<StopAllDialog onClose={onClose} />);
  const dialog = await screen.findByRole('dialog', { name: 'Stop all agents?' });
  return within(dialog);
}

describe("Stop all's dialog", () => {
  it('says each agent writes its note and the coordinator stops too, and offers Cancel, Stop now with its caption, and Stop all', async () => {
    const dialog = await shown();
    expect(dialog.getByText('Each agent writes a note on where it is, then stops, and the coordinator stops too. '
      + 'Resuming any agent brings the coordinator back first.')).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Stop now' }))
      .toHaveAccessibleDescription('Stops every agent right away, without the notes.');
    expect(dialog.getByRole('button', { name: 'Stop all' })).toHaveClass('danger');
  });

  it('closes on Cancel and stops nothing', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it('closes on Escape and stops nothing', async () => {
    await shown();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it('gives Stop all, its main button, the first focus', async () => {
    const dialog = await shown();
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: 'Stop all' })).toHaveFocus());
  });

  it('stops every agent right away on Stop now, once, and closes', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Stop now' }));
    expect(launch.stopAllNow).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks every agent to write its note and stop on Stop all, once, and closes', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Stop all' }));
    expect(launch.stopAll).toHaveBeenCalledOnce();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('stays open with a failure line when desktop main refuses or cannot send the stop', async () => {
    launch.stopAll.mockResolvedValueOnce(false);
    launch.stopAllNow.mockRejectedValueOnce(new Error('IPC unavailable'));
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Stop all' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Cowork couldn’t stop the agents. Try again.');
    await userEvent.click(dialog.getByRole('button', { name: 'Stop now' }));
    expect(dialog.getByRole('alert')).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends one request until the first answers, however fast the clicks come', async () => {
    let answer: (accepted: boolean) => void = () => {};
    launch.stopAll.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    const dialog = await shown();
    const stopAll = dialog.getByRole('button', { name: 'Stop all' });
    await userEvent.click(stopAll);
    expect(stopAll).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Stop now' })).toBeDisabled();
    await userEvent.click(stopAll);
    expect(launch.stopAll).toHaveBeenCalledOnce();
    answer(true);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });
});
