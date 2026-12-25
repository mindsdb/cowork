import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FactoryNotificationTarget } from '../../../../shared/factory-notifications';
import { useTranslation } from '../../../lib/i18n';
import { factoryNotifications } from '../../../platform/host';

// Subscribe before reading. Main keeps a click until this window acknowledges
// it, including when the sidecar or window is still starting.
export function useNotificationClicks(enabled: boolean, store: string, open: (target: FactoryNotificationTarget) => void) {
  const { i18n } = useTranslation('factory');
  const [failedStore, setFailedStore] = useState<string | null>(null);
  const current = useRef({ open, store, enabled });
  useLayoutEffect(() => { current.current = { open, store, enabled }; }, [open, store, enabled]);
  const handled = useRef<number | undefined>(undefined);
  useEffect(() => {
    const bridge = factoryNotifications;
    if (!enabled || store === 'signed-out' || !bridge) return;
    let active = true;
    let request = 0;
    async function read() {
      const serial = ++request;
      try {
        const result = await bridge!.status(i18n.language, handled.current);
        if (!active || serial !== request || current.current.store !== store || !current.current.enabled) return;
        setFailedStore(result.unavailable ? store : null);
        if (result.click && handled.current !== result.click.id) {
          handled.current = result.click.id;
          current.current.open(result.click.target);
          void read();
        }
      } catch { /* The main window may have been replaced during the read. */ }
    }
    const unsubscribe = bridge.onChange(() => { void read(); });
    void read();
    return () => { active = false; unsubscribe(); };
  }, [enabled, store, i18n.language]);
  return enabled && failedStore === store;
}
