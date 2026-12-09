import { describe, expect, it } from 'vitest';

import type { LocalFolderResource, RepositoryResource } from '../../code/resourceModels';
import { rowsMissingBranch } from './repositoryRules';

function repository(name: string, defaultBranch: string | null | undefined): RepositoryResource {
  return {
    kind: 'repository',
    id: `${name}-1a2b3c4d`,
    name,
    source_url: `https://github.com/acme/${name}.git`,
    local_path: null,
    computer_id: null,
    default_branch: defaultBranch,
    checkout_strategy: 'clone',
    commands: [],
  };
}

const folder: LocalFolderResource = {
  kind: 'local_folder', id: 'notes-1a2b3c4d', name: 'notes', path: '/work/notes', computer_id: 'local', commands: [],
};

describe('rowsMissingBranch', () => {
  it('passes a repository that has a default branch', () => {
    expect(rowsMissingBranch([repository('api', 'main')])).toEqual([]);
  });

  it.each([null, undefined, '', '   '])('names a repository whose default branch is %j', (branch) => {
    const row = repository('api', branch);
    expect(rowsMissingBranch([repository('web', 'main'), row])).toEqual([row]);
  });

  it('ignores a local folder, which has no branch', () => {
    expect(rowsMissingBranch([folder])).toEqual([]);
  });
});
