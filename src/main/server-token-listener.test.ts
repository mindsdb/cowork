import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { BeforeSendResponse, OnBeforeSendHeadersListenerDetails } from 'electron';
import yaml from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PREVIEW_FRAME_NAME, PROJECT_HTML_PREVIEW_FRAME_NAME } from '../shared/document-preview';
import {
  ERROR_CODE_HEADER, FACTORY_MODEL_MENU_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PATH,
  FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, FACTORY_PROJECT_SHARED_CONTEXT_PATH, FACTORY_RECORDS_PATH, FACTORY_SIGNED_IN_ROUTES,
  RECORDS_DELETE_CLEANUP_FAILED, SESSION_RECORDS_PATH,
} from '../shared/factory-contract';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../shared/server-launch';
import { unreadableFrame } from './__fixtures__/guarded-frames';
import { guardDocumentPreviewFrames, type GuardedFrame } from './document-preview-guard';
import { libraryDocumentScope } from './factory/library-document';
import { createServerFrameAccess, type ServerFrameAccess } from './server-frame-access';
import type { FactoryEditScope } from './server-process';
import {
  gatesInOrder,
  holdWhileServerStarts,
  isLabelledLoopbackRequest,
  requireDirectRoute,
  serverTokenListener,
  type MainWindowContents,
  type RequestGate,
  type ServerTokenListener,
  type ServerTokenListenerDeps,
  type SettleHeldRequest,
  type TokenRequestDetails,
  sessionRecordsDeleted,
} from './server-token-listener';

const SERVER_PORT = 26866;
const FACTORY_PREFIX = '/api/v1/factory/';
/* A row's records route for session s1, relative to FACTORY_PREFIX, as the
   contract spells it. */
