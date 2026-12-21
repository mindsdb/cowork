import { randomBytes } from 'crypto';

import type { GuardedFrame } from './document-preview-guard';

/*
 * Which frames may reach the local server, and with what. The server-token
 * listener (server-token-listener.ts) asks accessFor about every request to
 * the server and adds the bearer token, or cancels the request, by the answer.
 *
 * - The top-level frame of a shell window (the main window and the widget
 *   windows, each attached with attachShellWindow) gets the token for every
 *   route. Those windows load Cowork's own page.
 * - A frame the shell registered (registerFrame) gets the token only on its
 *   artifact's own routes, and so does every frame inside it. That frame runs
 *   the artifact's code, which must not reach the rest of the server.
 * - A frame inside the project HTML preview frame may read the project
 *   preview-asset route, as before.
 * - Any other frame's request to the server is cancelled, so it reaches no
 *   route, the ones open without the token included.
 * - A request with neither a frame nor a WebContents comes from the main
 *   process itself. It goes out as it is, without the token.
 *
 * Registration: before it mounts an artifact frame, a shell window's
 * top-level frame asks for a frame name for the artifact's URL. The name is
 * random and stands for the routes the URL's artifact may read. At
 * `frame-created` the frame already carries the name attribute the shell gave
 * it and has run no script; a frame created with a registered name, directly
 * under the top-level frame of the window that registered it, gets those
 * routes. The artifact's own code runs only inside such a frame, in a process
 * of its own, and can't add a frame directly under the shell's frame, so the
 * name may be used again when the shell mounts the frame anew, and the same
 * routes in the same window keep one name. The decision is
 * kept by frameTreeNodeId, which survives a rename, a navigation and a process
 * change.
 *
 * Electron throws when a property of a frame whose render frame is gone is
 * read. Each such read here fails closed.
 */

/* The parts of Electron's WebContents a shell window is attached by. */
export interface ShellContents {
  readonly id: number;
  on(event: 'frame-created', listener: (event: unknown, details: { frame: GuardedFrame | null }) => void): unknown;
  once(event: 'destroyed', listener: () => void): unknown;
}

/* What a request from a frame may do on the local server. */
export type FrameAccess =
  /* A shell window's top-level frame: the token on every route. */
  | { readonly kind: 'shell' }
  /* An artifact frame, or the project HTML preview: the token on the routes
     `allows` accepts, and every other request cancelled. */
  | { readonly kind: 'scoped'; allows(method: string, url: URL): boolean }
  /* The main process's own request: no token, not cancelled. */
  | { readonly kind: 'none' }
  /* Any other frame: cancelled. */
  | { readonly kind: 'refused' };

export interface ServerFrameAccess {
  /* Starts treating the window's top-level frame as the shell's. Call it
     before the window loads anything, so no frame is created unseen. */
  attachShellWindow(contents: ShellContents): void;
  /* The frame name for an artifact frame at `url`, or null when the request
     doesn't come from a shell window's top-level frame or the URL names no
     artifact route. */
  registerFrame(senderId: number, senderFrame: GuardedFrame | null | undefined, url: unknown): string | null;
  accessFor(frame: GuardedFrame | null | undefined, webContentsId: number | undefined): FrameAccess;
}

export interface ServerFrameAccessDeps {
  /* Whether the frame is inside the project HTML preview frame
     (DocumentPreviewGuard.mayReadPreviewAssets). */
  readonly inProjectHtmlPreview: (frame: GuardedFrame) => boolean;
  /* A fresh random name. */
  readonly newName?: () => string;
}

const REFUSED: FrameAccess = { kind: 'refused' };
const SHELL: FrameAccess = { kind: 'shell' };
const NONE: FrameAccess = { kind: 'none' };

const READS = new Set(['GET', 'HEAD']);

/* The URL parser has already resolved dot segments. An escaped slash,
   backslash or dot is refused outright: the server decodes it, and the path
   it routes would then differ from the one checked here. */
const SEGMENT = '[^/]+';
const ESCAPED_SEPARATOR = /%(?:2f|5c|2e)/i;

const DRAFT = new RegExp(`^/api/v1/artifacts/drafts/(${SEGMENT})/(${SEGMENT})/`);
const SERVE = new RegExp(`^/api/v1/artifacts/serve/${SEGMENT}/(?:${SEGMENT}/)*`);
const PREVIEW_ASSET = new RegExp(`^/api/v1/artifacts/preview-asset/${SEGMENT}/`);
const PROXY = new RegExp(`^/api/v1/artifacts/proxy/${SEGMENT}/`);
const REVISION_FILES = new RegExp(`^${SEGMENT}/files/`);
const PROJECT_PREVIEW_ASSET = '/api/v1/projects/preview-asset/';
const NAME_PREFIX = 'cowork-artifact-frame-';

