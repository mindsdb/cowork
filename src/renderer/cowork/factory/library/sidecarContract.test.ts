import { parsePassageWriter, parseThread } from './threadModel';
import { FACTORY_LIBRARY_THREAD_PATH, FACTORY_LIBRARY_THREADS_PATH, libraryThreadsPath } from '../../../../shared/library-threads';
import { execFileSync } from 'node:child_process';
import { renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { FACTORY_API_MARKER_MAX_CHARS, FACTORY_API_MARKER_PATTERN, FACTORY_API_MARKERS } from '../factoryVersion';
import { authFetch } from '../../api';
import { documentStoreRequest } from '../../../../main/factory/library-document';
import { PAGE_ACTION_RETRY_MS } from './pageActionQueue';
import { ANCHOR_CONTEXT_MAX, ANCHOR_QUOTE_MAX, ANCHOR_QUOTE_PART } from './anchorResolver';
import type { PageImageResult } from './pageImages';
import {
  storeProjectImage, uploadPastedImage, type PageImageUploadResult, type ProjectImageResult,
} from './imageIntake';
import { usePageImages } from './usePageImages';
import { namesPageFile, relativePageTarget } from './relativePage';
import { STATE_ANSWERS, type TrayRowAnswer } from './trayModel';
import { FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_LIBRARY_ATTACHMENT_PATH, FACTORY_LIBRARY_FOLDER_TREE_PATH, FACTORY_LIBRARY_PAGES_PATH, FACTORY_LIBRARY_PASSAGE_WRITER_PATH, passageWriterPath, type TrayAnchor, LIBRARY_FOLDER_LEVEL_MAX, LIBRARY_FOLDER_LEVEL_PART, LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_FILE_BYTES, LIBRARY_MAX_TITLE_CHARS, LIBRARY_WATCH_ENTRY_LIMIT } from '../../../../shared/factory-contract';
import {
  ANALYSIS_KINDS, applyPageAction, deleteArchivedPage, DELETABLE_KINDS, FIRST_READ_REFUSALS, LISTED_FILE_KINDS, moveToTrash, PAGE_ACTOR_KINDS, PAGE_FILE_ORIGINS,
  PAGE_FILE_STATES, PASTED_IMAGE_MEDIA_TYPES, readFailure, readPage, refusedFileState, restoreFile, restoreFromTrash, undoPageAction,
  restoreVersion, savePageVersion, uploadPageImage, uploadProjectImage, type ArchivedPageDelete, type FileRestore, type PastedImage,
  type PageActor, type PageDetail, type ProjectImage,
  type PageFileState, type PageRestore,
  type PageAction, type PageActionRequest, type PageActionTarget, type PageActionResult, type PageReminder, type PageSave,
  type PageList, type PageSummary, type PageVersion, type PageVersionList, type PageVersionRun, type PageWriteResult, type WatcherStopped, type WrittenVersion,
  type FolderLevel, type FolderNode,
} from './pages';
import { saveFailure, type SaveFailure } from './usePageSave';
import { openedAhead, WAITING_ASK_KINDS, type AskKind } from '../asks/types';
import type { FactoryEventSource } from '../../../../shared/factory-contract';

vi.mock('../../api', async importOriginal => ({
  ...await importOriginal<typeof import('../../api')>(),
  authFetch: vi.fn(),
  BASE: 'http://localhost/api/v1',
}));

/* The anchor of a selected passage, as the reader sends it. */
const PASSAGE: TrayAnchor = { page_id: 'pg_1', version: 3, block_line: 11, quote: 'the selected text', end_quote: null, prefix: '', suffix: '' };

/* The fields of a `report.written` frame's data that useLibraryPages reads. */
const READ_FIELDS = {
  page_id: true, version: true, concurrent_with: true, concurrent_actor: true, actor_name: true,
} satisfies Record<keyof WrittenVersion | 'page_id', true>;

/* The fields of a stored version that the Versions panel and the diff read,
   and of the restore's answer. */
const VERSION_FIELDS = {
  page_id: true, version: true, sha256: true, base_version: true, actor: true, actor_name: true, actor_flow_agent: true,
  summary: true, restored_from: true, created_at: true,
} satisfies Record<keyof PageVersion, true>;
const WRITE_RESULT_FIELDS = {
  page_id: true, version: true, concurrent_with: true,
} satisfies Record<keyof PageWriteResult, true>;
const ACTOR_FIELDS = { kind: true, id: true, name: true, provider: true } satisfies Record<keyof PageActor, true>;
const PAGE_LIST_FIELDS = { pages: true, watcher_stopped: true } satisfies Record<keyof PageList, true>;
/* A level of the project's own Library folder, and a folder in it, as the folder group reads them. */
const FOLDER_LEVEL_FIELDS = {
  dir: true, folder_name: true, total: true, unread: true, images: true, away: true, folders: true, pages: true, next: true,
} satisfies Record<keyof FolderLevel, true>;
const FOLDER_NODE_FIELDS = { name: true, path: true, total: true, unread: true, images: true } satisfies Record<keyof FolderNode, true>;
const WATCHER_STOP_FIELDS = { entries: true, largest_folder: true } satisfies Record<keyof WatcherStopped, true>;
/* The list route's answer, the restore route's body and the save route's body. */
const VERSION_LIST_FIELDS = { versions: true, runs: true } satisfies Record<keyof PageVersionList, true>;
const VERSION_RUN_FIELDS = {
  first_version: true, last_version: true, base_version: true,
} satisfies Record<keyof PageVersionRun, true>;
const RESTORE_FIELDS = { base_version: true, restore_id: true } satisfies Record<keyof PageRestore, true>;
const SAVE_FIELDS = {
  base_version: true, body_markdown: true, save_id: true, summary: true,
} satisfies Record<keyof PageSave, true>;
/* A save's id, as the window sends it. */
const SAVE_ID = '6f1c2a4e-3b5d-4c7e-8f90-1a2b3c4d5e6f';
/* Restore file's body. */
const FILE_RESTORE_FIELDS = { confirmed: true } satisfies Record<keyof FileRestore, true>;
/* Delete for good's body. */
const ARCHIVED_DELETE_FIELDS = { keep_file: true } satisfies Record<keyof ArchivedPageDelete, true>;
/* The fields the Library reads to place rows, show file notices and paths,
   say what Delete for good does to a file, and refresh the reader. */
const LIST_ITEM_FIELDS = {
  is_findings_document: true, trashed_at: true, file_missing: true, file_link: true, file_origin: true, remind_later: true, delete_keeps_file: true,
  linear_sync: true,
} satisfies Partial<Record<keyof PageSummary, true>>;
const DETAIL_FIELDS = { file_state: true, watcher_stopped: true, image_revision: true } satisfies Partial<Record<keyof PageDetail, true>>;
/* A stored pasted image, the image upload's answer. */
const PASTED_IMAGE_FIELDS = { path: true, link: true, size: true, media_type: true } satisfies Record<keyof PastedImage, true>;
/* A stored project image, the project image upload's answer. */
const PROJECT_IMAGE_FIELDS = { ...PASTED_IMAGE_FIELDS, absolute_path: true } satisfies Record<keyof ProjectImage, true>;

/* What the paired sidecar holds for each mirror: its anchor limits, the
   fields of `ReportWrittenData`, and the actor kinds `concurrent_actor` and
   `PageActor.kind` allow (null when the field is missing). */
interface SidecarContract {
  margin: { thread: unknown; list: string; item: string; create: string[]; reply: string[]; methods: string[] };
  passage_writer: { path: string; methods: string[]; anchor: unknown; answers: unknown[] };
  /* The sidecar's own read of its marker folder, with the name rule it holds the folder to. */
  factory_api: { markers: string[]; pattern: string; max_chars: number };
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
  page_version_run_fields: string[];
  page_restore_fields: string[];
  analysis_kinds: string[];
  page_save_fields: string[];
  deletable_kinds: string[];
  action_receipt_retention_ms: number;
  page_list_item_fields: string[];
  page_list_fields: string[];
  /* The folder group's level read: its path, part sizes, answer fields, the
     kinds of file it takes, and the query parameters its route and the list
     route take. */
  folder_tree: {
    source: Record<string, string | number>;
    level_fields: string[];
    node_fields: string[];
    routes: [string, string][];
    level_kinds: string[];
    image_suffixes: string[];
    level_params: string[];
    list_params: string[];
  };
  watcher_stop_fields: string[];
  watcher_event_fields: string[];
  page_detail_fields: string[];
  /* The literals `PageDetail.file_state` allows, or null when it has no such field. */
  file_states: string[] | null;
  /* The literals a list item's `file_origin` allows, or null when it has no such field. */
  file_origins: string[] | null;
  file_restore_fields: string[];
  archived_delete_fields: string[];
  /* Each method and path the Library pages router serves, the path under
     FACTORY_LIBRARY_PAGES_PATH with `{page_id}` for the page. */
  page_routes: [string, string][];
  /* What a write route answers when its Library call refuses with the code
     that keys it, or null when it answers nothing. */
  refusals: Record<string, SidecarRefusal | null>;
  /* What the page route answers to each refusal of a first read, the
     sidecar's FirstReadRefusal, which keys it. */
  first_read_refusals: Record<string, SidecarRefusal | null>;
  /* The same for the save route, which answers each of its refusals with
     its own status, and for the version restore's refusals it shares. */
  save_refusals: Record<string, SidecarRefusal | null>;
  restore_refusals: Record<string, SidecarRefusal | null>;
  /* What the save route answers, in a desktop launch, to a save without the
     window's proof: the refusal of the WindowProof check it declares. */
  window_proof_refusal: SidecarRefusal;
  /* What the page-file route answers when its read refuses with the code that keys it. */
  file_refusals: Record<'not_found' | 'too_large', SidecarRefusal | null>;
  /* The fields and image types of the image upload's answer, the sidecar's
     `PastedImage`, or null when the sidecar has none, and the multipart
     fields the upload route declares. */
  pasted_image: { fields: string[]; media_types: string[]; form: string[] } | null;
  /* What the image upload route answers, in a desktop launch, to a paste
     with the window's proof that its store refuses with the code that keys it. */
  pasted_image_refusals: Record<string, SidecarRefusal>;
  /* The fields of the project image upload's answer, the sidecar's
     `ProjectImage`, and the multipart fields its route declares. */
  project_image: { fields: string[]; form: string[] };
  /* Each method and path the Library projects router serves, the path
     under /api/v1/factory/library/projects with `{project_id}` for the project. */
  project_routes: [string, string][];
  /* What the project image route answers, in a desktop launch, to an image
     with the window's proof that its store refuses with the code that keys
     it, and to one without the proof under `window_proof_required`. */
  project_image_refusals: Record<string, SidecarRefusal>;
}

interface SidecarRefusal {
  status: number;
  body: unknown;
  /* The refusal's headers, such as a busy store's Retry-After, when it has any. */
  headers?: Record<string, string>;
}

const READ_CONTRACT = `
import json, typing
from datetime import UTC, datetime
from unittest import mock
from fastapi import FastAPI, HTTPException
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from cowork.factory import contract as factory, library_contracts as contracts, library_routes as routes, tray
from cowork.factory import library_action_contracts as actions
from cowork.api.v1.endpoints.guards import require_single_user
from cowork.factory import library_files, library_thread_routes, library_threads
from cowork.factory.library_threads import LibraryThread, ThreadCreate, ThreadEntry
from cowork.factory.tray_contracts import TrayThreadReply
from cowork.factory.library_actions import RECEIPT_RETENTION
from cowork.factory.events import LibraryWatcherStoppedData, ReportWrittenData
from cowork.factory.library import LibraryError
from cowork.factory.schemas import FACTORY_API_MARKER_MAX_CHARS, FACTORY_API_MARKER_PATTERN, factory_api_markers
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
            answered = {"status": raised.status_code, "body": {"detail": raised.detail}}
            return {**answered, "headers": raised.headers} if raised.headers else answered
    return None

def refusal(handler, call, code, **arguments):
    return answer(handler, call, LibraryError(code), request=None, **arguments)

def window_proof_refusal():
    # The save route's answer, in a desktop launch, to a save that carries no
    # window proof, as FastAPI runs the route's dependencies and sends it.
    app = FastAPI()
    app.include_router(routes.router)
    with mock.patch.object(routes.app_secret, "held_handoff", return_value=object()):
        response = TestClient(app).post(
            routes.pages_router.prefix + "/pg_1/versions",
            json={"base_version": 1, "body_markdown": "x", "save_id": "${SAVE_ID}"},
        )
    reason = response.headers.get("X-Cowork-Reason")
    return {"status": response.status_code, "body": response.json(), "headers": {"X-Cowork-Reason": reason} if reason else {}}

def file_refusal(error):
    return answer(routes.read_library_page_file, "read_page_image", error, path="images/x.png")

def version_refusal(code):
    return refusal(
        routes.restore_library_page_version, "restore_page_version", code,
        version=1, restore=routes.PageRestore(base_version=1, restore_id="${SAVE_ID}"),
    )

#: The details save_page_version raises a refusal with: a body over the limit names its size and the limit.
SAVE_REFUSAL_DETAILS = {"too_large": {"size": 1, "limit": 1}, "user_story_signed": {"signed_version": 2}}

def first_read_refusal(code):
    # The page route's answer, in a desktop launch, to a first read that its
    # store refuses with code.
    return refusal(routes.read_library_page, "get_window_page", code)

def save_refusal(code):
    return answer(
        routes.save_library_page_version, "save_page_version", LibraryError(code, **SAVE_REFUSAL_DETAILS.get(code, {})),
        request=None, save=routes.PageSave(base_version=1, body_markdown="x", save_id="${SAVE_ID}"),
    )

#: The details store_pasted_image raises a refusal with: an image over the limit names the limit.
PASTED_IMAGE_REFUSAL_DETAILS = {"too_large": {"max_bytes": factory.LIBRARY_MAX_FILE_BYTES}}

def pasted_image_refusal(code):
    # The image route's answer, in a desktop launch, to a paste that carries
    # the window's proof and that the store refuses with code, as FastAPI
    # parses the multipart upload, runs the route's dependencies and sends it.
    # The upload sends one file under each field the route declares, and the
    # stubbed store never reads its bytes.
    app = FastAPI()
    app.include_router(routes.router)
    error = LibraryError(code, **PASTED_IMAGE_REFUSAL_DETAILS.get(code, {}))
    with (
        mock.patch.object(routes, "store_pasted_image", side_effect=error),
        mock.patch.object(routes, "library_owner", return_value="owner"),
        mock.patch.object(routes, "get_app_settings"),
        mock.patch.object(routes.app_secret, "held_handoff", return_value=object()),
        mock.patch.object(routes.app_secret, "window_proof_matches", return_value=True),
    ):
        response = TestClient(app).post(
            routes.pages_router.prefix + "/pg_1/images",
            files={name: ("x.png", b"x", "image/png") for name in pasted_image_form},
        )
    return {"status": response.status_code, "body": response.json()}

def project_image_app():
    # The Library's routes as the sidecar serves them on the desktop's own
    # install, which is one person's, as require_single_user checks.
    app = FastAPI()
    app.include_router(routes.router)
    app.dependency_overrides[require_single_user] = lambda: None
    return app

def post_project_image(app):
    # One file under each multipart field the project image route declares.
    return TestClient(app).post(
        routes.projects_router.prefix + "/pj_1/images",
        files={name: ("x.png", b"x", "image/png") for name in project_image_form},
    )

def project_image_refusal(code):
    # The project image route's answer, in a desktop launch, to an image that
    # carries the window's proof and that the store refuses with code. The
    # stubbed store never reads its bytes.
    error = LibraryError(code, **PASTED_IMAGE_REFUSAL_DETAILS.get(code, {}))
    with (
        mock.patch.object(routes, "store_project_image", side_effect=error),
        mock.patch.object(routes, "library_owner", return_value="owner"),
        mock.patch.object(routes, "get_app_settings"),
        mock.patch.object(routes.app_secret, "held_handoff", return_value=object()),
        mock.patch.object(routes.app_secret, "window_proof_matches", return_value=True),
    ):
        response = post_project_image(project_image_app())
    return {"status": response.status_code, "body": response.json()}

def project_image_window_proof_refusal():
    # The project image route's answer, in a desktop launch, to an image
    # without the window's proof, as the WindowProof check refuses it.
    with mock.patch.object(routes.app_secret, "held_handoff", return_value=object()):
        response = post_project_image(project_image_app())
    reason = response.headers.get("X-Cowork-Reason")
    return {"status": response.status_code, "body": response.json(), "headers": {"X-Cowork-Reason": reason} if reason else {}}

fields = ReportWrittenData.model_fields
actor = fields.get("concurrent_actor")
detail = next(route.response_model for route in routes.router.routes
              if isinstance(route, APIRoute) and route.path.endswith("/{page_id}") and "GET" in route.methods).model_fields
watcher_status = routes.PageList.model_fields["watcher_stopped"].annotation
origin = contracts.PageListItem.model_fields.get("file_origin")
pasted_image = getattr(library_files, "PastedImage", None)
# The multipart fields the image route declares, each by the name a request sends it under.
pasted_image_form = next(
    [field.alias for field in route.dependant.body_params] for route in routes.router.routes
    if isinstance(route, APIRoute) and route.path.endswith("/{page_id}/images") and "POST" in route.methods
)
# The multipart fields the project image route declares.
project_image_form = next(
    [field.alias for field in route.dependant.body_params] for route in routes.projects_router.routes
    if isinstance(route, APIRoute) and route.path.endswith("/{project_id}/images") and "POST" in route.methods
)
margin = LibraryThread(
    thread_id="one-thread", page_id="one-page", state="open", revision=1, to="writer",
    matched_version=4, matched_line=14, anchor={"page_id": "one-page", "version": 3, "block_line": 11, "quote": "the selected text",
            "end_quote": None, "prefix": "", "suffix": ""},
    entries=[ThreadEntry(author="user", text="Local comment", created_at=datetime.now(UTC), send_id=None)],
    send_ids=[], resolve_wait=None, returned=[],
)
print(json.dumps({
    "passage_writer": {
        "path": factory.FACTORY_LIBRARY_PASSAGE_WRITER_PATH,
        "methods": sorted(
            method for route in library_thread_routes.router.routes
            if isinstance(route, APIRoute) and route.path.endswith("/passage-writer") for method in route.methods
        ),
        "anchor": contracts.Anchor.model_validate_json('${JSON.stringify(PASSAGE)}').model_dump(mode="json"),
        "answers": [library_threads.PassageWriter(session_id=writer).model_dump(mode="json") for writer in ("plan-12", None)],
    },
    "margin": {
        "thread": margin.model_dump(mode="json"), "list": factory.FACTORY_LIBRARY_THREADS_PATH,
        "item": factory.FACTORY_LIBRARY_THREAD_PATH, "create": sorted(ThreadCreate.model_fields),
        "reply": sorted(TrayThreadReply.model_fields),
        "methods": sorted(
            method for route in library_thread_routes.router.routes
            if isinstance(route, APIRoute) and "/threads" in route.path for method in route.methods
        ),
    },
    "factory_api": {
        "markers": list(factory_api_markers()),
        "pattern": FACTORY_API_MARKER_PATTERN,
        "max_chars": FACTORY_API_MARKER_MAX_CHARS,
    },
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
    "source": {name: getattr(factory, name) for name in ("FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH", "FACTORY_LIBRARY_ATTACHMENT_PATH", "FACTORY_LIBRARY_PAGES_PATH", "LIBRARY_MAX_BODY_BYTES", "LIBRARY_MAX_FILE_BYTES", "LIBRARY_MAX_TITLE_CHARS", "LIBRARY_WATCH_ENTRY_LIMIT")},
    "report_written_fields": sorted(fields),
    "concurrent_actor": sorted(literals(actor.annotation)) if actor else None,
    "page_actor_kinds": sorted(literals(contracts.PageActor.model_fields["kind"].annotation)),
    "page_version_fields": sorted(contracts.PageVersion.model_fields),
    "page_version_detail_fields": sorted(contracts.PageVersionDetail.model_fields),
    "page_write_result_fields": sorted(contracts.PageWriteResult.model_fields),
    "page_actor_fields": sorted(contracts.PageActor.model_fields),
    "page_version_list_fields": sorted(routes.PageVersionList.model_fields),
    "page_version_run_fields": sorted(contracts.PageVersionRun.model_fields),
    "page_restore_fields": sorted(routes.PageRestore.model_fields),
    "analysis_kinds": sorted(contracts.ANALYSIS_KINDS),
    "page_save_fields": sorted(routes.PageSave.model_fields),
    "deletable_kinds": sorted(contracts.DELETABLE_KINDS),
    "page_list_item_fields": sorted(contracts.PageListItem.model_fields),
    "page_list_fields": sorted(routes.PageList.model_fields),
    "folder_tree": {
        "source": {name: getattr(factory, name) for name in ("FACTORY_LIBRARY_FOLDER_TREE_PATH", "LIBRARY_FOLDER_LEVEL_PART", "LIBRARY_FOLDER_LEVEL_MAX")},
        "level_fields": sorted(contracts.FolderLevel.model_fields),
        "node_fields": sorted(contracts.FolderNode.model_fields),
        "routes": sorted(
            [method, "/api/v1/factory" + route.path]
            for route in routes.folder_tree_router.routes if isinstance(route, APIRoute) for method in route.methods
        ),
        "level_kinds": sorted(typing.get_args(typing.get_type_hints(routes.read_library_folder_level)["kind"])),
        "image_suffixes": contracts._IMAGE_SUFFIXES,
        "level_params": sorted(
            p.alias for route in routes.folder_tree_router.routes if isinstance(route, APIRoute) for p in route.dependant.query_params
        ),
        "list_params": sorted(
            p.alias for route in routes.pages_router.routes if isinstance(route, APIRoute) and route.endpoint is routes.read_library_pages
            for p in route.dependant.query_params
        ),
    },
    "watcher_stop_fields": sorted(routes.WatcherStopStatus.model_fields)
        if watcher_status == (routes.WatcherStopStatus | None) else None,
    "watcher_event_fields": sorted(LibraryWatcherStoppedData.model_fields),
    "page_detail_fields": sorted(detail),
    "file_states": sorted(literals(detail["file_state"].annotation)) if "file_state" in detail else None,
    "file_origins": sorted(literals(origin.annotation)) if origin else None,
    "file_restore_fields": sorted(routes.FileRestore.model_fields),
    "archived_delete_fields": sorted(routes.ArchivedPageDelete.model_fields),
    "page_routes": sorted(
        [method, route.path.removeprefix(routes.pages_router.prefix)]
        for route in routes.pages_router.routes if isinstance(route, APIRoute) for method in route.methods
    ),
    "project_routes": sorted(
        [method, route.path.removeprefix(routes.projects_router.prefix)]
        for route in routes.projects_router.routes if isinstance(route, APIRoute) for method in route.methods
    ),
    "refusals": {
        "kind_not_deletable": refusal(routes.move_library_page_to_trash, "trash_page", "kind_not_deletable"),
        **{
            code: refusal(routes.delete_archived_library_page, "delete_archived", code, delete=routes.ArchivedPageDelete(keep_file=False))
            for code in ("not_archived", "page_file_unwritable", "page_file_kept")
        },
        "file_changed": refusal(routes.restore_library_page_file, "restore_page_file", "file_changed"),
        "file_state_changed": refusal(routes.restore_library_page_file, "restore_page_file", "file_state_changed"),
        **{code: version_refusal(code) for code in ("page_file_unreadable", "page_file_not_text", "page_file_too_large", "page_file_link")},
    },
    "first_read_refusals": {code: first_read_refusal(code) for code in typing.get_args(factory.FirstReadRefusal)},
    "save_refusals": {code: save_refusal(code) for code in typing.get_args(factory.SaveRefusal)},
    "restore_refusals": {code: version_refusal(code) for code in ("page_file_read_only", "disk_full", "store_busy")},
    "window_proof_refusal": window_proof_refusal(),
    "pasted_image": {
        "fields": sorted(pasted_image.model_fields),
        "media_types": sorted(literals(pasted_image.model_fields["media_type"].annotation)),
        "form": pasted_image_form,
    } if pasted_image else None,
    # Each code the image route answers with its own status, and the page
    # routes' not_found for a page gone or in the Trash.
    "pasted_image_refusals": {
        code: pasted_image_refusal(code) for code in (*routes._PASTED_IMAGE_REFUSALS, "not_found")
    },
    "project_image": {"fields": sorted(library_files.ProjectImage.model_fields), "form": project_image_form},
    # Each code the project image route answers with its own status, the
    # not_found of a project the store doesn't hold, and the window proof's refusal.
    "project_image_refusals": {
        **{code: project_image_refusal(code) for code in (*routes._PASTED_IMAGE_REFUSALS, "not_found")},
        "window_proof_required": project_image_window_proof_refusal(),
    },
    "file_refusals": {
        "not_found": file_refusal(LibraryError("not_found")),
        "too_large": file_refusal(LibraryError("too_large", max_bytes=factory.LIBRARY_MAX_FILE_BYTES)),
    },
}))
`;

/* Validates the JSON body of a save with the sidecar's PageSave, and its 201
   answer with PageWriteResult, and prints what each model holds: the fields
   the save set, and the whole answer. A body or answer the models refuse
   fails the run. */
const CHECK_SAVE = `
import json, sys
from cowork.factory import library_contracts as contracts, library_routes as routes

sent = json.load(sys.stdin)
print(json.dumps({
    "save": routes.PageSave.model_validate_json(sent["save"]).model_dump(mode="json", exclude_unset=True),
    "answer": contracts.PageWriteResult.model_validate_json(sent["answer"]).model_dump(mode="json"),
}))
`;

/* Validates the JSON body of a Delete for good with the sidecar's
   ArchivedPageDelete, which takes a strict boolean and no other field, and
   prints what it holds. A body the model refuses fails the run. */
const CHECK_DELETE = `
import sys
from cowork.factory import library_routes as routes

print(routes.ArchivedPageDelete.model_validate_json(sys.stdin.read()).model_dump_json())
`;

/* What the save sent, and what the sidecar answered, each as JSON text. */
interface SaveExchange {
  save: string;
  answer: string;
}

// The paired contract test supplies the sidecar that will serve these pages:
// FACTORY_SIDECAR_CHECKOUT names a cowork-server checkout.
const sidecar = process.env.FACTORY_SIDECAR_CHECKOUT;

/* Runs a Python script in the sidecar checkout's environment and answers what it prints. */
function sidecarPython(script: string, input?: string): string {
  return execFileSync('uv', [
    'run', '--locked', '--inexact', '--directory', sidecar!, 'python', '-c', script,
  ], { encoding: 'utf8', input });
}

let read: SidecarContract | undefined;
function readContract(): SidecarContract {
  read ??= JSON.parse(sidecarPython(READ_CONTRACT));
  return read!;
}

it.skipIf(!sidecar)('mirrors the paired sidecar\'s anchor limits, report.written fields, API markers, Trash and file fields', () => {
  const contract = readContract();
  expect(contract.factory_api).toEqual({
    markers: FACTORY_API_MARKERS, pattern: FACTORY_API_MARKER_PATTERN.source, max_chars: FACTORY_API_MARKER_MAX_CHARS,
  });
  expect(contract.source).toEqual({ FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_LIBRARY_ATTACHMENT_PATH, FACTORY_LIBRARY_PAGES_PATH, LIBRARY_MAX_BODY_BYTES, LIBRARY_MAX_FILE_BYTES, LIBRARY_MAX_TITLE_CHARS, LIBRARY_WATCH_ENTRY_LIMIT });
  expect(contract.anchor).toEqual({ ANCHOR_QUOTE_MAX, ANCHOR_QUOTE_PART, ANCHOR_CONTEXT_MAX });
  expect(contract.report_written_fields).toEqual(expect.arrayContaining(Object.keys(READ_FIELDS)));
  expect(contract.concurrent_actor).toEqual([...PAGE_ACTOR_KINDS].sort());
  expect(contract.page_actor_kinds).toEqual([...PAGE_ACTOR_KINDS].sort());
  expect(contract.page_version_fields).toEqual(Object.keys(VERSION_FIELDS).sort());
  expect(contract.page_version_detail_fields).toEqual([...Object.keys(VERSION_FIELDS), 'body_markdown'].sort());
  expect(contract.page_write_result_fields).toEqual(Object.keys(WRITE_RESULT_FIELDS).sort());
  expect(contract.page_actor_fields).toEqual(Object.keys(ACTOR_FIELDS).sort());
  expect(contract.page_version_list_fields).toEqual(Object.keys(VERSION_LIST_FIELDS).sort());
  expect(contract.page_version_run_fields).toEqual(Object.keys(VERSION_RUN_FIELDS).sort());
  expect(contract.page_restore_fields).toEqual(Object.keys(RESTORE_FIELDS).sort());
  expect(contract.analysis_kinds).toEqual([...ANALYSIS_KINDS].sort());
  expect(contract.page_save_fields).toEqual(Object.keys(SAVE_FIELDS).sort());
  expect(contract.deletable_kinds).toEqual([...DELETABLE_KINDS].sort());
  expect(contract.page_list_item_fields).toEqual(expect.arrayContaining(Object.keys(LIST_ITEM_FIELDS)));
  expect(contract.page_list_fields).toEqual(expect.arrayContaining(Object.keys(PAGE_LIST_FIELDS)));
  expect(contract.folder_tree.source).toEqual({ FACTORY_LIBRARY_FOLDER_TREE_PATH, LIBRARY_FOLDER_LEVEL_PART, LIBRARY_FOLDER_LEVEL_MAX });
  expect(contract.folder_tree.level_fields).toEqual(Object.keys(FOLDER_LEVEL_FIELDS).sort());
  expect(contract.folder_tree.node_fields).toEqual(Object.keys(FOLDER_NODE_FIELDS).sort());
  expect(contract.folder_tree.routes).toEqual([['GET', FACTORY_LIBRARY_FOLDER_TREE_PATH]]);
  expect(contract.folder_tree.level_params).toEqual(['after', 'dir', 'kind', 'limit', 'project_id']);
  expect(contract.folder_tree.level_kinds).toEqual([...LISTED_FILE_KINDS].sort());
  expect(contract.folder_tree.list_params).toEqual(expect.arrayContaining(['folder_tree', 'path']));
  // The desktop binds the level read to the document store as a read.
  expect(documentStoreRequest(FACTORY_LIBRARY_FOLDER_TREE_PATH, 'GET')).toBe('read');
  expect(contract.watcher_stop_fields).toEqual(Object.keys(WATCHER_STOP_FIELDS).sort());
  expect(contract.watcher_event_fields).toEqual([...Object.keys(WATCHER_STOP_FIELDS), 'project_id'].sort());
  expect(contract.page_detail_fields).toEqual(expect.arrayContaining([...Object.keys(LIST_ITEM_FIELDS), ...Object.keys(DETAIL_FIELDS)]));
  expect(contract.file_states).toEqual([...PAGE_FILE_STATES].sort());
  expect(contract.file_origins).toEqual([...PAGE_FILE_ORIGINS].sort());
  expect(contract.file_restore_fields).toEqual(Object.keys(FILE_RESTORE_FIELDS).sort());
  expect(contract.archived_delete_fields).toEqual(Object.keys(ARCHIVED_DELETE_FIELDS).sort());
}, 30_000);

it.skipIf(!sidecar)('opens relative links to every image suffix the paired sidecar lists', () => {
  const suffixes = readContract().folder_tree.image_suffixes;
  expect(suffixes.length).toBeGreaterThan(0);
  for (const suffix of suffixes) {
    for (const name of [`shot${suffix}`, `shot${suffix.toUpperCase()}`]) {
      expect(namesPageFile(name)).toBe(true);
      expect(relativePageTarget('notes/page.md', name)).toEqual({ id: null, path: `notes/${name}` });
    }
  }
  for (const name of ['shot.svg', 'shot.avif', 'shot.bmp', 'shot.pdf']) {
    expect(namesPageFile(name)).toBe(false);
    expect(relativePageTarget('notes/page.md', name)).toBeNull();
  }
}, 30_000);

/* The tray's writer menu reads a working writer with an open ask of these
   kinds as needs_you, as the sidecar's writer_answer holds its send. */
it.skipIf(!sidecar)('names the ask kinds the paired sidecar holds a send for', () => {
  expect(readContract().waiting_ask_kinds).toEqual([...WAITING_ASK_KINDS].sort());
}, 30_000);

/* Prints the sidecar's opened_ahead for every ask kind from every event
   source, as [kind, source, opened ahead] rows. */
const READ_OPENED_AHEAD = `
import json, typing
from cowork.factory.ask_records import AskKind, opened_ahead
from cowork.factory.measurement_contracts import EventSource

print(json.dumps([
    [kind, source, opened_ahead(kind=kind, source=source)]
    for kind in typing.get_args(AskKind) for source in (*typing.get_args(EventSource), None)
]))
`;

/* The tray's writer menu and a queued ask's earlier-ask line leave out the
   asks that hold nothing, as the sidecar's session_state._ask and
   queues_inbox_answers skip them. */
it.skipIf(!sidecar)("tells the asks Cowork opens ahead of their agent as the paired sidecar's opened_ahead does", () => {
  const rows: [AskKind, FactoryEventSource | null, boolean][] = JSON.parse(sidecarPython(READ_OPENED_AHEAD));
  expect(rows.filter(([, , ahead]) => ahead)).toEqual([['reaches_people', 'sidecar', true]]);
  for (const [kind, source, ahead] of rows) expect(openedAhead({ kind, source }), `${kind} from ${source}`).toBe(ahead);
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

/* The sidecar's refusal, as the window receives it. */
function received({ status, body, headers }: SidecarRefusal): Response {
  return Response.json(body, { status, headers });
}

/* The sidecar's refusal for `code`, as the window receives it. */
function answered(refusals: Record<string, SidecarRefusal | null>, code: string): Response {
  const answer = refusals[code];
  if (!answer) throw new Error(`The sidecar answered nothing for ${code}`);
  return received(answer);
}

it.skipIf(!sidecar)('sends Archive, Restore, Delete, Restore file and Save to routes the paired sidecar serves, and reads its 409 bodies', async () => {
  const contract = readContract();
  vi.mocked(authFetch).mockImplementation(async () => new Response(null, { status: 204 }));
  await moveToTrash('pg_1');
  await restoreFromTrash('pg_1');
  for (const keep_file of [true, false]) {
    await deleteArchivedPage('pg_1', { keep_file });
    /* The sidecar's ArchivedPageDelete takes the exact body the window sent. */
    const body = String(vi.mocked(authFetch).mock.calls.at(-1)?.[1]?.body);
    expect(JSON.parse(sidecarPython(CHECK_DELETE, body))).toEqual({ keep_file });
  }
  await restoreFile('pg_1');
  const written: PageWriteResult = { page_id: 'pg_1', version: 2, concurrent_with: null };
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(written, { status: 201 }));
  /* A save as usePageSave builds one: the file's byte order mark and line breaks kept, and a random id. */
  const save: PageSave = { base_version: 1, body_markdown: '\uFEFF# Plan\r\n\r\nSaved text\r\n', save_id: crypto.randomUUID() };
  await expect(savePageVersion('pg_1', save)).resolves.toEqual(written);
  /* The sidecar's PageSave takes the exact body the window sent, and its PageWriteResult the 201 answer. */
  const exchange: SaveExchange = { save: String(vi.mocked(authFetch).mock.calls.at(-1)?.[1]?.body), answer: JSON.stringify(written) };
  expect(JSON.parse(sidecarPython(CHECK_SAVE, JSON.stringify(exchange)))).toEqual({ save: JSON.parse(exchange.save), answer: written });
  const sent = vi.mocked(authFetch).mock.calls.map(([url, init]) => [
    init?.method, new URL(String(url)).pathname.replace(FACTORY_LIBRARY_PAGES_PATH, '').replace('/pg_1', '/{page_id}'),
  ]);
  expect(sent).toEqual([
    ['DELETE', '/{page_id}'], ['POST', '/{page_id}/restore'], ['POST', '/{page_id}/delete'], ['POST', '/{page_id}/delete'],
    ['POST', '/{page_id}/file'], ['POST', '/{page_id}/versions'],
  ]);
  expect(contract.page_routes).toEqual(expect.arrayContaining(sent));

  const codes = ['kind_not_deletable', 'not_archived', 'page_file_unwritable', 'page_file_kept', 'file_changed', 'file_state_changed',
    'page_file_unreadable', 'page_file_not_text', 'page_file_too_large', 'page_file_link'];
  expect(contract.refusals).toEqual(Object.fromEntries(codes.map(code =>
    [code, { status: 409, body: { detail: { error: code } } }])));
  vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.refusals, 'kind_not_deletable'));
  await expect(moveToTrash('pg_1')).rejects.toMatchObject({ status: 409, code: 'kind_not_deletable' });
  /* FactoryLibrary tells these three Delete refusals apart by the code. */
  for (const code of ['not_archived', 'page_file_unwritable', 'page_file_kept']) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.refusals, code));
    await expect(deleteArchivedPage('pg_1', { keep_file: false })).rejects.toMatchObject({ status: 409, code });
  }
  for (const code of ['file_changed', 'file_state_changed'] as const) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.refusals, code));
    await expect(restoreFile('pg_1')).resolves.toBe(code);
  }
  const states: [string, PageFileState][] = [
    ['page_file_link', 'link'],
    ['page_file_unreadable', 'unreadable'], ['page_file_not_text', 'not_text'], ['page_file_too_large', 'too_large'],
  ];
  for (const [code, state] of states) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.refusals, code));
    expect(refusedFileState(await restoreVersion('pg_1', 1, 1, SAVE_ID).catch((error: unknown) => error))).toBe(state);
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

