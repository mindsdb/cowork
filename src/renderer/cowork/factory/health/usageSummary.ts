/*
 * The usage summary export: one GET of the sidecar's usage summary route,
 * which answers a .zip of counts and cost lines for every day the laptop has
 * records for. The window sends only the versions it alone reads, and saves
 * the answer's bytes through downloadBlob, as Cowork's other saves do.
 *
 * cowork-server's `cowork/factory/usage_summary_routes.py` serves the route,
 * and `FACTORY_USAGE_SUMMARY_PATH` there names the same path.
 */
import { authFetch, BASE } from '../../api';
import { FactoryReadFailed } from '../factoryRead';

export const FACTORY_USAGE_SUMMARY_PATH = '/factory/usage-summary';

/* Building the file reads every record once, so it gets longer than a
   readout's 10 seconds. */
export const USAGE_SUMMARY_TIMEOUT_MS = 60_000;

/** The versions only the window reads. The sidecar keeps each one only when
 * it reads as a version string, so no free text reaches the file. */
export interface WindowVersions {
  app: string | null;
  claude: string | null;
  codex: string | null;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/** `factory-usage-summary-<YYYY-MM-DD>.zip`, for the laptop's local date. */
export function usageSummaryFileName(now: Date): string {
  const day = `${now.getFullYear()}-${twoDigits(now.getMonth() + 1)}-${twoDigits(now.getDate())}`;
  return `factory-usage-summary-${day}.zip`;
}

export function usageSummaryQuery(versions: WindowVersions): string {
  const query = new URLSearchParams();
  if (versions.app) query.set('app_version', versions.app);
  if (versions.claude) query.set('claude_version', versions.claude);
  if (versions.codex) query.set('codex_version', versions.codex);
  const text = query.toString();
  return text ? `?${text}` : '';
}

/* `file` for a 200, with the .zip's bytes; `missing` for a 404, where the
   sidecar predates the export. */
export type UsageSummaryRead = { kind: 'file'; blob: Blob } | { kind: 'missing' };

/**
 * GET the usage summary. Any status other than 200 or 404 throws
 * FactoryReadFailed; a network failure or an abort rejects as fetch does.
 */
export async function fetchUsageSummary(versions: WindowVersions, signal: AbortSignal): Promise<UsageSummaryRead> {
  const request = new AbortController();
  const abort = () => request.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, USAGE_SUMMARY_TIMEOUT_MS);
  try {
    const response = await authFetch(BASE + FACTORY_USAGE_SUMMARY_PATH + usageSummaryQuery(versions), { signal: request.signal });
    if (response.status === 404) return { kind: 'missing' };
    if (response.status !== 200) throw new FactoryReadFailed(String(response.status), response.status);
    return { kind: 'file', blob: await response.blob() };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
