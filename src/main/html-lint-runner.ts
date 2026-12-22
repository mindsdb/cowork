/* The HTML lint runner a packaged build runs, and the reference copy: anton's
 * older anton/core/artifacts/_html_lint_runner.js follows this one until anton
 * drops it. A packaged build runs this copy instead of a script the environment
 * names, which would run as this signed binary's main process. Its contract is
 * the output anton/core/artifacts/html_lint.py parses.
 *
 * Target: a file path, served from its own folder (see LINT_SCHEME below), or
 * an http(s) URL (the fullstack page served by its own running backend, where
 * the relative /api/* fetches resolve). html-lint-host.ts reads it from
 * ANTON_HTML_LINT_TARGET and checks it before this runs.
 *
 * Loads the page in a hidden, sandboxed BrowserWindow and reports one JSON
 * blob between RESULT_JSON_START/RESULT_JSON_END on stdout: console errors
 * scoped to the page's own origin (excludes Electron's own internal
 * diagnostics, e.g. its CSP warning, filtered by source, not content),
 * failed local asset requests, requests to hosts a static page may not reach,
 * whether the renderer crashed, and text drawn over other text (OVERLAP_CHECK).
 *
 * Network policy: see decideRequest.
 *
 * Beyond anton's older copy:
 * - The page gets no permission (microphone, camera, notifications and the
 *   rest). Electron grants every permission a session has no handler for, so
 *   a page that asked for the microphone here would record under this app's
 *   own system grant.
 * - The page opens no window, shows no alert or confirm dialog, and starts no
 *   download. Each would put a window, a message box or a Save dialog on the
 *   user's desktop during an automatic check. A message box would also stop
 *   the page's scripts until the run times out.
 * - A file target loads through LINT_SCHEME, not file://. Without the extra
 *   privileges Electron gives file:// pages (the GrantFileProtocolExtraPrivileges
 *   fuse), a file:// page can load neither a module script nor a `fetch` of a
 *   file beside it, both of which work in Cowork's viewer, which serves
 *   artifacts over http. The scheme gives the same result with that fuse on
 *   or off. It serves the folder under one path segment (LINT_FOLDER_URL), as
 *   the viewer serves it under /api/v1/artifacts/serve/<project>/, so a
 *   root-absolute reference such as /app.js misses the folder in both.
 * - The window runs in an in-memory session of its own (LINT_PARTITION), so
 *   its webRequest listeners and scheme handler sit on a session only it uses. */

import { app, BrowserWindow, protocol, type RenderProcessGoneDetails } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { contentTypeFor } from './content-types';

export const SETTLE_MS = 500;
export const HARD_TIMEOUT_MS = 15000; // safety net; the real enforcement is the caller's subprocess timeout

export const LINT_SCHEME = 'cowork-lint';
export const LINT_PARTITION = 'cowork-html-lint';
const LINT_HOST = 'artifact';
const LINT_ORIGIN = `${LINT_SCHEME}://${LINT_HOST}/`;
/* The one path segment the target's folder is served under. Anything else on
 * the origin answers 404, as the viewer's server root does for a page. */
const LINT_FOLDER_PATH = '/page/';
const LINT_FOLDER_URL = `${LINT_SCHEME}://${LINT_HOST}${LINT_FOLDER_PATH}`;

export interface LintConsoleError {
  message: string;
  line: number;
}

export interface LintFailedRequest {
  url: string;
  error: string;
}

export interface LintBlockedRequest {
  url: string;
}

/** Two texts drawn over each other, each cut to its first 60 characters. */
export interface LintOverlap {
  a: string;
  b: string;
}

/** What html_lint.py passes besides the target. */
export interface HtmlLintOptions {
  /** ANTON_HTML_LINT_HTTP_ONLY: the target is an http(s) URL and the page stays on the web. */
  httpOnly?: boolean;
  /** ANTON_HTML_LINT_SCOPE: the URL prefix failures count under, when not the target's whole origin. */
  scope?: string;
  /** ANTON_HTML_LINT_STATIC: a URL target is a static page served over HTTP, not a running app. */
  staticPage?: boolean;
  /** ANTON_HTML_LINT_HOSTS: the only hosts a static page may reach, from the preview policy. */
  allowedHosts?: readonly string[];
}