it.skipIf(!sidecar)('posts a pasted image to the route the paired sidecar serves, which desktop main binds to the page\'s store, and reads its answer', async () => {
  const contract = readContract();
  const stored: PastedImage = {
    path: 'images/0123456789abcdef0123456789abcdef.png', link: '../images/0123456789abcdef0123456789abcdef.png',
    size: 4, media_type: 'image/png',
  };
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(stored, { status: 201 }));
  await expect(uploadPageImage('pg_1', new Blob([new Uint8Array(4)], { type: 'image/png' }))).resolves.toEqual({ ok: true, image: stored });
  /* The upload sends exactly the multipart fields the route declares. */
  const form = vi.mocked(authFetch).mock.calls[0]?.[1]?.body;
  expect(contract.pasted_image).toEqual({
    fields: Object.keys(PASTED_IMAGE_FIELDS).sort(), media_types: [...PASTED_IMAGE_MEDIA_TYPES].sort(),
    form: form instanceof FormData ? [...form.keys()] : form,
  });
  const sent = vi.mocked(authFetch).mock.calls.map(([url, init]) => [init?.method, new URL(String(url)).pathname]);
  for (const [method, path] of sent) expect(documentStoreRequest(path!, method!)).toBe('write');
  const routes = sent.map(([method, path]) => [method, path!.replace(FACTORY_LIBRARY_PAGES_PATH, '').replace('/pg_1', '/{page_id}')]);
  expect(routes).toEqual([['POST', '/{page_id}/images']]);
  expect(contract.page_routes).toEqual(expect.arrayContaining(routes));
}, 30_000);