const S1_RECORDS = SESSION_RECORDS_PATH.replace('{session_id}', 's1').slice(FACTORY_PREFIX.length);
const RESPONSES_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/responses`;
const TOKEN = 'a1'.repeat(32);
const PROOF = 'b2'.repeat(32);
const FORGED = 'c3'.repeat(32);
const MAIN_CONTENTS_ID = 7;
const OTHER_CONTENTS_ID = 8;
const WIDGET_CONTENTS_ID = 9;
const ARTIFACT_DRAFT_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/artifacts/drafts/local/a1/index.html`;
const ARTIFACT_DATA_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/artifacts/drafts/local/a1/data.json`;

type ResourceType = OnBeforeSendHeadersListenerDetails['resourceType'];
const RESOURCE_TYPES: ReadonlySet<string> = new Set<ResourceType>([
  'mainFrame', 'subFrame', 'stylesheet', 'script', 'image', 'font', 'object', 'xhr', 'ping', 'cspReport', 'media', 'webSocket', 'other',
]);

/* One request from server-token-listener.test.yaml. */
interface RequestCase {
  name: string;
  url: string;
  frame: 'main' | 'subframe' | 'preview' | 'artifact' | 'artifactChild' | 'unreadable' | 'none';
  method?: string;
  resourceType?: ResourceType;
  webContents?: 'main' | 'widget' | 'other' | 'none';
  window?: 'open' | 'gone' | 'unreadable';
  bringsProof?: string;
  viteDevPort?: string;
  viteProxyPort?: number;
  serverToken?: boolean;
  canceled?: boolean;
  authorized?: boolean;
  proved?: boolean;
  keepsForged?: boolean;
}

const optional = (value: unknown, check: (v: unknown) => boolean): boolean => value === undefined || check(value);
const oneOf = (...values: unknown[]) => (v: unknown) => values.includes(v);
const isString = (v: unknown) => typeof v === 'string';
const isBoolean = (v: unknown) => typeof v === 'boolean';

function isRequestCase(value: unknown): value is RequestCase {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.name === 'string'
    && typeof entry.url === 'string'
    && oneOf('main', 'subframe', 'preview', 'artifact', 'artifactChild', 'unreadable', 'none')(entry.frame)
    && optional(entry.method, oneOf('GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'))
    && optional(entry.resourceType, (v) => typeof v === 'string' && RESOURCE_TYPES.has(v))
    && optional(entry.webContents, oneOf('main', 'widget', 'other', 'none'))
    && optional(entry.window, oneOf('open', 'gone', 'unreadable'))
    && optional(entry.bringsProof, isString)
    && optional(entry.viteDevPort, isString)
    && optional(entry.viteProxyPort, (v) => Number.isInteger(v))
    && optional(entry.serverToken, isBoolean)
    && optional(entry.canceled, isBoolean)
    && (entry.canceled === true
      ? entry.authorized === undefined && entry.proved === undefined
      : isBoolean(entry.authorized) && isBoolean(entry.proved))
    && optional(entry.keepsForged, isBoolean);
}

/* Reads the requests list. Throws when it is missing or empty, or when an
   entry is not a RequestCase, so a bad file fails instead of running nothing. */
function loadRequestCases(): RequestCase[] {
  const file = resolve(__dirname, 'server-token-listener.test.yaml');
  const parsed: unknown = yaml.load(readFileSync(file, 'utf8'));
  const requests: unknown = typeof parsed === 'object' && parsed !== null && 'requests' in parsed ? parsed.requests : undefined;
  if (!Array.isArray(requests) || requests.length === 0 || !requests.every(isRequestCase)) {
    throw new Error(`${file} needs a non-empty requests list whose entries match RequestCase`);
  }
  return requests;
}


interface Frames {
  access: ServerFrameAccess;
  main: GuardedFrame;
  subframe: GuardedFrame;
  preview: GuardedFrame;
  artifact: GuardedFrame;
  artifactChild: GuardedFrame;
}

/* Contents the guard and the frame access both listen to, as app.ts attaches
   the main window. */
function shellContents(id: number) {
  return Object.assign(new EventEmitter(), { id });
}

/* The main window wired as app.ts wires it: the real guard and frame access,
   both listening to its contents. */
function mainWindowAccess() {
  const contents = shellContents(MAIN_CONTENTS_ID);
  const guard = guardDocumentPreviewFrames(contents);
  const access = createServerFrameAccess({ inProjectHtmlPreview: (frame) => guard.mayReadPreviewAssets(frame) });
  access.attachShellWindow(contents);
  return { contents, access };
}

/* The real guard and frame access, with the main window's top-level frame, a
   frame inside it, the preview frame inside it, and an artifact frame the
   shell registered for ARTIFACT_DRAFT_URL with a frame inside that, created
   where both see them. The widget window is attached too. */
function guardedFrames(): Frames {
  const { contents, access } = mainWindowAccess();
  access.attachShellWindow(shellContents(WIDGET_CONTENTS_ID));
  const main: GuardedFrame = { frameTreeNodeId: 1, name: '', url: 'file:///app/index.html', parent: null };
  const preview: GuardedFrame = { frameTreeNodeId: 2, name: PREVIEW_FRAME_NAME, url: 'about:srcdoc', parent: main };
  const subframe: GuardedFrame = { frameTreeNodeId: 3, name: '', url: 'http://127.0.0.1:26866/api/v1/files/raw/page.html', parent: main };
  const name = access.registerFrame(MAIN_CONTENTS_ID, main, ARTIFACT_DRAFT_URL) ?? '';
  const artifact: GuardedFrame = { frameTreeNodeId: 4, name, url: ARTIFACT_DRAFT_URL, parent: main };
  const artifactChild: GuardedFrame = { frameTreeNodeId: 5, name: '', url: 'about:blank', parent: artifact };
  for (const frame of [main, preview, subframe, artifact, artifactChild]) contents.emit('frame-created', {}, { frame });
  return { access, main, subframe, preview, artifact, artifactChild };
}

/* The main window's contents, whose top-level frame is `main` (frameTreeNodeId 1). */
const MAIN_WINDOW: MainWindowContents = { id: MAIN_CONTENTS_ID, mainFrame: { frameTreeNodeId: 1 } };

/* Contents whose top-level frame throws when read, as destroyed contents do. */
const UNREADABLE_WINDOW: MainWindowContents = {
  id: MAIN_CONTENTS_ID,
  get mainFrame(): { frameTreeNodeId: number } { throw new Error('Object has been destroyed'); },
};

/* The packaged app's listener: the server on SERVER_PORT with TOKEN and PROOF,
   the main window open, no Vite, and a gate that holds nothing. */
function listenerWith(overrides: Partial<ServerTokenListenerDeps> & Pick<ServerTokenListenerDeps, 'access'>): ServerTokenListener {
  return serverTokenListener({
    serverPort: () => SERVER_PORT,
    token: () => TOKEN,
    windowProof: () => PROOF,
    factoryEditScope: () => null,
    factoryLaunchDocumentScope: () => null,
    libraryDocumentScope: () => null,
    canEditFactoryStore: () => false,
    mainWindow: () => MAIN_WINDOW,
    viteDevPort: null,
    viteProxyPort: null,
    gate: () => false,
    ...overrides,
  });
}

/* Sends one request and returns the list of responses the listener hands
   Electron, which a held request adds to when it settles. */
function send(listener: ServerTokenListener, request: TokenRequestDetails): BeforeSendResponse[] {
  const responses: BeforeSendResponse[] = [];
  listener(request, (response) => responses.push(response));
  return responses;
}

/* A fetch from the main window's top-level frame. */
function mainWindowFetch(frame: GuardedFrame, overrides: Partial<TokenRequestDetails> = {}): TokenRequestDetails {
  return { url: RESPONSES_URL, method: 'POST', frame, resourceType: 'xhr', webContentsId: MAIN_CONTENTS_ID, requestHeaders: {}, ...overrides };
}

const withToken = (token: string, proof?: string): BeforeSendResponse => ({
  requestHeaders: { Authorization: `Bearer ${token}`, ...(proof ? { [WINDOW_PROOF_HEADER]: proof } : {}) },
});
const withoutToken: BeforeSendResponse = { requestHeaders: {} };
const canceled: BeforeSendResponse = { cancel: true };

/* A server start that has not settled yet, and the call that settles it. */
function pendingStart() {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  return { settled, settle };
}

/* Lets every callback waiting on a settled promise run. */
const afterPendingCallbacks = () => new Promise<void>((resolve) => setImmediate(resolve));

/* A response that carries the token, the proof and the signed-in assertion. */
const ATTESTED: BeforeSendResponse = {
  requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' },
};

afterEach(() => {
  vi.restoreAllMocks();
});

/* A value the sidecar's route takes for each placeholder of
   FACTORY_SIGNED_IN_ROUTES. */
const SAMPLE_VALUES: ReadonlyMap<string, string> = new Map([
  ['session_id', '3b2f6a9e-1c44-4d5e-9e8a-000000000001'],
  ['ask_id', '~YXNrLzE'],
  ['work_item_id', '00000001-0000-4000-8000-000000000001'],
  ['project_id', 'p1'],
  ['page_id', 'page-1'],
  ['thread_id', 'thread-1'],
  ['note_id', 'note-1'],
  ['send_id', 'send-1'],
  ['record_id', 'record-1'],
  ['harness', 'codex'],
  ['work_kind', 'refactor'],
  ['kind', 'review'],
  ['index', '0'],
]);

/* The template with each placeholder filled from SAMPLE_VALUES. Throws on a
   placeholder it holds no value for, so a new one fails here. */
function samplePath(template: string): string {
  return template.replace(/\{([a-z_]+)\}/g, (_match, name: string) => {
    const value = SAMPLE_VALUES.get(name);
    if (value === undefined) throw new Error(`no sample value for {${name}} in ${template}`);
    return value;
  });
}

describe('the server token listener', () => {
  it.each([
    [`http://127.0.0.1:${SERVER_PORT}/api/v1/factory/work-items/00000001-0000-4000-8000-000000000001`, null],
    ['http://localhost:5173/api/v1/factory/work-items/00000001-0000-4000-8000-000000000001', '5173'],
  ] as const)('attests only while the requesting account still owns the sidecar at %s', (url, viteDevPort) => {
    const frames = guardedFrames();
    const gate = vi.fn<RequestGate>(() => true);
    const mayEdit = vi.fn(() => true);
    const listener = listenerWith({
      access: frames.access, gate, viteDevPort, viteProxyPort: SERVER_PORT,
      factoryEditScope: () => ({ owner: 'owner', orgId: 'org-a', storeRoot: '/org-a' }), canEditFactoryStore: mayEdit,
    });
    const patch = () => send(listener, mainWindowFetch(frames.main, {
      method: 'PATCH', url, requestHeaders: { 'x-cowork-factory-signed-in': '1' },
    }));
    const signedIn = patch();
    gate.mock.calls[0][1](true);
    expect(signedIn).toEqual([{ requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' } }]);
    const held = patch();
    mayEdit.mockReturnValue(false);
    gate.mock.calls[1][1](true);
    expect(held).toEqual([withToken(TOKEN, PROOF)]);
    expect(mayEdit).toHaveBeenLastCalledWith({ owner: 'owner', orgId: 'org-a', storeRoot: '/org-a' });
  });

  /* The window holds the user's Enter in the tab while it attests the
     submitted line, so main tells a tray send to wait for it. */
  it("tells main of the main window's attest of a submitted line, by the session its GET names", () => {
    const { access, main, subframe } = guardedFrames();
    const submitAttesting = vi.fn();
    const listener = listenerWith({ access, submitAttesting });
    const request = (frame: GuardedFrame, method: string, path: string) => send(listener, mainWindowFetch(frame, {
      method, url: `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/sessions/${path}`,
    }));
    request(main, 'GET', 's%2D1/submitted-input?launch_seq=1');
    expect(submitAttesting).toHaveBeenCalledExactlyOnceWith('s-1');
    request(main, 'POST', 's1/submitted-input');
    request(main, 'GET', 's1/other');
    request(main, 'GET', '%E0%A4%A/submitted-input');
    request(subframe, 'GET', 's2/submitted-input');
    send(listener, mainWindowFetch(main, { method: 'GET', url: `http://127.0.0.1:${SERVER_PORT + 1}/api/v1/factory/sessions/s3/submitted-input` }));
    expect(submitAttesting).toHaveBeenCalledOnce();
  });

  it.each(['pages', 'pages/attachment'])('attests a Library %s create', (path) => {
    const frames = guardedFrames();
    const listener = listenerWith({
      access: frames.access,
      factoryEditScope: () => ({ owner: 'owner', orgId: null, storeRoot: '/store' }), canEditFactoryStore: () => true,
      libraryDocumentScope: () => () => true,
    });
    const post = (url: string) => send(listener, mainWindowFetch(frames.main, { url }));
    expect(post(`http://127.0.0.1:${SERVER_PORT}/api/v1/factory/library/${path}`)).toEqual([{
      requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' },
    }]);
    expect(post(`http://127.0.0.1:${SERVER_PORT}/api/v1/factory/library/pages/p1`)).toEqual([withToken(TOKEN, PROOF)]);
    expect(post(RESPONSES_URL)).toEqual([withToken(TOKEN, PROOF)]);
  });

  it("attests a Library folder's Save, its plan and its Look for new files, and nothing else on the folder's routes", () => {
    const frames = guardedFrames();
    const listener = listenerWith({
      access: frames.access,
      factoryEditScope: () => ({ owner: 'owner', orgId: null, storeRoot: '/store' }), canEditFactoryStore: () => true,
    });
    const folder = `http://127.0.0.1:${SERVER_PORT}${FACTORY_PROJECT_LIBRARY_FOLDER_PATH.replace('{project_id}', 'p%201')}`;
    const listing = `http://127.0.0.1:${SERVER_PORT}${FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH.replace('{project_id}', 'p%201')}`;
    const plan = `http://127.0.0.1:${SERVER_PORT}${FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH.replace('{project_id}', 'p%201')}`;
    const request = (method: string, url: string) => send(listener, mainWindowFetch(frames.main, { method, url }));
    const attested = [{
      requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' },
    }];
    expect(request('PATCH', folder)).toEqual(attested);
    expect(request('POST', listing)).toEqual(attested);
    expect(request('POST', plan)).toEqual(attested);
    expect(request('GET', plan)).toEqual([withToken(TOKEN, PROOF)]);
    expect(request('POST', plan + '/extra')).toEqual([withToken(TOKEN, PROOF)]);
    expect(send(listener, mainWindowFetch(frames.subframe, { method: 'POST', url: plan }))).toEqual([canceled]);
    expect(request('GET', folder)).toEqual([withToken(TOKEN, PROOF)]);
    expect(request('POST', folder)).toEqual([withToken(TOKEN, PROOF)]);
    expect(request('GET', listing)).toEqual([withToken(TOKEN, PROOF)]);
    expect(request('POST', listing + '/extra')).toEqual([withToken(TOKEN, PROOF)]);
    expect(request('POST', `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/projects/a/b/library-folder/listing`))
      .toEqual([withToken(TOKEN, PROOF)]);
    expect(send(listener, mainWindowFetch(frames.subframe, { method: 'POST', url: listing }))).toEqual([canceled]);
  });

  /* The sidecar checks the proof and the assertion on a Shared context
     change, which opens a project's pages to every agent in it. */
  it("attests the main window's Shared context change and nothing else's", () => {
    const frames = guardedFrames();
    const listener = listenerWith({
      access: frames.access,
      factoryEditScope: () => ({ owner: 'owner', orgId: null, storeRoot: '/store' }), canEditFactoryStore: () => true,
    });
    const shared = `http://127.0.0.1:${SERVER_PORT}${FACTORY_PROJECT_SHARED_CONTEXT_PATH.replace('{project_id}', 'p1')}`;
    const attested = [{
      requestHeaders: { Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1' },
    }];
    expect(send(listener, mainWindowFetch(frames.main, { method: 'PATCH', url: shared }))).toEqual(attested);
    expect(send(listener, mainWindowFetch(frames.main, { method: 'GET', url: shared }))).toEqual([withToken(TOKEN, PROOF)]);
    expect(send(listener, mainWindowFetch(frames.subframe, { method: 'PATCH', url: shared }))).toEqual([canceled]);
  });

  /* The Start box saves the model menu it read on every launch
     (modelMenuSync.ts), and the sidecar refuses that PUT with 401 unless it
     carries the assertion. */
  it("attests the main window's model menu save while the account can edit the running store", () => {
    const frames = guardedFrames();
    const mayEdit = vi.fn(() => true);
    const listener = listenerWith({
      access: frames.access,
      factoryEditScope: () => ({ owner: 'owner', orgId: null, storeRoot: '/store' }), canEditFactoryStore: mayEdit,
    });
    const menu = `http://127.0.0.1:${SERVER_PORT}${FACTORY_MODEL_MENU_PATH}`;
    expect(send(listener, mainWindowFetch(frames.main, { method: 'PUT', url: menu }))).toEqual([ATTESTED]);
    expect(send(listener, mainWindowFetch(frames.subframe, { method: 'PUT', url: menu }))).toEqual([canceled]);
    expect(send(listener, mainWindowFetch(frames.main, { method: 'POST', url: menu }))).toEqual([withToken(TOKEN, PROOF)]);
    expect(send(listener, mainWindowFetch(frames.main, { method: 'PUT', url: menu + '/extra' }))).toEqual([withToken(TOKEN, PROOF)]);
    mayEdit.mockReturnValue(false);
    expect(send(listener, mainWindowFetch(frames.main, { method: 'PUT', url: menu }))).toEqual([withToken(TOKEN, PROOF)]);
  });

  /* The listing's project id is one path segment, as the sidecar's route
     reads it, so only a POST to the listing itself carries the assertion. */
  it.each([
    ['/api/v1/factory/projects/p1/library-folder/listing', true],
    ['/api/v1/factory/projects/9e4a6b1c-2d3e-4f50-8a61-7b8c9d0e1f23/library-folder/listing', true],
    ['/api/v1/factory/projects/p%2F1/library-folder/listing', true],
    ['/api/v1/factory/projects/p1/library-folder', false],
    ['/api/v1/factory/projects//library-folder/listing', false],
    ['/api/v1/factory/projects/a/b/library-folder/listing', false],
    ['/api/v1/factory/projects/p1/library-folder/listing/extra', false],
    ['/api/v1/factory/projects/p1/library-folder/listingx', false],
    ['/x/api/v1/factory/projects/p1/library-folder/listing', false],
  ])('reads a POST to %s as a Look for new files: %s', (path, listing) => {
    const frames = guardedFrames();
    const listener = listenerWith({
      access: frames.access,
      factoryEditScope: () => ({ owner: 'owner', orgId: null, storeRoot: '/store' }), canEditFactoryStore: () => true,
    });
    const [sent] = send(listener, mainWindowFetch(frames.main, { method: 'POST', url: `http://127.0.0.1:${SERVER_PORT}${path}` }));
    expect(sent.requestHeaders?.[FACTORY_SIGNED_IN_HEADER]).toBe(listing ? '1' : undefined);
  });

  describe.each([
    [`http://127.0.0.1:${SERVER_PORT}`, null],
    ['http://localhost:5173', '5173'],
  ] as const)('Factory Start requests through %s', (origin, viteDevPort) => {
    it.each([
      ['POST', 'work-items/bulk'], ['POST', 'work-items/bulk/undo'],
      ...['done', 'drop', 'reopen'].map(action => ['POST', 'work-items/00000001-0000-4000-8000-000000000001/' + action]),
      ['POST', 'work-items'], ['POST', 'coordinator'], ['POST', 'asks/~YXNrLzE/answer?id_encoding=base64url'],
      ['POST', 'work-items/todos'], ['DELETE', 'work-items/00000001-0000-4000-8000-000000000001'],
      ['POST', 'work-items/00000001-0000-4000-8000-000000000001/comments'],
      ['GET', '/api/v1/search/factory?q=login'], ['GET', 'work-items/00000001-0000-4000-8000-000000000001/first-start'], ['POST', 'work-items/00000001-0000-4000-8000-000000000001/gate'],
      ['POST', 'work-items/00000001-0000-4000-8000-000000000001/next-agent'],
      ['GET', 'work-items/00000001-0000-4000-8000-000000000001/launch-opening?ask_id=ask-1'],
      ['GET', 'work-items/00000001-0000-4000-8000-000000000001/linear-ticket'],
      ['POST', 'work-items/00000001-0000-4000-8000-000000000001/linear-ticket'],
      ['GET', 'asks/~YXNrLzE/memory-change/diff?id_encoding=base64url&external_version_id=2'],
      ['GET', 'asks/~YXNrLzE/hunks?id_encoding=base64url'], ['GET', 'asks/~YXNrLzE/rules/0/source?id_encoding=base64url'],
      ['POST', 'asks/~YXNrLzE/undo?id_encoding=base64url'], ['POST', 'asks/~YXNrLzE/more-time?id_encoding=base64url'],
      ['POST', 'sessions/s1/submitted-input'],
      ['GET', 'sessions/s1/submitted-input?launch_seq=1'], ['DELETE', S1_RECORDS],
      ['PUT', 'kind-of-work/refactor?project_id=alpha'], ['DELETE', 'kind-of-work/docs'],
      ['POST', 'kind-of-work/refactor/reset'], ['PUT', 'default-picks/claude_code'], ['DELETE', 'default-picks/codex'],
      ['PUT', 'standards/coding'], ['DELETE', 'standards/review'], ['PUT', 'memory-folder'],
      ['DELETE', 'memory-folder?project_id=alpha'],
      ['GET', 'memory/repositories'], ['POST', 'memory/repositories/remove'], ['PUT', 'projects/p1/extra-folders'],
      ['PUT', 'projects/p1/message-sessions'],
      ['POST', 'projects/p1/repository-import/preview'], ['POST', 'projects/p1/repository-import/add'],
      ['POST', 'work-items/00000001-0000-4000-8000-000000000001/read'],
      ['PUT', 'work-items/00000001-0000-4000-8000-000000000001/snooze'], ['PUT', 'inbox/in-view'],
      ['PUT', 'sessions/s1/picks'], ['POST', 'sessions/s1/continue'],
      ['POST', 'sub-sessions'], ['POST', 'sessions/s1/sub-session/report'],
    ])('attests %s %s for the document’s account alone', (method, path) => {
      const { access, main, subframe } = guardedFrames();
      const gate = vi.fn<RequestGate>(() => true);
      const sameDocument = vi.fn(() => true);
      const mayEdit = vi.fn(() => true);
      const capture = vi.fn(() => sameDocument);
      const listener = listenerWith({
        access, gate, viteDevPort, viteProxyPort: SERVER_PORT,
        factoryLaunchDocumentScope: capture,
        factoryEditScope: () => ({ owner: 'a', orgId: 'org', storeRoot: '/store' }),
        canEditFactoryStore: mayEdit,
      });
      const request = (frame: GuardedFrame = main, suffix = path) => {
        const response = send(listener, mainWindowFetch(frame, {
          method, url: new URL(suffix, origin + '/api/v1/factory/').href, requestHeaders: { 'x-cowork-factory-signed-in': FORGED },
        }));
        const settle = gate.mock.lastCall![1];
        return () => { settle(true); return response; };
      };
      expect(request()()).toEqual([{ requestHeaders: {
        Authorization: `Bearer ${TOKEN}`, [WINDOW_PROOF_HEADER]: PROOF, [FACTORY_SIGNED_IN_HEADER]: '1',
      } }]);
      const beforeSwitch = request();
      mayEdit.mockReturnValue(false);
      expect(beforeSwitch()).toEqual([withToken(TOKEN, PROOF)]);
      mayEdit.mockReturnValue(true);
      const beforeReload = request();
      sameDocument.mockReturnValue(false);
      expect(beforeReload()).toEqual([withToken(TOKEN, PROOF)]);
      sameDocument.mockReturnValue(true);
      expect(request(subframe)()).toEqual([canceled]);
      expect(request(main, 'asks/not-an-answer')()).toEqual([withToken(TOKEN, PROOF)]);
      expect(capture).toHaveBeenCalledTimes(3);
    });

    /* Delete all goes from desktop main, which marks the other stores once
       it answers, so the window's own request never carries the assertion.
       Neither do Settings' reads of the standards and the memory folder,
       which the document's store answers. */
    it.each([
      ['DELETE', 'records'], ['DELETE', 'sessions/s1'], ['DELETE', S1_RECORDS + '/extra'],
      ['GET', S1_RECORDS], ['POST', S1_RECORDS],
      ['PUT', 'standards/style'], ['DELETE', 'standards'], ['POST', 'standards/coding'], ['PUT', 'memory-folder/extra'],
      ['GET', 'standards'], ['GET', 'standards/coding'], ['GET', 'memory-folder'], ['GET', 'memory-folder?project_id=alpha'],
      ['GET', 'projects/p1/repository-import/preview'], ['GET', 'projects/p1/repository-import/add'],
      ['POST', 'projects/p1/repository-import/add/more'], ['POST', 'projects/p1/sub/repository-import/preview'],
      ['GET', 'projects/p1/extra-folders'], ['PUT', 'projects/p1/extra-folders/more'], ['PUT', 'projects/p1/connections'],
      ['GET', 'projects/p1/message-sessions'], ['PUT', 'projects/p1/message-sessions/more'], ['PUT', 'projects/p1/sub/message-sessions'],
      ['POST', 'memory/repositories'], ['GET', 'memory/repositories/remove'], ['POST', 'memory/repositories/remove/x'],
      ['GET', 'memory/repositories/x'],
      ['DELETE', 'work-items/todos'], ['DELETE', 'work-items/bulk'], ['DELETE', 'work-items/search'], ['DELETE', 'work-items/i1'],
      ['DELETE', 'work-items/i1/comments'], ['GET', 'work-items/i1/comments'],
      ['POST', 'work-items/i1/comments/x'], ['GET', 'work-items/todos'],
      ['GET', 'sessions/s1/picks'], ['POST', 'sessions/s1/picks'], ['PUT', 'sessions/s1/picks/more'], ['PUT', 'sessions/picks'],
      ['GET', 'sessions/s1/sub-session'], ['GET', 'sessions/s1/sub-session/report'], ['POST', 'sessions/s1/sub-session'], ['GET', 'sub-sessions'],
      ['GET', 'sessions/s1/continue'], ['PUT', 'sessions/s1/continue'], ['POST', 'sessions/s1/continue/more'], ['POST', 'sessions/continue'],
    ])('does not attest %s %s', (method, path) => {
      const { access, main } = guardedFrames();
      const listener = listenerWith({
        access, viteDevPort, viteProxyPort: SERVER_PORT,
        libraryDocumentScope: () => () => true,
        factoryLaunchDocumentScope: () => () => true,
        factoryEditScope: () => ({ owner: 'a', orgId: 'org', storeRoot: '/store' }),
        canEditFactoryStore: () => true,
      });
      expect(send(listener, mainWindowFetch(main, {
        method, url: origin + '/api/v1/factory/' + path, requestHeaders: { 'x-cowork-factory-signed-in': FORGED },
      }))).toEqual([withToken(TOKEN, PROOF)]);
    });

    /* Every route the sidecar refuses without the assertion
       (FACTORY_SIGNED_IN_ROUTES) gets it from the main window, at a path whose
       placeholders hold values the sidecar takes. A mainOnly route, such as
       Delete all's DELETE of every record or a tray send, is desktop main's own
       request and never gets it from the window. */
    it.each(FACTORY_SIGNED_IN_ROUTES.map((route) => [route.method, route.path, route.mainOnly === true] as const))(
      'attests %s %s at a sample path unless main alone sends it (main only: %s)', (method, template, mainOnly) => {
        const { access, main } = guardedFrames();
        const listener = listenerWith({
          access, viteDevPort, viteProxyPort: SERVER_PORT,
          libraryDocumentScope: () => () => true,
          factoryLaunchDocumentScope: () => () => true,
          factoryEditScope: () => ({ owner: 'a', orgId: 'org', storeRoot: '/store' }),
          canEditFactoryStore: () => true,
        });
        const [sent] = send(listener, mainWindowFetch(main, { method, url: origin + samplePath(template) }));
        expect(sent.requestHeaders?.[FACTORY_SIGNED_IN_HEADER]).toBe(mainOnly ? undefined : '1');
      });

    it("leaves the assertion off the coordinator's read", () => {
      const { access, main } = guardedFrames();
      const gate = vi.fn<RequestGate>(() => true);
      const listener = listenerWith({
        access, gate, viteDevPort, viteProxyPort: SERVER_PORT,
        factoryLaunchDocumentScope: () => () => true,
        factoryEditScope: () => ({ owner: 'a', orgId: 'org', storeRoot: '/store' }),
        canEditFactoryStore: () => true,
      });
      const response = send(listener, mainWindowFetch(main, {
        method: 'GET', url: origin + '/api/v1/factory/coordinator?project_id=p1',
      }));
      gate.mock.lastCall![1](true);
      expect(response).toEqual([withToken(TOKEN, PROOF)]);
    });
  });

  it.each(loadRequestCases())('$name', (request) => {
    const frames = guardedFrames();
    const listener = listenerWith({
      access: frames.access,
      viteDevPort: request.viteDevPort ?? null,
      viteProxyPort: request.viteProxyPort ?? (request.viteDevPort ? SERVER_PORT : null),
      token: () => (request.serverToken === false ? null : TOKEN),
      windowProof: () => (request.serverToken === false ? null : PROOF),
      mainWindow: () => ({ open: MAIN_WINDOW, gone: null, unreadable: UNREADABLE_WINDOW }[request.window ?? 'open']),
    });
    const frame = {
      main: frames.main,
      subframe: frames.subframe,
      preview: frames.preview,
      artifact: frames.artifact,
      artifactChild: frames.artifactChild,
      unreadable: unreadableFrame(),
      none: null,
    }[request.frame];
    const webContentsId = {
      main: MAIN_CONTENTS_ID, widget: WIDGET_CONTENTS_ID, other: OTHER_CONTENTS_ID, none: undefined,
    }[request.webContents ?? 'main'];
    const brought = request.bringsProof ? { [request.bringsProof]: FORGED } : {};

    const responses = send(listener, {
      url: request.url,
      method: request.method ?? 'GET',
      frame,
      resourceType: request.resourceType ?? 'xhr',
      webContentsId,
      requestHeaders: { ...brought },
    });

    if (request.canceled) {
      expect(responses).toEqual([canceled]);
      return;
    }
    expect(responses).toEqual([{
      requestHeaders: {
        ...(request.keepsForged ? brought : {}),
        ...(request.authorized ? { Authorization: `Bearer ${TOKEN}` } : {}),
        ...(request.proved ? { [WINDOW_PROOF_HEADER]: PROOF } : {}),
      },
    }]);
  });

  describe.each([
    [`http://127.0.0.1:${SERVER_PORT}`, null],
    ['http://localhost:5173', '5173'],
  ] as const)('Library writes through %s', (origin, viteDevPort) => {
    it.each([
      ['PATCH', 'preferences?project_id=p1'],
      ['POST', 'pages/pg_1/read'],
      ['POST', 'pages/pg_1/unread'],
      ['POST', 'pages/actions'],
      ['POST', 'pages/actions/da97609c-b457-49fd-8602-b32dcbcdc911/undo'],
      ['POST', 'pages/pg_1/versions/2/restore'],
      ['POST', 'pages/pg_1/versions'],
      ['DELETE', 'pages/pg_1'],
      ['POST', 'pages/pg_1/restore'],
      ['POST', 'pages/pg_1/delete'],
      ['POST', 'pages/pg_1/file'],
      ['POST', 'pages/pg_1/images'],
      ['GET', 'pages/pg_1/versions'],
      ['GET', 'pages/pg_1/versions/2'],
      ['GET', 'pages/pg_1/files/images/ci-trace.png'],
      ['POST', 'pages'],
      ['POST', 'pages/attachment'],
      ['GET', 'pages/attachment/availability?project_id=p1&name=report.pdf'],
    ])('keeps a held or queued %s %s with the document that loaded the Library', (method, path) => {
      const { access, main } = guardedFrames();
      const contents = new EventEmitter();
      const initial = { owner: 'user', orgId: 'org-a', storeRoot: '/org-a' };
      const next = { owner: 'user', orgId: 'org-b', storeRoot: '/org-b' };
      let current = initial;
      const gate = vi.fn<RequestGate>(() => false);
      const listener = listenerWith({
        access, gate, viteDevPort, viteProxyPort: SERVER_PORT,
        factoryEditScope: () => current,
        libraryDocumentScope: libraryDocumentScope(contents, () => current, (scope) => scope === current),
        canEditFactoryStore: (scope) => scope === current,
      });
      const request = (verb: string, suffix: string) => send(listener, mainWindowFetch(main, {
        method: verb, url: `${origin}/api/v1/factory/library/${suffix}`,
      }));
      expect(request('GET', 'pages?project_id=p1')).toEqual([withToken(TOKEN, PROOF)]);
      const accepted = request(method, path);
      expect(accepted[0].requestHeaders?.Authorization).toBe(`Bearer ${TOKEN}`);
      gate.mockReturnValueOnce(true);
      const held = request(method, path);
      expect(held).toEqual([]);

      current = next;
      expect(request(method, path)).toEqual([{ cancel: true }]);
      contents.emit('did-navigate');
      gate.mock.calls[2][1](true);
      expect(held).toEqual([{ cancel: true }]);
      expect(request(method, path)).toEqual(accepted);
    });
  });

  it('allows a preference update with a bearer when the window proof is unavailable, but drops a write begun signed out', () => {
    const { access, main } = guardedFrames();
    const contents = new EventEmitter();
    const scope = { owner: 'user', orgId: null, storeRoot: '/user' };
    let signedIn = false;
    const gate = vi.fn<RequestGate>(() => false).mockReturnValueOnce(true);
    const listener = listenerWith({
      access, gate, windowProof: () => null,
      libraryDocumentScope: libraryDocumentScope(contents, () => signedIn ? scope : null, (captured) => signedIn && captured === scope),
      canEditFactoryStore: (captured) => signedIn && captured === scope,
    });
    const patch = () => send(listener, mainWindowFetch(main, {
      method: 'PATCH', url: `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/library/preferences`,
    }));
    const held = patch();
    signedIn = true;
    gate.mock.calls[0][1](true);
    expect(held).toEqual([{ cancel: true }]);
    expect(patch()).toEqual([withToken(TOKEN)]);
  });

  it.each(['library/pages', 'kind-of-work', 'default-picks/', 'kind-of-work/prefill', 'standards', 'memory-folder?project_id=alpha'])(
    'forwards a read of %s only for its bound document store', (path) => {
      const { access, main } = guardedFrames();
      const gate = vi.fn<RequestGate>(() => true);
      const capture = vi.fn<ServerTokenListenerDeps['libraryDocumentScope']>(() => null);
      const listener = listenerWith({ access, gate, libraryDocumentScope: capture });
      const request = () => send(listener, mainWindowFetch(main, {
        method: 'GET', url: `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/${path}`,
      }));
      const signedOut = request();
      capture.mockReturnValue(() => true);
      gate.mock.calls[0][1](true);
      expect(signedOut).toEqual([withoutToken]);

      gate.mockReturnValue(false);
      capture.mockReturnValue(() => false);
      expect(request()).toEqual([{ cancel: true }]);
      capture.mockReturnValue(() => true);
      expect(request()[0].requestHeaders?.Authorization).toBe(`Bearer ${TOKEN}`);
    },
  );

  it('leaves the headers alone when the URL does not parse', () => {
    const { access, main } = guardedFrames();
    const request = mainWindowFetch(main, { url: 'not a url', requestHeaders: { [WINDOW_PROOF_HEADER]: FORGED } });

    expect(send(listenerWith({ access }), request)).toEqual([{ requestHeaders: { [WINDOW_PROOF_HEADER]: FORGED } }]);
  });
});

describe('a request from the project HTML preview frame', () => {
  const ASSET_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/projects/preview-asset/mount/report.html`;
  const UPLOAD_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/projects/acme/files`;

  /* The real guard with the main window's top-level frame, the project HTML
     preview frame loaded from the preview-asset route, and a frame the
     previewed page opened inside it. */
  function projectPreviewFrames() {
    const { contents, access } = mainWindowAccess();
    const main: GuardedFrame = { frameTreeNodeId: 1, name: '', url: 'file:///app/index.html', parent: null };
    const projectPreview: GuardedFrame = { frameTreeNodeId: 4, name: PROJECT_HTML_PREVIEW_FRAME_NAME, url: ASSET_URL, parent: main };
    const inside: GuardedFrame = { frameTreeNodeId: 5, name: '', url: 'about:blank', parent: projectPreview };
    for (const frame of [main, projectPreview, inside]) contents.emit('frame-created', {}, { frame });
    return { access, main, projectPreview, inside };
  }

  function request(frame: GuardedFrame, method: string, url: string, resourceType: ResourceType = 'xhr'): TokenRequestDetails {
    return { url, method, frame, resourceType, webContentsId: MAIN_CONTENTS_ID, requestHeaders: {} };
  }

  it.each([
    ['an upload POST from the previewed page', 'projectPreview', 'POST', UPLOAD_URL],
    ['a GET of another route from the previewed page', 'projectPreview', 'GET', `http://127.0.0.1:${SERVER_PORT}/api/v1/conversations`],
    ['a POST to the preview-asset route', 'projectPreview', 'POST', ASSET_URL],
    ['a dot-segment path that leaves the preview-asset route', 'projectPreview', 'GET', `http://127.0.0.1:${SERVER_PORT}/api/v1/projects/preview-asset/../acme/files-raw/secret.txt`],
    ['an upload POST from a frame inside the preview', 'inside', 'POST', UPLOAD_URL],
  ] as const)('is canceled: %s', (_label, which, method, url) => {
    const frames = projectPreviewFrames();
    expect(send(listenerWith({ access: frames.access }), request(frames[which], method, url))).toEqual([canceled]);
  });

  it.each([
    ['the previewed page itself', 'projectPreview', 'subFrame'],
    ['a relative asset of the page', 'projectPreview', 'image'],
    ['an asset loaded by a frame inside the preview', 'inside', 'script'],
  ] as const)('gets the token, without the proof, to read the preview-asset route: %s', (_label, which, resourceType) => {
    const frames = projectPreviewFrames();
    expect(send(listenerWith({ access: frames.access }), request(frames[which], 'GET', ASSET_URL, resourceType))).toEqual([withToken(TOKEN)]);
  });

  it('leaves an ordinary main-window fetch its token and proof', () => {
    const frames = projectPreviewFrames();
    expect(send(listenerWith({ access: frames.access }), request(frames.main, 'POST', UPLOAD_URL))).toEqual([withToken(TOKEN, PROOF)]);
  });

  it('leaves the preview frame free to navigate within the preview-asset route', () => {
    const contents = new EventEmitter();
    guardDocumentPreviewFrames(contents);
    const main: GuardedFrame = { frameTreeNodeId: 1, name: '', url: 'file:///app/index.html', parent: null };
    const projectPreview: GuardedFrame = { frameTreeNodeId: 4, name: PROJECT_HTML_PREVIEW_FRAME_NAME, url: 'about:blank', parent: main };
    for (const frame of [main, projectPreview]) contents.emit('frame-created', {}, { frame });
    const preventDefault = vi.fn();
    contents.emit('will-frame-navigate', { url: ASSET_URL, isMainFrame: false, frame: projectPreview, initiator: main, preventDefault });
    contents.emit('will-frame-navigate', { url: ASSET_URL.replace('report.html', 'other.html'), isMainFrame: false, frame: projectPreview, initiator: projectPreview, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});

describe('a request the gate holds', () => {
  /* A gate that holds every request and keeps what it was handed. */
  function holdingGate() {
    const held: { details: TokenRequestDetails; settle: SettleHeldRequest }[] = [];
    const gate = (details: TokenRequestDetails, settle: SettleHeldRequest): boolean => {
      held.push({ details, settle });
      return true;
    };
    return { gate, held };
  }

  /* A response-creation fetch from the main window whose frame reads null once
     `gone` is set, the way Electron answers after the frame has navigated or
     been destroyed. */
  function vanishingFrameRequest(frame: GuardedFrame, url: string, method: string) {
    const state = { gone: false };
    const request: TokenRequestDetails = {
      url,
      method,
      resourceType: 'xhr',
      webContentsId: MAIN_CONTENTS_ID,
      requestHeaders: {},
      get frame() { return state.gone ? null : frame; },
    };
    return { request, state };
  }

  it.each([
    ['a main-window fetch keeps the token and the proof', 'main', RESPONSES_URL, 'POST', withToken(TOKEN, PROOF)],
    ['a registered artifact frame keeps the token on its own route and still goes without the proof', 'artifact', ARTIFACT_DATA_URL, 'GET', withToken(TOKEN)],
    ['an unregistered subframe is still canceled', 'subframe', RESPONSES_URL, 'POST', canceled],
    ['a preview-frame request is still canceled', 'preview', RESPONSES_URL, 'POST', canceled],
  ] as const)('asks about the frame before the wait, so %s after its frame is gone', (_label, which, url, method, expected) => {
    const frames = guardedFrames();
    const { gate, held } = holdingGate();
    const { request, state } = vanishingFrameRequest(frames[which], url, method);
    const responses = send(listenerWith({ access: frames.access, gate }), request);
    expect(responses).toEqual([]);

    state.gone = true;
    held[0].settle(true);

    expect(responses).toEqual([expected]);
  });

  it('reads the token and the proof when the request goes out, so the ones a restart made during the wait are sent', () => {
    const { access, main } = guardedFrames();
    const { gate, held } = holdingGate();
    let launch = { token: 'd4'.repeat(32), proof: 'e5'.repeat(32) };
    const listener = listenerWith({ access, gate, token: () => launch.token, windowProof: () => launch.proof });
    const responses = send(listener, mainWindowFetch(main));

    launch = { token: 'f6'.repeat(32), proof: '07'.repeat(32) };
    held[0].settle(true);

    expect(responses).toEqual([withToken('f6'.repeat(32), '07'.repeat(32))]);
  });

  it('hands the gate the request and cancels it when the gate settles it as not ready', () => {
    const { access, main } = guardedFrames();
    const { gate, held } = holdingGate();
    const token = vi.fn(() => TOKEN);
    const windowProof = vi.fn(() => PROOF);
    const request = mainWindowFetch(main);
    const responses = send(listenerWith({ access, gate, token, windowProof }), request);
    expect(held).toHaveLength(1);
    expect(held[0].details).toBe(request);

    held[0].settle(false);

    expect(responses).toEqual([{ cancel: true }]);
    expect(token).not.toHaveBeenCalled();
    expect(windowProof).not.toHaveBeenCalled();
  });
});

describe('a request a pending server start holds', () => {
  it('sends a Library write held across a same-store restart with the new launch credentials', async () => {
    const { access, main } = guardedFrames();
    const contents = new EventEmitter();
    const scope = { owner: 'user', orgId: 'org', storeRoot: '/org' };
    const start = pendingStart();
    let restarting = false;
    let running = true;
    let launch = { token: TOKEN, proof: PROOF };
    const listener = listenerWith({
      access, token: () => launch.token, windowProof: () => launch.proof,
      libraryDocumentScope: libraryDocumentScope(contents, () => scope, (bound) => running && bound === scope),
      gate: holdWhileServerStarts(() => SERVER_PORT, () => restarting ? start.settled : null),
    });
    const library = `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/library`;
    expect(send(listener, mainWindowFetch(main, { method: 'GET', url: library + '/preferences' })))
      .toEqual([withToken(TOKEN, PROOF)]);
    restarting = true;
    running = false;
    const held = send(listener, mainWindowFetch(main, { method: 'POST', url: library + '/pages/pg_1/read' }));
    expect(held).toEqual([]);
    launch = { token: 'c4'.repeat(32), proof: 'd5'.repeat(32) };
    start.settle();
    running = true;
    await start.settled;
    expect(held).toEqual([withToken(launch.token, launch.proof)]);
  });

  it('lets a document load its original store after its first Library request was refused during an org switch', () => {
    const { access, main } = guardedFrames();
    const contents = new EventEmitter();
    const original = { owner: 'user', orgId: 'a', storeRoot: '/a' };
    const target = { owner: 'user', orgId: 'b', storeRoot: '/b' };
    let intended = target;
    const listener = listenerWith({
      access,
      libraryDocumentScope: libraryDocumentScope(contents, () => intended, (scope) => scope === intended && scope === original),
    });
    const preferences = () => send(listener, mainWindowFetch(main, {
      method: 'GET', url: `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/library/preferences`,
    }));
    expect(preferences()).toEqual([{ cancel: true }]);
    intended = original;
    expect(preferences()).toEqual([withToken(TOKEN, PROOF)]);
  });

  it('waits for the start, then goes out with the values the start published', async () => {
    const { access, main } = guardedFrames();
    const start = pendingStart();
    let launch: { token: string | null; proof: string | null } = { token: null, proof: null };
    const listener = listenerWith({
      access,
      token: () => launch.token,
      windowProof: () => launch.proof,
      gate: holdWhileServerStarts(() => SERVER_PORT, () => start.settled),
    });
    const responses = send(listener, mainWindowFetch(main));
    expect(responses).toEqual([]);

    launch = { token: TOKEN, proof: PROOF };
    start.settle();
    await start.settled;

    expect(responses).toEqual([withToken(TOKEN, PROOF)]);
  });

  it('goes out with neither header, and is not canceled, when the start ends without trust', async () => {
    const { access, main } = guardedFrames();
    const start = pendingStart();
    const listener = listenerWith({
      access,
      token: () => null,
      windowProof: () => null,
      gate: holdWhileServerStarts(() => SERVER_PORT, () => start.settled),
    });
    const responses = send(listener, mainWindowFetch(main));

    start.settle();
    await start.settled;

    expect(responses).toEqual([withoutToken]);
  });

  it.each([
    ['localhost at the server\'s port', `http://localhost:${SERVER_PORT}/api/v1/conversations`],
    ['an /api/ call through Vite', 'http://localhost:5173/api/v1/conversations'],
    ['another loopback port', 'http://127.0.0.1:9999/api/v1/conversations'],
    ['a URL that does not parse', 'not a url'],
  ])('lets %s go at once', (_label, url) => {
    const { access, main } = guardedFrames();
    const listener = listenerWith({
      access,
      viteDevPort: '5173',
      viteProxyPort: SERVER_PORT,
      gate: holdWhileServerStarts(() => SERVER_PORT, () => pendingStart().settled),
    });

    expect(send(listener, mainWindowFetch(main, { url }))).toHaveLength(1);
  });

  it('lets a request to the server go at once when no start is pending', () => {
    const { access, main } = guardedFrames();
    const listener = listenerWith({ access, gate: holdWhileServerStarts(() => SERVER_PORT, () => null) });

    expect(send(listener, mainWindowFetch(main))).toEqual([withToken(TOKEN, PROOF)]);
  });

  const WORK_ITEM_URL = `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/work-items/00000001-0000-4000-8000-000000000001`;

  /* The account can be unknown when a write arrives, as while a start
     restores the signed-in owner, and known by the time the start lets the
     write go. The assertion follows the account that can edit as it goes. */
  it('attests a write a pending start held with the account that can edit the store as it goes out', async () => {
    const { access, main } = guardedFrames();
    const start = pendingStart();
    let scope: FactoryEditScope | null = null;
    const listener = listenerWith({
      access,
      factoryEditScope: () => scope,
      canEditFactoryStore: (current) => scope !== null && current.owner === scope.owner && current.storeRoot === scope.storeRoot,
      gate: holdWhileServerStarts(() => SERVER_PORT, () => start.settled),
    });
    const held = send(listener, mainWindowFetch(main, { method: 'PATCH', url: WORK_ITEM_URL }));
    expect(held).toEqual([]);

    scope = { owner: 'owner', orgId: null, storeRoot: '/store' };
    start.settle();
    await start.settled;

    expect(held).toEqual([ATTESTED]);
  });

  /* A write begun for one organization's store never goes out signed in for
     another's, even when the account can edit that other store. */
  it('leaves the assertion off a write a pending start held across a switch to another organization', async () => {
    const { access, main } = guardedFrames();
    const start = pendingStart();
    let scope: FactoryEditScope = { owner: 'owner', orgId: 'org-a', storeRoot: '/org-a' };
    let starting = true;
    const listener = listenerWith({
      access,
      factoryEditScope: () => scope,
      canEditFactoryStore: (current) => current.orgId === scope.orgId && current.storeRoot === scope.storeRoot,
      gate: holdWhileServerStarts(() => SERVER_PORT, () => (starting ? start.settled : null)),
    });
    const held = send(listener, mainWindowFetch(main, { method: 'PATCH', url: WORK_ITEM_URL }));

    scope = { owner: 'owner', orgId: 'org-b', storeRoot: '/org-b' };
    start.settle();
    starting = false;
    await start.settled;

    expect(held).toEqual([withToken(TOKEN, PROOF)]);
    expect(send(listener, mainWindowFetch(main, { method: 'PATCH', url: WORK_ITEM_URL }))).toEqual([ATTESTED]);
  });

  it('logs a request a start held for over two seconds once, at its release, by its method and route alone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { access, main } = guardedFrames();
    const start = pendingStart();
    let clock = 0;
    const listener = listenerWith({ access, gate: holdWhileServerStarts(() => SERVER_PORT, () => start.settled, () => clock) });
    send(listener, mainWindowFetch(main, {
      method: 'PUT', url: `http://127.0.0.1:${SERVER_PORT}${FACTORY_MODEL_MENU_PATH}?private-query=1`,
      requestHeaders: { 'x-private-header': 'private-value' },
    }));
    clock = 1_000;
    send(listener, mainWindowFetch(main, { method: 'PATCH', url: WORK_ITEM_URL }));
    clock = 2_500;
    start.settle();
    await start.settled;

    const lines = warn.mock.calls.map((call) => JSON.parse(String(call[0])));
    expect(lines).toEqual([expect.objectContaining({
      event: 'window_request_held_for_server_start', http_method: 'PUT', route: FACTORY_MODEL_MENU_PATH, duration_ms: 2_500,
    })]);
    expect(JSON.stringify(lines)).not.toContain('private');
  });
});

describe('a request the route check holds', () => {
  /* A proxy lookup that answers when the test says so, and the URLs it was asked about. */
  function pendingLookup() {
    const asked: string[] = [];
    let answer!: (resolved: string) => void;
    let fail!: (err: Error) => void;
    const answered = new Promise<string>((resolve, reject) => { answer = resolve; fail = reject; });
    const resolveProxy = (url: string): Promise<string> => {
      asked.push(url);
      return answered;
    };
    return { resolveProxy, asked, answer, fail };
  }

  it.each([
    ['localhost at the server\'s port', `http://localhost:${SERVER_PORT}/api/v1/conversations`],
    ['another loopback port', 'http://127.0.0.1:9999/api/v1/conversations'],
    ['a URL that does not parse', 'not a url'],
  ])('lets %s go at once, without asking how it is routed', (_label, url) => {
    const { access, main } = guardedFrames();
    const lookup = pendingLookup();
    const listener = listenerWith({ access, gate: requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, () => {}) });

    expect(send(listener, mainWindowFetch(main, { url }))).toHaveLength(1);
    expect(lookup.asked).toEqual([]);
  });

  it('holds a request to the server until the session answers, and sends it with both headers on DIRECT', async () => {
    const { access, main } = guardedFrames();
    const lookup = pendingLookup();
    const onFirstRefusal = vi.fn();
    const responses = send(
      listenerWith({ access, gate: requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, onFirstRefusal) }),
      mainWindowFetch(main),
    );
    expect(lookup.asked).toEqual([RESPONSES_URL]);
    expect(responses).toEqual([]);

    lookup.answer('DIRECT');
    await afterPendingCallbacks();

    expect(responses).toEqual([withToken(TOKEN, PROOF)]);
    expect(onFirstRefusal).not.toHaveBeenCalled();
  });

  it.each(['PROXY x:1', 'PROXY a:1;DIRECT'])("cancels a request to the server routed '%s', and adds no header to it", async (resolved) => {
    const { access, main } = guardedFrames();
    const lookup = pendingLookup();
    const token = vi.fn(() => TOKEN);
    const windowProof = vi.fn(() => PROOF);
    const onFirstRefusal = vi.fn();
    const responses = send(
      listenerWith({ access, token, windowProof, gate: requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, onFirstRefusal) }),
      mainWindowFetch(main),
    );

    lookup.answer(resolved);
    await afterPendingCallbacks();

    expect(responses).toEqual([{ cancel: true }]);
    expect(token).not.toHaveBeenCalled();
    expect(windowProof).not.toHaveBeenCalled();
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
  });

  it('holds a preview listener request and cancels it when it is routed through a proxy', async () => {
    const { main } = guardedFrames();
    const url = 'http://a1b2.localhost:41000/_t/x/';
    const lookup = pendingLookup();
    const onFirstRefusal = vi.fn();
    const gate = requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, onFirstRefusal);
    const settle = vi.fn();

    expect(gate(mainWindowFetch(main, { url }), settle)).toBe(true);
    lookup.answer('PROXY corp:8080');
    await afterPendingCallbacks();

    expect(lookup.asked).toEqual([url]);
    expect(settle.mock.calls).toEqual([[false]]);
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
  });

  it('cancels a request to the server whose lookup fails, whether it rejects or throws', async () => {
    const { access, main } = guardedFrames();
    const lookup = pendingLookup();
    const throwing = (): Promise<string> => { throw new Error('session gone'); };
    const rejected = send(listenerWith({ access, gate: requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, () => {}) }), mainWindowFetch(main));
    const thrown = send(listenerWith({ access, gate: requireDirectRoute(() => SERVER_PORT, throwing, () => {}) }), mainWindowFetch(main));

    lookup.fail(new Error('session gone'));
    await afterPendingCallbacks();

    expect(rejected).toEqual([{ cancel: true }]);
    expect(thrown).toEqual([{ cancel: true }]);
  });

  it('asks again for every request, so a proxy set while the app runs is refused, and reports the first refusal only', async () => {
    const { access, main } = guardedFrames();
    const answers = ['DIRECT', 'PROXY x:1', 'PROXY x:1', 'DIRECT', 'PROXY a:1;DIRECT'];
    const resolveProxy = vi.fn(async () => answers.shift() ?? 'DIRECT');
    const onFirstRefusal = vi.fn();
    const listener = listenerWith({ access, gate: requireDirectRoute(() => SERVER_PORT, resolveProxy, onFirstRefusal) });

    const sent = [0, 1, 2, 3, 4].map(() => send(listener, mainWindowFetch(main)));
    await afterPendingCallbacks();

    expect(resolveProxy).toHaveBeenCalledTimes(5);
    expect(sent).toEqual([
      [withToken(TOKEN, PROOF)],
      [{ cancel: true }],
      [{ cancel: true }],
      [withToken(TOKEN, PROOF)],
      [{ cancel: true }],
    ]);
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
  });

  it('runs after the gates before it, and is not asked about a request one of them cancels', () => {
    const { access, main } = guardedFrames();
    const lookup = pendingLookup();
    const before: SettleHeldRequest[] = [];
    const holding: RequestGate = (_details, settle) => { before.push(settle); return true; };
    const listener = listenerWith({ access, gate: gatesInOrder(holding, requireDirectRoute(() => SERVER_PORT, lookup.resolveProxy, () => {})) });

    const canceled = send(listener, mainWindowFetch(main));
    before[0](false);
    expect(canceled).toEqual([{ cancel: true }]);
    expect(lookup.asked).toEqual([]);

    const released = send(listener, mainWindowFetch(main));
    expect(lookup.asked).toEqual([]);
    before[1](true);
    expect(lookup.asked).toEqual([RESPONSES_URL]);
    expect(released).toEqual([]);
  });

  it('asks how a request is routed only once a pending server start lets it go, and cancels it when a proxy was set during the wait', async () => {
    const { access, main } = guardedFrames();
    const start = pendingStart();
    let proxySetting = 'DIRECT';
    const resolveProxy = vi.fn(async () => proxySetting);
    const token = vi.fn(() => TOKEN);
    const windowProof = vi.fn(() => PROOF);
    const onFirstRefusal = vi.fn();
    const listener = listenerWith({
      access,
      token,
      windowProof,
      gate: gatesInOrder(
        holdWhileServerStarts(() => SERVER_PORT, () => start.settled),
        requireDirectRoute(() => SERVER_PORT, resolveProxy, onFirstRefusal),
      ),
    });

    const responses = send(listener, mainWindowFetch(main));
    await afterPendingCallbacks();
    expect(resolveProxy).not.toHaveBeenCalled();
    expect(responses).toEqual([]);

    proxySetting = 'PROXY x:1';
    start.settle();
    await afterPendingCallbacks();

    expect(resolveProxy).toHaveBeenCalledTimes(1);
    expect(resolveProxy).toHaveBeenCalledWith(RESPONSES_URL);
    expect(responses).toEqual([{ cancel: true }]);
    expect(token).not.toHaveBeenCalled();
    expect(windowProof).not.toHaveBeenCalled();
    expect(onFirstRefusal).toHaveBeenCalledTimes(1);
  });
});

