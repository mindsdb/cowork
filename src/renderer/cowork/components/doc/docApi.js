// HTTP + SSE client for the docs API (cowork-server /api/v1/docs).
import { BASE, authFetch } from '../../api';
import { iterateSSE } from '../../lib/responseStreamAdapter';
import { contentDispositionFilename } from '../../lib/browserDownload';
import { sharedTranslator } from '../../../lib/i18n';

const tr = sharedTranslator('docs');

async function call(path, options = {}) {
  const res = await authFetch(BASE + path, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  if (!res.ok) {
    let detail = null;
    try { detail = (await res.json())?.detail; } catch { /* not JSON */ }
    const err = new Error(
      (detail && (detail.message || (typeof detail === 'string' ? detail : null))) || tr('notice.requestFailed', { status: res.status }),
    );
    err.status = res.status;
    err.code = detail?.code;
    err.detail = detail;
    throw err;
  }
  // A deletion answers 204 with no body.
  if (res.status === 204) return null;
  return res.json();
}

const docPath = (projectRef, artifactId) =>
  `/docs/${encodeURIComponent(projectRef || 'local')}/${encodeURIComponent(artifactId)}`;

export const fetchDoc = (projectRef, artifactId) => call(docPath(projectRef, artifactId));

// An edit not answered in this long is given up on. Whether the server applied
// it is not known then, so useDoc rereads the doc rather than send it again.
const OPS_TIMEOUT_MS = 30_000;

async function callInTime(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), OPS_TIMEOUT_MS);
  try {
    return await call(path, { ...options, signal: ctrl.signal });
  } catch (e) {
    if (!ctrl.signal.aborted) throw e;
    throw Object.assign(new Error(tr('notice.timeout')), { code: 'timeout' });
  } finally {
    clearTimeout(timer);
  }
}

/** Send an edit. `seq`, `baseRev` and `baseHash` number it, for a doc edited together (coedit/docQueue). */
export const postDocOps = (projectRef, artifactId, { ops, tab, clientId, seq, baseRev, baseHash }) =>
  callInTime(`${docPath(projectRef, artifactId)}/ops`, {
    method: 'POST',
    body: JSON.stringify({ ops, ...(tab ? { tab } : {}), clientId, ...(seq ? { seq, baseRev, baseHash } : {}) }),
  });

// Editing one doc together (coedit/docSession).

/** Whether the doc can be edited together: `{ coedit, canEdit, canAskAgent, token }`, the token opening it once on the realtime connection. */
export const joinDoc = (projectRef, artifactId) => callInTime(`${docPath(projectRef, artifactId)}/live`, { method: 'POST', body: '{}' });

/** The doc with which state of it this is (`hash`) and which of `clientId`'s edits it holds (`lastSeq`, `evictedRev`). */
export const fetchDocState = (projectRef, artifactId, clientId) =>
  callInTime(`${docPath(projectRef, artifactId)}?clientId=${encodeURIComponent(clientId)}`);

/** What was applied after the state `{ rev, hash }`: `{ coedit, canEdit, lastSeq, batches }`, or `reload` for the batches. */
export const fetchDocChanges = (projectRef, artifactId, clientId, { rev, hash }) =>
  callInTime(`${docPath(projectRef, artifactId)}/changes?${new URLSearchParams({ clientId, rev: String(rev), hash })}`);

/** Download an export through the authenticated fetch, then hand it to the browser. */
export async function downloadDocExport(projectRef, artifactId, format) {
  const res = await authFetch(`${BASE}${docPath(projectRef, artifactId)}/export?format=${encodeURIComponent(format)}`);
  if (!res.ok) throw new Error(tr('export.failedStatus', { status: res.status }));
  const blob = await res.blob();
  const name = contentDispositionFilename(res.headers.get('content-disposition'), `doc.${format}`);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return name;
}

/**
 * Keep an image the person pasted, dropped or picked beside the doc; resolves
 * the src to put in an image block (`images/…`).
 */
