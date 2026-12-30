type Artifact = {
  ext?: string;
  path?: string;
  display?: unknown;
  metadata?: { display?: unknown };
  type?: string;
  draftUrl?: string | null;
  serveUrl?: string | null;
} | null | undefined;

/*
 * Shared artifact file-type predicates.
 *
 * Kept in one place so every surface that renders an artifact — the artifact
 * list (ArtifactsView), the inline chat card, the Working folder rail and the
 * viewer itself — agrees on what's previewable vs publishable. They used to
 * drift, which let the viewer offer Publish for files the list (and the
 * backend) reject, and left each click handler with its own extension list.
 *
 * The viewer reads TEXT_PREVIEW_EXTS from here through artifactPreviewUtils,
 * so a format added to that set reaches the click gates and the renderer in
 * one edit. It still resolves the extension its own way (declared `ext` wins,
 * then the canonical path), because it addresses the file it is about to
 * fetch rather than the card the click came from.
 */

function _ext(a: Artifact) {
  return (a?.ext || '').toLowerCase();
}
function _path(a: Artifact) {
  return (a?.path || '').toLowerCase();
}

/** HTML artifact — gates HTML-only behaviour like live iframe preview. */
export function isHtmlArtifact(a: Artifact) {
  if (!a) return false;
  return _ext(a) === '.html' || _path(a).endsWith('.html');
}

/** The artifact's `display` metadata, trimmed and lower-cased ('' when absent). */
function _display(a: Artifact) {
  const display = a?.display ?? a?.metadata?.display;
  return typeof display === 'string' ? display.trim().toLowerCase() : '';
}

/**
 * An artifact the agent marked to show live inside the chat reply (ENG-4684):
 * metadata `display: "inline"`, a small interactive chart or diagram rather
 * than a page the person opens, or `display: "widget"` (isWidgetArtifact),
 * which renders the same way. Anton writes the field and cowork-server
 * passes it through; it may arrive at the top level of the card or nested
 * under `metadata`, so both are read here and nowhere else. Absent means the
 * usual card. Says nothing about whether the card can render it: callers
 * still ask isHtmlArtifact and the deployment's own preview gate.
 */
export function isInlineArtifact(a: Artifact) {
  const display = _display(a);
  return display === 'inline' || display === 'widget';
}

/**
 * A widget (ENG-4684): metadata `display: "widget"`, an interactive piece
 * that collects input from the person in the chat. It renders exactly like
 * an inline artifact (isInlineArtifact is true for it too), but it is not a
 * deliverable: nothing offers to share or publish it, and the Artifacts list
 * leaves it out (cowork-server filters it, and the list guards it again).
 */
export function isWidgetArtifact(a: Artifact) {
  return _display(a) === 'widget';
}

// Raster/vector image extensions a `create_artifact(type="image")` output
// can carry (anton/core/tools/tool_defs.py). Matched against both the
// declared `ext` and the path, same convention as isHtmlArtifact.
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);

/** Image artifact — gates the inline thumbnail / <img> preview (ENG-1998). */
export function isImageArtifact(a: Artifact) {
  if (!a) return false;
  return IMAGE_EXTS.has(_ext(a)) || [...IMAGE_EXTS].some((e) => _path(a).endsWith(e));
}

// Video files the viewer plays (ENG-6072): Anton's promo videos are H.264
// MP4s, and Chromium plays the other two as well. Same convention as images.
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.webm']);

/** Video artifact: the viewer's player, with time comments (ENG-6072). */
export function isVideoArtifact(a: Artifact) {
  if (!a) return false;
  return VIDEO_EXTS.has(_ext(a)) || [...VIDEO_EXTS].some((e) => _path(a).endsWith(e));
}

/**
 * Backend (fullstack) artifact types. For these the artifact's "thing" the
 * user points at is the artifact folder (the slug dir) — the backend,
 * requirements.txt and the static frontend all live there — not the entry
 * HTML file (which for fullstack apps sits one level down in `static/`).
 */
export const BACKEND_ARTIFACT_TYPES = new Set([
  'fullstack-stateless-app',
  'fullstack-stateful-app',
]);

/** True for fullstack apps, whose displayed path should be the slug folder. */
export function isBackendArtifact(a: Artifact) {
  return !!a && BACKEND_ARTIFACT_TYPES.has(a.type ?? '');
}

/**
 * Files that share as a read-only page of their own (ENG-4687): what the
 * file says, with a link to download it. cowork-server renders the page
 * (file_page.PUBLISHABLE_FILE_SUFFIXES); keep the two lists the same.
 */
export const PUBLISHABLE_FILE_EXTS = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.csv', '.txt']);

/** A file that shares as a page of its own (PUBLISHABLE_FILE_EXTS). */
export function isFilePageArtifact(a: Artifact) {
  if (!a) return false;
  const path = _path(a);
  return PUBLISHABLE_FILE_EXTS.has(_ext(a)) || [...PUBLISHABLE_FILE_EXTS].some((e) => path.endsWith(e));
}

