import { execFileSync } from 'node:child_process';
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { EXPECTED_FACTORY_API_VERSION } from '../factoryVersion';
import { authFetch } from '../../api';
import { documentStoreRequest } from '../../../../main/factory/library-document';
import { PAGE_ACTION_RETRY_MS } from './pageActionQueue';
import { ANCHOR_CONTEXT_MAX, ANCHOR_QUOTE_MAX, ANCHOR_QUOTE_PART } from './anchorResolver';
import type { PageImageResult } from './pageImages';
import { usePageImages } from './usePageImages';
import { STATE_ANSWERS, WAITING_ASK_KINDS, type TrayRowAnswer } from './trayModel';
import { FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_LIBRARY_ATTACHMENT_PATH, FACTORY_LIBRARY_PAGES_PATH, LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_TITLE_CHARS, LIBRARY_WATCH_ENTRY_LIMIT } from '../../../../shared/factory-contract';
import {
  ANALYSIS_KINDS, applyPageAction, DELETABLE_KINDS, moveToTrash, PAGE_ACTOR_KINDS, PAGE_FILE_STATES, refusedFileState, restoreFile, restoreFromTrash, undoPageAction,
  restoreVersion, TRASH_RETENTION_DAYS, type FileRestore, type PageActor, type PageDetail, type PageFileState, type PageRestore,
  type PageAction, type PageActionRequest, type PageActionTarget, type PageActionResult, type PageReminder,
  type PageList, type PageSummary, type PageVersion, type PageVersionList, type PageWriteResult, type WatcherStopped, type WrittenVersion,
} from './pages';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

/* The fields of a `report.written` frame's data that useLibraryPages reads. */
const READ_FIELDS = {
  page_id: true, version: true, concurrent_with: true, concurrent_actor: true, actor_name: true,
} satisfies Record<keyof WrittenVersion | 'page_id', true>;

/* The fields of a stored version that the Versions panel and the diff read,
   and of the restore's answer. */
const VERSION_FIELDS = {
  page_id: true, version: true, sha256: true, base_version: true, actor: true, actor_name: true, summary: true,
  restored_from: true, created_at: true,
} satisfies Record<keyof PageVersion, true>;
const WRITE_RESULT_FIELDS = {
  page_id: true, version: true, concurrent_with: true,
} satisfies Record<keyof PageWriteResult, true>;
const ACTOR_FIELDS = { kind: true, id: true, name: true } satisfies Record<keyof PageActor, true>;
const PAGE_LIST_FIELDS = { pages: true, watcher_stopped: true } satisfies Record<keyof PageList, true>;
const WATCHER_STOP_FIELDS = { entries: true, largest_folder: true } satisfies Record<keyof WatcherStopped, true>;
/* The list route's answer and the restore route's body. */
const VERSION_LIST_FIELDS = { versions: true } satisfies Record<keyof PageVersionList, true>;
const RESTORE_FIELDS = { base_version: true } satisfies Record<keyof PageRestore, true>;
/* Restore file's body. */
const FILE_RESTORE_FIELDS = { confirmed: true } satisfies Record<keyof FileRestore, true>;
/* The fields the Library reads to place rows, show file notices and refresh the reader. */
const LIST_ITEM_FIELDS = {
  trashed_at: true, purge_at: true, file_missing: true, file_link: true, remind_later: true,
} satisfies Partial<Record<keyof PageSummary, true>>;
const DETAIL_FIELDS = { file_state: true, watcher_stopped: true } satisfies Partial<Record<keyof PageDetail, true>>;

/* What the paired sidecar holds for each mirror: its anchor limits, the
   fields of `ReportWrittenData`, and the actor kinds `concurrent_actor` and
   `PageActor.kind` allow (null when the field is missing). */
