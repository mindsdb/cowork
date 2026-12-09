/** Keep legacy ask IDs with slashes in one route segment, even after URL decoding. */
export function askRoute(askId: string, action: 'answer' | 'hunks' | 'undo' | 'memory-change/diff' | `rules/${number}/source`): string {
  if (/^[A-Za-z0-9_-]{1,256}$/.test(askId)) return '/factory/asks/' + askId + '/' + action;
  const bytes = new TextEncoder().encode(askId);
  const binary = Array.from(bytes, byte => String.fromCharCode(byte)).join('');
  const encoded = btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  return '/factory/asks/~' + encoded + '/' + action + '?id_encoding=base64url';
}
