import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SERVER_REFUSAL_PREFIX } from '../../../shared/server-launch';
import { BuildCouldNotStartScreen, NewerFactoryDataScreen } from './FactoryStartScreens';

const EXITED = 'The backend exited while starting up (code 1) after 2.1s.';
const REFUSAL = 'factory migration 0043 failed: OperationalError';
/* The text desktop main reports: the exit, then the sidecar's refusal line. */
const EXIT_MESSAGE = `${EXITED} ${SERVER_REFUSAL_PREFIX}${REFUSAL}`;

function renderCouldNotStart(retrying = false) {
  const actions = { onShowLog: vi.fn(), onQuit: vi.fn(), onTryAgain: vi.fn() };
  render(<BuildCouldNotStartScreen exitMessage={EXIT_MESSAGE} retrying={retrying} {...actions} />);
  return actions;
}

describe('the screen for a build that could not start', () => {
  it('says what happened, that the work is safe, and what to run if it fails again', async () => {
    renderCouldNotStart();
    const dialog = await screen.findByRole('dialog', { name: "Cowork couldn't start this build" });

    expect(within(dialog).getByText(`Cowork's service didn't start: ${EXITED} ${REFUSAL}`)).toBeInTheDocument();
    expect(within(dialog).getByText('Your work items and agents are safe on this computer.')).toBeInTheDocument();
    expect(within(dialog).getByText(
      'If it fails again, check out the previous factory-m0 commit, then run make dev again.',
    )).toBeInTheDocument();
  });

  it("shows the refusal line without the sidecar's prefix", async () => {
    renderCouldNotStart();
    const dialog = await screen.findByRole('dialog');

    expect(dialog).toHaveTextContent(REFUSAL);
    expect(dialog).not.toHaveTextContent(SERVER_REFUSAL_PREFIX.trim());
  });

  it('offers Show the log, Quit and Try again, with Try again as the primary action', async () => {
    const actions = renderCouldNotStart();
    const dialog = await screen.findByRole('dialog');

    const buttons = within(dialog).getAllByRole('button');
    expect(buttons.map((button) => button.textContent)).toEqual(['Show the log', 'Quit', 'Try again']);
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toHaveClass('primary');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Show the log' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Quit' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(actions.onShowLog).toHaveBeenCalledOnce();
    expect(actions.onQuit).toHaveBeenCalledOnce();
    expect(actions.onTryAgain).toHaveBeenCalledOnce();
  });

  it('holds Try again while one is in flight, and keeps Quit open', async () => {
    renderCouldNotStart(true);
    const dialog = await screen.findByRole('dialog');

    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Quit' })).toBeEnabled();
  });

  it('cannot be dismissed with Escape', async () => {
    renderCouldNotStart();
    await screen.findByRole('dialog');
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('the screen for data from a newer factory build', () => {
  it('says why this build stops and offers only Quit', async () => {
    const onQuit = vi.fn();
    render(<NewerFactoryDataScreen onQuit={onQuit} />);
    const dialog = await screen.findByRole('dialog', { name: 'This data is from a newer factory-m0 commit' });

    expect(within(dialog).getByText(
      "A newer build changed this computer's factory data, and this build can't read it. "
      + 'Update your checkout to the newest factory-m0 commit, then run make dev again.',
    )).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button').map((button) => button.textContent)).toEqual(['Quit']);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Quit' }));
    expect(onQuit).toHaveBeenCalledOnce();
  });
});