interface SidecarContract {
  factory_api_version: number;
  waiting_ask_kinds: string[];
  /* What each Agents state answers a send (STATE_ANSWERS), and every
     answer the WriterAnswer literal allows. */
  state_answers: Record<string, string>;
  writer_answers: string[];
  actions: { kinds: PageAction[]; request: string[]; target: string[]; result: string[]; undo: string[]; reminder: string[] };
  anchor: Record<'ANCHOR_QUOTE_MAX' | 'ANCHOR_QUOTE_PART' | 'ANCHOR_CONTEXT_MAX', number>;
  source: Record<string, number | string>;
  report_written_fields: string[];
  concurrent_actor: string[] | null;
  page_actor_kinds: string[];
  page_version_fields: string[];
  page_version_detail_fields: string[];
  page_write_result_fields: string[];
  page_actor_fields: string[];
  page_version_list_fields: string[];
  page_restore_fields: string[];
  analysis_kinds: string[];
  deletable_kinds: string[];
  trash_retention_days: number;
  action_receipt_retention_ms: number;
  page_list_item_fields: string[];
  page_list_fields: string[];
  watcher_stop_fields: string[];
  watcher_event_fields: string[];
  page_detail_fields: string[];
  /* The literals `PageDetail.file_state` allows, or null when it has no such field. */
  file_states: string[] | null;
  file_restore_fields: string[];
  /* Each method and path the Library pages router serves, the path under
     FACTORY_LIBRARY_PAGES_PATH with `{page_id}` for the page. */
  page_routes: [string, string][];
  /* What a write route answers when its Library call refuses with the code
     that keys it, or null when it answers nothing. */
  refusals: Record<string, { status: number; body: unknown } | null>;
  /* What the page-file route answers when its read refuses with the code that keys it. */
  file_refusals: Record<'not_found' | 'too_large', { status: number; body: unknown } | null>;
}

const READ_CONTRACT = `
import json, typing
from unittest import mock
from fastapi import HTTPException
from fastapi.routing import APIRoute
from cowork.factory import contract as factory, library_contracts as contracts, library_routes as routes, tray
from cowork.factory import library_action_contracts as actions
from cowork.factory.library_actions import RECEIPT_RETENTION
from cowork.factory.events import LibraryWatcherStoppedData, ReportWrittenData
from cowork.factory.library import LibraryError
from cowork.factory.library_files import LIBRARY_MAX_FILE_BYTES
from cowork.factory.schemas import FACTORY_API_VERSION
from cowork.factory.session_state import WAITING_ASK_KINDS

def literals(annotation):
    if typing.get_origin(annotation) is typing.Literal:
        return list(typing.get_args(annotation))
    return [value for arg in typing.get_args(annotation) for value in literals(arg)]

def answer(handler, call, error, **arguments):
    # The route's answer when its Library call raises error, in a desktop launch.
    with (
        mock.patch.object(routes, call, side_effect=error),
        mock.patch.object(routes, "library_owner", return_value="owner"),
        mock.patch.object(routes, "get_app_settings"),
        mock.patch.object(routes.app_secret, "held_handoff", return_value=object()),
    ):
        try:
            handler(page_id="pg_1", **arguments)
        except HTTPException as raised:
            return {"status": raised.status_code, "body": {"detail": raised.detail}}
    return None

def refusal(handler, call, code, **arguments):
    return answer(handler, call, LibraryError(code), request=None, **arguments)

def file_refusal(error):
    return answer(routes.read_library_page_file, "read_page_image", error, path="images/x.png")

def version_refusal(code):
    return refusal(
        routes.restore_library_page_version, "restore_page_version", code,
        version=1, restore=routes.PageRestore(base_version=1),
    )

fields = ReportWrittenData.model_fields
actor = fields.get("concurrent_actor")
detail = next(route.response_model for route in routes.router.routes
              if isinstance(route, APIRoute) and route.path.endswith("/{page_id}") and "GET" in route.methods).model_fields
watcher_status = routes.PageList.model_fields["watcher_stopped"].annotation
print(json.dumps({
    "factory_api_version": FACTORY_API_VERSION,
    "waiting_ask_kinds": sorted(WAITING_ASK_KINDS),
    "state_answers": dict(tray.STATE_ANSWERS),
    "writer_answers": sorted(typing.get_args(tray.WriterAnswer)),
    "action_receipt_retention_ms": int(RECEIPT_RETENTION.total_seconds() * 1000),
    "actions": {
        "kinds": sorted(typing.get_args(actions.LibraryAction)),
        "request": sorted(actions.LibraryActionRequest.model_fields),
        "target": sorted(actions.LibraryActionPage.model_fields),
        "result": sorted(actions.LibraryActionResult.model_fields),
        "undo": sorted(actions.LibraryUndoRequest.model_fields),
        "reminder": sorted(contracts.PageReminder.model_fields),
    },
    "anchor": {name: getattr(contracts, name) for name in ("ANCHOR_QUOTE_MAX", "ANCHOR_QUOTE_PART", "ANCHOR_CONTEXT_MAX")},
    "source": {name: getattr(factory, name) for name in ("FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH", "FACTORY_LIBRARY_ATTACHMENT_PATH", "FACTORY_LIBRARY_PAGES_PATH", "LIBRARY_MAX_BODY_BYTES", "LIBRARY_MAX_TITLE_CHARS", "LIBRARY_WATCH_ENTRY_LIMIT")},
    "report_written_fields": sorted(fields),
    "concurrent_actor": sorted(literals(actor.annotation)) if actor else None,
    "page_actor_kinds": sorted(literals(contracts.PageActor.model_fields["kind"].annotation)),
    "page_version_fields": sorted(contracts.PageVersion.model_fields),
    "page_version_detail_fields": sorted(contracts.PageVersionDetail.model_fields),
    "page_write_result_fields": sorted(contracts.PageWriteResult.model_fields),
    "page_actor_fields": sorted(contracts.PageActor.model_fields),
    "page_version_list_fields": sorted(routes.PageVersionList.model_fields),
    "page_restore_fields": sorted(routes.PageRestore.model_fields),
    "analysis_kinds": sorted(contracts.ANALYSIS_KINDS),
    "deletable_kinds": sorted(contracts.DELETABLE_KINDS),
    "trash_retention_days": contracts.TRASH_RETENTION.total_seconds() / 86400,
    "page_list_item_fields": sorted(contracts.PageListItem.model_fields),
    "page_list_fields": sorted(routes.PageList.model_fields),
    "watcher_stop_fields": sorted(routes.WatcherStopStatus.model_fields)
        if watcher_status == (routes.WatcherStopStatus | None) else None,
    "watcher_event_fields": sorted(LibraryWatcherStoppedData.model_fields),
    "page_detail_fields": sorted(detail),
    "file_states": sorted(literals(detail["file_state"].annotation)) if "file_state" in detail else None,
    "file_restore_fields": sorted(routes.FileRestore.model_fields),
    "page_routes": sorted(
        [method, route.path.removeprefix(routes.router.prefix)]
        for route in routes.router.routes if isinstance(route, APIRoute) for method in route.methods
    ),
    "refusals": {
        "kind_not_deletable": refusal(routes.move_library_page_to_trash, "trash_page", "kind_not_deletable"),
        "file_changed": refusal(routes.restore_library_page_file, "restore_page_file", "file_changed"),
        "file_state_changed": refusal(routes.restore_library_page_file, "restore_page_file", "file_state_changed"),
        **{code: version_refusal(code) for code in ("page_file_unreadable", "page_file_not_text", "page_file_too_large", "page_file_link")},
    },
    "file_refusals": {
        "not_found": file_refusal(LibraryError("not_found")),
        "too_large": file_refusal(LibraryError("too_large", max_bytes=LIBRARY_MAX_FILE_BYTES)),
    },
}))
`;

