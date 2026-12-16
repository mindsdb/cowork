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

/** Whether a hosted harness's CLI isn't on this laptop: the version check
 * found no `claude` for Claude Code, or no `codex` for Codex · your sign-in.
 * Codex · MindsHub runs in Cowork's service, and Anton's go answers for its
 * own Anton. */
export function harnessNotInstalled(harness: string | null | undefined, cli: FactoryCliVersions | null): boolean {
  if (!cli) return false;
  return (harness === 'claude_code' && cli.claude.kind === 'not_installed') || (harness === 'codex_tab' && cli.codex.kind === 'not_installed');
}
