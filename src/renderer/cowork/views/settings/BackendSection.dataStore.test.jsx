import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/* The Backend settings section for a backend that would not open its local
   data store: the reason, and the actions a person can take from here. */
const hostMock = vi.hoisted(() => ({
  host: {
    isWeb: false,
    isElectron: true,
    serverDiagnostics: vi.fn(),
    canRecoverDataStore: vi.fn(() => true),
    dataStoreStartFresh: vi.fn(),
    dataStoreUpgrade: vi.fn(),
    quitApp: vi.fn(async () => {}),
  },
}));
vi.mock('../../../platform/host', () => hostMock);

import BackendSection from './BackendSection';

const { host } = hostMock;

/* Main's diagnostics after a start that failed, as platform/host returns them. */
const failedStart = (over = {}) => ({
  running: false,
  starting: false,
  port: 26866,
  lastError: 'The backend exited while starting up (code 1) after 2.0s.',
  lastErrorKind: 'exited',
  portHolderPid: null,
  lastExitCode: 1,
  lastStartAt: 1_800_000_000_000,
  recentLog: '',
  lastStopIntentional: false,
  dataStoreRefusal: null,
  dataStorePath: null,
  ...over,
});
const newerStore = () => failedStart({
  lastError: 'The backend exited while starting up (code 3) after 0.4s. cowork-server: [data_store_newer] a newer app wrote this store',
  lastErrorKind: 'data-store',
  lastExitCode: 3,
  dataStoreRefusal: 'data_store_newer',
  dataStorePath: '/Users/someone/.cowork/cowork.db',
});

beforeEach(() => {
  host.serverDiagnostics.mockReset().mockResolvedValue(newerStore());
  host.canRecoverDataStore.mockReset().mockReturnValue(true);
  host.dataStoreStartFresh.mockReset().mockResolvedValue({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' });
  host.dataStoreUpgrade.mockReset().mockResolvedValue({ running: true });
});

describe('BackendSection with a data store the backend would not open', () => {
  it('says the local data could not be opened, why, and what can be done', async () => {
    render(<BackendSection onStartServer={() => {}} onStopServer={() => {}} />);

    expect(await screen.findByText("Cowork couldn't open your local data.")).toBeInTheDocument();
    expect(screen.getByText('A newer version of Cowork wrote the data on this computer. Update Cowork to open it.')).toBeInTheDocument();
    expect(screen.getByText('/Users/someone/.cowork/cowork.db')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up and start fresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quit' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upgrade this data' })).toBeNull();
  });

  it('tells the app the backend runs once an action started it', async () => {
    const onStartServer = vi.fn();
    render(<BackendSection onStartServer={onStartServer} onStopServer={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Back up and start fresh' }));

    await waitFor(() => expect(onStartServer).toHaveBeenCalledOnce());
    expect(host.dataStoreStartFresh).toHaveBeenCalledOnce();
  });

  it('offers no data-store action for any other failed start', async () => {
    host.serverDiagnostics.mockResolvedValue(failedStart());
    render(<BackendSection onStartServer={() => {}} onStopServer={() => {}} />);

    expect(await screen.findByText('The backend started and then exited before it finished booting.')).toBeInTheDocument();
    expect(screen.queryByTestId('data-store-failure-panel')).toBeNull();
  });

  it('offers no data-store action while the backend runs', async () => {
    render(<BackendSection serverOnline onStartServer={() => {}} onStopServer={() => {}} />);

    await waitFor(() => expect(host.serverDiagnostics).toHaveBeenCalled());
    await screen.findByText('26866');
    expect(screen.queryByTestId('data-store-failure-panel')).toBeNull();
  });
});