function scoped(allows: (method: string, path: string) => boolean): FrameAccess {
  return {
    kind: 'scoped',
    allows: (method, url) => !ESCAPED_SEPARATOR.test(url.pathname) && allows(method.toUpperCase(), url.pathname),
  };
}

/* The routes an artifact frame at `path` may use, keyed by the prefix that
   names them, or null when the path is no artifact route:
   - a draft reads its own draft folder and its own saved revisions' files;
   - a mounted page reads the folder it is served from;
   - a fullstack app sends anything to its own proxy prefix. */
function accessForArtifactPath(path: string): { scope: string; access: FrameAccess } | null {
  if (ESCAPED_SEPARATOR.test(path)) return null;
  const draft = DRAFT.exec(path);
  if (draft) {
    const [prefix, project, artifact] = draft;
    const revisions = `/api/v1/artifacts/workspace/${project}/${artifact}/revisions/`;
    const access = scoped((method, p) => READS.has(method)
      && (p.startsWith(prefix) || (p.startsWith(revisions) && REVISION_FILES.test(p.slice(revisions.length)))));
    return { scope: prefix, access };
  }
  const folder = SERVE.exec(path)?.[0] ?? PREVIEW_ASSET.exec(path)?.[0];
  if (folder) return { scope: folder, access: scoped((method, p) => READS.has(method) && p.startsWith(folder)) };
  const proxy = PROXY.exec(path)?.[0];
  if (proxy) return { scope: proxy, access: scoped((_method, p) => p.startsWith(proxy)) };
  return null;
}

const PROJECT_PREVIEW: FrameAccess = scoped((method, p) => method === 'GET' && p.startsWith(PROJECT_PREVIEW_ASSET));

export function createServerFrameAccess(deps: ServerFrameAccessDeps): ServerFrameAccess {
  const newName = deps.newName ?? (() => `${NAME_PREFIX}${randomBytes(16).toString('hex')}`);
  const shellWindows = new Set<number>();
  /* name -> the window that registered it and what it grants. A window gets
     one name per set of routes, so this grows with the artifacts it shows. */
  const registrations = new Map<string, { readonly windowId: number; readonly access: FrameAccess }>();
  /* `${windowId} ${scope}` -> the name registered for it. */
  const names = new Map<string, string>();
  /* frameTreeNodeId -> what the frame, and every frame inside it, may do. */
  const frames = new Map<number, FrameAccess>();

  /* Whether the frame sits directly under its window's top-level frame. */
  const isTopChild = (frame: GuardedFrame): boolean => {
    const { parent } = frame;
    return !!parent && parent.parent === null;
  };

  const attachShellWindow = (contents: ShellContents): void => {
    const windowId = contents.id;
    shellWindows.add(windowId);
    const created = new Set<number>();
    contents.on('frame-created', (_event, { frame }) => {
      if (!frame) return;
      try {
        const registered = registrations.get(frame.name);
        if (!registered || registered.windowId !== windowId || !isTopChild(frame)) return;
        frames.set(frame.frameTreeNodeId, registered.access);
        created.add(frame.frameTreeNodeId);
      } catch {
        /* An unreadable frame gets nothing. */
      }
    });
    contents.once('destroyed', () => {
      shellWindows.delete(windowId);
      for (const id of created) frames.delete(id);
      for (const [name, registered] of registrations) {
        if (registered.windowId === windowId) registrations.delete(name);
      }
      for (const key of names.keys()) {
        if (key.startsWith(`${windowId} `)) names.delete(key);
      }
    });
  };

  const registerFrame: ServerFrameAccess['registerFrame'] = (senderId, senderFrame, url) => {
    if (!shellWindows.has(senderId) || !senderFrame || typeof url !== 'string') return null;
    let granted: ReturnType<typeof accessForArtifactPath>;
    try {
      if (senderFrame.parent !== null) return null;
      granted = accessForArtifactPath(new URL(url).pathname);
    } catch {
      return null;
    }
    if (!granted) return null;
    const key = `${senderId} ${granted.scope}`;
    const known = names.get(key);
    if (known) return known;
    const name = newName();
    names.set(key, name);
    registrations.set(name, { windowId: senderId, access: granted.access });
    return name;
  };

  const accessFor: ServerFrameAccess['accessFor'] = (frame, webContentsId) => {
    if (!frame) return webContentsId === undefined ? NONE : REFUSED;
    try {
      if (frame.parent === null) {
        return webContentsId !== undefined && shellWindows.has(webContentsId) ? SHELL : REFUSED;
      }
      for (let current: GuardedFrame | null = frame; current; current = current.parent) {
        const access = frames.get(current.frameTreeNodeId);
        if (access) return access;
      }
      return deps.inProjectHtmlPreview(frame) ? PROJECT_PREVIEW : REFUSED;
    } catch {
      return REFUSED;
    }
  };

  return { attachShellWindow, registerFrame, accessFor };
}
