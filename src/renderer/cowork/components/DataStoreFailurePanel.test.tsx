import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { DataStoreStartFreshResult, DataStoreUpgradeResult } from '../../../shared/data-store-recovery';

/* What a person can do after the backend would not open its local data store:
   the buttons each refusal offers, a shell that has no such actions, and what
   a finished or a failed action leaves on screen. */
const hostMock = vi.hoisted(() => ({
  canRecoverDataStore: vi.fn(() => true),
  dataStoreStartFresh: vi.fn(),
  dataStoreUpgrade: vi.fn(),
  quitApp: vi.fn(async () => {}),
}));
vi.mock('../../platform/host', () => ({ host: hostMock }));

import DataStoreFailurePanel from './DataStoreFailurePanel';

const STORE = '/Users/someone/.cowork/orgs/org-a/cowork.db';
const SET_ASIDE = 'cowork.db.set-aside-20261217T101509Z';

const startFresh = () => screen.getByRole('button', { name: 'Back up and start fresh' });
const upgrade = () => screen.getByRole('button', { name: 'Upgrade this data' });
const quit = () => screen.getByRole('button', { name: 'Quit' });
const buttonNames = () => screen.queryAllByRole('button').map((button) => button.textContent);

/* A promise the test settles by hand, to look at the panel mid-action. */
function pending<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => { settle = resolve; });
  return { promise, settle };
}

beforeEach(() => {
  hostMock.canRecoverDataStore.mockReset().mockReturnValue(true);
  hostMock.dataStoreStartFresh.mockReset().mockResolvedValue({ ok: true, setAside: SET_ASIDE } satisfies DataStoreStartFreshResult);
  hostMock.dataStoreUpgrade.mockReset().mockResolvedValue({ running: true, port: 26866 } satisfies DataStoreUpgradeResult);
  hostMock.quitApp.mockClear();
});