/** The JSON blob between the markers, as html_lint.py parses it. */
export interface HtmlLintResult {
  consoleErrors: LintConsoleError[];
  failedRequests: LintFailedRequest[];
  blockedRequests: LintBlockedRequest[];
  crashed: boolean;
  crashDetails: RenderProcessGoneDetails | null;
  emptyPage: boolean;
  overlaps: LintOverlap[];
}

/** What a LINT_SCHEME URL names: a file inside the target's folder, or why it names none. */
export type LintFileLookup = { file: string } | { refused: 'not-found' | 'outside-folder' };

function emitAndExit(result: HtmlLintResult): void {
  process.stdout.write('RESULT_JSON_START\n');
  process.stdout.write(JSON.stringify(result) + '\n');
  process.stdout.write('RESULT_JSON_END\n');
  app.exit(0);
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'ELOOP';
}

/* The file `requestUrl` names inside `root`, the real path of the target's
 * folder, which LINT_FOLDER_URL serves. A path outside that segment names
 * nothing. The lookup walks the folder one listing at a time and matches each
 * request segment against the names the disk lists, so every path it builds
 * comes from those names and never from the request: a `..` segment matches
 * no listed name and is refused outright, and a link that resolves outside
 * the folder is refused. Only a missing path reads as not found; any other
 * failure to read the disk is thrown. */
export async function lookUpLintFile(root: string, requestUrl: string): Promise<LintFileLookup> {
  const url = new URL(requestUrl);
  if (url.host !== LINT_HOST) return { refused: 'outside-folder' };
  if (!url.pathname.startsWith(LINT_FOLDER_PATH)) return { refused: 'not-found' };
  let segments: string[];
  try {
    segments = decodeURIComponent(url.pathname.slice(LINT_FOLDER_PATH.length)).split('/').filter((segment) => segment !== '');
  } catch {
    return { refused: 'not-found' };
  }
  if (segments.some((segment) => segment === '..' || segment === '.')) return { refused: 'outside-folder' };
  if (segments.length === 0) return { refused: 'not-found' };
  let listed = root;
  for (const segment of segments) {
    let names: string[];
    try {
      names = await fs.promises.readdir(listed);
    } catch (error) {
      if (isMissing(error)) return { refused: 'not-found' };
      throw error;
    }
    const name = names.find((candidate) => candidate === segment);
    if (name === undefined) return { refused: 'not-found' };
    listed = path.join(listed, name);
  }
  let real: string;
  try {
    real = await fs.promises.realpath(listed);
  } catch (error) {
    if (isMissing(error)) return { refused: 'not-found' };
    throw error;
  }
  if (!isInside(root, real)) return { refused: 'outside-folder' };
  if (!(await fs.promises.stat(real)).isFile()) return { refused: 'not-found' };
  return { file: real };
}

/* The LINT_SCHEME handler: the file with its content type, 404 for a missing
 * one, 403 for one outside the folder. */
export async function serveLintFile(root: string, request: Request): Promise<Response> {
  const lookup = await lookUpLintFile(root, request.url);
  if ('refused' in lookup) return new Response(null, { status: lookup.refused === 'not-found' ? 404 : 403 });
  const body = await fs.promises.readFile(lookup.file);
  return new Response(new Uint8Array(body), { headers: { 'content-type': contentTypeFor(lookup.file) } });
}

const WEB_PROTOCOLS = ['http:', 'https:', 'ws:', 'wss:'];
/* Not the web, but in-page data a page served over HTTP only may still use. */
const IN_PAGE_PROTOCOLS = ['data:', 'blob:', 'about:'];
/* What a static page reaches when html_lint.py names no hosts: an older anton's rule. */
export const DEFAULT_ALLOWED_HOSTS: readonly string[] = ['cdn.jsdelivr.net'];

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