it.skipIf(!sidecar)('reads each refusal the paired sidecar\'s image route answers as the paste\'s outcome', async () => {
  const contract = readContract();
  /* Each refusal names its code, and an image over the limit names the limit
     too. A page gone or in the Trash answers the page routes' plain `not_found`. */
  const coded = (status: number, error: string, details: object = {}): SidecarRefusal => ({
    status, body: { detail: { error, ...details } },
  });
  expect(contract.pasted_image_refusals).toEqual({
    too_large: coded(413, 'too_large', { max_bytes: LIBRARY_MAX_FILE_BYTES }),
    unsupported_image: coded(415, 'unsupported_image'),
    images_folder_link: coded(409, 'images_folder_link'),
    images_folder_not_a_folder: coded(409, 'images_folder_not_a_folder'),
    images_folder_read_only: coded(409, 'images_folder_read_only'),
    images_folder_missing: coded(409, 'images_folder_missing'),
    disk_full: coded(507, 'disk_full'),
    not_found: { status: 404, body: { detail: 'not_found' } },
  });
  /* The paste names the first two on its own, and gives the reason of each
     other in its red line. */
  const failed = (reason: string): PageImageUploadResult => ({ ok: false, refusal: 'failed', reason });
  const outcomes: [string, PageImageUploadResult][] = [
    ['too_large', { ok: false, refusal: 'too_large' }],
    ['unsupported_image', { ok: false, refusal: 'unsupported' }],
    ['images_folder_link', failed('the project’s images folder is a link')],
    ['images_folder_not_a_folder', failed('the project’s images folder is a file, not a folder')],
    ['images_folder_read_only', failed('the project’s images folder is read-only')],
    ['images_folder_missing', failed('the project’s Library folder isn’t there')],
    ['disk_full', failed('the disk is full')],
    ['not_found', failed('the page no longer exists')],
  ];
  const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });
  for (const [code, outcome] of outcomes) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.pasted_image_refusals, code));
    await expect(uploadPastedImage('pg_1', file)).resolves.toEqual(outcome);
  }
}, 30_000);

