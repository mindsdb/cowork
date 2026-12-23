import type { BeforeSendResponse, OnBeforeSendHeadersListenerDetails } from 'electron';

import { isPreviewListenerHost } from '../shared/preview-listener';
import { WINDOW_PROOF_HEADER } from '../shared/server-launch';
import type { GuardedFrame } from './document-preview-guard';
import { routesThroughProxy } from './loopback-proxy';
import type { FrameAccess, ServerFrameAccess } from './server-frame-access';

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
   no start is pending go straight on. */
export function holdWhileServerStarts(
  serverPort: () => number,
  untilSettled: () => Promise<void> | null,
): RequestGate {
  return (details, settle) => {
    const settled = untilSettled();
    if (!settled) return false;
    try {
      if (!isServerAddress(new URL(details.url), serverPort())) return false;
    } catch {
      return false;
    }
    void settled.then(() => settle(true));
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
    const forward = () => {
      try {
        const url = new URL(details.url);
        const isDirectServerCall = isServerAddress(url, deps.serverPort());
        /* In dev mode the renderer loads from Vite, so its API calls go to
           Vite's own port and Vite proxies them to the sidecar. This
           listener never sees the proxied request, so it adds the headers to
           the call to Vite. Only /api/ paths, so Vite's static asset and
           module requests go without them, and only while Vite forwards to
           the server's own port: otherwise the call reaches whatever else
           listens on the port Vite forwards to. */
        const isViteProxiedApiCall =
          deps.viteDevPort !== null && url.port === deps.viteDevPort && url.pathname.startsWith('/api/')
          && deps.viteProxyPort === deps.serverPort();
        const toServer = isDirectServerCall || isViteProxiedApiCall;
        /* A `localhost` name is cancelled by the same rule but never gets the
           token. An artifact frame may still use one within its own routes:
           in dev the renderer points a fullstack app's frame at the window's
           own host name. */
        if (toServer || isServerAlias(url, deps.serverPort())) {
          const decision = decide(access, details.method, url);
          if (!decision.send) {
            callback({ cancel: true });
            return;
          }
          if (toServer) {
            removeHeader(details.requestHeaders, WINDOW_PROOF_HEADER);
            const token = decision.token ? deps.token() : null;
            if (token) {
              details.requestHeaders['Authorization'] = `Bearer ${token}`;
              const proof = proofAllowed ? deps.windowProof() : null;
              if (proof) details.requestHeaders[WINDOW_PROOF_HEADER] = proof;
            }
          }
        }
      } catch {
        /* A malformed URL leaves the headers untouched. */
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
