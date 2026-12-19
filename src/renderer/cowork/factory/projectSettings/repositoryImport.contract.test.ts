import { execFileSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import {
  REPOSITORY_IMPORT_FOLDER_REFUSALS, MAX_PROJECT_RESOURCES, REPOSITORY_IMPORT_ADD_PATH, REPOSITORY_IMPORT_PREVIEW_PATH,
  REPOSITORY_IMPORT_STATUSES, REPOSITORY_IMPORT_SELECTION_REFUSALS, type RepositoryImportSelection,
} from '../../../../shared/factory-contract';
import { authFetch } from '../../api';
import { addRepositories, previewRepositories } from './repositoryImport';

vi.mock('../../api', () => ({ authFetch: vi.fn(), BASE: 'http://sidecar.test/api/v1' }));
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

it.skipIf(!sidecar)('posts both request shapes to the paired routes and reads each refusal through the desktop client', async () => {
  const projectId = '00000000-0000-4000-8000-000000000001';
  const selection: RepositoryImportSelection = {
    folder: '/example', names: ['service'], row_revisions: { service: 'c'.repeat(64) }, expected_settings_revision: 'a'.repeat(64), preview_revision: 'b'.repeat(64),
  };
  /* The real routes and models serialize the preview and each error. The test
     supplies the directory discovery result and the service's refusal. */
  const result = execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', `
import json, os, sys, tempfile
home = tempfile.TemporaryDirectory()
os.environ["COWORK_HOME"] = home.name
from unittest.mock import patch
from typing import get_args
from uuid import UUID
from fastapi import FastAPI
from fastapi.testclient import TestClient
from cowork import app_secret
from cowork.coding.project_models import CodeProject, MAX_PROJECT_RESOURCES
from cowork.factory import repository_import_contract as contract, repository_import_routes as routes
from cowork.factory.repository_import_grant import folder_grant
from cowork.factory.environment import FACTORY_OWNER_USER_ID_VAR
from cowork.factory.launch_routes import FACTORY_PREFIX
from tests.factory.test_launch_go import HANDOFF, OWNER
from tests.factory.test_start_box import START

data = json.load(sys.stdin)
selection = data["selection"]
rows = [contract.RepositoryImportRow(name=status, status=status, revision=selection['row_revisions']['service'], remote="https://example.org/app.git", default_branch="release") for status in get_args(contract.RepositoryImportStatus)]
preview = contract.RepositoryImportPreview(rows=rows, preview_revision=selection["preview_revision"])
app = FastAPI()
app.include_router(routes.router, prefix=FACTORY_PREFIX)
with patch.dict(os.environ, {"COWORK_TENANCY_MODE": "local", FACTORY_OWNER_USER_ID_VAR: OWNER}), patch.object(app_secret, "_handoff", HANDOFF), TestClient(app) as client:
    grant = folder_grant(project_id=UUID(data['projectId']), folder=selection['folder'])
    headers = {**START, 'X-Cowork-Repository-Folder-Grant': grant}
    with patch.object(routes, "preview_repositories", return_value=preview):
        response = client.post(data["previewPath"], headers=headers, json={"folder": selection["folder"]})
        response.raise_for_status()
    saved = CodeProject(id=data["projectId"], name="Project", settings_revision=selection["expected_settings_revision"])
    with patch.object(routes, "add_repositories", return_value=saved):
        added = client.post(data["addPath"], headers=headers, json=selection)
        added.raise_for_status()
    answers = {}
    for code in contract.REPOSITORY_IMPORT_REFUSAL_STATUS:
        failure = routes.RepositoryImportRefused(code=code, folder=selection["folder"])
        with patch.object(routes, "add_repositories", side_effect=failure):
            answer = client.post(data["addPath"], headers=headers, json=selection)
        answers[code] = [answer.status_code, answer.json()]
    print(json.dumps({"grant": grant, "preview": response.json(), "answers": answers, "saved": added.json(), "max": MAX_PROJECT_RESOURCES}))
`], {
    input: JSON.stringify({
      projectId, selection, previewPath: REPOSITORY_IMPORT_PREVIEW_PATH.replace('{project_id}', projectId),
      addPath: REPOSITORY_IMPORT_ADD_PATH.replace('{project_id}', projectId),
    }),
    encoding: 'utf8', timeout: 30_000,
  });
  const { grant, preview, answers, saved, max } = JSON.parse(result) as {
    grant: string; preview: unknown; saved: unknown; answers: Record<string, [number, { detail: unknown }]>; max: number;
  };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(preview));
  const scanned = await previewRepositories(projectId, selection.folder, grant, new AbortController().signal);
  expect(scanned.rows.map(row => row.status).sort()).toEqual([...REPOSITORY_IMPORT_STATUSES].sort());
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(saved));
  await expect(addRepositories(projectId, selection, grant, new AbortController().signal)).resolves.toMatchObject({
    id: projectId, settings_revision: selection.expected_settings_revision, resources: [],
  });
  expect(max).toBe(MAX_PROJECT_RESOURCES);
  expect(vi.mocked(authFetch).mock.calls.slice(-2).map(([, init]) => new Headers(init?.headers).get('X-Cowork-Repository-Folder-Grant'))).toEqual([grant, grant]);
  expect(Object.keys(answers).sort()).toEqual([...REPOSITORY_IMPORT_FOLDER_REFUSALS, ...REPOSITORY_IMPORT_SELECTION_REFUSALS, 'stale_settings'].sort());
  for (const [code, [status, body]] of Object.entries(answers)) {
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    await expect(addRepositories(projectId, selection, grant, new AbortController().signal)).rejects.toMatchObject({ code, folder: selection.folder });
  }
}, 35_000);
