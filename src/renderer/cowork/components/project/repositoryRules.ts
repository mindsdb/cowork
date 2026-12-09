import type { ProjectResource, RepositoryResource } from '../../code/resourceModels';

/* A work item's base branch starts from its repository's default branch, so
   a repository row can't be saved without one. A local folder has no branch. */
export function rowsMissingBranch(resources: readonly ProjectResource[]): RepositoryResource[] {
  return resources.filter((resource): resource is RepositoryResource => (
    resource.kind === 'repository' && !(resource.default_branch || '').trim()
  ));
}
