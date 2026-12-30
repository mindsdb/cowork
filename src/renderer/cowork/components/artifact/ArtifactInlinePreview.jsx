// The live page of an inline artifact (ENG-4684), shown in the body of its
// chat card: a small interactive chart or diagram the agent marked
// `display: "inline"`, read like an image in the reply rather than opened.
//
// Nothing here is a second preview pipeline. The page loads through the
// viewer's own loader (htmlPreviewSource.js), errors come from the viewer's
// diagnostics hook and button, the size and theme go over the viewer's shim
// channel (usePreviewFit's report check, usePreviewView's parent tag), and
// the lazy mount is the transcript's IntersectionObserver hook. What is its
// own is the frame's policy and its height:
//
//   - `sandbox="allow-scripts"` and nothing more, stricter than the viewer:
//     no popups, forms or modals from a page sitting in the middle of a reply.
//     Without allow-same-origin the shim also reports its size (it sends
//     `size` only where storage is blocked).
//   - As tall as the page reports, clamped. The shim's `content` for a page
//     that scrolls is never less than the frame, so the frame starts at the
//     floor and grows to what the page asks for.
//   - Mounted only near the viewport, and unmounted again far from it,
//     keeping its last height so the transcript does not jump.
//   - The page's state (`window.anton.setState`) is the artifact's
//     `state.json`, and its Submit a chat turn (useInlineArtifactState).
//   - Where the user is in the page (its tab or slide, scroll, hash) is the
//     viewer's own view report (usePreviewView), handed up through `onView`
//     so Preview opens the viewer on the same place.
//   - While the live frame is mounted, a voice call's operator sees it
//     (screenWidgets.js): its state, the text of the page it loaded, and
//     whether it can be submitted.
//
// With `revisionId` the frame shows that saved revision instead of the
// draft: an earlier chat card opened to see the page as it was then. That is
// a snapshot: no state of its own, and nothing it submits.

import { useEffect, useMemo, useRef, useState, useInsertionEffect } from 'react';
import { loadHtmlPreview, loadHtmlRevision, usesDraftLink, withdrawDraftLinks } from './htmlPreviewSource';
import { useInlineArtifactState } from './useInlineArtifactState';
import { previewReportFrom, previewSize } from './usePreviewFit';
import { postPreviewTheme, readPreviewThemeVars, usePreviewView } from './usePreviewView';
import { usePreviewDiagnostics } from './usePreviewDiagnostics';
import { PreviewErrorsButton } from './PreviewErrorsButton';
import { PreviewPlaceholder } from './ArtifactViewerBody';
import { useIntersection } from '../../hooks/useIntersection';
import { useBodyTheme } from '../../hooks/useBodyTheme';
import { useDraftLinks } from '../../../lib/draftLinks';
import { draftLinkLifetimeMs } from '../../lib/draftLinkRules';
import { isPreviewListenerHost } from '../../../../shared/preview-listener';
import { showWidgetOnScreen } from '../../lib/voice/screenWidgets';

export const INLINE_MIN_HEIGHT = 160;
export const INLINE_MAX_HEIGHT = 640;
// The policy an inline frame gets: scripts, and nothing else.
export const INLINE_SANDBOX = 'allow-scripts';
// How far outside the viewport a frame mounts (and stays mounted).
const NEAR_VIEWPORT = '600px 0px';
// A preview listener link has no expiry but dies with its server, so a card
// back in view asks again once the link is this old.
const LISTENER_LINK_RENEW_MS = 60 * 1000;

function staleAtFor({ url, expiresAt }) {
  if (expiresAt != null) return Date.now() + draftLinkLifetimeMs(expiresAt);
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { /* srcdoc or no URL */ }
  return isPreviewListenerHost(hostname) ? Date.now() + LISTENER_LINK_RENEW_MS : 0;
}

/** The frame height for a reported page height, or null to keep the current one. */
export function clampInlineHeight(content, most = INLINE_MAX_HEIGHT) {
  const value = previewSize(content);
  if (!value) return null;
  return Math.min(most, Math.max(INLINE_MIN_HEIGHT, Math.ceil(value)));
}