describe('two gates in order', () => {
  /* A gate that holds every request until `settle(ready)` is called on it. */
  function heldGate() {
    const held: SettleHeldRequest[] = [];
    const gate: RequestGate = (_details, settle) => { held.push(settle); return true; };
    return { gate, held };
  }
  const passing: RequestGate = () => false;

  it('runs the second only after the first lets the request go', () => {
    const { access, main } = guardedFrames();
    const first = heldGate();
    const second = heldGate();
    const responses = send(listenerWith({ access, gate: gatesInOrder(first.gate, second.gate) }), mainWindowFetch(main));
    expect(second.held).toHaveLength(0);

    first.held[0](true);
    expect(second.held).toHaveLength(1);
    expect(responses).toEqual([]);

    second.held[0](true);
    expect(responses).toEqual([withToken(TOKEN, PROOF)]);
  });

  it('leaves the request to the second when the first does not hold it, and sends it when neither does', () => {
    const { access, main } = guardedFrames();
    const second = heldGate();
    const heldBySecond = send(listenerWith({ access, gate: gatesInOrder(passing, second.gate) }), mainWindowFetch(main));
    expect(heldBySecond).toEqual([]);
    second.held[0](false);
    expect(heldBySecond).toEqual([{ cancel: true }]);

    expect(send(listenerWith({ access, gate: gatesInOrder(passing, passing) }), mainWindowFetch(main))).toEqual([withToken(TOKEN, PROOF)]);
  });

  it("cancels the request on the first gate's cancel without asking the second", () => {
    const { access, main } = guardedFrames();
    const first = heldGate();
    const second = vi.fn<RequestGate>(() => false);
    const responses = send(listenerWith({ access, gate: gatesInOrder(first.gate, second) }), mainWindowFetch(main));

    first.held[0](false);

    expect(responses).toEqual([{ cancel: true }]);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('sessionRecordsDeleted', () => {
  const ports = { serverPort: () => SERVER_PORT, viteDevPort: '5173', viteProxyPort: SERVER_PORT };
  const records = (origin: string, id: string) => origin + SESSION_RECORDS_PATH.replace('{session_id}', id);

  it('names the agent of a row delete the local server answered 204, decoded', () => {
    expect(sessionRecordsDeleted({ method: 'DELETE', statusCode: 204, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's%201%2F2') }, ports))
      .toBe('s 1/2');
    expect(sessionRecordsDeleted({ method: 'DELETE', statusCode: 204, url: records('http://localhost:5173', 's1') }, ports)).toBe('s1');
  });

  /* The sidecar's 500 once the rows are gone and a step after the commit
     failed. Starlette sends header names in lower case. */
  const cleanupFailed = (name: string, code: string = RECORDS_DELETE_CLEANUP_FAILED) => ({ [name]: [code] });

  it('names the agent of a row delete whose 500 says its cleanup failed after the commit, under any header case', () => {
    for (const name of [ERROR_CODE_HEADER.toLowerCase(), ERROR_CODE_HEADER]) {
      expect(sessionRecordsDeleted({
        method: 'DELETE', statusCode: 500, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1'), responseHeaders: cleanupFailed(name),
      }, ports)).toBe('s1');
    }
  });

  it.each([
    ['a 500 without the header', { method: 'DELETE', statusCode: 500, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1') }],
    ['a 500 whose header names another code', {
      method: 'DELETE', statusCode: 500, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1'),
      responseHeaders: cleanupFailed('x-mindshub-error-code', 'records_deleted'),
    }],
    ['a 500 that names the code in another header', {
      method: 'DELETE', statusCode: 500, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1'), responseHeaders: cleanupFailed('x-error-code'),
    }],
    ['a refusal with the header', {
      method: 'DELETE', statusCode: 409, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1'), responseHeaders: cleanupFailed('x-mindshub-error-code'),
    }],
    ["Delete all's 500 with the header", {
      method: 'DELETE', statusCode: 500, url: `http://127.0.0.1:${SERVER_PORT}${FACTORY_RECORDS_PATH}`, responseHeaders: cleanupFailed('x-mindshub-error-code'),
    }],
    ['the 500 from another port', {
      method: 'DELETE', statusCode: 500, url: records('http://127.0.0.1:1', 's1'), responseHeaders: cleanupFailed('x-mindshub-error-code'),
    }],
  ])('names no agent for %s', (_name, details) => {
    expect(sessionRecordsDeleted(details, ports)).toBeNull();
  });

  it.each([
    ['a refusal', { method: 'DELETE', statusCode: 409, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1') }],
    ['a read', { method: 'GET', statusCode: 204, url: records(`http://127.0.0.1:${SERVER_PORT}`, 's1') }],
    ['another route', { method: 'DELETE', statusCode: 204, url: `http://127.0.0.1:${SERVER_PORT}/api/v1/factory/records` }],
    ['another port', { method: 'DELETE', statusCode: 204, url: records('http://127.0.0.1:1', 's1') }],
    ['localhost at the server port', { method: 'DELETE', statusCode: 204, url: records(`http://localhost:${SERVER_PORT}`, 's1') }],
    ['a malformed id', { method: 'DELETE', statusCode: 204, url: records(`http://127.0.0.1:${SERVER_PORT}`, '%E0%A4%A') }],
  ])('names no agent for %s', (_name, details) => {
    expect(sessionRecordsDeleted(details, ports)).toBeNull();
  });
});

describe('isLabelledLoopbackRequest', () => {
  it.each([
    ['http://a1b2.localhost:41000/_t/x/index.html', true],
    ['http://a1b2.localhost.:41000/_t/x/', true], // one trailing dot is the same host
    ['http://a1b2.localhost:26866/_t/x/', false], // the API port
    ['http://a-b.localhost:41000/', false], // the listener's labels have no hyphen
    ['http://a.b.localhost:41000/', false],
    ['http://a1b2.localhost/', false], // no explicit port
    ['http://localhost:41000/', false],
    ['http://127.0.0.1:41000/', false],
    ['https://a1b2.localhost:41000/', false],
  ])('%s -> %s', (url, expected) => {
    expect(isLabelledLoopbackRequest(new URL(url), SERVER_PORT)).toBe(expected);
  });
});
