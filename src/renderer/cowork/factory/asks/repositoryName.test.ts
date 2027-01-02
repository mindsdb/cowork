import { expect, it } from 'vitest';
import { repositoryName } from './repositoryName';

it.each([
  ['alone', 'github.com/mindsdb/cowork', ['github.com/mindsdb/cowork'], 'cowork'],
  ['beside another name', 'github.com/mindsdb/cowork', ['github.com/mindsdb/anton'], 'cowork'],
  ['beside a fork of the same name', 'github.com/alice/cowork', ['github.com/mindsdb/cowork'], 'alice/cowork'],
  ['beside the same path on another host', 'gitlab.com/alice/cowork', ['github.com/alice/cowork'], 'gitlab.com/alice/cowork'],
  ['beside a deeper path that ends the same', 'gitlab.com/team/web/cowork', ['gitlab.com/team/api/cowork'],
    'web/cowork'],
  ['with no other keys', 'github.com/mindsdb/cowork', [], 'cowork'],
])('names a repository %s', (_case, key, keys, name) => {
  expect(repositoryName(key, keys)).toBe(name);
});