/** What the runner does with one request from the page. */
export type RequestDecision = 'allow' | 'cancel' | 'block' | 'answer-empty';

const REQUEST_RESPONSES: Record<RequestDecision, { cancel?: boolean; redirectURL?: string }> = {
  allow: {},
  cancel: { cancel: true },
  /* Cancelled, and reported to html_lint.py as a blocked request. */
  block: { cancel: true },
  /* An empty success rather than a cancel, so a correctly-written page's own
   * `.catch(...)` doesn't fire and log a console error our interception caused. */
  'answer-empty': { redirectURL: 'data:text/plain,' },
};

/* Network policy for one request. The check runs automatically per cell,
 * unlike a human opening the artifact, so it's tighter than normal runtime.
 * Not fully closed: an external GET can still leak a little via query params;
 * same order of risk the product already accepts on preview. */
export function decideRequest(
  rawUrl: string,
  method: string,
  { staticPage, httpOnly, allowedHosts = DEFAULT_ALLOWED_HOSTS }: { staticPage: boolean; httpOnly: boolean; allowedHosts?: readonly string[] },
): RequestDecision {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return httpOnly ? 'cancel' : 'allow';
  }
  if (httpOnly && !WEB_PROTOCOLS.includes(url.protocol) && !IN_PAGE_PROTOCOLS.includes(url.protocol)) return 'cancel';
  const isLocal = url.protocol === 'file:' || url.protocol === `${LINT_SCHEME}:`;
  /* A WHATWG URL keeps the brackets on an IPv6 host. */
  const isLoopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  /* A static page reaches only what the app preview and a published page
   * reach: the preview policy's hosts. Else a page that fetched a market API passed here and showed nothing there. */
  if (staticPage && WEB_PROTOCOLS.includes(url.protocol) && !isLoopback && !allowedHosts.includes(url.hostname)) return 'block';
  if (isLocal || isLoopback || method === 'GET') return 'allow';
  /* An external, state-changing request from a page its backend serves. */
  return 'answer-empty';
}

/* Heuristic, not authoritative: true only when the body has neither visible
 * text nor a non-script/style/meta child element. Catches "nothing rendered
 * at all" (e.g. a page whose entire markup got swallowed as text by an
 * unclosed <title>/<script>/<style>, a real case found in testing) without
 * flagging a legitimately content-free page that fills in later (async data,
 * a splash screen). False negatives are expected (e.g. a blank <canvas>). */
const EMPTY_PAGE_CHECK = `(() => {
  if (!document.body) return true;
  const NON_VISUAL = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'LINK', 'META', 'NOSCRIPT', 'TITLE']);
  const visibleChildren = Array.from(document.body.children).filter((el) => !NON_VISUAL.has(el.tagName));
  const hasText = document.body.innerText.trim().length > 0;
  return visibleChildren.length === 0 && !hasText;
})()`;

/* Text drawn on top of other text: a headline whose second line runs into
 * the subtitle under it, a deck's controls over its footer. Each visible
 * text run is measured as the browser drew it (Range rects follow
 * transforms, so a scaled slide stage is measured as shown) and every pair
 * from two unrelated elements is compared. Skipped, so a page that hides
 * text on purpose is not flagged: SVG text (chart labels place themselves),
 * aria-hidden and form-option text, anything nearly transparent, anything
 * clipped away by an overflow ancestor, and text under a fixed or sticky
 * bar with an opaque background (the bar covers it; the reader sees one).
 * Running animations are finished first, so the final frame is measured.
 * At most five pairs, each named by the start of both texts. */
