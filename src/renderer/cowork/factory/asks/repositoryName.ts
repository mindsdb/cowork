/**
 * A repository's name as a card shows it, from its tier key such as
 * "github.com/mindsdb/cowork". The key's last part, "cowork", is the name the
 * sidecar gives the tier. When another of `keys` ends in the same name, the
 * name takes as many trailing parts as tell the two apart, such as
 * "alice/cowork", and the whole key when only the host differs.
 */
export function repositoryName(key: string, keys: readonly string[]): string {
  const parts = key.split('/');
  const others = keys.filter(other => other !== key).map(other => other.split('/'));
  for (let count = 1; count < parts.length; count += 1) {
    const tail = parts.slice(-count).join('/');
    if (!others.some(other => other.slice(-count).join('/') === tail)) return tail;
  }
  return key;
}
