// postMessage bridge between the renderer and the comment layer that
// cowork-server injects into the preview iframe (comments_layer.py).
//
// The frame is untrusted. The artifact's own code runs beside the layer and
// can post anything the layer can, and reads everything sent down to it. So
// nothing from the frame writes, and the layer gets only what pins need.
// Every comment write happens in the comments panel, after the person acts
// there. The frame may report a picked element (`pick`), a pin click (`open`),
// anchor states, and that it left comment mode.
//   layer -> here : ready {version} / pick / open / anchor-states / mode
//   here -> layer : list (pins only) / enter-mode / exit-mode / focus /
//                   hl-on / hl-off / draft
// A layer that does not announce version 2 (an older cowork-server) gets an
// empty list and no mode: its own popover would post writes this hook drops.

import { useCallback, useEffect, useInsertionEffect, useLayoutEffect, useRef, useState } from 'react';
import { threadReplies } from '../../../lib/commentsReducer';
import { COMMENT_LAYER_VERSION } from '../artifactPreviewUtils';

export const LAYER_VERSION = COMMENT_LAYER_VERSION;
const MAX_SELECTOR = 2000;
const MAX_LABEL = 60;

export function pinForLayer(thread) {
  return {
    id: thread.id,
    selector: thread.selector || null,
    status: thread.status,
    reply_count: threadReplies(thread).length,
  };
}

