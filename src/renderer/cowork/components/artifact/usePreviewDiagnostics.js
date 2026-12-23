// Errors the previewed artifact reported about itself.
//
// The viewer never sees the frame's console, so a page that renders but dies
// in its first script looks like an agent failure, and the agent has nothing
// to work from: in the trace this came from it repaired the wrong thing three
// times in a row. The shim injected by cowork-server
// reports here over postMessage; this hook is the renderer-side half.

import { useCallback, useEffect, useMemo, useState } from 'react';

const MAX_ERRORS = 20;
// Matches the server's cap (cowork/services/artifact_revisions.py,
// _MAX_PREVIEW_MESSAGE) so the notice and the repair payload never show more
// than the server would have kept anyway.
const MAX_MESSAGE_LENGTH = 300;
// console.error and failed requests can repeat on every tick of a page's own
// loop. Each keeps at most this many entries, so they never crowd a script
// error out of the list (or out of the repair payload).
const MAX_PER_NOISY_TYPE = 5;
const NOISY_TYPES = new Set(['console', 'http']);
// The body of a failed request, as the shim reports it.
const MAX_HTTP_BODY = 300;

/**
 * One report from the preview frame. Every report becomes this shape, so the
 * header's error list, the dedup key and the payload sent to the agent all
 * read one record type. The server reads only message, file and line.
 *
 * @typedef {object} PreviewDiagnostic
 * @property {'error' | 'resource' | 'csp' | 'rejection' | 'console' | 'http'} type
 *   The shim's report type. `rejection` is an unhandled promise rejection,
 *   `console` a console.error carrying an Error, `http` a fetch/XHR answered
 *   with a 5xx.
 * @property {string} message
 * @property {string} file
 * @property {number} line
 * @property {string} url  The resource that failed to load, or the request
 *   that failed; '' for a script error.
 */

/* The fields a script-shaped report carries (error, rejection, console). */
function scriptReport(type, data, message) {
  return {
    type,
    message,
    file: String(data.file || ''),
    line: Number(data.line) || 0,
    url: '',
  };
}

const REJECTION_PREFIX = 'Unhandled promise rejection';

/* "<METHOD> <url> → <status>: <body>", the server's sentence for a failed
   request, built here only when the shim sent the parts instead. */
function httpMessage(data) {
  const method = String(data.method || 'GET').toUpperCase();
  const url = String(data.url || '').trim();
  const status = Number(data.status) || 0;
  if (!url || !status) return '';
  const body = String(data.body || '').trim().slice(0, MAX_HTTP_BODY);
  return `${method} ${url} → ${status}${body ? `: ${body}` : ''}`;
}

/* A preview listener URL carries a signed capability that reads the
   artifact's files; reports are shown and sent to the agent without it. */
