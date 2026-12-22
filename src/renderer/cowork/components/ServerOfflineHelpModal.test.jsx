import { beforeEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

/* The backend help modal for a backend that would not open its local data
   store: the reason, and the actions a person can take from here. */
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
vi.mock('../../platform/host', () => hostMock);

import ServerOfflineHelpModal from './ServerOfflineHelpModal';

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
const unstampedStore = () => failedStart({
  lastError: 'The backend exited while starting up (code 3) after 0.4s. cowork-server: [data_store_unstamped] the store has no version record',
  lastErrorKind: 'data-store',
  lastExitCode: 3,
  dataStoreRefusal: 'data_store_unstamped',
  dataStorePath: '/Users/someone/.cowork/cowork.db',
});

beforeEach(() => {
  host.serverDiagnostics.mockReset().mockResolvedValue(unstampedStore());
  host.canRecoverDataStore.mockReset().mockReturnValue(true);
  host.dataStoreStartFresh.mockReset().mockResolvedValue({ ok: true, setAside: 'cowork.db.set-aside-20261217T101509Z' });
  host.dataStoreUpgrade.mockReset().mockResolvedValue({ running: true });
});

describe('ServerOfflineHelpModal with a data store the backend would not open', () => {
  it('says the local data could not be opened, why, and what can be done', async () => {
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    expect(await screen.findByText("Cowork couldn't open your local data.")).toBeInTheDocument();
    expect(screen.getByText(/has no version record, so Cowork can't tell which updates it needs/)).toBeInTheDocument();
    expect(screen.getByText('/Users/someone/.cowork/cowork.db')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Back up and start fresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upgrade this data' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quit' })).toBeInTheDocument();
  });

  it('puts the reason and the actions above the log, which is long', async () => {
    host.serverDiagnostics.mockResolvedValue({ ...unstampedStore(), recentLog: 'a line the server printed' });
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    const log = await screen.findByText('a line the server printed');
    const isAboveTheLog = (node) => Boolean(node.compareDocumentPosition(log) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(isAboveTheLog(screen.getByText("Cowork couldn't open your local data."))).toBe(true);
    expect(isAboveTheLog(screen.getByRole('button', { name: 'Upgrade this data' }))).toBe(true);
  });

  it('keeps the explanation of any other failed start below the log', async () => {
    host.serverDiagnostics.mockResolvedValue(failedStart({ recentLog: 'a line the server printed' }));
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    const log = await screen.findByText('a line the server printed');
    const headline = screen.getByText('The backend started and then exited before it finished booting.');
    expect(Boolean(log.compareDocumentPosition(headline) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it('tells the app the backend runs once an action started it', async () => {
    const onStart = vi.fn();
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={onStart} onStop={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Upgrade this data' }));

    await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    expect(host.dataStoreUpgrade).toHaveBeenCalledOnce();
  });

  it('shows the reason and the data file, and no action, on a shell without them', async () => {
    host.canRecoverDataStore.mockReturnValue(false);
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    expect(await screen.findByText("Cowork couldn't open your local data.")).toBeInTheDocument();
    expect(screen.getByText('/Users/someone/.cowork/cowork.db')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back up and start fresh' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Quit' })).toBeNull();
  });

  it('offers no data-store action for any other failed start', async () => {
    host.serverDiagnostics.mockResolvedValue(failedStart());
    render(<ServerOfflineHelpModal open onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    expect(await screen.findByText('The backend started and then exited before it finished booting.')).toBeInTheDocument();
    expect(screen.queryByTestId('data-store-failure-panel')).toBeNull();
  });

  it('offers no data-store action while the backend runs', async () => {
    render(<ServerOfflineHelpModal open serverOnline onClose={() => {}} onStart={() => {}} onStop={() => {}} />);

    await screen.findByText('26866');
    expect(screen.queryByTestId('data-store-failure-panel')).toBeNull();
  });
});