// The paired contract test supplies the sidecar that will serve these pages:
// FACTORY_SIDECAR_CHECKOUT names a cowork-server checkout.
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;
let read: SidecarContract | undefined;
function readContract(): SidecarContract {
  read ??= JSON.parse(execFileSync('uv', [
    'run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', READ_CONTRACT,
  ], { encoding: 'utf8' }));
  return read!;
}

it.skipIf(!sidecar)('mirrors the paired sidecar\'s anchor limits, report.written fields, version, Trash and file fields', () => {
  const contract = readContract();
  expect(contract.factory_api_version).toBe(EXPECTED_FACTORY_API_VERSION);
  expect(contract.source).toEqual({ FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_LIBRARY_ATTACHMENT_PATH, FACTORY_LIBRARY_PAGES_PATH, LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_TITLE_CHARS, LIBRARY_WATCH_ENTRY_LIMIT });
  expect(contract.anchor).toEqual({ ANCHOR_QUOTE_MAX, ANCHOR_QUOTE_PART, ANCHOR_CONTEXT_MAX });
  expect(contract.report_written_fields).toEqual(expect.arrayContaining(Object.keys(READ_FIELDS)));
  expect(contract.concurrent_actor).toEqual([...PAGE_ACTOR_KINDS].sort());
  expect(contract.page_actor_kinds).toEqual([...PAGE_ACTOR_KINDS].sort());
  expect(contract.page_version_fields).toEqual(Object.keys(VERSION_FIELDS).sort());
  expect(contract.page_version_detail_fields).toEqual([...Object.keys(VERSION_FIELDS), 'body_markdown'].sort());
  expect(contract.page_write_result_fields).toEqual(Object.keys(WRITE_RESULT_FIELDS).sort());
  expect(contract.page_actor_fields).toEqual(Object.keys(ACTOR_FIELDS).sort());
  expect(contract.page_version_list_fields).toEqual(Object.keys(VERSION_LIST_FIELDS).sort());
  expect(contract.page_restore_fields).toEqual(Object.keys(RESTORE_FIELDS).sort());
  expect(contract.analysis_kinds).toEqual([...ANALYSIS_KINDS].sort());
  expect(contract.deletable_kinds).toEqual([...DELETABLE_KINDS].sort());
  expect(contract.trash_retention_days).toBe(TRASH_RETENTION_DAYS);
  expect(contract.page_list_item_fields).toEqual(expect.arrayContaining(Object.keys(LIST_ITEM_FIELDS)));
  expect(contract.page_list_fields).toEqual(expect.arrayContaining(Object.keys(PAGE_LIST_FIELDS)));
  expect(contract.watcher_stop_fields).toEqual(Object.keys(WATCHER_STOP_FIELDS).sort());
  expect(contract.watcher_event_fields).toEqual([...Object.keys(WATCHER_STOP_FIELDS), 'project_id'].sort());
  expect(contract.page_detail_fields).toEqual(expect.arrayContaining([...Object.keys(LIST_ITEM_FIELDS), ...Object.keys(DETAIL_FIELDS)]));
  expect(contract.file_states).toEqual([...PAGE_FILE_STATES].sort());
  expect(contract.file_restore_fields).toEqual(Object.keys(FILE_RESTORE_FIELDS).sort());
}, 30_000);

