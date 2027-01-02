import { authFetch, BASE } from '../../api';
import { FACTORY_SEARCH_PATH, type FactorySearchHit } from '../../../../shared/factory-contract';
import { FACTORY_READ_TIMEOUT_MS } from '../factoryRead';
import { parseFactorySearchResponse } from './searchResponse';

/** Only the signed-in desktop can read the account-scoped Factory results. */
export async function searchFactory(query: string, signal: AbortSignal): Promise<{ results: FactorySearchHit[] }> {
  const url = new URL(FACTORY_SEARCH_PATH, new URL(BASE, window.location.href));
  url.searchParams.set('q', query);
  const response = await authFetch(url.href, { signal: AbortSignal.any([signal, AbortSignal.timeout(FACTORY_READ_TIMEOUT_MS)]) });
  if (!response.ok) throw new Error();
  return parseFactorySearchResponse(await response.json());
}