it.skipIf(!sidecar)('posts an image with no page to the project route the paired sidecar serves, which desktop main binds to the project\'s store, and reads its answer', async () => {
  const contract = readContract();
  const stored: ProjectImage = {
    path: 'images/0123456789abcdef0123456789abcdef.png', link: '../images/0123456789abcdef0123456789abcdef.png',
    size: 4, media_type: 'image/png', absolute_path: '/Users/me/Factory Library/web/images/0123456789abcdef0123456789abcdef.png',
  };
  vi.mocked(authFetch).mockReset();
  vi.mocked(authFetch).mockResolvedValueOnce(Response.json(stored, { status: 201 }));
  await expect(uploadProjectImage('pj_1', new Blob([new Uint8Array(4)], { type: 'image/png' })))
    .resolves.toEqual({ ok: true, image: stored });
  /* The upload sends exactly the multipart fields the route declares. */
  const form = vi.mocked(authFetch).mock.calls[0]?.[1]?.body;
  expect(contract.project_image).toEqual({
    fields: Object.keys(PROJECT_IMAGE_FIELDS).sort(), form: form instanceof FormData ? [...form.keys()] : form,
  });
  const sent = vi.mocked(authFetch).mock.calls.map(([url, init]) => [init?.method, new URL(String(url)).pathname]);
  for (const [method, path] of sent) expect(documentStoreRequest(path!, method!)).toBe('write');
  const routes = sent.map(([method, path]) => [
    method, path!.replace('/api/v1/factory/library/projects', '').replace('/pj_1', '/{project_id}'),
  ]);
  expect(routes).toEqual([['POST', '/{project_id}/images']]);
  expect(contract.project_routes).toEqual(expect.arrayContaining(routes));
}, 30_000);