export function useArtifactCommentLayer(
  iframeRef,
  {
    threads,
    enabled,
    // Pin visibility, owned by the comments toolbar's Hide/Show: hidden pins
    // are an empty list, with no server change.
    markersVisible = true,
    // Whether the frame holds a comment layer at all. A published app's frame
    // holds only the app's own code, so nothing is ever posted to it.
    hasLayer = true,
    // Change when the renderer points the iframe at another document (or
    // reloads it): the layer version is unknown until that page's `ready`.
    frameKey = null,
    reloadKey = null,
    onPick = null,
    onOpen = null,
  } = {},
) {
  // Comment mode is the renderer's state. The frame can only turn it off.
  const [placing, setPlacingState] = useState(false);
  const placingRef = useRef(false);
  const [anchorStates, setAnchorStates] = useState({});
  const versionRef = useRef(null);
  const draftRef = useRef(null);

  const threadsRef = useRef(threads);
  const markersRef = useRef(markersVisible);
  const enabledRef = useRef(enabled);
  const hasLayerRef = useRef(hasLayer);
  const handlersRef = useRef({ onPick, onOpen });
  useInsertionEffect(() => {
    threadsRef.current = threads;
    markersRef.current = markersVisible;
    enabledRef.current = enabled;
    hasLayerRef.current = hasLayer;
    handlersRef.current = { onPick, onOpen };
  });

  const isCurrent = useCallback(() => versionRef.current === LAYER_VERSION, []);

  const post = useCallback((msg) => {
    if (!hasLayerRef.current) return;
    const win = iframeRef.current && iframeRef.current.contentWindow;
    if (!win) return;
    try { win.postMessage({ source: 'anton-comments', ...msg }, '*'); } catch { /* frame gone */ }
  }, [iframeRef]);

  const sendList = useCallback(() => {
    const show = isCurrent() && markersRef.current;
    post({ type: 'list', comments: show ? (threadsRef.current || []).map(pinForLayer) : [] });
  }, [post, isCurrent]);

  const syncLayer = useCallback(() => {
    sendList();
    if (!isCurrent()) return;
    if (placingRef.current) post({ type: 'enter-mode' });
    if (draftRef.current) post({ type: 'draft', selector: draftRef.current });
  }, [post, sendList, isCurrent]);

  const applyPlacing = useCallback((on) => {
    placingRef.current = on;
    setPlacingState(on);
  }, []);

  useLayoutEffect(() => {
    versionRef.current = null;
  }, [frameKey, reloadKey]);

  useEffect(() => {
    if (!hasLayer) return undefined;
    const onMessage = (ev) => {
      const d = ev.data || {};
      if (d.source !== 'anton-comments') return;
      // Rejects other windows spoofing the tag. It does not tell the layer
      // from the artifact's own code, which shares this window.
      const win = iframeRef.current && iframeRef.current.contentWindow;
      if (!win || ev.source !== win) return;
      if (d.type === 'ready') {
        // Recorded even while Comments is closed: the layer announces itself
        // once, when its page loads, which is usually before Comments opens.
        versionRef.current = d.version === LAYER_VERSION ? LAYER_VERSION : 1;
        if (enabledRef.current) syncLayer();
        return;
      }
      if (!enabledRef.current) return;
      const h = handlersRef.current;
      switch (d.type) {
        case 'mode':
          if (d.active === false && placingRef.current) applyPlacing(false);
          break;
        // Frozen while pins are hidden: the empty list then reports an empty
        // map, which would flicker the Comments panel chips away.
        case 'anchor-states':
          if (markersRef.current) setAnchorStates(d.states || {});
          break;
        case 'pick': {
          if (!isCurrent() || !placingRef.current) break;
          const { selector } = d;
          if (typeof selector !== 'string' || !selector || selector.length > MAX_SELECTOR) break;
          const label = typeof d.label === 'string' ? d.label.slice(0, MAX_LABEL) : '';
          h.onPick?.({ selector, label });
          break;
        }
        case 'open': {
          if (!isCurrent()) break;
          const thread = (threadsRef.current || []).find((t) => t.id === d.id);
          if (thread && thread.status === 'open') h.onOpen?.(thread.id);
          break;
        }
        default: break;
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [hasLayer, iframeRef, syncLayer, applyPlacing, isCurrent]);

  // Re-push pins whenever comments or their visibility change.
  useEffect(() => {
    if (enabled) sendList();
  }, [enabled, threads, markersVisible, sendList]);

  // The page stays when Comments closes, so its pins have to be taken off it.
  // With no pins the layer's anchor states are empty, and it reports only
  // changes: states kept here would outlive the page's.
  useEffect(() => {
    if (!enabled) return undefined;
    return () => {
      post({ type: 'list', comments: [] });
      setAnchorStates({});
    };
  }, [enabled, post]);

  const onIframeLoad = useCallback(() => {
    if (enabledRef.current) syncLayer();
  }, [syncLayer]);

  const setPlacing = useCallback((on) => {
    applyPlacing(on);
    if (isCurrent()) post({ type: on ? 'enter-mode' : 'exit-mode' });
  }, [applyPlacing, post, isCurrent]);
  const exitMode = useCallback(() => setPlacing(false), [setPlacing]);
  // Comment mode now, or as soon as the layer is there (opening Comments).
  const enterModeWhenReady = useCallback(() => setPlacing(true), [setPlacing]);
  // Comment mode for the next page the layer loads in, asking nothing of the
  // one going away (a reload about to replace it).
  const enterModeOnNextLoad = useCallback(() => applyPlacing(true), [applyPlacing]);
  const focus = useCallback((id) => { if (isCurrent()) post({ type: 'focus', commentId: id }); }, [post, isCurrent]);
  const hlOn = useCallback((id) => { if (isCurrent()) post({ type: 'hl-on', commentId: id }); }, [post, isCurrent]);
  const hlOff = useCallback((id) => { if (isCurrent()) post({ type: 'hl-off', commentId: id }); }, [post, isCurrent]);
  const setDraft = useCallback((selector) => {
    draftRef.current = selector || null;
    if (isCurrent()) post({ type: 'draft', selector: draftRef.current });
  }, [post, isCurrent]);

  return {
    mode: placing, anchorStates, onIframeLoad, exitMode, setPlacing, enterModeWhenReady, enterModeOnNextLoad,
    focus, hlOn, hlOff, setDraft,
  };
}

export default useArtifactCommentLayer;