describe('DataStoreFailurePanel', () => {
  describe('the actions each refusal offers', () => {
    it('offers starting fresh, the upgrade and quitting for a store with no version record', () => {
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={() => {}} />);

      expect(buttonNames()).toEqual(['Back up and start fresh', 'Upgrade this data', 'Quit']);
    });

    it.each(['data_store_newer', 'data_store_migration_failed'] as const)('offers starting fresh and quitting, and no upgrade, for %s', (refusal) => {
      render(<DataStoreFailurePanel refusal={refusal} storePath={STORE} onStarted={() => {}} />);

      expect(buttonNames()).toEqual(['Back up and start fresh', 'Quit']);
      expect(screen.queryByText(/Upgrade this data:/)).not.toBeInTheDocument();
    });

    it('says what each action does, and ties that sentence to its button', () => {
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={() => {}} />);

      expect(startFresh()).toHaveAccessibleDescription(/your current data file stays on disk under a new name/);
      expect(upgrade()).toHaveAccessibleDescription(/If the update fails, Cowork puts the file back as it was/);
      expect(screen.getByRole('group', { name: 'What you can do' })).toContainElement(quit());
    });

    it('shows where the data file is', () => {
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={() => {}} />);

      expect(screen.getByText(STORE)).toBeInTheDocument();
    });
  });

  describe('on a shell with no data-store actions', () => {
    beforeEach(() => { hostMock.canRecoverDataStore.mockReturnValue(false); });

    it('shows the data file and no button', () => {
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={() => {}} />);

      expect(screen.queryAllByRole('button')).toEqual([]);
      expect(screen.getByText(STORE)).toBeInTheDocument();
      expect(screen.getByText(/Install the latest Cowork app/)).toBeInTheDocument();
      expect(screen.queryByText(/Back up and start fresh/)).not.toBeInTheDocument();
    });

    it('names the file when the shell does not report its path', () => {
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={null} onStarted={() => {}} />);

      expect(screen.getByText(/the file cowork\.db in the Cowork data folder/)).toBeInTheDocument();
    });
  });

  describe('an action that brings a server up', () => {
    it('sets the store aside, then tells the surface a server started', async () => {
      const onStarted = vi.fn();
      const onSettled = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={onStarted} onSettled={onSettled} />);

      fireEvent.click(startFresh());

      await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
      expect(hostMock.dataStoreStartFresh).toHaveBeenCalledOnce();
      expect(hostMock.dataStoreUpgrade).not.toHaveBeenCalled();
      expect(onSettled).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('upgrades the store, then tells the surface a server started', async () => {
      const onStarted = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={onStarted} />);

      fireEvent.click(upgrade());

      await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
      expect(hostMock.dataStoreUpgrade).toHaveBeenCalledOnce();
      expect(hostMock.dataStoreStartFresh).not.toHaveBeenCalled();
    });

    it('disables every button while the action runs, and starts no second one', async () => {
      const running = pending<DataStoreStartFreshResult>();
      hostMock.dataStoreStartFresh.mockReturnValue(running.promise);
      const onStarted = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={onStarted} />);

      fireEvent.click(startFresh());

      const busy = await screen.findByRole('button', { name: 'Backing up…' });
      expect(busy).toBeDisabled();
      expect(upgrade()).toBeDisabled();
      expect(quit()).toBeDisabled();
      fireEvent.click(busy);
      fireEvent.click(upgrade());
      expect(hostMock.dataStoreStartFresh).toHaveBeenCalledOnce();
      expect(hostMock.dataStoreUpgrade).not.toHaveBeenCalled();

      running.settle({ ok: true, setAside: SET_ASIDE });
      await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
      expect(startFresh()).toBeEnabled();
    });
  });

  describe('an action that fails', () => {
    it('says nothing changed when the store could not be set aside, and leaves the buttons usable', async () => {
      hostMock.dataStoreStartFresh.mockResolvedValue({ ok: false, reason: 'rename-failed', detail: 'EPERM: operation not permitted, rename' });
      const onStarted = vi.fn();
      const onSettled = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={onStarted} onSettled={onSettled} />);

      fireEvent.click(startFresh());

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("Cowork couldn't move the data file aside, so nothing was changed.");
      expect(alert).toHaveTextContent('EPERM: operation not permitted, rename');
      expect(onStarted).not.toHaveBeenCalled();
      expect(onSettled).toHaveBeenCalledOnce();
      expect(startFresh()).toBeEnabled();
      expect(upgrade()).toBeEnabled();
      expect(quit()).toBeEnabled();
    });

    it.each([
      ['not-a-data-store-failure', "The last start didn't stop on your local data"],
      ['server-active', 'The backend is running or starting'],
      ['store-missing', "Cowork couldn't find the data file"],
      ['no-store-file', "Cowork couldn't find the data file"],
      ['not-regular-file', "is a link, a folder or another user's file"],
      ['not-owned', "is a link, a folder or another user's file"],
      ['target-exists', "A file already has the backup's name"],
      ['inspect-failed', "Cowork couldn't move the data file aside"],
      ['rename-incomplete', "couldn't put them back"],
    ] as const)('explains the refusal %s', async (reason, sentence) => {
      hostMock.dataStoreStartFresh.mockResolvedValue({ ok: false, reason });
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={() => {}} />);

      fireEvent.click(startFresh());

      expect(await screen.findByRole('alert')).toHaveTextContent(sentence);
    });

    it('names the set-aside file when the start after it failed, and keeps that line on screen', async () => {
      hostMock.dataStoreStartFresh.mockResolvedValue({ ok: false, reason: 'start-failed', setAside: SET_ASIDE, detail: 'The backend did not answer within 180s.' });
      const onStarted = vi.fn();
      const onSettled = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={onStarted} onSettled={onSettled} />);

      fireEvent.click(startFresh());

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(`Your data file is now named ${SET_ASIDE}, but the backend still didn't start.`);
      expect(alert).toHaveTextContent('The backend did not answer within 180s.');
      expect(onStarted).not.toHaveBeenCalled();
      // A new reading of the diagnostics would replace the panel, and the name with it.
      expect(onSettled).not.toHaveBeenCalled();
    });

    it('shows why the upgrade did not start a server, and lets the surface read the new failure', async () => {
      hostMock.dataStoreUpgrade.mockResolvedValue({ running: false, error: 'cowork-server: [data_store_migration_failed] the update failed' });
      const onStarted = vi.fn();
      const onSettled = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} onStarted={onStarted} onSettled={onSettled} />);

      fireEvent.click(upgrade());

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("The upgrade didn't finish, and the backend didn't start.");
      expect(alert).toHaveTextContent('[data_store_migration_failed] the update failed');
      expect(onStarted).not.toHaveBeenCalled();
      expect(onSettled).toHaveBeenCalledOnce();
      expect(upgrade()).toBeEnabled();
    });

    it('reports a call that threw, and leaves the buttons usable', async () => {
      hostMock.dataStoreStartFresh.mockRejectedValue(new Error('the window lost its bridge'));
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={() => {}} />);

      fireEvent.click(startFresh());

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent("Cowork can't tell whether anything changed");
      expect(alert).toHaveTextContent('the window lost its bridge');
      expect(startFresh()).toBeEnabled();
    });

    it('clears the last failure when another action starts', async () => {
      hostMock.dataStoreStartFresh.mockResolvedValueOnce({ ok: false, reason: 'target-exists' });
      const onStarted = vi.fn();
      render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={onStarted} />);
      fireEvent.click(startFresh());
      await screen.findByRole('alert');

      fireEvent.click(startFresh());

      await waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('quits the app, and starts nothing', async () => {
    const onStarted = vi.fn();
    render(<DataStoreFailurePanel refusal="data_store_newer" storePath={STORE} onStarted={onStarted} />);

    fireEvent.click(quit());

    await waitFor(() => expect(hostMock.quitApp).toHaveBeenCalledOnce());
    expect(hostMock.dataStoreStartFresh).not.toHaveBeenCalled();
    expect(onStarted).not.toHaveBeenCalled();
  });

  it('starts no action while the surface is busy with the server', () => {
    render(<DataStoreFailurePanel refusal="data_store_unstamped" storePath={STORE} disabled onStarted={() => {}} />);

    const panel = within(screen.getByTestId('data-store-failure-panel'));
    for (const button of panel.getAllByRole('button')) expect(button).toBeDisabled();
    fireEvent.click(startFresh());
    expect(hostMock.dataStoreStartFresh).not.toHaveBeenCalled();
  });
});