/* `maxHeight`: the most the frame grows to (a floating widget's own window lets it grow, and fits itself to it). */
export function ArtifactInlinePreview({ artifact, title = '', revisionId = '', onSubmit = null, onView = null, maxHeight = INLINE_MAX_HEIGHT }) {
  const boxRef = useRef(null);
  const iframeRef = useRef(null);
  // Where IntersectionObserver is missing there is nothing to wait for.
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  useIntersection(boxRef, setNear, { rootMargin: NEAR_VIEWPORT });
  const theme = useBodyTheme();
  const themeRef = useRef(theme);
  useInsertionEffect(() => {
    themeRef.current = theme;
  });
  const draftLinkEnabled = usesDraftLink(artifact, useDraftLinks());

  const actionPath = artifact?.canonicalPath || artifact?.file_path || artifact?.path || '';
  const hasActionPath = !!actionPath && !artifact?.actionDisabledReason;
  // A changed file (mtime) or address is another page: load it again.
  const sourceKey = revisionId
    ? `revision|${revisionId}`
    : [actionPath, artifact?.draftUrl || '', artifact?.mtime || '', draftLinkEnabled].join('|');
  const [loaded, setLoaded] = useState(null); // { key, url, doc, frameName, staleAt }
  const [failure, setFailure] = useState(null);
  // Leaving the viewport ends the attempt. Re-entry retries even for the same key.
  if (failure && (!near || failure.key !== sourceKey)) setFailure(null);
  const error = failure?.message || '';
  const [height, setHeight] = useState(INLINE_MIN_HEIGHT);
  const source = loaded && loaded.key === sourceKey ? loaded : null;

  useEffect(() => {
    if (!near) return undefined;
    // A signed draft link expires: a frame mounted again after that loads a
    // fresh one rather than a URL the draft host now refuses.
    if (source && !(source.staleAt && Date.now() >= source.staleAt)) return undefined;
    let cancelled = false;
    const reading = new AbortController();
    const loading = revisionId
      ? loadHtmlRevision({ artifact, revisionId, signal: reading.signal })
      : loadHtmlPreview({
        artifact,
        actionPath,
        hasActionPath,
        cacheVersion: String(artifact?.mtime || 0),
        draftLinkEnabled,
        signal: reading.signal,
      });
    loading
      .then((next) => {
        if (cancelled) return;
        setLoaded({
          key: sourceKey,
          url: next.doc ? '' : next.url,
          doc: next.doc,
          frameName: next.frameName,
          staleAt: staleAtFor(next),
        });
      })
      .catch(async (e) => {
        if (cancelled) return;
        // Links off changes `draftLinkEnabled`, and with it the key: the
        // next run loads through srcdoc.
        if (e?.stage === 'draft-link' && await withdrawDraftLinks(e.cause)) return;
        if (!cancelled) setFailure({ key: sourceKey, message: e?.message });
      });
    return () => { cancelled = true; reading.abort(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, sourceKey, source]);

  const mounted = near && !!source && !error;
  const resetKey = source ? (source.url || source.doc) : '';

  // The viewer's diagnostics, so a broken chart says so here; opening it in
  // the viewer offers the repair.
  const diagnostics = usePreviewDiagnostics(iframeRef, { enabled: mounted, resetKey });
  useInlineArtifactState(iframeRef, artifact, { enabled: mounted && !revisionId, onSubmit });
  // The live page's place, for the viewer to open on. A snapshot has none.
  const { view } = usePreviewView(iframeRef, { enabled: mounted && !revisionId, resetKey });
  // What a voice call's operator reads of the live frame: the artifact, the
  // page it loaded through srcdoc (a page loaded by URL can't be read here)
  // and its Submit. Read when the operator asks.
  const onScreenRef = useRef(null);
  useInsertionEffect(() => {
    onScreenRef.current = { artifact, html: source?.doc || '', onSubmit };
  });
  useEffect(() => {
    if (!mounted || revisionId) return undefined;
    return showWidgetOnScreen(() => onScreenRef.current);
  }, [mounted, revisionId]);
  const onViewRef = useRef(onView);
  useInsertionEffect(() => {
    onViewRef.current = onView;
  });
  useEffect(() => { onViewRef.current?.(revisionId ? null : view); }, [view, revisionId]);

  useEffect(() => {
    if (!mounted) return undefined;
    const onMessage = (event) => {
      const data = previewReportFrom(event, iframeRef.current);
      if (!data || data.type !== 'size') return;
      const next = clampInlineHeight(data.content, maxHeight);
      if (next) setHeight(next);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [mounted, maxHeight]);

  // A theme switch reaches a page already loaded; a new load gets it onLoad.
  // The host's look goes with it, and again when a skin or custom theme
  // changes it without a light/dark switch (the attributes on <body> it sets,
  // as the browser pane watches them).
  useEffect(() => {
    if (!mounted) return undefined;
    const post = () => postPreviewTheme(iframeRef.current?.contentWindow, themeRef.current, readPreviewThemeVars());
    post();
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return undefined;
    const observer = new MutationObserver(post);
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-skin', 'style'] });
    return () => observer.disconnect();
  }, [mounted, theme]);

  const frameStyle = useMemo(() => ({
    display: 'block', width: '100%', height: '100%', border: 0,
    background: 'transparent', colorScheme: theme,
  }), [theme]);

  return (
    <div
      ref={boxRef}
      className="artifact-inline-preview"
      data-testid="artifact-inline-preview"
      style={{ position: 'relative', height, overflow: 'hidden' }}
    >
      {mounted && (
        <iframe
          key={source.frameName}
          ref={iframeRef}
          name={source.frameName}
          title={title}
          src={source.url || undefined}
          srcDoc={source.doc || undefined}
          sandbox={INLINE_SANDBOX}
          onLoad={() => postPreviewTheme(iframeRef.current?.contentWindow, themeRef.current, readPreviewThemeVars())}
          style={frameStyle}
        />
      )}
      {!mounted && !error && <PreviewPlaceholder />}
      {error && (
        <div
          role="alert"
          className="grid size-full place-items-center bg-surface-2 p-4 text-center font-body text-xs text-ink-3"
        >
          {error}
        </div>
      )}
      {mounted && (
        <div className="absolute right-2 top-2">
          <PreviewErrorsButton diagnostics={diagnostics} />
        </div>
      )}
    </div>
  );
}
