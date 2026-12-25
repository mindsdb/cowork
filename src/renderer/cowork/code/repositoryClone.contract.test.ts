import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';
import {
  REPOSITORY_CLONE_PATH,
  REPOSITORY_CLONE_STOP_PATH,
  type ProjectResource,
  type RepositoryCloneRequest,
} from './api';

/* Every field the clone request can carry, so a new one on either side fails here. */
const REQUEST_FIELDS = {
  id: true, source_url: true, parent_path: true, connector_name: true, update_existing: true,
} satisfies Record<keyof RepositoryCloneRequest, true>;

const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

it.skipIf(!sidecar)('sends the clone bodies the paired sidecar takes, to its routes, and reads its answer', () => {
  const typed: RepositoryCloneRequest = {
    id: 'hello-world-1a2b3c4d', source_url: 'https://github.com/octocat/Hello-World.git', parent_path: '/Users/me/Projects',
  };
  const picked: RepositoryCloneRequest = { ...typed, connector_name: 'work', update_existing: true };
  /* The clone's answer as the renderer's tests mock it: the new checkout's
     row, on the branch the fresh checkout is on. */
  const answer: ProjectResource = {
    kind: 'repository', id: typed.id, name: 'Hello-World', source_url: typed.source_url,
    local_path: '/Users/me/Projects/Hello-World', computer_id: null, default_branch: 'master',
    checkout_strategy: 'worktree', commands: [],
  };
  const output = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', [
    'import json, sys',
    'from pydantic import TypeAdapter',
    'from cowork.api.v1.endpoints import coding',
    'from cowork.coding.project_models import ProjectResource, RepositoryClone',
    'payload = json.load(sys.stdin)',
    'for body in payload["requests"]:',
    '    RepositoryClone.model_validate(body)',
    'answer = TypeAdapter(ProjectResource).validate_python(payload["answer"])',
    'posts = {route.path for route in coding.router.routes if "POST" in (getattr(route, "methods", None) or ())}',
    'paths = [path for path in payload["paths"] if path in posts]',
    'print(json.dumps([sorted(RepositoryClone.model_fields), paths, answer.default_branch, answer.local_path]))',
  ].join('\n')], {
    input: JSON.stringify({ requests: [typed, picked], answer, paths: [REPOSITORY_CLONE_PATH, REPOSITORY_CLONE_STOP_PATH] }),
    encoding: 'utf8',
    timeout: 25_000,
  });
  const [fields, paths, branch, localPath] = JSON.parse(output) as [string[], string[], string, string];
  expect(fields).toEqual(Object.keys(REQUEST_FIELDS).sort());
  expect(paths).toEqual([REPOSITORY_CLONE_PATH, REPOSITORY_CLONE_STOP_PATH]);
  expect([branch, localPath]).toEqual([answer.default_branch, answer.local_path]);
}, 30_000);
