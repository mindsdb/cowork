// The Comments panel matches the published viewer (Figma 515-2287):
// a docked 342px review surface on desktop (full-width on compact screens),
// holding the header, the Open/Resolved/All segmented tabs (with counts),
// card list, and a pinned composer. The composer posts a general comment, or
// one pinned to the element picked on the page in comment mode (`anchor`).
// A card clicked, or opened from its pin, holds the whole thread.
//
// State (initial load + realtime SSE + mutations) lives in the shared
// `useArtifactComments` hook, instantiated once in ArtifactViewer so the SAME
// set also backs the pins on the page; this panel receives that state and
// the layer controls (hover highlight and go-to) as props. Tabs ride Base UI's
// ToggleGroup (radiogroup semantics, arrow-key navigation) with the
// reference's segmented-control skin.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToggleGroup as BaseToggleGroup } from '@base-ui/react/toggle-group';
import { Toggle as BaseToggle } from '@base-ui/react/toggle';
import { commentKindFor, isOpenThread, isoToEpoch } from '../../../lib/commentsReducer';
import { ConfirmModal } from '../../ConfirmModal';
import { CommentThreadCard } from './CommentThreadCard';
import { UnanchoredComposer } from './UnanchoredComposer';
import { XIcon } from './icons';
import { FRAME_SHIFT_GUARD_MS } from './frameEventGate';
import Ico from '../../Icons';
import { Tooltip } from '../../ui';
import { PanelGuide } from '../PanelGuide';
import { useTranslation } from '../../../../lib/i18n';

// It sits in the viewer's shared side panel (ViewerSidePanel), which plays
// the slide in and out, so the Comments panel has no entrance of its own.

const isClosed = (t) => !isOpenThread(t);

// Empty-state copy — exact reference strings (comments.panel.empty.*).
const TABS = ['open', 'resolved', 'all'];

// Clicks are dropped for FRAME_SHIFT_GUARD_MS after the panel's content
// changes size. The page in the preview can open a card or attach the
// composer at a moment it picks, and a button must not slide under a click
// aimed at another.
export { FRAME_SHIFT_GUARD_MS };

