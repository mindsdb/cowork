import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { RESOURCE_BRANCHES_PATH, type ProjectBranch, type RepositoryResource } from './api';

const BRANCH_FIELDS = { name: true, local: true, remote: true } satisfies Record<keyof ProjectBranch, true>;

const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

it.skipIf(!sidecar)('sends the paired sidecar a row it takes, to its route, and reads its branches', () => {
  const row: RepositoryResource = {
    kind: 'repository', id: 'api-1a2b3c4d', name: 'api', source_url: 'https://github.com/acme/api.git', local_path: null,
    computer_id: null, connector_name: 'work', use_connector_for_clone: true, default_branch: 'staging',
    default_branch_remote: 'origin', checkout_strategy: 'worktree', commands: [],
  };
  const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
    'import json, sys',
    'from cowork.api.v1.endpoints import coding',
    'from cowork.coding.project_models import RepositoryResource',
    'from cowork.coding.repository_setup_models import ProjectBranch, ProjectBranchPage',
    'payload = json.load(sys.stdin)',
    'row = RepositoryResource.model_validate(payload["row"])',
    'posts = {route.path for route in coding.router.routes if "POST" in (getattr(route, "methods", None) or ())}',
    'page = ProjectBranchPage(items=[ProjectBranch(name="staging", local=True, remote="origin")])',
    'print(json.dumps([payload["path"] in posts, row.default_branch_remote, page.model_dump()]))',
  ].join('\n')], {
    input: JSON.stringify({ row, path: RESOURCE_BRANCHES_PATH }), encoding: 'utf8', timeout: 25_000,
  });
  const [routed, remote, page] = JSON.parse(output) as [boolean, string, { items: ProjectBranch[] }];
  expect([routed, remote]).toEqual([true, 'origin']);
  expect(page.items).toEqual([{ name: 'staging', local: true, remote: 'origin' }]);
  expect(Object.keys(page.items[0]).sort()).toEqual(Object.keys(BRANCH_FIELDS).sort());
}, 30_000);
