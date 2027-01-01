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
  const dialog = await screen.findByRole('dialog', { name: 'Pause all agents?' });
  return within(dialog);
}

describe("Pause all's dialog", () => {
  it('says each working agent writes its note and pauses, the coordinator too, and offers Cancel, Stop with its caption, and Pause all', async () => {
    const dialog = await shown();
    expect(dialog.getByText('Each working agent, the coordinator included, stops its turn, writes a note on where it is, then pauses. '
      + 'Idle agents stop as they are. Open sign-offs stay in the Inbox. Resuming any agent brings the coordinator back first.')).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();
    expect(dialog.getByRole('button', { name: 'Stop' }))
      .toHaveAccessibleDescription('Stops every agent right away, without the notes. An agent that is already pausing finishes its note.');
    expect(dialog.getByRole('button', { name: 'Pause all' })).toBeVisible();
  });

  it('draws Stop as the danger button and Pause all as a neutral one', async () => {
    const dialog = await shown();
    expect(dialog.getByRole('button', { name: 'Stop' })).toHaveClass('danger');
    expect(dialog.getByRole('button', { name: 'Pause all' })).toHaveClass('default');
    expect(dialog.getByRole('button', { name: 'Pause all' })).not.toHaveClass('danger');
  });

  it('closes on Cancel and pauses or stops nothing', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it('closes on Escape and pauses or stops nothing', async () => {
    await shown();
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });

  it('gives Pause all the first focus', async () => {
    const dialog = await shown();
    await vi.waitFor(() => expect(dialog.getByRole('button', { name: 'Pause all' })).toHaveFocus());
  });

  it('stops every agent right away on Stop, once, and closes', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Stop' }));
    expect(launch.stopAllNow).toHaveBeenCalledOnce();
    expect(launch.stopAll).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('asks every agent to write its note and pause on Pause all, once, and closes', async () => {
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Pause all' }));
    expect(launch.stopAll).toHaveBeenCalledOnce();
    expect(launch.stopAllNow).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    ['refuses it', async () => false],
    ['cannot send it', async () => { throw new Error('IPC unavailable'); }],
  ])('stays open and names the request that failed, the pause or the stop, when desktop main %s', async (_case, answer) => {
    launch.stopAll.mockImplementationOnce(answer);
    launch.stopAllNow.mockImplementationOnce(answer);
    const dialog = await shown();
    await userEvent.click(dialog.getByRole('button', { name: 'Pause all' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(/^Cowork couldn’t pause the agents\. Try again\.$/);
    await userEvent.click(dialog.getByRole('button', { name: 'Stop' }));
    expect(dialog.getByRole('alert')).toHaveTextContent(/^Cowork couldn’t stop the agents\. Try again\.$/);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('sends one request until the first answers, however fast the clicks come', async () => {
    let answer: (accepted: boolean) => void = () => {};
    launch.stopAll.mockImplementationOnce(() => new Promise(done => { answer = done; }));
    const dialog = await shown();
    const pauseAll = dialog.getByRole('button', { name: 'Pause all' });
    await userEvent.click(pauseAll);
    expect(pauseAll).toBeDisabled();
    expect(dialog.getByRole('button', { name: 'Stop' })).toBeDisabled();
    await userEvent.click(pauseAll);
    expect(launch.stopAll).toHaveBeenCalledOnce();
    answer(true);
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(launch.stopAllNow).not.toHaveBeenCalled();
  });
});