export function CommentsPanel({
  threads = [],
  anchorStates = {},
  error = '',
  expired = false,
  viewer = null,
  capabilities = null,
  onStatus,
  onAddressWithAgent,
  agentBusy = false,
  agentWorkingThreadId = null,
  agentQueuedThreadIds = [],
  onDeleteThread,
  // Saves an edit of your own comment made right in its card.
  onEditThread,
  onCreate,
  onClose,
  onHoverThread,
  onLeaveThread,
  onFocusThread,
  loadImage = null,
  // Replying from the Comments panel, where nothing else holds the thread (a doc's
  // comments): a card clicked opens to its replies (CommentThreadCard) and stays open
  // until another is, so going back to its place keeps a reply being typed.
  // Without it a card ignores `expanded`.
  onReply = null,
  onEditReply = null,
  onDeleteReply = null,
  anchor = null,
  // An element was picked while the composer held a draft, so the draft kept
  // its place; the hint says how to pick again.
  pickIgnored = false,
  onClearAnchor = null,
  onDraftChange = null,
  expandedId: expandedIdProp,
  onExpandedChange = null,
}) {
  const { t: tr } = useTranslation('artifacts');
  // A viewer reads the comments but leaves none (ENG-5283): no composer, and
  // no reply, edit or delete on a card. A missing key is an older server,
  // which decides on each write itself.
  const canComment = capabilities?.canComment !== false;
  const [tab, setTab] = useState('open');
  const listRef = useRef(null);
  // Pending delete confirmation, panel-level so there's ONE modal instance.
  // ConfirmModal instead of window.confirm — the native dialog steals
  // webContents focus in Electron and leaves inputs dead afterwards.
  const [pendingDelete, setPendingDelete] = useState(null);

  // Controlled when the viewer passes `expandedId` (it opens a card from its
  // pin); a doc's panel passes none and keeps its own.
  const controlled = expandedIdProp !== undefined;
  const [ownExpandedId, setOwnExpandedId] = useState(null);
  const expandedId = controlled ? expandedIdProp : ownExpandedId;
  const setExpandedId = useCallback((id) => {
    if (controlled) onExpandedChange?.(id);
    else setOwnExpandedId(id);
  }, [controlled, onExpandedChange]);

  // A card opened from its pin: show it in a tab that lists it. Adjusted
  // during render (not in an effect), so the tab and the card change in one
  // commit.
  const [openedFor, setOpenedFor] = useState(expandedIdProp);
  if (controlled && expandedIdProp !== openedFor) {
    setOpenedFor(expandedIdProp);
    const opened = expandedIdProp && threads.find((t) => t.id === expandedIdProp);
    if (opened && !isClosed(opened) && tab === 'resolved') setTab('open');
  }

  const groups = useMemo(() => {
    const notDismissed = threads.filter((t) => t.status !== 'dismissed');
    return {
      open: notDismissed.filter((t) => !isClosed(t)),
      resolved: notDismissed.filter((t) => t.status === 'resolved'),
      all: notDismissed,
    };
  }, [threads]);

  // Open first (only meaningful in All), newest-first within each group.
  const visible = useMemo(() => {
    const ts = (t) => isoToEpoch(t.created_at || t.updated_at);
    return groups[tab].slice().sort((a, b) =>
      (isClosed(a) ? 1 : 0) - (isClosed(b) ? 1 : 0) || ts(b) - ts(a));
  }, [groups, tab]);

  const hasCards = visible.length > 0;
  const rootRef = useRef(null);
  const listContentRef = useRef(null);
  const composerRef = useRef(null);
  const guardTimerRef = useRef(0);
  const pointerRef = useRef(null);

  // Set on the node directly, not through state: a re-render would land a
  // frame after the layout moved, and that frame could take the click.
  const armGuard = useCallback(() => {
    const node = rootRef.current;
    if (!node) return;
    node.style.pointerEvents = 'none';
    window.clearTimeout(guardTimerRef.current);
    guardTimerRef.current = window.setTimeout(() => {
      if (rootRef.current) rootRef.current.style.pointerEvents = '';
    }, FRAME_SHIFT_GUARD_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(guardTimerRef.current), []);

  // Any later change of size: images loading into an opened card, live
  // updates, a tab switch.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) { first = false; return; }
      armGuard();
    });
    for (const node of [listRef.current, listContentRef.current, composerRef.current]) {
      if (node) observer.observe(node);
    }
    return () => observer.disconnect();
  // Re-observed when the card wrapper mounts or unmounts.
  }, [armGuard, hasCards]);

  // The commit that opens a card, attaches the composer or shows its hint
  // arms the guard itself, before the browser paints the moved layout. Not on mount.
  const shiftKey = `${controlled ? expandedIdProp || '' : ''}\n${anchor?.selector || ''}\n${pickIgnored}`;
  const shiftKeyRef = useRef(shiftKey);
  useLayoutEffect(() => {
    if (shiftKeyRef.current === shiftKey) return;
    shiftKeyRef.current = shiftKey;
    armGuard();
  }, [shiftKey, armGuard]);

  // Where the pointer is, from the document: `pointerleave` fires while the
  // guard makes the panel transparent to the pointer, so it can't be trusted.
  useEffect(() => {
    const onMove = (event) => { pointerRef.current = { x: event.clientX, y: event.clientY }; };
    // pointerover as well: entering the preview iframe ends this document's
    // pointermoves, and only the iframe element's pointerover tells.
    document.addEventListener('pointermove', onMove, true);
    document.addEventListener('pointerover', onMove, true);
    return () => {
      document.removeEventListener('pointermove', onMove, true);
      document.removeEventListener('pointerover', onMove, true);
    };
  }, []);
  const pointerOverPanel = () => {
    const at = pointerRef.current;
    const rect = rootRef.current?.getBoundingClientRect();
    return !!(at && rect && at.x >= rect.left && at.x <= rect.right && at.y >= rect.top && at.y <= rect.bottom);
  };

  // Bring a card opened from its pin into view, unless the pointer is over
  // the panel: the list must not scroll under it.
  useEffect(() => {
    if (!controlled || !expandedIdProp || pointerOverPanel()) return;
    const card = Array.from(listRef.current?.querySelectorAll('[data-thread-id]') || [])
      .find((node) => node.dataset.threadId === expandedIdProp);
    card?.scrollIntoView?.({ block: 'nearest' });
  // Only a new card to open moves the list.
  }, [controlled, expandedIdProp]);

  const runPendingDelete = useCallback(() => {
    if (!pendingDelete) return;
    if (pendingDelete.replyId) onDeleteReply?.(pendingDelete.threadId, pendingDelete.replyId);
    else onDeleteThread?.(pendingDelete.threadId);
    setPendingDelete(null);
  }, [pendingDelete, onDeleteThread, onDeleteReply]);

  return (
    <div
      ref={rootRef}
      className="artifact-comments-panel flex flex-col gap-[10px] bg-surface px-3 py-2
        font-[family-name:var(--font-body)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between shrink-0">
        <span className="text-[18px] font-semibold leading-[28px] text-ink">{tr('comments.panel.title')}</span>
        <Tooltip content={tr('comments.panel.close')}>
          <button
            type="button"
            aria-label={tr('comments.panel.close')}
            className="w-[24px] h-[24px] flex items-center justify-center bg-transparent border-0
              rounded-[6px] p-0 cursor-pointer text-ink-3 transition-colors
              hover:text-ink hover:bg-surface-2"
            onClick={onClose}
          >
            <XIcon />
          </button>
        </Tooltip>
      </div>

      {/* Notices */}
      {expired && (
        <div className="shrink-0 rounded-[6px] px-2 py-[6px] text-[12px] leading-[16px] bg-[#FEF3C7] text-[#B45309]">
          {tr('comments.panel.expired')}
        </div>
      )}
      {/* A warning, not a state: it fades and clears on its own
          (useArtifactComments), and loading keeps retrying underneath. */}
      {error && (
        <div
          key={error}
          role="status"
          className="artifact-comments-warning shrink-0 rounded-[6px] px-2 py-[6px] text-[12px] leading-[16px] bg-[#FEF3C7] text-[#B45309]"
        >
          {error}
        </div>
      )}

      {!canComment && (
        <div role="note" className="shrink-0 rounded-[6px] px-2 py-[6px] text-[12px] leading-[16px] bg-surface-2 text-ink-3">
          {tr('comments.panel.viewOnly')}
        </div>
      )}

      {/* Segmented tabs: Open / Resolved / All, with counts. */}
      <BaseToggleGroup
        value={[tab]}
        onValueChange={(next) => {
          // Single-select: clicking the active tab returns []; keep it selected.
          const pick = next.find((v) => v !== tab);
          if (pick) setTab(pick);
        }}
        aria-label={tr('comments.panel.filter')}
        className="flex gap-[2px] bg-surface-2 rounded-card-row p-[2px] shrink-0"
      >
        {TABS.map((value) => {
          const label = tr(`comments.panel.tabs.${value}`);
          const n = groups[value].length;
          return (
            <BaseToggle
              key={value}
              value={value}
              aria-label={label}
              className="flex-1 h-[24px] rounded-[6px] border-0 cursor-pointer
                text-[12px] font-medium leading-[16px] transition-[background,color]
                bg-transparent text-ink-3 hover:text-ink font-[inherit]
                data-[pressed]:bg-surface data-[pressed]:text-ink"
              style={{
                boxShadow: tab === value
                  ? '0 1px 2px rgba(0,0,0,0.06), 0 0 0 0.5px rgba(39,39,42,0.08)'
                  : 'none',
              }}
            >
              {label}
              {n > 0 && <b className="font-normal text-ink-4 ml-1">{n}</b>}
            </BaseToggle>
          );
        })}
      </BaseToggleGroup>

      {/* Card list — scrollbar hugs the panel edge instead of stealing card width. */}
      <div ref={listRef}
        className="flex-1 overflow-y-auto flex flex-col gap-[10px] -mr-[10px] pr-1 overscroll-contain">
        {/* Nothing in this tab: the guide, in the middle of the list. */}
        {!hasCards && (
          <PanelGuide title={tr(`comments.panel.empty.${tab}`)} text={tr('comments.guide.body')} />
        )}
        {hasCards && (
          <div ref={listContentRef} className="flex flex-col gap-[10px] shrink-0">
            {visible.map((t) => (
              <CommentThreadCard
                key={t.id}
                thread={t}
                state={anchorStates[t.id]}
                viewer={viewer}
                canComment={canComment}
                canResolve={capabilities?.canResolve === true}
                canAddressWithAgent={capabilities?.canAddressWithAgent === true}
                agentBusy={agentBusy}
                agentWorking={agentWorkingThreadId === t.id}
                agentQueued={(agentQueuedThreadIds || []).includes(t.id)}
                onStatus={onStatus}
                onAddressWithAgent={onAddressWithAgent}
                loadImage={loadImage}
                onEditThread={onEditThread}
                onRequestDelete={setPendingDelete}
                onHover={onHoverThread}
                onLeave={onLeaveThread}
                onFocus={(id) => {
                  setExpandedId(id);
                  onFocusThread?.(id);
                }}
                onReply={onReply}
                onEditReply={onEditReply}
                expanded={expandedId === t.id}
              />
            ))}
          </div>
        )}
      </div>

      {/* With comments to show, the guide waits under them. */}
      {hasCards && (
        <PanelGuide placement="bottom" title={tr('comments.guide.title')} text={tr('comments.guide.body')} />
      )}

      {/* Pinned composer — posts a general comment, or one pinned to the
          element picked on the page. New threads are open and sort
          newest-first, so scroll to top.
          A commenter reports an issue; the owner leaves a note. */}
      {canComment && (
        <div ref={composerRef} className="shrink-0 flex flex-col gap-1">
          {anchor && (
            <div className="flex items-center gap-1 min-w-0 px-2 py-[2px] rounded-[6px] bg-surface-2
              text-[12px] leading-[16px] text-ink-3">
              {Ico.pin(12)}
              <span className="truncate">{tr('comments.composer.anchoredTo', { label: anchor.label || '' })}</span>
              <Tooltip content={tr('comments.composer.clearAnchor')}>
                <button
                  type="button"
                  aria-label={tr('comments.composer.clearAnchor')}
                  className="mini-icon-btn ml-auto shrink-0"
                  onClick={onClearAnchor}
                >
                  <XIcon />
                </button>
              </Tooltip>
            </div>
          )}
          {pickIgnored && (
            <div role="status" className="px-2 text-[12px] leading-[16px] text-ink-3">
              {tr('comments.composer.pickIgnored')}
            </div>
          )}
          <UnanchoredComposer
            onCreate={onCreate}
            selector={anchor?.selector || null}
            onDraftChange={onDraftChange}
            kind={commentKindFor(viewer)}
            placeholder={commentKindFor(viewer) === 'issue' ? tr('comments.panel.reportIssue') : tr('comments.composer.placeholder')}
            onPosted={() => listRef.current?.scrollTo({ top: 0 })}
          />
        </div>
      )}

      <ConfirmModal
        open={!!pendingDelete}
        title={pendingDelete?.replyId ? tr('comments.panel.deleteReplyTitle') : tr('comments.panel.deleteTitle')}
        message={pendingDelete?.replyId ? tr('comments.panel.deleteReplyMessage') : tr('comments.panel.deleteMessage')}
        confirmLabel={tr('common.delete')}
        destructive
        onConfirm={runPendingDelete}
        onClose={() => setPendingDelete(null)}
      />
    </div>
  );
}