it.skipIf(!sidecar)('reads each refusal the paired sidecar\'s project image route answers as the image\'s outcome', async () => {
  const contract = readContract();
  /* Each refusal names its code, and an image over the limit names the limit
     too. A project the store doesn't hold answers the page routes' plain
     `not_found`, and an upload without the window's proof the WindowProof
     check's refusal. */
  const coded = (status: number, error: string, details: object = {}): SidecarRefusal => ({
    status, body: { detail: { error, ...details } },
  });
  const { window_proof_required: windowProof, ...refusals } = contract.project_image_refusals;
  expect(refusals).toEqual({
    too_large: coded(413, 'too_large', { max_bytes: LIBRARY_MAX_FILE_BYTES }),
    unsupported_image: coded(415, 'unsupported_image'),
    images_folder_link: coded(409, 'images_folder_link'),
    images_folder_not_a_folder: coded(409, 'images_folder_not_a_folder'),
    images_folder_read_only: coded(409, 'images_folder_read_only'),
    images_folder_missing: coded(409, 'images_folder_missing'),
    disk_full: coded(507, 'disk_full'),
    not_found: { status: 404, body: { detail: 'not_found' } },
  });
  expect(windowProof).toMatchObject({ status: 403, headers: { 'X-Cowork-Reason': 'window_proof_required' } });
  /* The surface names the first two on its own, and gives the reason of
     each other in its line. */
  const failed = (reason: string): ProjectImageResult => ({ ok: false, refusal: 'failed', reason });
  const outcomes: [string, ProjectImageResult][] = [
    ['too_large', { ok: false, refusal: 'too_large' }],
    ['unsupported_image', { ok: false, refusal: 'unsupported' }],
    ['images_folder_link', failed('the project’s images folder is a link')],
    ['images_folder_not_a_folder', failed('the project’s images folder is a file, not a folder')],
    ['images_folder_read_only', failed('the project’s images folder is read-only')],
    ['images_folder_missing', failed('the project’s Library folder isn’t there')],
    ['disk_full', failed('the disk is full')],
    ['not_found', failed('the project no longer exists')],
    ['window_proof_required', failed('this window can’t prove it may write')],
  ];
  expect(outcomes.map(([code]) => code).sort()).toEqual(Object.keys(contract.project_image_refusals).sort());
  const file = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });
  for (const [code, outcome] of outcomes) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.project_image_refusals, code));
    await expect(storeProjectImage('pj_1', file)).resolves.toEqual(outcome);
  }
}, 30_000);