/* The tray's writer menu reads a working writer with an open ask of these
   kinds as needs_you, as the sidecar's writer_answer holds its send. */
it.skipIf(!sidecar)('names the ask kinds the paired sidecar holds a send for', () => {
  expect(readContract().waiting_ask_kinds).toEqual([...WAITING_ASK_KINDS].sort());
}, 30_000);

/* The tray's Send menu reads the writer's Agents row as the sidecar's
   writer_answer does. */
it.skipIf(!sidecar)("answers each Agents state as the paired sidecar's STATE_ANSWERS does, from the same answers", () => {
  const contract = readContract();
  const answers = {
    idle: true, working: true, needs_you: true, no_input_state: true, stopped: true, tab_gone: true,
  } satisfies Record<TrayRowAnswer, true>;
  expect(contract.state_answers).toEqual(STATE_ANSWERS);
  expect(contract.writer_answers).toEqual(Object.keys(answers).sort());
}, 30_000);

it.skipIf(!sidecar)('posts and undoes the exact Library action accepted by the paired sidecar', async () => {
  const contract = readContract();
  const kinds = { mark_read: true, remind: true, remind_now: true, trash: true } satisfies Record<PageAction, true>;
  const request = { request_id: true, project_id: true, action: true, pages: true, until: true } satisfies Record<keyof PageActionRequest, true>;
  const target = { page_id: true, head_version: true } satisfies Record<keyof PageActionTarget, true>;
  const result = { action_id: true, changed_page_ids: true } satisfies Record<keyof PageActionResult, true>;
  const reminder = { until: true } satisfies Record<keyof PageReminder, true>;
  expect(PAGE_ACTION_RETRY_MS).toBeLessThanOrEqual(contract.action_receipt_retention_ms);
  expect(contract.actions).toEqual({
    kinds: Object.keys(kinds).sort(), request: Object.keys(request).sort(), target: Object.keys(target).sort(),
    result: Object.keys(result).sort(), undo: ['project_id'], reminder: Object.keys(reminder),
  });
  const id = 'eb247f4e-4d73-40f6-91a2-2dc0641a9c35';
  const body: PageActionRequest = {
    action: 'remind', pages: [{ page_id: 'pg_1', head_version: 2 }], project_id: 'project', request_id: id,
    until: '2030-04-07T09:00:00Z',
  };
  const fetch = vi.mocked(authFetch);
  fetch.mockClear();
  fetch.mockImplementation(async () => Response.json({ action_id: id, changed_page_ids: ['pg_1'] }));
  const signal = new AbortController().signal;
  await applyPageAction(body, signal);
  await undoPageAction(id, 'project', signal);
  const sent = fetch.mock.calls.map(([url, init]) => [
    init?.method, new URL(String(url)).pathname.replace(FACTORY_LIBRARY_PAGES_PATH, '').replace(id, '{action_id}'),
  ]);
  expect(sent).toEqual([['POST', '/actions'], ['POST', '/actions/{action_id}/undo']]);
  expect(contract.page_routes).toEqual(expect.arrayContaining(sent));
  expect(fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([body, { project_id: 'project' }]);
  fetch.mockClear();
}, 30_000);

/* The sidecar's 409 for `code`, as the window receives it. */
function conflict(contract: SidecarContract, code: string): Response {
  const answer = contract.refusals[code];
  if (!answer) throw new Error(`The sidecar answered nothing for ${code}`);
  return Response.json(answer.body, { status: answer.status });
}

it.skipIf(!sidecar)('sends Delete, Restore and Restore file to routes the paired sidecar serves, and reads its 409 bodies', async () => {
  const contract = readContract();
  vi.mocked(authFetch).mockImplementation(async () => new Response(null, { status: 204 }));
  await moveToTrash('pg_1');
  await restoreFromTrash('pg_1');
  await restoreFile('pg_1');
  const sent = vi.mocked(authFetch).mock.calls.map(([url, init]) => [
    init?.method, new URL(String(url)).pathname.replace(FACTORY_LIBRARY_PAGES_PATH, '').replace('/pg_1', '/{page_id}'),
  ]);
  expect(sent).toEqual([['DELETE', '/{page_id}'], ['POST', '/{page_id}/restore'], ['POST', '/{page_id}/file']]);
  expect(contract.page_routes).toEqual(expect.arrayContaining(sent));

  const codes = ['kind_not_deletable', 'file_changed', 'file_state_changed', 'page_file_unreadable',
    'page_file_not_text', 'page_file_too_large', 'page_file_link'];
  expect(contract.refusals).toEqual(Object.fromEntries(codes.map(code =>
    [code, { status: 409, body: { detail: { error: code } } }])));
  vi.mocked(authFetch).mockResolvedValueOnce(conflict(contract, 'kind_not_deletable'));
  await expect(moveToTrash('pg_1')).rejects.toMatchObject({ status: 409, code: 'kind_not_deletable' });
  for (const code of ['file_changed', 'file_state_changed'] as const) {
    vi.mocked(authFetch).mockResolvedValueOnce(conflict(contract, code));
    await expect(restoreFile('pg_1')).resolves.toBe(code);
  }
  const states: [string, PageFileState][] = [
    ['page_file_link', 'link'],
    ['page_file_unreadable', 'unreadable'], ['page_file_not_text', 'not_text'], ['page_file_too_large', 'too_large'],
  ];
  for (const [code, state] of states) {
    vi.mocked(authFetch).mockResolvedValueOnce(conflict(contract, code));
    expect(refusedFileState(await restoreVersion('pg_1', 1, 1).catch((error: unknown) => error))).toBe(state);
  }
}, 30_000);

it.skipIf(!sidecar)('reads page images from the route the paired sidecar serves, which desktop main binds to the page\'s store, and reads its 404 and 413', async () => {
  const contract = readContract();
  expect(contract.file_refusals).toEqual({
    not_found: { status: 404, body: { detail: 'not_found' } },
    too_large: { status: 413, body: { detail: { error: 'too_large', max_bytes: expect.any(Number) } } },
  });
  vi.mocked(authFetch).mockReset();
  const { result } = renderHook(() => usePageImages('pg_1', 'findings/x.md', ''));
  const { images } = result.current!;
  const states: [string, 'not_found' | 'too_large', PageImageResult][] = [
    ['images/missing.png', 'not_found', { kind: 'notFound' }], ['images/large.png', 'too_large', { kind: 'tooLarge' }],
  ];
  for (const [path, code, state] of states) {
    const { status, body } = contract.file_refusals[code]!;
    vi.mocked(authFetch).mockResolvedValueOnce(Response.json(body, { status }));
    images.load(path, 0);
    await waitFor(() => expect(images.current(path)).toEqual(state));
  }

  const sent = vi.mocked(authFetch).mock.calls.map(([url]) => new URL(String(url)).pathname);
  for (const path of sent) expect(documentStoreRequest(path, 'GET')).toBe('read');
  const routes = sent.map(path => ['GET', path.replace(FACTORY_LIBRARY_PAGES_PATH, '').replace(/^\/pg_1\/files\/.+$/, '/{page_id}/files/{path:path}')]);
  expect(routes).toEqual([['GET', '/{page_id}/files/{path:path}'], ['GET', '/{page_id}/files/{path:path}']]);
  expect(contract.page_routes).toEqual(expect.arrayContaining(routes));
}, 30_000);
