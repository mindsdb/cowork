import { useEffect, useRef, useState, type HTMLAttributes, type ReactNode } from 'react';

import Ico from '../Icons';
import { TurnMinimap } from './TurnMinimap';

import type { StickToBottom } from './useStickToBottom';
import './chat.css';
import { useTranslation } from '../../../lib/i18n';

type ScrollAttributes = Omit<HTMLAttributes<HTMLDivElement>, 'className' | 'children' | 'onScroll' | 'onWheel' | 'onTouchStart' | 'onPointerDown' | 'onKeyDown' | 'onClickCapture'> & {
  [data: `data-${string}`]: string | undefined;
};

/**
 * The scrolling transcript shared by Cowork chat and Code Mode.
 *
 * Owns the scroll box and the stick-to-bottom behaviour (see
 * useStickToBottom); each surface keeps its own content and spacing. The end
 * of the content is padded by `--chat-dock-height` (see useDockInset) so the
 * last message scrolls clear of a composer floating over the transcript.
 * A reader scrolled away from the end gets a button back to it. Longer
 * conversations get a turn minimap on the left edge (TurnMinimap). `overlay`
 * renders over the scroll box too: the place for other controls that float
 * rather than scroll.
 */
export function ChatScroller({
  stick,
  className = '',
  contentClassName = '',
  scrollProps,
  overlay,
  minimap = true,
  end,
  children,
}: {
  stick: StickToBottom;
  className?: string;
  contentClassName?: string;
  scrollProps?: ScrollAttributes;
  overlay?: ReactNode;
  /** Off where the transcript is too narrow to spare the edge (a comparison pane). */
  minimap?: boolean;
  /** Follows the transcript and scrolls with it, such as the slot for the
   *  cards that wait on the user. A transcript shorter than its box keeps it
   *  at the box's foot, over the composer. */
  end?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation('chat');
  const contentRef = useRef<HTMLDivElement>(null);
  const { scrollRef, reserveRef, onScroll, onWheel, follow, scrollToBottom, isAtBottom, isFar, updateReserve, releaseAnchor, pause, setSelecting } = stick;
  // Bumped when the content changes size or its nodes change, so the minimap
  // re-reads turns. Switching between two equally tall conversations swaps
  // the turns without a resize.
  const [layoutVersion, setLayoutVersion] = useState(0);
  const versionFrame = useRef(0);
  // Content that grows in place (a streamed answer, an opened tray) keeps a
  // pinned reader at the end without the transcript re-rendering. So does a
  // box that shrinks as the composer or a notice beside it grows, which fires
  // no scroll.
  useEffect(() => {
    const content = contentRef.current;
    const box = scrollRef.current;
    if (!content || !box || typeof ResizeObserver === 'undefined') return undefined;
    const bump = () => {
      cancelAnimationFrame(versionFrame.current);
      versionFrame.current = requestAnimationFrame(() => setLayoutVersion((v) => v + 1));
    };
    const resize = new ResizeObserver(() => {
      updateReserve();
      follow();
      bump();
    });
    resize.observe(content, { box: 'border-box' });
    resize.observe(box);
    // A card at the end that gives way to a taller one can leave the content
    // short for one layout, and the browser then moves the view up. Following
    // the end as the cards change, before the scroll event for that move
    // comes, keeps it from counting as the reader's own scroll up.
    const mutation = new MutationObserver((changes) => {
      const items = content.querySelector('[data-chat-items]');
      if (items && changes.some(({ target }) => !items.contains(target))) follow();
      bump();
    });
    mutation.observe(content, { childList: true, subtree: true });
    return () => { resize.disconnect(); mutation.disconnect(); cancelAnimationFrame(versionFrame.current); };
  }, [follow, scrollRef, updateReserve]);
  // Stop following while the reader selects text in the transcript.
  useEffect(() => {
    const onSelection = () => {
      const box = scrollRef.current;
      const selection = document.getSelection();
      setSelecting(!!(box && selection && !selection.isCollapsed && selection.anchorNode && box.contains(selection.anchorNode)));
    };
    document.addEventListener('selectionchange', onSelection);
    return () => document.removeEventListener('selectionchange', onSelection);
  }, [scrollRef, setSelecting]);
  return (
    <div className="chat-scroller relative flex flex-1 flex-col min-h-0 min-w-0">
      <div
        // A log: new entries are announced politely, as ai-elements does.
        role="log"
        {...scrollProps}
        ref={scrollRef}
        onScroll={onScroll}
        onWheel={onWheel}
        onTouchStart={releaseAnchor}
        // A press on the native scrollbar targets the box itself; a press on
        // the content targets something inside it.
        onPointerDown={(event) => { if (event.target === event.currentTarget) releaseAnchor(); }}
        // Opening a collapsed block (a <details>, an aria-expanded toggle)
        // pauses following, so the block opens where the reader clicked.
        onClickCapture={(event) => {
          const toggle = (event.target as Element | null)?.closest?.('summary, [aria-expanded="false"]');
          if (toggle) pause();
        }}
        onKeyDown={(event) => {
          if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) releaseAnchor();
        }}
        className={`chat-scroller__box flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden ${className}`}
      >
        <div ref={contentRef} className={`chat-scroller__content ${end ? 'has-end' : ''} ${contentClassName}`}>
          {end ? <><div data-chat-items="">{children}</div>{end}</> : children}
          {/* Room below a just-sent message, so it can rest at the top while
              the answer streams in (useStickToBottom.anchorLastTurn). */}
          <div ref={reserveRef} className="chat-scroller__reserve" aria-hidden="true" />
        </div>
      </div>
      {!isAtBottom && isFar && (
        <button
          type="button"
          className="chat-jump"
          aria-label={t('scroller.scrollToLatest')}
          onClick={() => {
            const reduce = typeof window.matchMedia === 'function'
              && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            scrollToBottom(reduce ? 'auto' : 'smooth');
          }}
        >
          {Ico.arrowDown(16)}
        </button>
      )}
      {minimap && <TurnMinimap scrollRef={scrollRef} version={layoutVersion} />}
      {overlay}
    </div>
  );
}