const OVERLAP_CHECK = `(() => {
  const root = document.body;
  if (!root) return [];
  // Measure the final frame: an entrance animation still running at the
  // check (staggered words sliding in) is not an overlap. An infinite
  // animation cannot finish and is measured where it is.
  for (const animation of document.getAnimations ? document.getAnimations() : []) {
    try { animation.finish(); } catch (_) {}
  }
  const IGNORE = 'svg, [aria-hidden="true"], script, style, template, noscript, select, option, datalist';
  const alpha = (color) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(color || '');
    if (!m) return 0;
    const parts = m[1].split(/[ ,\\/]+/).filter(Boolean);
    return parts.length > 3 ? parseFloat(parts[3]) : 1;
  };
  const pinned = (el) => {
    for (let e = el; e && e !== root; e = e.parentElement) {
      const pos = getComputedStyle(e).position;
      if (pos === 'fixed' || pos === 'sticky') return e;
    }
    return null;
  };
  const opaqueUpTo = (el, top) => {
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (alpha(cs.backgroundColor) >= 0.95 || cs.backgroundImage !== 'none') return true;
      if (e === top) return false;
    }
    return false;
  };
  const shown = (el) => {
    let opacity = 1;
    for (let e = el; e; e = e.parentElement) opacity *= parseFloat(getComputedStyle(e).opacity);
    return opacity >= 0.1 && getComputedStyle(el).visibility === 'visible';
  };
  const unclipped = (el, r) => {
    for (let e = el.parentElement; e && e !== document.documentElement; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
      const c = e.getBoundingClientRect();
      if (r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom) return false;
    }
    return true;
  };
  const runs = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && runs.length < 800; node = walker.nextNode()) {
    const text = node.textContent.replace(/\\s+/g, ' ').trim();
    const el = node.parentElement;
    if (!text || !el || el.closest(IGNORE) || !shown(el)) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) {
      if (r.width > 2 && r.height > 4 && unclipped(el, r)) runs.push({ el, r, text, pin: pinned(el) });
    }
  }
  const found = [];
  const seen = new Set();
  for (let i = 0; i < runs.length; i++) {
    for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i], b = runs[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (w < 8 || h < 0.4 * Math.min(a.r.height, b.r.height)) continue;
      if (a.pin !== b.pin && ((a.pin && opaqueUpTo(a.el, a.pin)) || (b.pin && opaqueUpTo(b.el, b.pin)))) continue;
      const key = a.text + '\\u0000' + b.text;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ a: a.text.slice(0, 60), b: b.text.slice(0, 60) });
      if (found.length >= 5) return found;
    }
  }
  return found;
})()`;

/* Starts the lint of `targetPath`. Call it before `ready`: it turns off
 * hardware acceleration and registers LINT_SCHEME as a privileged scheme, and
 * Electron accepts both only before `ready`. This is the only scheme the
 * process registers; the app itself (app.ts) registers none. The promise
 * settles once the window and its listeners are in place; the run ends with
 * `app.exit`. */