/**
 * Artifact types the user can publish to a 4nton.ai page. HTML is served
 * as-is; Markdown is rendered to a styled HTML page server-side (see
 * cowork-server PUBLISHABLE_STATIC_SUFFIXES), and so are the files in
 * PUBLISHABLE_FILE_EXTS. Broader than isHtmlArtifact(): those are
 * publishable but NOT live-previewable as an iframe.
 */
export function isPublishableArtifact(a: Artifact) {
  if (!a) return false;
  const ext = _ext(a);
  const path = _path(a);
  return ext === '.html' || path.endsWith('.html')
    || ext === '.md' || path.endsWith('.md')
    || isFilePageArtifact(a);
}

/*
 * Text formats the in-app viewer renders without an iframe: markdown inline,
 * CSV as a table, anything else preformatted. Matched against the declared
 * `ext` and the path, same convention as isHtmlArtifact.
 *
 * Exported because the viewer's own isTextArtifact reads the same set — a
 * format only one of them knew about would be a card that offers a preview
 * the viewer cannot render, or a viewer that renders what no click reaches.
 */
export const TEXT_PREVIEW_EXTS = new Set(['.md', '.txt', '.csv']);

/** Text artifact the viewer renders inline rather than in an iframe. */
export function isTextPreviewArtifact(a: Artifact) {
  if (!a) return false;
  return TEXT_PREVIEW_EXTS.has(_ext(a)) || [...TEXT_PREVIEW_EXTS].some((e) => _path(a).endsWith(e));
}

/**
 * Everything the viewer renders from the artifact's own markup or text —
 * HTML through the sandboxed iframe, .md/.txt/.csv through the text path.
 * Images are deliberately absent: they load from the serve URL instead, so
 * the two callers that can reach one ask for it separately.
 */
export function isInlinePreviewable(a: Artifact) {
  return isHtmlArtifact(a) || isTextPreviewArtifact(a);
}

/** Everything the viewer can render from local bytes, images included. */
export function canPreviewLocally(a: Artifact) {
  return isInlinePreviewable(a) || isImageArtifact(a);
}

/**
 * What the viewer can render in an org deployment, where the only source of
 * bytes is the authenticated draft URL (`GET /artifacts/drafts/...`).
 *
 * Narrower than canPreviewLocally in two ways. A fullstack app needs the
 * loopback proxy only Desktop runs, and an image would be fetched from
 * `/artifacts/serve`, which org-mode tenancy refuses. Offering either would
 * open a window that can only fail.
 */
export function canPreviewOrgDraft(a: Artifact) {
  return !!a?.draftUrl && !isBackendArtifact(a) && isInlinePreviewable(a);
}

/**
 * What an org deployment can hand the user as a FILE through the authenticated
 * draft URL (`?download=1`, ENG-2044). Every artifact with a primary file has a
 * draft URL, so this is nearly "has a draft" — except fullstack apps: their
 * primary is `static/index.html`, which is not the app, so "Download" would
 * save a useless shell and read as if it were. Those keep their shared page
 * (autopublish publishes them on the next turn) or, unshared, the honest
 * "no shared link yet". Same shape as `canPreviewOrgDraft` on purpose: the
 * callers pass this in as `hasDraft` the way they pass that one as
 * `canPreviewDraft`.
 */
export function canDownloadOrgDraft(a: Artifact) {
  return !!a?.draftUrl && !isBackendArtifact(a);
}

/**
 * Whether any deployment can hand the user this artifact's primary file:
 * through the serve URL (desktop and local web) or the authenticated draft URL
 * (every card with a primary file). Fullstack apps are left out for the reason
 * `canDownloadOrgDraft` gives: their primary is a shell index.html, not the app.
 */
export function canDownloadArtifact(a: Artifact) {
  return (!!a?.serveUrl || !!a?.draftUrl) && !isBackendArtifact(a);
}

/*
 * Besides HTML and images, what a browser tab renders from the serve URL. The
 * serve route types a .csv as text/csv, which Chrome saves rather than shows,
 * so it is not here even though the viewer previews it.
 */
const BROWSER_TAB_EXTS = new Set(['.md', '.txt', '.pdf']);

/**
 * What a browser tab shows rather than saves: HTML, images, Markdown, plain
 * text and PDF. A tab opened on any other file's URL saves the file without a
 * word, so on web a surface offers "open in a tab" only for these.
 */
export function canShowInBrowserTab(a: Artifact) {
  if (!a) return false;
  return isHtmlArtifact(a) || isImageArtifact(a)
    || BROWSER_TAB_EXTS.has(_ext(a)) || [...BROWSER_TAB_EXTS].some((e) => _path(a).endsWith(e));
}
