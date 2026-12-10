import { useState } from 'react';
import { diagnostic } from '../../../shared/diagnostics';
import { host } from '../../platform/host';
import { BuildCouldNotStartScreen, NewerFactoryDataScreen } from './FactoryStartScreens';
import { useFactoryStartFailure } from './useFactoryStartFailure';

const LOGGER = 'renderer.factory';

async function reportFailure(action: () => Promise<void>, event: string): Promise<void> {
  try {
    await action();
  } catch (error) {
    diagnostic(LOGGER, 'WARNING', event, error);
  }
}

/* Takes over the window while desktop main publishes a factory start failure,
   and draws nothing otherwise. */
export default function FactoryStartGate() {
  const failure = useFactoryStartFailure();
  const [retrying, setRetrying] = useState(false);

  if (failure === null) return null;

  const quit = () => reportFailure(host.factoryStart.quit, 'factory_start_quit_failed');
  if (failure.kind === 'newer-commit') return <NewerFactoryDataScreen onQuit={quit} />;

  const tryAgain = async () => {
    setRetrying(true);
    await reportFailure(async () => {
      await host.restartServer();
      /* The page under the gate loaded while the service was down, and an
         older shell stops reporting the service's state SERVER_START_CAP_MS +
         60 s after the page mounts. So a start that now runs reaches the page
         through a reload, as App.tsx does after an ownership change. A start
         that failed again keeps the window, and the gate shows the new
         failure. */
      if ((await host.serverInfo()).running) window.location.reload();
    }, 'factory_start_retry_failed');
    setRetrying(false);
  };
  return (
    <BuildCouldNotStartScreen
      exitMessage={failure.exitMessage}
      retrying={retrying}
      onShowLog={() => reportFailure(host.factoryStart.showServerLog, 'factory_start_show_log_failed')}
      onQuit={quit}
      onTryAgain={tryAgain}
    />
  );
}
