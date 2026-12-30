// Where the user is in the Preview, so Edit can open on the same slide.
//
// The inline editor is its own frame, built from the source, so it starts on
// the first slide or at the top of the page. The Preview frame is on another
// origin (or opaque), so its state can't be read from here. The shim
// cowork-server injects into every preview (cowork/services/preview_shim.js)
// reports a `view` instead: the hash, the scroll, the user's navigation inputs
// since load and the heading on screen. The editor replays it
// (workspace/htmlVisualEditorRuntime.js).
//
// The report comes from inside the artifact, so it is untrusted data: only
// our preview frame's window may send it, and every field is type-checked and
// capped here before it goes anywhere near the editor frame.

import { useCallback, useEffect, useMemo, useRef, useState, useInsertionEffect } from 'react';
import { VIEW_KEY_CODES, VIEW_LIMITS } from './workspace/htmlVisualEditorRuntime';

const PATH_STEP = /^(?:#[A-Za-z][A-Za-z0-9_.:-]{0,99}|[A-Za-z][A-Za-z0-9-]{0,63}:[0-9]{1,4})$/;
const MAX_OFFSET = 1e7;

function offset(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.min(Math.round(value), MAX_OFFSET)
    : 0;
}

function text(value, limit) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : '';
}

function path(value) {
  if (typeof value !== 'string' || !value || value.length > VIEW_LIMITS.path) return '';
  const steps = value.split('/');
  if (steps.length > VIEW_LIMITS.steps || !steps.every((step) => PATH_STEP.test(step))) return '';
  if (steps.slice(1).some((step) => step.startsWith('#'))) return '';
  return value;
}

function input(value) {
  if (!value || typeof value !== 'object') return null;
  if (value.type === 'key') {
    if (typeof value.key !== 'string' || !Object.hasOwn(VIEW_KEY_CODES, value.key)) return null;
    return { type: 'key', key: value.key, shiftKey: value.shiftKey === true };
  }
  if (value.type === 'click') {
    const where = path(value.path);
    if (!where) return null;
    return { type: 'click', path: where, label: text(value.label, VIEW_LIMITS.label) };
  }
  return null;
}

/**
 * A preview `view` report, rebuilt from known fields only. null when it is
 * not one, or when any of its inputs is malformed: a replay with a step
 * missing would land on the wrong slide, so it is all or nothing.
 *
 * @typedef {{ type: 'key', key: string, shiftKey: boolean }
 *   | { type: 'click', path: string, label: string }} PreviewViewInput
 * @typedef {object} PreviewView
 * @property {string} hash  '' or starting with '#'
 * @property {number} scrollX
 * @property {number} scrollY
 * @property {{ path: string, top: number, left: number } | null} container
 * @property {PreviewViewInput[]} inputs  empty when `overflow`
 * @property {boolean} overflow  more inputs than the shim keeps
 * @property {string} heading
 *
 * @returns {PreviewView | null}
 */
export function normalizePreviewView(data) {
  if (!data || typeof data !== 'object' || data.type !== 'view') return null;
  const rawInputs = Array.isArray(data.inputs) ? data.inputs : [];
  const overflow = data.overflow === true || rawInputs.length > VIEW_LIMITS.inputs;
  const inputs = overflow ? [] : rawInputs.map(input);
  if (inputs.some((entry) => !entry)) return null;
  const hash = typeof data.hash === 'string' && data.hash.startsWith('#') && data.hash.length <= VIEW_LIMITS.hash
    ? data.hash
    : '';
  const containerPath = data.container && typeof data.container === 'object' ? path(data.container.path) : '';
  return {
    hash,
    scrollX: offset(data.scrollX),
    scrollY: offset(data.scrollY),
    container: containerPath
      ? { path: containerPath, top: offset(data.container.top), left: offset(data.container.left) }
      : null,
    inputs,
    overflow,
    heading: text(data.heading, VIEW_LIMITS.heading),
  };
}

// The parent's tag on a `restore` sent down to the shim (preview_shim.js).
export const PREVIEW_PARENT_SOURCE = 'anton-preview-parent';

/*
 * The host's look a page in a preview frame may match (a widget's cards,
 * ENG-5738), by name, from the app's own tokens on <body>, where skins and
 * custom themes set them. The same tokens the browser viewer gets
 * (browserViewerTheme), plus the card radius and the body font.
 */
const PREVIEW_THEME_TOKENS = {
  bg: '--bg',
  surface: '--surface',
  text: '--ink',
  muted: '--ink-3',
  border: '--line',
  accent: '--accent',
  radius: '--card-radius',
  font: '--font-body',
  // A widget's controls drawn as the app's own (the owner's 22 Dec frame: grey buttons on a dark page): a solid
  // accent and the text on it, a control's fill, the stronger line, the focus ring, a hover, a toggle's track and its
  // selected segment. A shim that doesn't know a name leaves it out.
  accentSolid: '--accent-solid',
  accentInk: '--accent-solid-ink',
  control: '--surface-2',
  borderStrong: '--line-2',
  ring: '--ring',
  hover: '--ghost-hover',
  track: '--toggle-track-bg',
  selected: '--toggle-selected-bg',
};

