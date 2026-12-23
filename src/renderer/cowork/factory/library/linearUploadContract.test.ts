import { execFileSync } from 'node:child_process';
import { expect, it, vi } from 'vitest';
import { documentStoreRequest } from '../../../../main/factory/library-document';
import { LIBRARY_LINEAR_ROUTES } from '../../../../shared/factory-contract';
import type { LinearTarget, PageDestination, PageSyncState, UploadPreview } from '../../../../shared/library-linear';
import { authFetch } from '../../api';
import { pageLinearApi, uploadProblem } from './linearUpload';

vi.mock('../../api', async original => ({ ...await original<typeof import('../../api')>(), authFetch: vi.fn(), BASE: 'http://localhost/api/v1' }));

const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
const script = `
import json
from fastapi import HTTPException
from cowork.factory.findings_sync_routes import _errors
from cowork.factory.library_linear_contracts import PageResolution, PageSyncTarget, TargetChoice, UploadConfirmation, UploadPreview
from cowork.factory.library_linear_routes import router
from cowork.factory.library_linear_contracts import LibrarySyncState
from cowork.factory.library_linear_markdown import ImageRefusal
from cowork.factory.linear_library_provider import LibraryLinearTarget
from cowork.factory.linear_contracts import LinearRefusal

def refusal(error):
    try:
        with _errors():
            raise error
    except HTTPException as error:
        return {"status": error.status_code, "body": {"detail": error.detail}}
target = {"kind":"issue","ref":"i","id":"i","label":"NW-131 Login","url":"https://linear.app/example/issue/NW-131"}
target = LibraryLinearTarget.model_validate(target)
destination = PageSyncTarget(**target.model_dump(exclude={"status"}),owner_user_id="owner",page_id="page",project_id="project",
                             team="NW",connection="linear",workspace_id="workspace",viewer_id="viewer")
preview = UploadPreview(destination=destination,page_id="page",version=2,title="Login",
                        image_names=["diagram.png"],image_count=1,image_digest="digest",hidden_comments=0)
state = LibrarySyncState(page_id="page",state="conflict",destination=destination,common_version=3,conflict_version=2)
print(json.dumps({
    "target":target.model_dump(), "destination":destination.model_dump(), "preview":preview.model_dump(),
    "state":state.model_dump(), "choice":TargetChoice(kind="issue",ref="i").model_dump(),
    "confirm":UploadConfirmation(preview=preview).model_dump(), "resolve":PageResolution(action="discard",destination=destination,common_version=3,conflict_version=2).model_dump(),
    "refusals":{code:refusal(LinearRefusal(code)) for code in ("preview_changed","destination_changed","linear_connection_missing","image_upload_failed","findings_document")},
    "imageRefusal":refusal(ImageRefusal("image_unavailable",image="images/diagram.png")),
    "routes":sorted((method,"/api/v1/factory"+route.path) for route in router.routes for method in route.methods),
}))
`;

// Exact keys on the backend payload and in the desktop types, including the identity
// the window echoes in the approval. A provider field added on only one side fails.
const identityFields = { kind: true, id: true, ref: true, label: true, url: true } as const;
const targetFields = { ...identityFields, status: true } satisfies Record<keyof LinearTarget, true>;
const destinationFields = { ...identityFields, workspace_id: true, viewer_id: true, connection: true, owner_user_id: true, page_id: true,
  project_id: true, team: true } satisfies Record<keyof PageDestination, true>;
const previewFields = { page_id: true, version: true, title: true, image_count: true, image_digest: true, image_names: true, hidden_comments: true,
  destination: true } satisfies Record<keyof UploadPreview, true>;
const stateFields = { page_id: true, state: true, document_url: true, error: true, error_image: true, conflict_version: true, common_version: true,
  conflict_images: true, last_synced_at: true, destination: true } satisfies Record<keyof PageSyncState, true>;

it.skipIf(!sidecar)('uses the paired routes, request and response models, and HTTP refusal details for Library document uploads', async () => {
  const data = JSON.parse(execFileSync('uv', ['run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', script], { encoding: 'utf8' }));
  for (const [actual, fields] of [[data.target, targetFields], [data.destination, destinationFields], [data.preview, previewFields], [data.state, stateFields]]) {
    expect(Object.keys(actual).sort()).toEqual(Object.keys(fields).sort());
  }
  expect(data.routes).toEqual(LIBRARY_LINEAR_ROUTES.map(({ method, path }) => [method, path]).sort());
  const received: { method: string; path: string; body?: object }[] = [];
  vi.mocked(authFetch).mockImplementation(async (url, options) => {
    received.push({ method: options?.method ?? 'GET', path: new URL(url).pathname.replace('/pages/page/', '/pages/{page_id}/'),
      ...(options?.body && { body: JSON.parse(String(options.body)) }) });
    return Response.json(url.endsWith('/preview') ? data.preview : url.includes('/targets?') ? { targets: [data.target] } : data.state);
  });
  const signal = new AbortController().signal;
  const { targets } = await pageLinearApi.targets('page', 'login', signal);
  const preview = await pageLinearApi.preview('page', targets[0], signal);
  await pageLinearApi.confirm(preview);
  const state = await pageLinearApi.status('page', signal);
  await pageLinearApi.retry('page');
  await pageLinearApi.resolve(state, 'discard');
  await pageLinearApi.stop('page');
  expect(received.map(({ method, path }) => [method, path]).sort()).toEqual(data.routes);
  for (const { method, path } of received) {
    expect(documentStoreRequest(path.replace('{page_id}', 'page'), method)).toBe(method === 'GET' ? 'read' : 'write');
  }
  expect(received[1].body).toEqual(data.choice);
  expect(received[2].body).toEqual(data.confirm);
  expect(received[5].body).toEqual(data.resolve);
  const keys = { preview_changed: 'changed', destination_changed: 'changed', linear_connection_missing: 'connection',
    image_upload_failed: 'imageFailed', findings_document: 'findings' };
  for (const [code, key] of Object.entries(keys)) {
    const refusal = data.refusals[code];
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(refusal.body, { status: refusal.status }));
    await expect(pageLinearApi.confirm(preview).catch(error => uploadProblem(error, 'dialog').key)).resolves.toBe('linearUpload.' + key);
  }
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(data.imageRefusal.body, { status: data.imageRefusal.status }));
  await expect(pageLinearApi.confirm(preview).catch(error => uploadProblem(error, 'dialog'))).resolves
    .toEqual({ key: 'linearUpload.imageMissing', image: 'images/diagram.png' });
}, 30_000);
