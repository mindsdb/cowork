import { underBase, type ContractPath } from '../contractRoute';

/* An ask id as one route segment, and the query that tells the sidecar how
   to read it. */
interface AskSegment {
  readonly segment: string;
  readonly query: string;
}

/* A plain id stands as it is. Any other id stands as ~ and its UTF-8 bytes in
   unpadded base64url, so a legacy id with slashes stays one segment even
   after URL decoding. */
function askSegment(askId: string): AskSegment {
  if (/^[A-Za-z0-9_-]{1,256}$/.test(askId)) return { segment: askId, query: '' };
  const bytes = new TextEncoder().encode(askId);
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return { segment: '~' + encoded, query: '?id_encoding=base64url' };
}

/** One ask's route under BASE, its id kept in one segment (askSegment). */
export function askRoute(askId: string, action: 'answer' | 'hunks' | 'undo' | 'memory-change/diff' | `rules/${number}/source`): string {
  const { segment, query } = askSegment(askId);
  return '/factory/asks/' + segment + '/' + action + query;
}

/** A contract path for one ask, such as ASK_MORE_TIME_PATH, under BASE, its
    {ask_id} filled as askRoute fills it. */
export function askContractRoute(contractPath: ContractPath<`factory/asks/{ask_id}/${string}`>, askId: string): string {
  const { segment, query } = askSegment(askId);
  return underBase(contractPath).replace('{ask_id}', () => segment) + query;
}