/**
 * The host's look as `{ bg, surface, text, muted, border, accent, radius,
 * font, accentSolid, accentInk, control, borderStrong, ring, hover, track,
 * selected }` (CSS values as strings), each left out when `style` does not set it.
 *
 * @param {Pick<CSSStyleDeclaration, 'getPropertyValue'> | null | undefined} style
 * @returns {Record<string, string>}
 */
export function previewThemeVars(style) {
  const vars = {};
  if (!style || typeof style.getPropertyValue !== 'function') return vars;
  for (const [name, token] of Object.entries(PREVIEW_THEME_TOKENS)) {
    const value = String(style.getPropertyValue(token) || '').trim();
    if (value) vars[name] = value;
  }
  return vars;
}

/** The host's look now, read off <body>; {} where it cannot be read. */
export function readPreviewThemeVars() {
  if (typeof document === 'undefined' || !document.body || typeof getComputedStyle !== 'function') return {};
  return previewThemeVars(getComputedStyle(document.body));
}

/**
 * Tells the page in a preview frame which theme the app shows, so a page
 * that follows it (an inline chart, ENG-4684; a widget, ENG-5738) can match:
 * the shim sets `data-theme` and `color-scheme` on the page's root, and the
 * host's look (`vars`, previewThemeVars) as `--host-<name>` variables there.
 * Same channel and tag as `restore`. A frame with no window yet is skipped.
 *
 * @param {Window | null | undefined} win
 * @param {'light' | 'dark'} mode
 * @param {Record<string, string>} [vars]
 */
export function postPreviewTheme(win, mode, vars = undefined) {
  if (!win || typeof win.postMessage !== 'function') return;
  win.postMessage({
    source: PREVIEW_PARENT_SOURCE,
    type: 'theme',
    mode: mode === 'dark' ? 'dark' : 'light',
    ...(vars && Object.keys(vars).length ? { vars } : {}),
  }, '*');
}

/**
 * Keeps the page in a preview frame on the app's theme and look (postPreviewTheme): on each load, on a light/dark
 * switch, and when a skin or custom theme changes the look on <body> (the attributes it sets, as the inline preview
 * watches them). The owner's 22 Dec frame: the viewer showed a page made for the dark theme on white, with its
 * light text unread, because only the chat's inline preview told the page the theme.
 *
 * @param {{ current: HTMLIFrameElement | null }} iframeRef
 * @param {{ enabled: boolean, theme: 'light' | 'dark', resetKey?: string }} options
 */
export function usePreviewTheme(iframeRef, { enabled, theme, resetKey = '' }) {
  useEffect(() => {
    const frame = iframeRef.current;
    if (!enabled || !frame) return undefined;
    const post = () => postPreviewTheme(frame.contentWindow, theme, readPreviewThemeVars());
    post();
    frame.addEventListener('load', post);
    const observer = typeof MutationObserver === 'undefined' || typeof document === 'undefined' ? null : new MutationObserver(post);
    observer?.observe(document.body, { attributes: true, attributeFilter: ['data-skin', 'style'] });
    return () => {
      frame.removeEventListener('load', post);
      observer?.disconnect();
    };
  }, [iframeRef, enabled, theme, resetKey]);
}

/**
 * Asks the page in a preview frame to open the print dialog on itself, for a
 * slide deck's Export > PDF. Same channel and tag as `theme`; the shim takes
 * it only from this window. A frame with no window yet is skipped.
 *
 * @param {Window | null | undefined} win
 */
export function postPreviewPrint(win) {
  if (!win || typeof win.postMessage !== 'function') return;
  win.postMessage({ source: PREVIEW_PARENT_SOURCE, type: 'print' }, '*');
}

/**
 * Hands the page in an inline frame its saved state (ENG-4684), which the
 * shim gives the page through `window.anton.getState` / `onState`. Same
 * channel and tag as the theme. A frame with no window yet is skipped.
 *
 * @param {Window | null | undefined} win
 * @param {unknown} state  JSON-safe value, as the page last set it
 */
export function postPreviewState(win, state) {
  if (!win || typeof win.postMessage !== 'function') return;
  win.postMessage({ source: PREVIEW_PARENT_SOURCE, type: 'state', state }, '*');
}

/**
 * Hands the page in an inline frame the form controls it last reported
 * (ENG-4684): the shim sets their values again when the page does not keep
 * its own state. Same channel and tag as the state. A frame with no window
 * yet is skipped.
 *
 * @param {Window | null | undefined} win
 * @param {{ controls?: Array<{ label?: string, name?: string, type?: string, value?: unknown }>, text?: string }} snapshot
 */
export function postPreviewSnapshot(win, snapshot) {
  if (!win || typeof win.postMessage !== 'function') return;
  win.postMessage({ source: PREVIEW_PARENT_SOURCE, type: 'snapshot', snapshot }, '*');
}
// A place kept for a reload that never produced a new document (the reload
// failed, the viewer moved on) is not applied to some later one.
export const KEEP_PLACE_MS = 60000;