it.skipIf(!sidecar)('mirrors the paired sidecar\'s first read refusals, and offers Retry only on a busy store or a full disk', async () => {
  const contract = readContract();
  expect(Object.keys(contract.first_read_refusals).sort()).toEqual([...FIRST_READ_REFUSALS].sort());
  for (const code of FIRST_READ_REFUSALS) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.first_read_refusals, code));
    const failure = readFailure(await readPage('pg_1', new AbortController().signal).catch((error: unknown) => error));
    expect([code, failure.kind]).toEqual([code, code === 'store_busy' || code === 'disk_full' ? 'error' : 'refused']);
  }
}, 30_000);

it.skipIf(!sidecar)('names each refusal the paired sidecar\'s save route answers as the page bar\'s reason', async () => {
  const contract = readContract();
  const statuses: [SaveFailure, number][] = [
    ['page_file_read_only', 409], ['too_large', 413], ['disk_full', 507], ['store_busy', 503], ['page_file_unreadable', 409],
    ['page_file_not_text', 409], ['page_file_too_large', 409], ['page_file_link', 409],
    ['user_story_signed', 409],
  ];
  const details: Partial<Record<SaveFailure, object>> = { too_large: { size: 1, limit: 1 }, user_story_signed: { signed_version: 2 } };
  /* Each refusal names its code. A body over the limit also names its size
     and the limit, a User story's save under a signed plan names the signed
     version, and a busy store names its wait in Retry-After. */
  const answers = (refusals: [SaveFailure, number][]) => Object.fromEntries(refusals.map(([code, status]) => [code, {
    status, body: { detail: { error: code, ...details[code] } },
    ...(code === 'store_busy' ? { headers: { 'Retry-After': expect.stringMatching(/^[1-9]\d*$/) } } : {}),
  }]));
  expect(contract.save_refusals).toEqual(answers(statuses));
  const save: PageSave = { base_version: 1, body_markdown: 'Saved text', save_id: SAVE_ID };
  for (const [code] of statuses) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.save_refusals, code));
    const refused = await savePageVersion('pg_1', save).catch((error: unknown) => error);
    expect(saveFailure(refused)).toBe(code);
  }
  /* The version restore answers the refusals it shares with the save the same way. */
  const restored: [SaveFailure, number][] = [['page_file_read_only', 409], ['disk_full', 507], ['store_busy', 503]];
  expect(contract.restore_refusals).toEqual(answers(restored));
  for (const [code] of restored) {
    vi.mocked(authFetch).mockResolvedValueOnce(answered(contract.restore_refusals, code));
    expect(saveFailure(await restoreVersion('pg_1', 1, 1, SAVE_ID).catch((error: unknown) => error))).toBe(code);
  }
  /* A save without the window's proof gets the sidecar's 403, which the bar names. */
  expect(contract.window_proof_refusal).toMatchObject({ status: 403, headers: { 'X-Cowork-Reason': 'window_proof_required' } });
  vi.mocked(authFetch).mockResolvedValueOnce(received(contract.window_proof_refusal));
  expect(saveFailure(await savePageVersion('pg_1', save).catch((error: unknown) => error))).toBe('window_proof_required');
}, 30_000);

