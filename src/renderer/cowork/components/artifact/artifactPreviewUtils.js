import { TEXT_PREVIEW_EXTS } from '../../lib/artifactKinds';
import i18n from '../../../lib/i18n';
import { previewListenerPossible } from '../../../lib/previewListener';

const tr = (key, vars) => i18n.t(`previewUtils.${key}`, { ns: 'artifacts', ...vars });

export { TEXT_PREVIEW_EXTS };

const EMBEDDED_URL_RE = /^(?:blob|data):/i;
const ABSOLUTE_PREVIEW_URL_RE = /^(?:https?:|blob:|data:|\/\/)/i;

/*
 * `fetch` rejects with a browser-internal string when the request never
 * reached a server: Chromium writes "Failed to fetch", Safari "Load failed",
 * Firefox "NetworkError when attempting to fetch resource". None of them name
 * a cause a reader can act on, and none of them are ours.
 */
const TRANSPORT_FAILURE_RE = /^(?:failed to fetch|load failed|networkerror)/i;
const TRANSPORT_FAILURE_MESSAGE = () => tr('transportFailure');

/*
 * One place decides what a failed preview fetch says to the reader, because
 * the viewer loads a preview down three paths (inline text, draft document,
 * local mount) and each used to phrase its own failures. The draft-HTML path
 * mapped 401 and 403; the text path printed whatever it caught, which is how
 * Chromium's "Failed to fetch" reached the modal on a CSV.
 *
 * Two rules: a status is always named, and a browser-internal string is never
 * shown. Anything else is one of our own messages and passes through, since
 * those already read as sentences ("Preview returned no content").
 */
export function draftPreviewErrorMessage(error, fallback = tr('loadFailed')) {
  const status = error?.status;
  if (status === 401) return tr('sessionExpired');
  if (status === 403) return tr('noAccess');
  const message = String(error?.message || '');
  if (typeof status === 'number') {
    /*
     * A detail the server sent is the most useful thing on screen, so it is
     * kept and the status is added to it. The draft loaders already name the
     * status in their own sentence, so they are left alone rather than made to
     * say it twice.
     */
    if (message.includes(`(${status})`)) return message;
    return message ? `${message} (HTTP ${status})` : tr('loadFailedStatus', { status });
  }
  /*
   * A transport failure arrives as a TypeError from `fetch` itself. The
   * message test is the backstop: the guarantee this function owes its callers
   * is that no browser-internal string reaches the modal, and that has to hold
   * even if a future runtime rejects with something other than a TypeError.
   */
  if (error instanceof TypeError || TRANSPORT_FAILURE_RE.test(message)) {
    return TRANSPORT_FAILURE_MESSAGE();
  }
  return message || fallback;
}

/** True when a preview URL already carries its own origin or payload. */
export function isAbsoluteArtifactPreviewUrl(url) {
  return ABSOLUTE_PREVIEW_URL_RE.test(String(url || ''));
}

// The old `src=` iframe navigation never attached credentials, no matter what
// origin it pointed at. `authFetch` attaches the web Keycloak bearer to
// whatever URL it is given, so routing a draft through it (instead of the
// direct navigation) is only safe when that URL is our own API: a data:/blob:
// URL makes no network request at all (nothing for the origin check to
// protect), and a genuinely different origin must never receive our token.
export function canFetchDraftWithCredentials(url, apiOrigin) {
  if (EMBEDDED_URL_RE.test(url)) return false;
  try {
    return new URL(url, apiOrigin).origin === new URL(apiOrigin).origin;
  } catch {
    return false;
  }
}

// Whether an iframe *navigation* to a same-origin draft URL is already
// authorized, so the fetch+srcdoc path is not needed to carry a credential.
//
// True only on Desktop against the local loopback server: there the main
// process injects the server's bearer into every loopback request at the
// network layer — "images, iframes and their relative sub-resources" included
// (`src/main/app.ts`, `onBeforeSendHeaders`) — so a plain `src=` navigation
// arrives authenticated. On an org deployment nothing attaches the Keycloak
// bearer to a navigation and the forward-auth ingress answers 401, which is
// the case the srcdoc path exists for.
//
// This matters beyond authentication: a `srcdoc` document inherits the
// shell's CSP (`index.html` / `index-web.html`), which blocks an artifact's
// CDN scripts, web fonts and remote images, while a navigated document
// carries its own policy and renders what a browser would (ENG-2818). So
// navigation is preferred wherever it is authorized.
export function draftNavigationIsAuthorized(isElectron, isLocalApiOrigin) {
  return !!isElectron && !!isLocalApiOrigin;
}