/**
 * The latest view of the preview frame in `iframeRef`, and keeping it across
 * a reload the app makes (ENG-4383).
 *
 * `seq` counts the user's own moves, so the editor can tell a view it has
 * already applied from a new one. A new document (the shim's document-start,
 * or `resetKey`) sets `view` to null: the preview is back at its start.
 *
 * Unless `keepPlace()` was called first: a save, a quick edit or an agent
 * change reloads the preview, and the user should land where they were. The
 * kept view (the latest report, or one passed in, such as the inline
 * editor's) is sent back down to the reloaded document, once, when it says
 * document-start, and the shim replays it. Until the shim answers, and after
 * a replay that landed, `view` holds that place and `seq` does not move: the
 * user did not move anything, so an open editor keeps its own slide. A replay
 * that missed reloads the document, which then announces itself again with
 * nothing kept, and the view is null as before. `whenRestored()` settles once
 * no restore is in flight, so the reload cover can stay up until it is done.
 *
 * @returns {{
 *   view: PreviewView | null,
 *   seq: number,
 *   keepPlace: (view?: object | null) => void,
 *   forgetPlace: () => void,
 *   whenRestored: () => Promise<void>,
 * }}
 */
export function usePreviewView(iframeRef, { enabled = true, resetKey = '', scopeKey = '' } = {}) {
  const [state, setState] = useState({ view: null, seq: 0 });
  const lastRef = useRef('');
  const viewRef = useRef(null);
  useInsertionEffect(() => {
    viewRef.current = state.view;
  });
  // { view, at } kept for the next document; the view being restored; the
  // next report is the restored place (no `seq` move).
  const pendingRef = useRef(null);
  const restoringRef = useRef(null);
  const quietRef = useRef(false);
  const waitersRef = useRef(new Set());

  const settleWaiters = useCallback(() => {
    if (pendingRef.current || restoringRef.current) return;
    const waiters = [...waitersRef.current];
    waitersRef.current.clear();
    waiters.forEach((resolve) => resolve());
  }, []);

  const keepPlace = useCallback((override) => {
    const view = override ? normalizePreviewView({ ...override, type: 'view' }) : viewRef.current;
    pendingRef.current = view ? { view, at: Date.now() } : null;
    if (!view) settleWaiters();
  }, [settleWaiters]);

  const forgetPlace = useCallback(() => {
    pendingRef.current = null;
    restoringRef.current = null;
    quietRef.current = false;
    settleWaiters();
  }, [settleWaiters]);

  const whenRestored = useCallback(() => {
    if (!pendingRef.current && !restoringRef.current) return Promise.resolve();
    return new Promise((resolve) => { waitersRef.current.add(resolve); });
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    const onMessage = (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.source !== 'anton-preview') return;
      // Our frame only, and no frame means no sender to trust (same rule as
      // usePreviewDiagnostics).
      const win = iframeRef.current && iframeRef.current.contentWindow;
      if (!win || event.source !== win) return;
      if (data.type === 'document-start') {
        const pending = pendingRef.current;
        pendingRef.current = null;
        restoringRef.current = null;
        quietRef.current = false;
        if (pending && Date.now() - pending.at < KEEP_PLACE_MS) {
          restoringRef.current = pending.view;
          win.postMessage({ source: PREVIEW_PARENT_SOURCE, type: 'restore', view: pending.view }, '*');
          lastRef.current = JSON.stringify(pending.view);
          setState((prev) => ({ view: pending.view, seq: prev.seq }));
          return;
        }
        settleWaiters();
        if (!lastRef.current) return;
        lastRef.current = '';
        setState((prev) => ({ view: null, seq: prev.seq + 1 }));
        return;
      }
      if (data.type === 'view-restored') {
        if (!restoringRef.current) return;
        restoringRef.current = null;
        // A replay that landed reports its place next. One that missed
        // reloads, and that document-start resets the view.
        quietRef.current = data.status === 'ok';
        settleWaiters();
        if (data.status !== 'ok' && data.status !== 'mismatch') {
          // Refused: the page never moved from its start.
          lastRef.current = '';
          setState((prev) => ({ view: null, seq: prev.seq + 1 }));
        }
        return;
      }
      const view = normalizePreviewView(data);
      if (!view) return;
      const quiet = quietRef.current;
      quietRef.current = false;
      const key = JSON.stringify(view);
      if (key === lastRef.current) return;
      lastRef.current = key;
      setState((prev) => ({ view, seq: quiet ? prev.seq : prev.seq + 1 }));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [enabled, iframeRef, settleWaiters]);

  useEffect(() => {
    // A reload that keeps its place changes the URL too; the restore (or its
    // document-start) decides.
    if (pendingRef.current || restoringRef.current) return;
    if (!lastRef.current) return;
    lastRef.current = '';
    setState((prev) => ({ view: null, seq: prev.seq + 1 }));
  }, [enabled, resetKey]);

  // Another artifact: nothing kept carries over to it.
  useEffect(() => () => forgetPlace(), [scopeKey, forgetPlace]);

  return useMemo(
    () => ({ ...state, keepPlace, forgetPlace, whenRestored }),
    [state, keepPlace, forgetPlace, whenRestored],
  );
}

export default usePreviewView;
