import { useEffect, useState } from 'react';
import type { FactoryCliVersions } from '../../../shared/factory-cli';
import { host } from '../../platform/host';

/** Read once per opening of Health or the harness menu. An unavailable bridge
 * or a failed lookup gives no evidence that a CLI is missing. */
export function useCliVersions(): FactoryCliVersions | null {
  const [versions, setVersions] = useState<FactoryCliVersions | null>(null);
  useEffect(() => {
    const bridge = host.factoryHealth;
    if (!bridge) return;
    let cancelled = false;
    bridge.cliVersions()
      .then(read => { if (!cancelled) setVersions(read); })
      .catch(() => { if (!cancelled) setVersions({ claude: { kind: 'failed' }, codex: { kind: 'failed' } }); });
    return () => { cancelled = true; };
  }, []);
  return versions;
}
