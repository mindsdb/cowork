/*
 * The usage summary export: one GET of the sidecar's usage summary route,
 * which answers a .zip of counts and cost lines for every day the laptop has
 * records for. The window sends only the versions it alone reads, and saves
 * the answer's bytes through downloadBlob, as Cowork's other saves do.
 *
 * cowork-server's `cowork/factory/usage_summary_routes.py` serves the route,
 * and `FACTORY_USAGE_SUMMARY_PATH` in its `cowork/factory/schemas.py` names
 * the same path relative to its factory router.
 */
import { readFactoryRoute, type FactoryRead } from '../factoryRead';

/* Relative to BASE (/api/v1), so the route is /api/v1/factory/usage-summary. */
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

/** A 200's .zip, and its Content-Disposition, which names the file for the
 * local date the sidecar built it on. */
export interface UsageSummaryFile {
  blob: Blob;
  disposition: string | null;
}

/**
 * GET the usage summary through the shared bounded GET: `missing` for a 404,
 * where the sidecar predates the export. Any status other than 200 or 404
 * throws FactoryReadFailed with the refusal's detail, such as
 * `signed_in_account_required`; a network failure, a timeout or an abort
 * rejects as fetch does.
 */
export function fetchUsageSummary(versions: WindowVersions, signal: AbortSignal): Promise<FactoryRead<UsageSummaryFile>> {
  return readFactoryRoute(FACTORY_USAGE_SUMMARY_PATH + usageSummaryQuery(versions), signal, {
    timeoutMs: USAGE_SUMMARY_TIMEOUT_MS,
    read: async (response) => ({ blob: await response.blob(), disposition: response.headers.get('content-disposition') }),
  });
}
