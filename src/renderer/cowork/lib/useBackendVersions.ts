/*
 * The service's and Anton's versions from /health, for Settings › Updates and
 * Factory › Health, so the two readouts agree. /health answers only while the
 * service is up, so the versions are read each time it comes back, which
 * fills them after a cold open or a start or restart from the Backend pane.
 *
 * Each read is bounded, and retried until one answers. A hung read once left
 * the rows on a dash for a whole session: the sidecar's connection pool was
 * full, the read had no timeout of its own, and nothing read again. Now a read
 * that fails or runs past BACKEND_VERSION_TIMEOUT_MS marks the versions
 * unavailable and tries again BACKEND_VERSION_RETRY_MS later.
 *
 * Both readouts show the Factory version beside these, so each read also
 * gives a failed Factory version read another try (refreshFactoryVersion).
 * The shared store keeps a `version` or `missing` answer for the app run, so
 * that reads the route again only after a failure.
 */
import { useEffect, useState } from 'react';

import { fetchHealth } from '../api';
import { refreshFactoryVersion } from '../factory/useFactoryVersion';

/* The bound equals api.js's SHORT_REQUEST_TIMEOUT_MS. It is restated here
   because the Settings tests mock that module wholesale. */
export const BACKEND_VERSION_TIMEOUT_MS = 10_000;
export const BACKEND_VERSION_RETRY_MS = 5_000;

export interface BackendVersions {
  /* `loading` until the first read answers, `ok` once one answered with a
     version, and `unavailable` while the service is down or after a read
     that failed, ran past the bound or answered no version. */
  state: 'loading' | 'ok' | 'unavailable';
  /* The last versions read, kept while the service is down; empty until a
     read answers. */
  server: string;
  anton: string;
}

/** /health's versions, read while `serverOnline` and retried until one read answers. */
export function useBackendVersions(serverOnline: boolean): BackendVersions {
  /* A service that is down has no versions to read: say so rather than
     leaving the rows on "Loading…" for as long as it stays down. */
  const [versions, setVersions] = useState<BackendVersions>(() => ({
    state: serverOnline ? 'loading' : 'unavailable', server: '', anton: '',
  }));
  const [readWhileOnline, setReadWhileOnline] = useState(serverOnline);
  if (readWhileOnline !== serverOnline) {
    setReadWhileOnline(serverOnline);
    if (!serverOnline) setVersions((prev) => ({ ...prev, state: 'unavailable' }));
  }

  useEffect(() => {
    if (!serverOnline) return undefined;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      void refreshFactoryVersion();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), BACKEND_VERSION_TIMEOUT_MS);
      });
      const health = await Promise.race([
        fetchHealth({ timeoutMs: BACKEND_VERSION_TIMEOUT_MS }).catch(() => null),
        timeout,
      ]);
      clearTimeout(timer);
      if (cancelled) return;
      const server = health?.server_version || '';
      const anton = health?.anton_version || '';
      if (server || anton) {
        setVersions({ state: 'ok', server, anton });
        return;
      }
      setVersions((prev) => ({ ...prev, state: 'unavailable' }));
      retry = setTimeout(() => { void read(); }, BACKEND_VERSION_RETRY_MS);
    };
    void read();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [serverOnline]);

  return versions;
}
