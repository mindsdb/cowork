import type { BeforeSendResponse, OnBeforeSendHeadersListenerDetails } from 'electron';

import {
  ASK_MORE_TIME_PATH, FACTORY_SUB_SESSIONS_PATH, SESSION_SUB_SESSION_REPORT_PATH, DEFAULT_PICK_FAMILIES, ERROR_CODE_HEADER, FACTORY_COORDINATOR_PATH, FACTORY_DEFAULT_PICKS_PATH,
  FACTORY_INBOX_IN_VIEW_PATH, FACTORY_KIND_OF_WORK_PATH, FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH, FACTORY_MEMORY_FOLDER_PATH,
  FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, FACTORY_PROJECT_MESSAGE_SESSIONS_PATH,
  FACTORY_REPOSITORY_FACT_REMOVE_PATH, FACTORY_REPOSITORY_MEMORY_PATH,
  FACTORY_SEARCH_PATH, FACTORY_SIGNED_IN_ROUTES, FACTORY_TODOS_PATH, FACTORY_TRAY_ANTON_RESPONSE_PATH, FACTORY_WORK_ITEM_READ_PATH,
  FACTORY_WORK_ITEM_SNOOZE_PATH, FACTORY_WORK_ITEMS_PATH, factoryStandardPath, isLibraryCreatePath, RECORDS_DELETE_CLEANUP_FAILED,
  SESSION_CONTINUE_PATH, SESSION_PICKS_PATH, SESSION_RECORDS_PATH, REPOSITORY_IMPORT_ADD_PATH, REPOSITORY_IMPORT_PREVIEW_PATH,
  STANDARD_KINDS, WORK_KINDS, WORK_ITEM_LINEAR_TICKET_PATH,
} from '../shared/factory-contract';
import { isPreviewListenerHost } from '../shared/preview-listener';
import { FACTORY_SIGNED_IN_HEADER, WINDOW_PROOF_HEADER } from '../shared/server-launch';
import type { GuardedFrame } from './document-preview-guard';
import { documentStoreRequest, trayStoreRequest } from './factory/library-document';
import { routesThroughProxy } from './loopback-proxy';
import type { FrameAccess, ServerFrameAccess } from './server-frame-access';
import type { FactoryEditScope } from './server-process';
import { noteHeldRequest } from './window-request-log';

/*
 * The listener that adds the server's bearer token and the window proof to the
 * renderer's loopback requests. app.ts registers it as the session's one
 * onBeforeSendHeaders listener; Electron keeps only the last listener per
 * webRequest event, so every rule about both headers lives in this one
 * function.
 *
 * The local server here means 127.0.0.1 at the server's port, or an /api/
 * path on Vite's port when the renderer is served from Vite. A request to
 * another loopback name at the server's port (isServerAlias) gets neither
 * header, and one from any frame the shell doesn't own is cancelled, as is
 * one from an artifact frame outside its own routes.
 *
 * The bearer goes on every request to the local server from a shell window's
 * top-level frame, and on a request an artifact frame or the project HTML
 * preview frame makes within its own routes (server-frame-access.ts). Every
 * other request to the local server is cancelled, a request with no frame
 * included: a service or shared worker's has none. The proof goes
 * only on a fetch or XMLHttpRequest (Electron's `xhr` resource type) from the
 * main window's own top-level frame, and the listener removes any proof
 * header every other request to the local server carries. A frame inside the window, an image, a
 * navigation, a download, another window and a request with no frame all go
 * without it. So does any request when a field the rule reads is missing or
 * unreadable, or when the main window is gone.
 *
 * It reads two things at different times, on purpose:
 *
 * - It asks about `details.frame`, and checks whether the request
 *   comes from the main window's top-level frame, as soon as the request
 *   arrives, before the gate can hold it. Electron resolves `details.frame`
 *   when it is read, and a read after a wait can find the frame gone.
 * - It reads the token and the proof when the request goes out, after any
 *   wait. Both belong to one server launch, and a restart during the wait
 *   replaces them.
 *
 * It reads the account and store a signed-in request acts for at both times.
 * It adds the signed-in assertion only when, as the request goes out, that
 * account can edit the running store, and, when the request arrived with an
 * account, only when it is still that account and store. So a request a start
 * held while the account was still unknown goes out signed in once the start
 * brings one, and a request begun for another account or organization never
 * does.
 */