it.skipIf(!sidecar)('asks the paired sidecar who wrote a passage, as a read of the page’s document store', () => {
  const { path, methods, anchor, answers } = readContract().passage_writer;
  expect(path).toBe(FACTORY_LIBRARY_PASSAGE_WRITER_PATH);
  expect(methods).toEqual(['POST']);
  expect(anchor).toEqual({ ...PASSAGE, block_id: null });
  expect(answers.map(parsePassageWriter)).toEqual([{ session_id: 'plan-12' }, { session_id: null }]);
  expect(documentStoreRequest(passageWriterPath(PASSAGE.page_id), 'POST')).toBe('read');
}, 30_000);

it.skipIf(!sidecar)('reads the paired sidecar’s margin thread and binds each operation to its document store', () => {
  const seed = { page_id: 'one-page', version: 3, block_line: 11, quote: 'the selected text',
    end_quote: null, prefix: '', suffix: '' };
  const result = readContract().margin;
  expect(parseThread(result.thread, seed.page_id)).toMatchObject({
    anchor: seed, matched_version: 4, matched_line: 14, entries: [{ author: 'user', text: 'Local comment', send_id: null }], send_ids: [],
  });
  expect(result.list).toBe(FACTORY_LIBRARY_THREADS_PATH);
  expect(result.item).toBe(FACTORY_LIBRARY_THREAD_PATH);
  expect(result.methods).toEqual(['GET', 'PATCH', 'POST']);
  expect(result.create).toEqual(['anchor', 'request_id', 'text']);
  expect(result.reply).toEqual(['handoff_attempt', 'line', 'request_id', 'revision', 'text', 'thread_id', 'to', 'to_explicit', 'version']);
  const path = libraryThreadsPath(seed.page_id);
  expect(documentStoreRequest(path, 'GET')).toBe('read');
  expect(documentStoreRequest(path, 'POST')).toBe('write');
  expect(documentStoreRequest(libraryThreadsPath(seed.page_id, 'one-thread'), 'PATCH')).toBe('write');
  expect(() => parseThread(result.thread, 'another-page')).toThrow();
}, 30_000);