export async function uploadDocImage(projectRef, artifactId, file) {
  const res = await authFetch(`${BASE}${docPath(projectRef, artifactId)}/images`, {
    method: 'POST',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!res.ok) {
    let detail = null;
    try { detail = (await res.json())?.detail; } catch { /* not JSON */ }
    throw new Error(res.status === 413 ? tr('notice.imageTooLarge')
      : detail?.message || tr('notice.imageFailedStatus', { status: res.status }));
  }
  return (await res.json()).src;
}

/** `{ markdown, html }` for blocks the editor copies, written by the server's serializer. */
export const fetchDocClipboard = (projectRef, artifactId, { tab, blocks, rev }) =>
  call(`${docPath(projectRef, artifactId)}/clipboard`, { method: 'POST', body: JSON.stringify({ tab, blocks, rev }) });

/** The doc's Markdown, for "Copy as Markdown". */
export async function fetchDocMarkdown(projectRef, artifactId) {
  const res = await authFetch(`${BASE}${docPath(projectRef, artifactId)}/export?format=md`);
  if (!res.ok) throw new Error(tr('export.failedStatus', { status: res.status }));
  return res.text();
}

// Version history: the versions the doc's editing sessions left, one of them
// for the read-only preview, and bringing one back. The doc's owner's alone.

/** `{ current, versions }`: the doc now and its kept versions, newest first. */
export const fetchDocHistory = (projectRef, artifactId) => call(`${docPath(projectRef, artifactId)}/history`);

/** A kept version's doc, as its editing session left it. */
export const fetchDocVersion = (projectRef, artifactId, rev) =>
  call(`${docPath(projectRef, artifactId)}/history/${encodeURIComponent(rev)}`).then((r) => r.doc);

/** Bring version `rev` back: `{ doc, replacedRev }`, and restoring `replacedRev` undoes it. */
export const restoreDocVersion = (projectRef, artifactId, rev) =>
  call(`${docPath(projectRef, artifactId)}/history/${encodeURIComponent(rev)}/restore`, { method: 'POST', body: '{}' });

// Saved doc themes: the signed-in person's own (cowork-server /api/v1/doc-themes).
// Writes need the window proof, which the app's shell adds to this window's requests.

/** The person's saved themes, oldest first. */
export const fetchDocThemes = () => call('/doc-themes/');

/** Save `theme` ({name, font, text, background, pageWidth, tabs}); resolves the saved theme with its id. */
export const createDocTheme = (theme) => call('/doc-themes/', { method: 'POST', body: JSON.stringify(theme) });

/** Overwrite saved theme `id` with `theme`, its name included; resolves the saved theme. */
export const updateDocTheme = (id, theme) => call(`/doc-themes/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(theme) });

/** Delete saved theme `id`; docs using its values keep them. */
export const deleteDocTheme = (id) => call(`/doc-themes/${encodeURIComponent(id)}`, { method: 'DELETE' });

// A stream that never opened stops after this many tries: a server without the
// route, or no server at all, should not keep a retry loop running for as long
// as the view lives. One that opened and dropped keeps reconnecting.
const MAX_ATTEMPTS_NEVER_CONNECTED = 3;

/**
 * Follow an SSE stream with reconnects. Returns a stop() function.
 * `onEvent` gets each parsed frame; `onReconnect` fires after a dropped
 * stream comes back, so the caller can refetch what it may have missed.
 */
function follow(path, { onEvent, onReconnect }) {
  let stopped = false;
  let ctrl = null;
  let attempt = 0;
  let connected = false;
  (async () => {
    while (!stopped) {
      ctrl = new AbortController();
      try {
        const res = await authFetch(BASE + path, { headers: { Accept: 'text/event-stream' }, signal: ctrl.signal });
        // A refused request (bad id, no access, no route) gets the same answer
        // next time; only a timeout or rate limit is worth asking again.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) return;
        if (res.ok && res.body) {
          if (attempt > 0) onReconnect?.();
          attempt = 0;
          connected = true;
          for await (const ev of iterateSSE(res)) {
            if (stopped) return;
            onEvent?.(ev);
          }
        }
      } catch {
        if (stopped) return;
      }
      attempt += 1;
      if (!connected && attempt >= MAX_ATTEMPTS_NEVER_CONNECTED) return;
      await new Promise((r) => setTimeout(r, Math.min(10_000, 500 * 2 ** Math.min(attempt, 5))));
    }
  })();
  return () => {
    stopped = true;
    ctrl?.abort();
  };
}

export const followDoc = (projectRef, artifactId, handlers) => follow(`${docPath(projectRef, artifactId)}/events`, handlers);

export const followConversationDocs = (conversationId, handlers) =>
  follow(`/docs/events?conversation_id=${encodeURIComponent(conversationId)}`, handlers);