/* The parts of Electron's onBeforeSendHeaders details the listener reads. */
export interface TokenRequestDetails {
  readonly url: string;
  readonly method: string;
  readonly frame?: GuardedFrame | null;
  readonly resourceType?: OnBeforeSendHeadersListenerDetails['resourceType'];
  readonly webContentsId?: number;
  readonly requestHeaders: Record<string, string>;
}

/* The parts of the main window's WebContents the listener reads. Electron's
   WebContents fits it. */
export interface MainWindowContents {
  readonly id: number;
  readonly mainFrame: { readonly frameTreeNodeId: number };
}

/* Called once by a gate that held a request: true sends it, false cancels it. */
export type SettleHeldRequest = (ready: boolean) => void;

export interface ServerTokenListenerDeps {
  /* Decides which frames' requests may carry the token. */
  readonly access: Pick<ServerFrameAccess, 'accessFor'>;
  /* The sidecar's port, read for each request. */
  readonly serverPort: () => number;
  /* The server launch's bearer token, or null when no server was launched. */
  readonly token: () => string | null;
  /* The server launch's window proof, or null when no server was launched. */
  readonly windowProof: () => string | null;
  readonly factoryEditScope: () => FactoryEditScope | null;
  readonly factoryLaunchDocumentScope: () => (() => boolean) | null;
  readonly libraryDocumentScope: () => (() => boolean) | null;
  readonly canEditFactoryStore: (scope: FactoryEditScope) => boolean;
  /* The main window's contents, or null once the window is gone. */
  readonly mainWindow: () => MainWindowContents | null;
  /* Vite's port when the renderer is served from Vite, else null. */
  readonly viteDevPort: string | null;
  /* The port Vite's /api proxy forwards to (vite.config.ts), when the
     renderer is served from Vite, else null. */
  readonly viteProxyPort: number | null;
  /* Returns false to let the request go now, or true after taking it to
     settle later. */
  readonly gate: (details: TokenRequestDetails, settle: SettleHeldRequest) => boolean;
  /* Told of the main window's first request of a submitted line's attest
     (the GET of a session's submitted-input), which holds the user's Enter
     in that session's tab until the attest settles (redirects.ts's
     submitHeld). */
  readonly submitAttesting?: (sessionId: string) => void;
}

export type ServerTokenListener = (
  details: TokenRequestDetails,
  callback: (response: BeforeSendResponse) => void,
) => void;

/* Whether the request is a fetch or XMLHttpRequest from the main window's own
   top-level frame. A field it can't read, or a window that is gone, counts as
   no: Electron throws when a property of a destroyed frame or contents is read. */
function isMainWindowFetch(details: TokenRequestDetails, mainWindow: () => MainWindowContents | null): boolean {
  if (details.resourceType !== 'xhr' || details.webContentsId === undefined) return false;
  try {
    const contents = mainWindow();
    const { frame } = details;
    return !!contents && !!frame
      && details.webContentsId === contents.id
      && frame.parent === null
      && frame.frameTreeNodeId === contents.mainFrame.frameTreeNodeId;
  } catch {
    return false;
  }
}

/* Whether the URL is the server's own address. The server binds 127.0.0.1
   only, and the window addresses it there (getApiOrigin in
   src/renderer/platform/host.ts). `localhost` can resolve to ::1, where
   another process can listen on the same port. */
function isServerAddress(url: URL, serverPort: number): boolean {
  return url.hostname === '127.0.0.1' && url.port === String(serverPort);
}

/* The session a main window's attest of a submitted line names, from its
   first request, or null for any other request. */