function redactCapability(text) {
  return text.replace(/\/_t\/[^/\s?#]+/g, '/_t/…');
}

/* Returns null for a type we don't recognize or a report too empty to say
   anything useful. */
/** @returns {PreviewDiagnostic | null} */
function normalize(data) {
  const entry = toDiagnostic(data);
  if (!entry) return null;
  entry.message = redactCapability(entry.message);
  entry.file = redactCapability(entry.file);
  entry.url = redactCapability(entry.url);
  return entry;
}

/** @returns {PreviewDiagnostic | null} */
function toDiagnostic(data) {
  if (data.type === 'resource') {
    const tag = String(data.tagName || 'resource').toLowerCase();
    const url = String(data.url || '').trim();
    if (!url) return null;
    return { type: 'resource', message: `Failed to load ${tag} ${url}`, file: '', line: 0, url };
  }
  if (data.type === 'csp') {
    const directive = String(data.violatedDirective || '').trim();
    const blockedUri = String(data.blockedURI || '').trim();
    if (!directive && !blockedUri) return null;
    const target = directive ? ` (${directive})` : '';
    const source = blockedUri ? `: ${blockedUri}` : '';
    return {
      type: 'csp',
      message: `Blocked by the page security policy${target}${source}`,
      file: '',
      line: 0,
      url: blockedUri,
    };
  }
  if (data.type === 'error') {
    return scriptReport('error', data, String(data.message || ''));
  }
  if (data.type === 'rejection') {
    // The server reads only the message, so it says what kind of failure
    // this was; the shim may or may not have said so already.
    const reason = String(data.message || '').trim();
    if (!reason) return null;
    const message = reason.startsWith(REJECTION_PREFIX) ? reason : `${REJECTION_PREFIX}: ${reason}`;
    return scriptReport('rejection', data, message);
  }
  if (data.type === 'console') {
    return scriptReport('console', data, String(data.message || '').trim());
  }
  if (data.type === 'http') {
    const message = String(data.message || '').trim() || httpMessage(data);
    if (!message) return null;
    return { type: 'http', message, file: '', line: 0, url: String(data.url || '').trim() };
  }
  return null;
}

/* A policy report drops the URL's #fragment; the element's own src/href
   keeps it. Compare without it so the two reports of one load still meet. */
function withoutFragment(url) {
  return url.split('#')[0];
}

/*
 * One blocked <script>, <link> or <img> reaches us twice: the policy's
 * violation report and the element's own error event, in either order
 * (Chrome sends the error event first for a static synchronous
 * <script src>, and the policy report first for async, module and inserted
 * scripts, stylesheets and images). Both describe one failed load, so the
 * list keeps one entry for it, and the policy sentence wins because it says
 * why the load failed. A load that failed for any other reason (a 404, a
 * dropped connection) has no policy report and keeps its own entry.
 *
 * Pairing needs the same URL on both sides. For a data: or blob: URL the
 * policy report carries only the scheme, so those pairs stay two entries.
 */
/**
 * @param {PreviewDiagnostic[]} prev
 * @param {PreviewDiagnostic} entry
 * @returns {PreviewDiagnostic[]}
 */
function addEntry(prev, entry) {
  const partner = { csp: 'resource', resource: 'csp' }[entry.type];
  const url = partner ? withoutFragment(entry.url) : '';
  const same = url
    ? prev.findIndex((e) => e.type === partner && withoutFragment(e.url) === url)
    : -1;
  if (same >= 0) {
    if (entry.type === 'resource') return prev;
    const next = prev.slice();
    next[same] = entry;
    return next;
  }
  if (prev.length >= MAX_ERRORS) return prev;
  if (NOISY_TYPES.has(entry.type)
    && prev.filter((e) => e.type === entry.type).length >= MAX_PER_NOISY_TYPE) return prev;
  const duplicate = prev.some((e) => e.message === entry.message
    && e.file === entry.file && e.line === entry.line);
  return duplicate ? prev : [...prev, entry];
}

function signature(errors) {
  return errors.map((e) => `${e.message}|${e.file}|${e.line}`).join('\n');
}

export { normalize as normalizePreviewDiagnostic, addEntry as addPreviewDiagnostic };

export function usePreviewDiagnostics(iframeRef, { enabled = true, resetKey = '' } = {}) {
  const [errors, setErrors] = useState([]);
  const [dismissedSignature, setDismissedSignature] = useState('');

  // A new document, from the shim itself. NOT the iframe's load event: the
  // error this exists for is thrown while the document is still parsing, so
  // its report reaches us before load and a reset there would wipe it.
  // Resource failures land on both sides of load, which rules load out twice.
  useEffect(() => {
    if (!enabled) return undefined;
    const onMessage = (ev) => {
      const data = ev.data || {};
      if (data.source !== 'anton-preview') return;
      // Only our frame. Unlike the comments bridge, reject rather than pass
      // when there's no frame to compare against: `enabled` mirrors exactly
      // the iframe's mount condition (ArtifactViewerBody.jsx), so ref and
      // listener are set up in the same commit and the ref is never null
      // while this listener is live — a message here with no ref has no
      // legitimate source.
      const win = iframeRef.current && iframeRef.current.contentWindow;
      if (!win || ev.source !== win) return;
      if (data.type === 'document-start') {
        // Bail out to the same array when the list is already empty, so a
        // page that spams document-start (e.g. an in-frame reload loop)
        // doesn't force a re-render of the whole viewer on every message.
        setErrors((prev) => (prev.length ? [] : prev));
        return;
      }
      const entry = normalize(data);
      if (!entry || !entry.message) return;
      entry.message = entry.message.slice(0, MAX_MESSAGE_LENGTH);
      setErrors((prev) => addEntry(prev, entry));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enabled, iframeRef]);

  // Backstop for a document whose shim never ran (non-UTF-8 source, or a page
  // whose own meta CSP blocks inline script): the previewed document changed,
  // so the previous document's errors are no longer about anything on screen.
  //
  // `enabled` is in here too because the viewer stays mounted when it closes
  // (ArtifactViewer.jsx:594-608 returns null but keeps its hooks). Without it,
  // reopening the same artifact would flash the previous session's error
  // button until the mount effect swapped the preview URL.
  const [shownFor, setShownFor] = useState({ enabled, resetKey });
  if (shownFor.enabled !== enabled || shownFor.resetKey !== resetKey) {
    setShownFor({ enabled, resetKey });
    // Same bail-out as the document-start handler: `enabled` and `resetKey`
    // both flip twice per preview mount, and a fresh `[]` each time would
    // re-render the whole viewer for nothing.
    setErrors((prev) => (prev.length ? [] : prev));
    setDismissedSignature('');
  }

  const current = useMemo(() => signature(errors), [errors]);
  const dismiss = useCallback(() => setDismissedSignature(current), [current]);

  return {
    errors,
    // Keyed by the error set, not a flag, so a dismissal survives the shim
    // re-announcing the same document (document-start with no new errors)
    // instead of only ever surviving one render. It does NOT survive a save:
    // the mount effect resets previewUrl/previewDoc to '' on every run and a
    // save bumps the cache-busting nonce, so `resetKey` changes, the reset
    // above clears `dismissedSignature`, and the error button comes back even
    // for an unchanged failure. That's intended here — the content did change
    // (a new revision was written), so treating it as worth re-flagging is the
    // safer default even when the same bug happens to still be present.
    dismissed: errors.length > 0 && current === dismissedSignature,
    dismiss,
  };
}

export default usePreviewDiagnostics;
