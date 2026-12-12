import { useEffect, useState } from 'react';
import { diagnostic } from '../../../shared/diagnostics';
import type { FactoryStartFailure } from '../../../shared/factory-start';
import { host } from '../../platform/host';

const LOGGER = 'renderer.factory';

/*
 * The factory start failure desktop main publishes, or null while there is
 * none. It reads the failure on mount, because the start can fail before the
 * window subscribes, and follows every change after that. FactoryStartGate
 * draws the failure, and useBootDecisions holds its offline watchdog while one
 * is published, since the gate already covers the failed start.
 */
export function useFactoryStartFailure(): FactoryStartFailure | null {
  const [failure, setFailure] = useState<FactoryStartFailure | null>(null);

  useEffect(() => {
    let active = true;
    /* A change pushed while the read is in flight is newer than its answer. */
    let pushed = false;
    const unsubscribe = host.factoryStart.onStateChange((state) => {
      pushed = true;
      if (active) setFailure(state);
    });
    void (async () => {
      try {
        const current = await host.factoryStart.getState();
        if (active && !pushed) setFailure(current);
      } catch (error) {
        diagnostic(LOGGER, 'WARNING', 'factory_start_state_read_failed', error);
      }
    })();
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  return failure;
}