const SUBMITTED_INPUT_PATH = /^\/api\/v1\/factory\/sessions\/([^/]+)\/submitted-input$/;
function attestedSession(method: string, path: string): string | null {
  const match = method === 'GET' ? SUBMITTED_INPUT_PATH.exec(path) : null;
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/* A path template as a pattern, its placeholder one path segment, which the
   first group captures still encoded. */
function routePattern(template: string, placeholder: string): RegExp {
  return new RegExp('^' + template
    .split(placeholder)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('([^/]+)') + '$');
}

const SESSION_RECORDS_ROUTE = routePattern(SESSION_RECORDS_PATH, '{session_id}');
const SESSION_PICKS_ROUTE = routePattern(SESSION_PICKS_PATH, '{session_id}');
const SESSION_CONTINUE_ROUTE = routePattern(SESSION_CONTINUE_PATH, '{session_id}');
const SUB_SESSION_REPORT_ROUTE = routePattern(SESSION_SUB_SESSION_REPORT_PATH, '{session_id}');
const ASK_MORE_TIME_ROUTE = routePattern(ASK_MORE_TIME_PATH, '{ask_id}');
const LIBRARY_FOLDER_LISTING_ROUTE = routePattern(FACTORY_PROJECT_LIBRARY_FOLDER_LISTING_PATH, '{project_id}');
const LIBRARY_FOLDER_PLAN_ROUTE = routePattern(FACTORY_PROJECT_LIBRARY_FOLDER_PLAN_PATH, '{project_id}');
const MESSAGE_SESSIONS_ROUTE = routePattern(FACTORY_PROJECT_MESSAGE_SESSIONS_PATH, '{project_id}');
const REPOSITORY_IMPORT_PREVIEW_ROUTE = routePattern(REPOSITORY_IMPORT_PREVIEW_PATH, '{project_id}');
const REPOSITORY_IMPORT_ADD_ROUTE = routePattern(REPOSITORY_IMPORT_ADD_PATH, '{project_id}');
const WORK_ITEM_SNOOZE_ROUTE = routePattern(FACTORY_WORK_ITEM_SNOOZE_PATH, '{work_item_id}');
const WORK_ITEM_LINEAR_TICKET_ROUTE = routePattern(WORK_ITEM_LINEAR_TICKET_PATH, '{work_item_id}');
const WORK_ITEM_READ_ROUTE = routePattern(FACTORY_WORK_ITEM_READ_PATH, '{work_item_id}');
/* A to-do's delete, by its id, a UUID: no other work item route, such as
   /work-items/bulk or /work-items/todos, is signed for DELETE. */
const WORK_ITEM_DELETE_ROUTE = /^\/api\/v1\/factory\/work-items\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* Launches, ask answers, workspace file reads and an agent's records delete
   belong to the signed-in document: the Start box, the coordinator's start,
   a sub-session's start and Report to its parent,
   the first-start and launch-opening reads, a work item's manual gate and
   its next agent by hand (WORK_ITEM_NEXT_AGENT_PATH, whose route checks the
   account through start_owner as the gate's does), a session's submitted
   input, an ask's conflict hunks, rule sources, memory diff and undo, an
   Anton ask's More time (cowork-server's more_time,
   cowork/factory/ask_routes.py, which checks the account through
   start_owner), the ask-answer route, where the sidecar reads the body and
   distinguishes a Start from ordinary answers, Delete records… on an
   agent's row, Capture's Add, the Undo that deletes the to-do it added and
   a comment on a to-do (cowork-server's work item routes, which check the
   account through start_owner), Save on a Project's Extra folders row, which widens what
   every agent of the Project can write, the save of the Claude Code sessions
   a Project's agents may message, Settings' saves and clears of a
   standard and the memory folder (cowork-server's
   cowork/factory/standards_routes.py, which checks the account through
   start_owner), Memories' repository facts and their Remove, a running
   agent's picks from its Chat's composer, and Continue on an agent's page,
   which sends the agent its Sign off line again (cowork-server's
   post_session_continue, which checks the account through start_owner). */
function isFactorySessionRequest(method: string, path: string): boolean {
  // A preview and its approval belong to the same signed-in window as the original Plan answer.
  if ((method === 'GET' || method === 'POST') && WORK_ITEM_LINEAR_TICKET_ROUTE.test(path)) return true;
  if ((method === 'GET' || method === 'POST') && /^\/api\/v1\/factory\/sessions\/[^/]+\/submitted-input$/.test(path)) return true;
  if (method === 'DELETE' && SESSION_RECORDS_ROUTE.test(path)) return true;
  if (method === 'DELETE' && WORK_ITEM_DELETE_ROUTE.test(path)) return true;
  if (method === 'PUT' && SESSION_PICKS_ROUTE.test(path)) return true;
  if (method === 'POST' && (SESSION_CONTINUE_ROUTE.test(path) || SUB_SESSION_REPORT_ROUTE.test(path) || path === FACTORY_SUB_SESSIONS_PATH)) return true;
  if (method === 'POST' && /^\/api\/v1\/coding\/sessions\/[^/]+\/(turns|steer|queue)$/.test(path)) return true;
  if (method === 'GET') {
    return path === FACTORY_SEARCH_PATH || path === FACTORY_REPOSITORY_MEMORY_PATH
      || /^\/api\/v1\/factory\/work-items\/[^/]+\/(first-start|launch-opening)$/.test(path)
      || /^\/api\/v1\/factory\/asks\/[^/]+\/(?:hunks|rules\/\d+\/source|memory-change\/diff)$/.test(path);
  }
  if (method === 'PUT' && /^\/api\/v1\/factory\/projects\/[^/]+\/extra-folders$/.test(path)) return true;
  if (method === 'PUT' && MESSAGE_SESSIONS_ROUTE.test(path)) return true;
  // The Inbox's writes: Remind me later, and the agent pages in view.
  if (method === 'PUT' && (WORK_ITEM_SNOOZE_ROUTE.test(path) || path === FACTORY_INBOX_IN_VIEW_PATH)) return true;
  if (method === 'PUT' || method === 'DELETE') {
    return WORK_KINDS.some(kind => path === `${FACTORY_KIND_OF_WORK_PATH}/${kind}`)
      || DEFAULT_PICK_FAMILIES.some(line => path === `${FACTORY_DEFAULT_PICKS_PATH}/${line}`)
      || STANDARD_KINDS.some(kind => path === factoryStandardPath(kind)) || path === FACTORY_MEMORY_FOLDER_PATH;
  }
  return method === 'POST'
    && (path === FACTORY_WORK_ITEMS_PATH || path === FACTORY_COORDINATOR_PATH || path === FACTORY_REPOSITORY_FACT_REMOVE_PATH
      || /^\/api\/v1\/factory\/asks\/[^/]+\/(?:answer|undo)$/.test(path) || ASK_MORE_TIME_ROUTE.test(path)
      || path === FACTORY_TODOS_PATH || /^\/api\/v1\/factory\/work-items\/[^/]+\/(gate|next-agent|done|drop|reopen|comments)$/.test(path)
      || REPOSITORY_IMPORT_PREVIEW_ROUTE.test(path) || REPOSITORY_IMPORT_ADD_ROUTE.test(path)
      || WORK_ITEM_READ_ROUTE.test(path)
      || path === '/api/v1/factory/work-items/bulk' || path === '/api/v1/factory/work-items/bulk/undo'
      || WORK_KINDS.some(kind => path === `${FACTORY_KIND_OF_WORK_PATH}/${kind}/reset`));
}

/* The value a placeholder of a FACTORY_SIGNED_IN_ROUTES template stands for,
   as a pattern, where the sidecar's route takes fewer values than any one path
   segment: a work item's UUID, a kind of work, a default-picks harness, a
   standard's kind and a rule's index. So a request the sidecar would refuse
   for its path, such as a DELETE of /work-items/bulk, goes without the
   assertion, as isFactorySessionRequest sends it. Any other placeholder stands
   for one path segment. */
const PLACEHOLDER_VALUES: ReadonlyMap<string, string> = new Map([
  ['work_item_id', '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'],
  ['work_kind', WORK_KINDS.join('|')],
  ['harness', DEFAULT_PICK_FAMILIES.join('|')],
  ['kind', STANDARD_KINDS.join('|')],
  ['index', '\\d+'],
]);

/* A FACTORY_SIGNED_IN_ROUTES template as a pattern of the whole path. */
function signedInRoutePattern(template: string): RegExp {
  return new RegExp('^' + template.split(/(\{[a-z_]+\})/).map((part) => {
    const placeholder = /^\{([a-z_]+)\}$/.exec(part)?.[1];
    if (placeholder === undefined) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return `(?:${PLACEHOLDER_VALUES.get(placeholder) ?? '[^/]+'})`;
  }).join('') + '$');
}

/* The routes the window may get the assertion on. A mainOnly route is desktop
   main's own request, which adds the assertion where it sends it, such as
   Delete all's DELETE of every record once main has marked the other stores
   (factory/records-delete.ts), so the window's own copy never carries it. */
const WINDOW_SIGNED_IN_ROUTES = FACTORY_SIGNED_IN_ROUTES.filter((route) => !route.mainOnly)
  .map((route) => ({ method: route.method, pattern: signedInRoutePattern(route.path) }));

/* Whether the request is the window's on a route the sidecar refuses without
   the assertion (FACTORY_SIGNED_IN_ROUTES). */
function isSignedInRoute(method: string, path: string): boolean {
  return WINDOW_SIGNED_IN_ROUTES.some((route) => route.method === method && route.pattern.test(path));
}

/* The requests the sidecar checks the assertion on: each route of
   FACTORY_SIGNED_IN_ROUTES the window sends, the model menu's sync, the
   Library's routes and the tray's writes among them. The rules after the list
   cover routes the list holds too, and they add the assertion to every PATCH,
   a Library folder's Save among them. */
function needsFactoryAssertion(method: string, path: string): boolean {
  return isSignedInRoute(method, path)
    || method === 'PATCH' || (method === 'POST' && (isLibraryCreatePath(path) || LIBRARY_FOLDER_LISTING_ROUTE.test(path)
      || LIBRARY_FOLDER_PLAN_ROUTE.test(path)))
    || (method === 'GET' && (path === FACTORY_LIBRARY_ATTACHMENT_AVAILABILITY_PATH || path === FACTORY_TRAY_ANTON_RESPONSE_PATH))
    || trayStoreRequest(path, method) === 'write';
}

/* In development the listener sees the request to Vite, which proxies only
   /api/ to the configured sidecar port. */
export function isSidecarCall(url: URL, deps: Pick<ServerTokenListenerDeps, 'serverPort' | 'viteDevPort' | 'viteProxyPort'>): boolean {
  const port = deps.serverPort();
  return isServerAddress(url, port) || (
    deps.viteDevPort !== null && url.port === deps.viteDevPort && url.pathname.startsWith('/api/')
    && deps.viteProxyPort === port
  );
}

/* The parts of Electron's onCompleted details sessionRecordsDeleted reads.
   A header's name may come in any capitalization. */
export interface CompletedRequestDetails {
  readonly url: string;
  readonly method: string;
  readonly statusCode: number;
  readonly responseHeaders?: Readonly<Record<string, readonly string[]>>;
}

/* Whether the answer names RECORDS_DELETE_CLEANUP_FAILED in ERROR_CODE_HEADER,
   under any capitalization of the header's name. */
function namesCleanupFailure(headers: CompletedRequestDetails['responseHeaders']): boolean {
  const name = ERROR_CODE_HEADER.toLowerCase();
  return Object.entries(headers ?? {})
    .some(([key, values]) => key.toLowerCase() === name && values.includes(RECORDS_DELETE_CLEANUP_FAILED));
}

/**
 * The agent whose records the sidecar just deleted, when a finished request is
 * a row's Delete records… that the local server answered 204, or 500 with
 * RECORDS_DELETE_CLEANUP_FAILED in ERROR_CODE_HEADER, which says the rows are
 * gone and a step after the commit failed; otherwise null. app.ts reads it
 * from the session's onCompleted, so desktop main can drop that agent's kept
 * Terminal output (forgetExitedFactoryTerminals in factory/launch-wiring.ts).
 * Delete all's request is desktop main's own, which reads its answer where it
 * sends it (factory/records-delete.ts).
 */
export function sessionRecordsDeleted(
  details: CompletedRequestDetails,
  deps: Pick<ServerTokenListenerDeps, 'serverPort' | 'viteDevPort' | 'viteProxyPort'>,
): string | null {
  if (details.method !== 'DELETE') return null;
  if (details.statusCode !== 204 && !(details.statusCode === 500 && namesCleanupFailure(details.responseHeaders))) return null;
  let url: URL;
  try { url = new URL(details.url); } catch { return null; }
  if (!isSidecarCall(url, deps)) return null;
  const encoded = SESSION_RECORDS_ROUTE.exec(url.pathname)?.[1];
  if (encoded === undefined) return null;
  try { return decodeURIComponent(encoded); } catch { return null; }
}

/* Whether the URL names the server's port by another loopback name, where a
   frame could reach the server's routes that need no token. Chromium resolves
   `localhost` and every `*.localhost` name to loopback, with or without a
   trailing dot, and connects 0.0.0.0 and the IPv4-mapped 127.0.0.1 there
   too. app.ts's filter must name each of these hosts. */
function isServerAlias(url: URL, serverPort: number): boolean {
  if (url.port !== String(serverPort)) return false;
  const host = url.hostname.replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0' || host === '[::ffff:7f00:1]';
}

/* A request to one label under localhost on a port other than the API's:
   the shape of the server's preview listener, whose paths carry a capability.
   Such a request must never go out through a proxy. */
export function isLabelledLoopbackRequest(url: URL, serverPort: number): boolean {
  return url.protocol === 'http:' && !!url.port && url.port !== String(serverPort)
    && isPreviewListenerHost(url.hostname);
}

export type RequestGate = ServerTokenListenerDeps['gate'];

/* A gate that holds every request to the server's address while `untilSettled`
   returns a pending start's promise, and lets it go when that resolves. The
   listener reads the token and the proof as the request goes out, so a start
   that published sends both and one that ended without trust sends neither.
   A request elsewhere, one whose URL does not parse, and every request while
   no start is pending go straight on. A request held for long gets a line at
   its release (noteHeldRequest in window-request-log.ts); `now` reads a clock
   that only moves forward. */
export function holdWhileServerStarts(
  serverPort: () => number,
  untilSettled: () => Promise<void> | null,
  now: () => number = () => performance.now(),
): RequestGate {
  return (details, settle) => {
    const settled = untilSettled();
    if (!settled) return false;
    try {
      if (!isServerAddress(new URL(details.url), serverPort())) return false;
    } catch {
      return false;
    }
    const heldAt = now();
    void settled.then(() => {
      noteHeldRequest(details.method, details.url, now() - heldAt);
      settle(true);
    });
    return true;
  };
}

/* A gate that sends a request to the server's address, or to its preview
   listener (isLabelledLoopbackRequest), only when the session routes it
   directly, past any proxy (loopback-proxy.ts says why). It holds
   each such request while `resolveProxy` answers for the request's URL, and
   Chromium answers with the proxy configuration in force at that moment. The
   answer holds for that moment only, so the caller puts this gate last
   (gatesInOrder(otherGates, requireDirectRoute(...))): the lookup then runs
   after every other wait, right before the listener adds the headers, and a
   setting changed while a request waits on another gate counts for that
   request. An answer that routes the request through a proxy
   (routesThroughProxy), and a lookup that fails, cancel the request: the
   listener then adds neither header. `onFirstRefusal` runs at the first
   cancel only. A request elsewhere, and one whose URL does not parse, go
   straight on. */
export function requireDirectRoute(
  serverPort: () => number,
  resolveProxy: (url: string) => Promise<string>,
  onFirstRefusal: () => void,
): RequestGate {
  let refused = false;
  /* Async, so a lookup that throws rather than rejecting fails the same way. */
  const routeIsDirect = async (url: string): Promise<boolean> => !routesThroughProxy(await resolveProxy(url));
  return (details, settle) => {
    try {
      const url = new URL(details.url);
      const port = serverPort();
      if (!isServerAddress(url, port) && !isLabelledLoopbackRequest(url, port)) return false;
    } catch {
      return false;
    }
    void routeIsDirect(details.url)
      .catch(() => false)
      .then((direct) => {
        settle(direct);
        if (!direct && !refused) {
          refused = true;
          onFirstRefusal();
        }
      });
    return true;
  };
}

/* A gate that runs `first`, then `second` once `first` lets the request go.
   Either one's cancel cancels it. */
export function gatesInOrder(first: RequestGate, second: RequestGate): RequestGate {
  return (details, settle) => {
    const held = first(details, (ready) => {
      if (!ready) settle(false);
      else if (!second(details, settle)) settle(true);
    });
    return held || second(details, settle);
  };
}

/* Whether a request with this access goes out with the token, and whether it
   goes out at all. */
function decide(access: FrameAccess, method: string, url: URL): { send: boolean; token: boolean } {
  switch (access.kind) {
    case 'shell': return { send: true, token: true };
    case 'scoped': {
      const allowed = access.allows(method, url);
      return { send: allowed, token: allowed };
    }
    default: return { send: false, token: false };
  }
}

/* Whether a signed-in request may carry the assertion as it goes out: the
   account the window acts for now can edit the running store, and, when the
   request arrived with an account, it is still that account and store. */
function mayAssertSignedIn(
  deps: Pick<ServerTokenListenerDeps, 'factoryEditScope' | 'canEditFactoryStore'>,
  arrival: FactoryEditScope | null,
): boolean {
  const current = deps.factoryEditScope();
  if (!current || !deps.canEditFactoryStore(current)) return false;
  return arrival === null
    || (arrival.owner === current.owner && arrival.orgId === current.orgId && arrival.storeRoot === current.storeRoot);
}

/* Removes the header under any capitalization the request used. */
function removeHeader(headers: Record<string, string>, name: string): void {
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === lower) delete headers[key];
  }
}