function appendPreviewParam(url, key, value) {
  if (!url || value == null || value === '') return url;
  // blob: and data: URLs are already content-addressed. Adding a query suffix
  // changes the blob lookup key or becomes part of the data payload.
  if (EMBEDDED_URL_RE.test(url)) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${key}=${encodeURIComponent(value)}`;
}

// Append a content-version cache-buster so the iframe re-fetches fresh
// content when the artifact is rebuilt in place. Without it the webview
// keeps serving the first-loaded response for a stable URL, so the panel
// shows the old version until it's closed and reopened (ENG-375). `version`
// is the artifact's `mtime` (max content-file mtime) from the server.
export function withArtifactVersion(url, version) {
  return appendPreviewParam(url, 'v', version);
}

// The comment layer version this renderer speaks; cowork-server's
// comments_layer.layer_version must map this value to the same version.
export const COMMENT_LAYER_VERSION = 2;

// Opt the iframe's entry document into the server-injected comment marker
// layer (cowork-server comments_layer.py gates on this flag). Must match
// ACTIVATION_PARAM there.
export function withArtifactCommentFlag(url) {
  return appendPreviewParam(url, '__antonComments', String(COMMENT_LAYER_VERSION));
}

// Only a base with an href decides resolution; `<base target>` alone doesn't.
const HAS_BASE_TAG_RE = /<base\s[^>]*\bhref\s*=/i;
const HEAD_OPEN_RE = /<head([^>]*)>/i;
const LEADING_DOCTYPE_RE = /^(\s*<!doctype[^>]*>)/i;

function escapeHtmlAttribute(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

// The draft's directory URL — `fetchUrl` minus its filename, query string and
// fragment — so relative asset/link references inside HTML fetched via
// `authFetch` resolve the same way they would if the iframe had navigated to
// `fetchUrl` directly through `src`.
export function draftDirectoryUrl(fetchUrl) {
  try {
    const parsed = new URL(fetchUrl);
    parsed.search = '';
    parsed.hash = '';
    parsed.pathname = parsed.pathname.replace(/[^/]*$/, '');
    return parsed.toString();
  } catch {
    return '';
  }
}

// A URL path segment, decoded. A bare `%` (`growth_100%.png`) is escaped
// first, so the rest still decodes; one that still can't stays literal.
export function decodePathSegment(seg) {
  try {
    return decodeURIComponent(seg.replace(/%(?![0-9a-f]{2})/gi, '%25'));
  } catch {
    return seg;
  }
}

// The draft's file name, decoded.
export function draftFileName(fetchUrl) {
  try {
    return decodePathSegment(new URL(fetchUrl).pathname.split('/').pop());
  } catch {
    return '';
  }
}

/*
 * A srcdoc document's `document.URL` stays `about:srcdoc` no matter what
 * `<base>` says — the base only changes how relative references *resolve*,
 * not the document's own recorded address. A fragment-only link
 * (href="#slide-2") resolves against the base into an absolute URL that no
 * longer matches `document.URL`, so the browser treats it as a real
 * navigation instead of an in-page scroll (confirmed against a live browser
 * during review of PR #765 — the resulting request has no Authorization
 * header, reproducing the exact 401 this file exists to fix, just triggered
 * by clicking an anchor instead of loading the preview). This intercepts
 * fragment-only clicks — event delegation on `document`, so anchors added
 * after initial render are covered too — and scrolls manually instead of
 * letting the click navigate. Exported so a future fix to the Edit-mode
 * visual editor (`htmlVisualEditorDocument.js`, which injects its own
 * `<base>` and has the same pre-existing bug) can reuse it.
 *
 * Known limitation: `location.hash` and CSS `:target` do not update. Scroll
 * position is what matters for a preview; accepted.
 *
 * Written as one line on purpose: this markup is inserted into <head>, and
 * every newline here shifts the reported line number of every inline script
 * below it. The preview shim corrects for its own injection server-side and
 * cannot see this one, so this one has to add nothing.
 */
export const DRAFT_FRAGMENT_GUARD_SCRIPT = "(function(){document.addEventListener('click',function(event){var anchor=event.target&&event.target.closest?event.target.closest('a'):null;if(!anchor)return;var href=anchor.getAttribute('href');if(!href||href.charAt(0)!=='#')return;event.preventDefault();if(href.length===1){window.scrollTo(0,0);return;}var name=href.slice(1);try{name=decodeURIComponent(name);}catch(e){}var target=document.getElementById(name)||document.getElementsByName(name)[0];if(target&&target.scrollIntoView)target.scrollIntoView();});})();";

// `srcdoc` gives the iframe no base URL of its own, so relative
// `<script src>` / `<link href>` / anchors in fetched draft HTML would
// otherwise resolve against the parent app's origin instead of the draft's
// own directory. No-op if the document already declares a `<base href>` — a
// second one would be inert (the first `<base>` in document order wins) and
// misleading to read.
// `hasBase` lets a caller that has parsed the page say whether it declares a
// `<base href>`, where the regex could be fooled by the same text in a script.
export function injectDraftBaseHref(html, fetchUrl, { hasBase } = {}) {
  const baseHref = draftDirectoryUrl(fetchUrl);
  if (!baseHref || (hasBase ?? HAS_BASE_TAG_RE.test(html))) return html;
  // Precedent: cowork-server's comments_layer.py escapes `</script>` in its
  // own injected script for the same reason — a literal occurrence would
  // close the tag early. DRAFT_FRAGMENT_GUARD_SCRIPT is a fixed, hand-authored
  // string with no such sequence today; this guards against a future edit
  // introducing one silently breaking the injected markup.
  const guardScript = DRAFT_FRAGMENT_GUARD_SCRIPT.replace(/<\/script>/gi, '<\\/script>');
  // On the org-mode draft path this lands BEFORE the script cowork-server
  // already injected as the document's first script (see its own docstring
  // and tests). Harmless only because this guard registers a listener,
  // touches no storage API and cannot throw — anything added here runs
  // ahead of the server's script and must keep that same property.
  const markup = `<base href="${escapeHtmlAttribute(baseHref)}"><script>${guardScript}</script>`;
  if (HEAD_OPEN_RE.test(html)) return html.replace(HEAD_OPEN_RE, `<head$1>${markup}`);
  // Never ahead of a doctype, which would drop the page into quirks mode.
  return LEADING_DOCTYPE_RE.test(html)
    ? html.replace(LEADING_DOCTYPE_RE, `$1${markup}`)
    : `${markup}${html}`;
}

// The shell's frame sources before live apps. The shell also lists the
// live-app origins so Cowork can frame a running app, and a srcdoc document
// inherits that; this tag takes them back out, so an artifact page frames only
// what it could before, whatever a browser makes of its opaque origin. Where a
// srcdoc `<base>` can point at the preview listener, a page's own nested frames
// load from its hosts. Nowhere else: `*.localhost` also matches the live-app
// hosts, at any depth.
export function artifactFramePolicy() {
  const sources = [
    "'self'",
    'http://127.0.0.1:*',
    'http://localhost:*',
    ...(previewListenerPossible() ? ['http://*.localhost:*'] : []),
    'https://docs.google.com',
    'https://drive.google.com',
  ].join(' ');
  return `frame-src ${sources}; child-src ${sources}`;
}

// One line, like the base tag above: it adds no newline before inline scripts.
// Only for a document shown, never one an editor saves back.
export function limitArtifactFrames(html) {
  if (typeof html !== 'string' || !html) return html;
  const markup = `<meta http-equiv="Content-Security-Policy" content="${artifactFramePolicy()}">`;
  return HEAD_OPEN_RE.test(html)
    ? html.replace(HEAD_OPEN_RE, `<head$1>${markup}`)
    : `${markup}${html}`;
}

export function artifactExtension(p) {
  if (!p || typeof p !== 'string') return '';
  const m = p.toLowerCase().match(/\.[a-z0-9]+$/);
  return m ? m[0] : '';
}

export function isTextArtifact(a) {
  if (!a) return false;
  const declared = (a.ext || '').toLowerCase();
  const ext = declared || artifactExtension(a.canonicalPath || a.file_path || a.path);
  return TEXT_PREVIEW_EXTS.has(ext);
}

// How many CSV rows we render inline. Past this we cut off the table
// and show a "showing N of M" notice with an Open/Download affordance.
// 100 keeps the markdown render fast and the modal scroll predictable
// even for large datasets.
export const CSV_PREVIEW_ROW_LIMIT = 100;

// Minimal CSV parser — handles quoted fields, escaped quotes ("") and
// commas inside quotes. Good enough for visualising agent-produced
// CSVs without pulling in a parser dependency. Bails out as soon as
// we have `limit` rows (counted *after* the header) so we never walk
// a million-row file just to throw the tail away.
//
// Three rules below are shared with `countCsvRows` and have to stay in step,
// or the "showing N of M" notice contradicts the table it sits above: the BOM
// strip, the quote-opens-only-at-field-start rule, and treating a bare \r as
// a row terminator. A test asserts the two functions agree.
export function parseCsv(text, limit = Infinity) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  // A quote opens a quoted field only as the field's first character.
  // Anywhere else it is literal content: one stray quote mid-value used to
  // open a quoted field that never closed, swallowing the rest of the file
  // into a single cell.
  let atFieldStart = true;
  const source = stripBom(text);
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (inQuotes) {
      if (c === '"') {
        if (source[i + 1] === '"') { field += '"'; i += 1; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
    } else if (c === ',') {
      row.push(field); field = ''; atFieldStart = true;
    } else if (c === '\n' || c === '\r') {
      // \r\n, a bare \n, and a classic-Mac bare \r all end a row. Swallowing
      // \r on its own collapsed a CR-only file into one row.
      if (c === '\r' && source[i + 1] === '\n') i += 1;
      row.push(field); field = ''; atFieldStart = true;
      rows.push(row); row = [];
      // header + `limit` data rows. Stop scanning early on large files.
      if (rows.length > limit) break;
    } else {
      field += c;
      atFieldStart = false;
    }
  }
  if ((field.length || row.length) && rows.length <= limit) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

// Excel and most spreadsheet exporters write a UTF-8 BOM. Left in place it
// becomes part of the first header cell and renders as a stray glyph in the
// table's first column heading.
function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

// Record count, header included, for the "showing N of M" notice. On a cut
// preview it would count only the cut text, so the sources count the full
// text instead: the draft loader through `countRows`, and cowork-server's
// `count_csv_rows`, which must return the same number for the same text.
export function countCsvRows(text) {
  if (!text) return 0;
  let n = 0;
  let inQuotes = false;
  // Same field-start and line-ending rules as `parseCsv` above.
  let atFieldStart = true;
  const source = stripBom(text);
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (inQuotes) {
      if (c === '"') {
        if (source[i + 1] === '"') i += 1;
        else inQuotes = false;
      }
    } else if (c === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
    } else if (c === ',') {
      atFieldStart = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && source[i + 1] === '\n') i += 1;
      n += 1;
      atFieldStart = true;
    } else {
      atFieldStart = false;
    }
  }
  // Trailing line without a final newline still counts.
  const last = source[source.length - 1];
  if (source.length && last !== '\n' && last !== '\r') n += 1;
  return n;
}

// Turn parsed CSV rows into a GFM pipe-table string so we can feed it
// straight to `MarkdownContent`. Pipes and newlines inside cells would
// break the table syntax — escape pipes, collapse line breaks to a
// space. The first row is always treated as the header.
export function csvRowsToGfmTable(rows) {
  if (!rows || rows.length === 0) return '';

  const escape = (cell) => String(cell ?? '')
    // Escape Markdown's escape character first. This must happen before
    // escaping pipes, otherwise the backslash we add for `|` would also
    // be doubled.
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ');

  const header = rows[0].map(escape);
  const sep = header.map(() => '---');
  const body = rows.slice(1).map((r) => {
    const padded = r.length === header.length
      ? r
      : [...r, ...Array(Math.max(0, header.length - r.length)).fill('')];

    return padded.slice(0, header.length).map(escape);
  });

  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...body.map((r) => `| ${r.join(' | ')} |`),
  ];

  return lines.join('\n');
}

// Table and notice numbers for a CSV preview. A cut text (`truncated`) cannot
// count its own rows, so its total comes from the source, which counted the
// full file; `totalRows: null` means the total is unknown.
export function summarizeCsvPreview(text, { truncated = false, totalRows = null } = {}) {
  // The cut can fall inside a row: keep the text up to the last line break, so
  // the table never shows a half row. A text with no line break at all is kept
  // as it is, so a cut header still renders.
  const lastBreak = Math.max(text.lastIndexOf('\n'), text.lastIndexOf('\r'));
  const source = truncated && lastBreak >= 0 ? text.slice(0, lastBreak + 1) : text;
  const rows = parseCsv(source, CSV_PREVIEW_ROW_LIMIT);
  if (rows.length === 0) return null;
  const shownRows = rows.length - 1;
  // On a cut text, "N of N" would claim the whole file is shown.
  const total = truncated
    ? (totalRows > shownRows ? totalRows : null)
    : Math.max(0, countCsvRows(text) - 1);
  return {
    markdown: csvRowsToGfmTable(rows),
    shownRows,
    totalRows: total,
    truncated: truncated || shownRows < total,
  };
}

// The notice under a cut preview. A CSV table that shows at least one data row
// says how many; anything else gets the generic text.
export function csvPreviewNotice(csvPreview) {
  if (!csvPreview?.truncated || csvPreview.shownRows === 0) return tr('truncated');
  const { shownRows, totalRows } = csvPreview;
  if (totalRows === null) return tr('csvShownUnknownTotal', { count: shownRows });
  return tr('csvShownOfTotal', { count: shownRows, total: totalRows });
}