export function startHtmlLintRunner(
  targetPath: string,
  { httpOnly = false, scope, staticPage = false, allowedHosts = DEFAULT_ALLOWED_HOSTS }: HtmlLintOptions = {},
): Promise<void> {
  app.disableHardwareAcceleration();
  protocol.registerSchemesAsPrivileged([
    { scheme: LINT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
  app.on('window-all-closed', () => {});

  return app.whenReady().then(() => {
    const result: HtmlLintResult = {
      consoleErrors: [], failedRequests: [], blockedRequests: [], crashed: false, crashDetails: null, emptyPage: false, overlaps: [],
    };

    /* "Own" scope for console errors and failed requests: the scheme's whole
     * origin for a file, so a root-absolute reference that misses the page's
     * folder counts as well; the origin for a URL (the backend serves both the
     * page and its /api/*, so a failing route counts as the page's own
     * problem), or the scope html_lint.py names. */
    const isUrl = isHttpUrl(targetPath);
    /* A file served over HTTP (desktop Seatbelt) is still a static page. */
    const isStaticPage = !isUrl || staticPage;
    let targetDirUrl = isUrl ? (scope || new URL(targetPath).origin) : LINT_ORIGIN;
    if (!targetDirUrl.endsWith('/')) targetDirUrl += '/';

    const win = new BrowserWindow({
      show: false,
      /* A laptop screen, so the overlap check measures the desktop layout. */
      width: 1280,
      height: 800,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        disableDialogs: true,
        partition: LINT_PARTITION,
      },
    });

    win.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    win.webContents.session.setPermissionCheckHandler(() => false);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.session.on('will-download', (event) => event.preventDefault());

    if (httpOnly) {
      /* Artifact files are available only through the host's checked HTTP
       * origin. Keep every frame there or on the web, including server redirects. */
      const restrictNavigation = (event: { url: string; preventDefault: () => void }) => {
        if (!isHttpUrl(event.url)) event.preventDefault();
      };
      win.webContents.on('will-navigate', restrictNavigation);
      win.webContents.on('will-frame-navigate', restrictNavigation);
      win.webContents.on('will-redirect', restrictNavigation);
    }

    const hardTimeout = setTimeout(() => emitAndExit(result), HARD_TIMEOUT_MS);

    win.webContents.on('console-message', (event) => {
      /* Single-event-object form (the older (event, level, message, line,
       * sourceId) callback is deprecated and warns on stderr as of this
       * Electron). `event.level` is the string "error"/"warning"/"info" here,
       * not the old numeric level. */
      if (event.level !== 'error') return;
      if (!event.sourceId || !event.sourceId.startsWith(targetDirUrl)) return;
      result.consoleErrors.push({ message: event.message, line: event.lineNumber });
    });

    win.webContents.on('render-process-gone', (_event, details) => {
      result.crashed = true;
      result.crashDetails = details;
      clearTimeout(hardTimeout);
      emitAndExit(result);
    });

    win.webContents.session.webRequest.onErrorOccurred((details) => {
      if (details.url.startsWith(targetDirUrl)) {
        result.failedRequests.push({ url: details.url, error: details.error });
      }
    });

    /* Over http a missing asset or an unserved route is not a network error
     * but a completed response with a 4xx/5xx status: report it the same way
     * file:// reports ERR_FILE_NOT_FOUND. Own-scope only, like the above.
     * LINT_SCHEME answers a missing file with a 404 the same way. */
    win.webContents.session.webRequest.onCompleted((details) => {
      if (details.url.startsWith(targetDirUrl) && details.statusCode >= 400) {
        result.failedRequests.push({ url: details.url, error: 'HTTP ' + details.statusCode });
      }
    });

    win.webContents.session.webRequest.onBeforeRequest((details, callback) => {
      const decision = decideRequest(details.url, details.method, { staticPage: isStaticPage, httpOnly, allowedHosts });
      if (decision === 'block') result.blockedRequests.push({ url: details.url });
      callback(REQUEST_RESPONSES[decision]);
    });

    let pageUrl = targetPath;
    if (!isUrl) {
      /* The native realpath returns the disk's own spelling, as the lookup's
       * realpath does, so a target spelled in another case or Unicode form
       * still sits inside the root it is served from. */
      const page = fs.realpathSync.native(path.resolve(targetPath));
      const root = path.dirname(page);
      win.webContents.session.protocol.handle(LINT_SCHEME, (request) => serveLintFile(root, request));
      pageUrl = LINT_FOLDER_URL + encodeURIComponent(path.basename(page));
    }

    /* A failed load needs nothing here: its request is already recorded
     * above, and the result goes out once the page settles either way. */
    void win.loadURL(pageUrl)
      .catch(() => {})
      .finally(() => {
        setTimeout(async () => {
          clearTimeout(hardTimeout);
          if (!result.crashed) {
            result.emptyPage = (await win.webContents.executeJavaScript(EMPTY_PAGE_CHECK).catch(() => false)) === true;
            const overlaps: unknown = await win.webContents.executeJavaScript(OVERLAP_CHECK).catch(() => []);
            result.overlaps = Array.isArray(overlaps) ? (overlaps as LintOverlap[]) : [];
          }
          emitAndExit(result);
        }, SETTLE_MS);
      });
  });
}