export function serverTokenListener(deps: ServerTokenListenerDeps): ServerTokenListener {
  return (details, callback) => {
    const access = deps.access.accessFor(details.frame, details.webContentsId);
    const proofAllowed = access.kind === 'shell' && isMainWindowFetch(details, deps.mainWindow);
    let url: URL | null;
    try { url = new URL(details.url); } catch { url = null; }
    const documentRequest = proofAllowed && url ? documentStoreRequest(url.pathname, details.method) : null;
    const mayUseDocumentStore = documentRequest && url && isSidecarCall(url, deps) ? deps.libraryDocumentScope() : null;
    const sessionRequest = proofAllowed && url && isSidecarCall(url, deps) && isFactorySessionRequest(details.method, url.pathname);
    const attested = sessionRequest && url ? attestedSession(details.method, url.pathname) : null;
    if (attested !== null) deps.submitAttesting?.(attested);
    const signedInRequest = proofAllowed && url !== null && (sessionRequest || needsFactoryAssertion(details.method, url.pathname));
    const arrivalScope = signedInRequest ? deps.factoryEditScope() : null;
    const sessionDocument = sessionRequest ? deps.factoryLaunchDocumentScope() : null;
    const forward = () => {
      const toServer = url !== null && isSidecarCall(url, deps);
      /* A `localhost` name is cancelled by the same rule but never gets the
         token. An artifact frame may still use one within its own routes. */
      if (url && (toServer || isServerAlias(url, deps.serverPort()))) {
        const decision = decide(access, details.method, url);
        if (!decision.send) {
          callback({ cancel: true });
          return;
        }
        if (toServer) {
          // Bound requests use the store that supplied the document's data.
          if (mayUseDocumentStore ? !mayUseDocumentStore() : documentRequest === 'write') {
            callback({ cancel: true });
            return;
          }
          removeHeader(details.requestHeaders, WINDOW_PROOF_HEADER);
          removeHeader(details.requestHeaders, FACTORY_SIGNED_IN_HEADER);
          // A read begun signed out must still receive a 401 if a signed-in
          // sidecar starts while it waits. It cannot supply unbound store data.
          if (documentRequest === 'read' && !mayUseDocumentStore) {
            removeHeader(details.requestHeaders, 'Authorization');
            callback({ requestHeaders: details.requestHeaders });
            return;
          }
          const token = decision.token ? deps.token() : null;
          if (token) {
            details.requestHeaders['Authorization'] = `Bearer ${token}`;
            const proof = proofAllowed ? deps.windowProof() : null;
            if (proof) {
              details.requestHeaders[WINDOW_PROOF_HEADER] = proof;
              // The sidecar checks this on its Factory write routes. No route
              // spelling or signed-in user identifier travels in the assertion.
              if (signedInRequest && mayAssertSignedIn(deps, arrivalScope) && (!sessionRequest || sessionDocument?.())) {
                details.requestHeaders[FACTORY_SIGNED_IN_HEADER] = '1';
              }
            }
          }
        }
      }
      callback({ requestHeaders: details.requestHeaders });
    };

    const held = deps.gate(details, (ready) => {
      if (!ready) {
        callback({ cancel: true });
        return;
      }
      forward();
    });
    if (!held) forward();
  };
}
