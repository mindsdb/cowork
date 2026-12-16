import { useEffect, useState } from 'react';
import type { FactoryCliVersions } from '../../../shared/factory-cli';
import { host } from '../../platform/host';

/** Desktop main's CLI versions, for Health, the harness menu, the tray's send
 * options and its Sent tab. Each mount reads them again, since main looks
 * them up on every call, and a caller that passes `enabled` false reads
 * none until it turns true. An unavailable bridge, a failed lookup or a
 * read that isn't enabled gives no evidence that a CLI is missing. */
export function useCliVersions(enabled = true): FactoryCliVersions | null {
  const [versions, setVersions] = useState<FactoryCliVersions | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const bridge = host.factoryHealth;
    if (!bridge) return;
    let cancelled = false;
    bridge.cliVersions()
      .then(read => { if (!cancelled) setVersions(read); })
      .catch(() => { if (!cancelled) setVersions({ claude: { kind: 'failed' }, codex: { kind: 'failed' } }); });
    return () => { cancelled = true; };
  }, [enabled]);
  return enabled ? versions : null;
}

/** Whether a hosted harness's CLI isn't on this laptop: the version check
 * found no `claude` for Claude Code, or no `codex` for Codex · your sign-in.
 * Codex · MindsHub runs in Cowork's service, and Anton's go answers for its
 * own Anton. */
export function harnessNotInstalled(harness: string | null | undefined, cli: FactoryCliVersions | null): boolean {
  if (!cli) return false;
  return (harness === 'claude_code' && cli.claude.kind === 'not_installed') || (harness === 'codex_tab' && cli.codex.kind === 'not_installed');
}
