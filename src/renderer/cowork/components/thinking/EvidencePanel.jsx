// The web search a turn's answer rests on, shown as evidence while the answer
// is written (ENG-6076): short quoted passages from real pages, each a card.
//
// It is the same fold as the thinking block ("Worked for 3m ⌄", the inline
// Collapsible), so it opens and closes the same way:
//
//   searching (a server that searches  →  Searching the web for "…"…
//   after routing sends a step)
//   while the answer is written        →  Evidence · 5 sources  ⌃   (open)
//                                         cards fade in one after another;
//                                         a card gets a dot and "cited" as
//                                         soon as the answer cites it as [n]
//   the agent took the turn            →  Found so far  ⌃            (open
//                                         above the steps while it works)
//   about 1 s after the turn ends      →  the panel folds away, its cards
//                                         flying into their rows in the
//                                         Sources footer after the answer
//                                         (TurnSources), or into its line
//                                         while it is shut (flyCardsToFooter)
//
// Folding keeps the answer where it is on screen. A click opens or closes
// the panel; the live turn and the finished message are two rows, so that
// choice is kept per turn (keyed by the turn's sources object, which both
// rows share). Whether the footer is open is the choice kept on this device.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GENTLE_FOLD_MS, prefersReducedMotion, useFold } from '../../hooks/useFold';
import clsx from 'clsx';
import { Collapsible } from '../ui';
import Ico from '../Icons';
import { isSafeExternalHref, openMarkdownHref } from '../markdown/markdownLinks';
import { citedSourceNumbers } from '../../lib/webSources';
import { localDate } from '../../lib/formatTime';
import { useTranslation } from '../../../lib/i18n';

/** @typedef {import('../../lib/webSources').WebSources} WebSources */
/** @typedef {import('../../lib/webSources').WebSource} WebSource */

/** How many cards the panel shows on a wide screen before "+N more". */
const EVIDENCE_CARDS_SHOWN = 2;

/** How long after the answer is done the panel folds. */
export const EVIDENCE_FOLD_DELAY_MS = 1000;

/* How long the fold animates, with room to spare: the answer is held in place
   on screen for that long. */
const FOLD_ANCHOR_MS = 600;

/* Per turn, keyed by its sources' turnKey (kept across a resend, and on the
   live row and the finished message alike), else the sources object: the
   person's own open or close, and whether the panel has already folded away. */
const turnMemory = new WeakMap();
const memoryKey = (webSources) => (webSources && typeof webSources === 'object' ? webSources.turnKey || webSources : null);
function rememberTurn(webSources, patch) {
  const key = memoryKey(webSources);
  if (key) turnMemory.set(key, { ...turnMemory.get(key), ...patch });
}

/* The flight into the footer: each card on screen moves into its row there,
   or into the footer's line while the footer is shut. */
export const FLY_MS = 400;
export const FLY_STAGGER_MS = 40;
const FLY_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

/** Whether a rect shows any part of itself in the window. */
function onScreen(rect) {
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
    && rect.top < window.innerHeight && rect.left < window.innerWidth;
}

/**
 * As the panel folds away at the end of a turn, show where its cards went:
 * each card on screen is copied in place (position: fixed, out of the
 * layout) and the copy moves and shrinks into the card's row in the turn's
 * Sources footer, or into the footer's line while it is shut, one after
 * another; each row fades in as its card lands. Meanwhile the panel fades
 * but keeps its height, so the rows stay where the copies are headed; it
 * closes once they land. Transforms and opacity only. Nothing moves with
 * reduced motion, or without the Web Animations API.
 * Returns `{ stop, ms }` (stop removes the copies; ms is when the last one
 * lands), or null.
 */
export function flyCardsToFooter(root) {
  if (!root || prefersReducedMotion() || typeof document === 'undefined') return null;
  const footer = root.closest('.answer-turn')?.querySelector('[data-testid="sources-footer"]');
  const line = footer?.querySelector('button');
  if (!footer || !line) return null;
  const animations = [];
  const copies = [];
  let landed = 0;
  for (const card of root.querySelectorAll('[data-testid="evidence-card"]')) {
    if (typeof card.animate !== 'function') return null;
    const from = card.getBoundingClientRect();
    if (!onScreen(from)) continue;
    const row = footer.querySelector(`[data-source-n="${card.dataset.sourceN}"]`);
    const rowRect = row?.getBoundingClientRect();
    const toRow = rowRect && rowRect.width > 0;
    const to = toRow ? rowRect : line.getBoundingClientRect();
    const copy = card.cloneNode(true);
    copy.removeAttribute('data-testid');
    copy.setAttribute('aria-hidden', 'true');
    copy.setAttribute('data-evidence-flight', '');
    Object.assign(copy.style, {
      position: 'fixed', left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px`,
      margin: '0', zIndex: '60', pointerEvents: 'none', transformOrigin: 'top left', willChange: 'transform, opacity',
    });
    document.body.appendChild(copy);
    copies.push(copy);
    const delay = landed * FLY_STAGGER_MS;
    const dx = to.left - from.left;
    const dy = to.top - from.top;
    // One scale both ways, so the card's text shrinks rather than squashes:
    // the card settles onto its row's height, from the row's left edge.
    const scale = Math.max(0.05, Math.min(1, to.height / from.height, to.width / from.width));
    const flight = copy.animate(
      [{ transform: 'none', opacity: 1 }, { transform: `translate(${dx}px, ${dy}px) scale(${scale})`, opacity: 0.1 }],
      { duration: FLY_MS, delay, easing: FLY_EASING, fill: 'both' },
    );
    flight.onfinish = () => copy.remove();
    animations.push(flight);
    if (toRow) {
      animations.push(row.animate(
        [{ opacity: 0, transform: 'scale(0.98)' }, { opacity: 1, transform: 'none' }],
        { duration: 220, delay: delay + FLY_MS * 0.7, easing: FLY_EASING, fill: 'backwards' },
      ));
    }
    landed += 1;
  }
  if (landed === 0) return null;
  // The panel fades while its cards fly; it closes once they land.
  root.style.transition = 'opacity var(--dur-layout) ease-out';
  root.style.opacity = '0';
  // The footer's line answers the landing (a shut footer takes every card).
  animations.push(line.animate(
    [{ transform: 'none' }, { transform: 'scale(1.04)' }, { transform: 'none' }],
    { duration: 260, delay: FLY_MS * 0.8 + (landed - 1) * FLY_STAGGER_MS, easing: FLY_EASING },
  ));
  return {
    ms: FLY_MS + (landed - 1) * FLY_STAGGER_MS,
    stop: () => {
      for (const a of animations) a.cancel();
      for (const c of copies) c.remove();
    },
  };
}

/** The nearest ancestor that scrolls, or null. */
function scrollParent(node) {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

/* While the panel folds (closed by a click, or folding away), scroll by
   however much it shrank, so the answer under it stays where the reader has
   it. */
function useAnchoredFold(rootRef, open) {
  const wasOpen = useRef(open);
  useLayoutEffect(() => {
    const closing = wasOpen.current && !open;
    wasOpen.current = open;
    const root = rootRef.current;
    if (!closing || !root) return undefined;
    const scroller = scrollParent(root);
    if (!scroller) return undefined;
    let bottom = root.getBoundingClientRect().bottom;
    const until = performance.now() + FOLD_ANCHOR_MS;
    let frame = 0;
    const hold = () => {
      if (!root.isConnected) return;
      const now = root.getBoundingClientRect().bottom;
      if (now !== bottom) {
        scroller.scrollTop += now - bottom;
        bottom = root.getBoundingClientRect().bottom;
      }
      if (performance.now() < until) frame = requestAnimationFrame(hold);
    };
    frame = requestAnimationFrame(hold);
    return () => cancelAnimationFrame(frame);
  }, [rootRef, open]);
}

/**
 * A link to a source's page, as FigureMark's SourceLink does it: only a safe
 * scheme (isSafeExternalHref; lib/webSources already keeps http(s) alone)
 * becomes a link, opened in a new tab through the host's opener
 * (markdownLinks); anything else renders as plain text. `onBeforeOpen` runs
 * first (the citation popover closes). Shared by the cards, the step cards,
 * the footer rows and the chips.
 */
export function SourceAnchor({ url, onBeforeOpen = null, children, ...rest }) {
  if (!isSafeExternalHref(url)) return <span {...rest}>{children}</span>;
  return (
    <a
      {...rest}
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        e.preventDefault();
        onBeforeOpen?.();
        openMarkdownHref(url);
      }}
    >
      {children}
    </a>
  );
}

/** The site's icon (the data:image URI the server sent with the source), or
 *  the globe when there is none, it fails to decode, or it decodes empty: never
 *  an empty box. */
export function SourceFavicon({ icon, size = 14, className = '' }) {
  const [failedIcon, setFailedIcon] = useState(null);
  const box = clsx('inline-flex flex-none items-center justify-center overflow-hidden rounded-[3px] text-ink-4', className);
  if (!icon || failedIcon === icon) {
    return <span aria-hidden="true" data-testid="source-icon-globe" className={box} style={{ width: size, height: size }}>{Ico.globe(size)}</span>;
  }
  return (
    <span aria-hidden="true" className={box} style={{ width: size, height: size }}>
      <img
        src={icon}
        alt=""
        width={size}
        height={size}
        className="block h-full w-full object-contain"
        onError={() => setFailedIcon(icon)}
        onLoad={(e) => { if (!e.currentTarget.naturalWidth) setFailedIcon(icon); }}
      />
    </span>
  );
}

/** Up to three icons, tightly overlapping, for the Sources footer: the cited
 *  sources' first, else the first three. */
export function IconStack({ sources, cited }) {
  const citedSources = sources.filter((s) => cited.has(s.n));
  const shown = (citedSources.length > 0 ? citedSources : sources).slice(0, 3);
  return (
    <span className="inline-flex flex-none items-center" data-testid="evidence-icon-stack">
      {shown.map((s, i) => (
        <span
          key={s.n}
          className={clsx('relative inline-flex rounded-full bg-[var(--bg)] p-px ring-1 ring-[var(--bg)]', i > 0 && '-ml-1.5')}
          style={{ zIndex: shown.length - i }}
        >
          <SourceFavicon icon={s.icon} />
        </span>
      ))}
    </span>
  );
}

/** A source's date as the reader's language writes it, or null. */
function sourceDate(publishedDate) {
  if (!publishedDate) return null;
  // A date-only stamp is midnight UTC: read it in UTC, or it shows the day
  // before west of Greenwich.
  return localDate(publishedDate, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** @param {{ source: WebSource, cited: boolean, index: number, animate: boolean, folded?: boolean }} props */
function EvidenceCard({ source, cited, index, animate, folded = false }) {
  const { t } = useTranslation('chat');
  const date = sourceDate(source.publishedDate);
  const body = source.quote || source.title;
  return (
    <SourceAnchor
      url={source.url}
      data-testid="evidence-card"
      data-source-n={source.n}
      data-cited={cited ? '' : undefined}
      className={clsx(
        'group/card flex min-w-0 flex-col gap-1 rounded-lg border border-solid px-3 py-2 text-left no-underline',
        'bg-[color-mix(in_srgb,var(--ink)_2.5%,var(--surface))]',
        '[transition:opacity_var(--dur-layout)_ease,border-color_var(--dur-hover)_ease]',
        'hover:border-[var(--line-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'max-sm:w-[80%] max-sm:flex-none max-sm:snap-start',
        // Past the first two on a wide screen, until "+N more"; a phone's
        // swipe row always has every card.
        folded && 'sm:hidden',
        cited ? 'border-[color-mix(in_srgb,var(--accent)_35%,var(--line))]' : 'border-line',
        animate && 'opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--stagger)_both]',
      )}
      style={animate ? { '--stagger': `calc(${index * 2} * var(--dur-stagger))` } : undefined}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
        <span className="flex-none tabular-nums text-ink-4">[{source.n}]</span>
        <SourceFavicon icon={source.icon} />
        <span className="min-w-0 truncate text-ink-2" title={source.site}>{source.site}</span>
        {date && <span className="flex-none text-ink-4">· {date}</span>}
        {cited && (
          <span className="ml-auto inline-flex flex-none items-center gap-1 text-accent" data-testid="evidence-cited">
            <span aria-hidden="true" className="inline-block h-1.5 w-1.5 rounded-full bg-accent" />
            {t('evidence.cited')}
          </span>
        )}
      </span>
      {body && (
        <span className={clsx('line-clamp-3 text-sm leading-snug', source.quote ? 'text-ink-2' : 'text-ink')}>
          {source.quote ? t('evidence.quote', { quote: source.quote }) : body}
        </span>
      )}
    </SourceAnchor>
  );
}

/**
 * @param {{
 *   webSources: WebSources | null | undefined,
 *   cited?: number[],
 *   leaving?: boolean,
 *   searching?: { query: string } | null,
 * }} props
 */
export function EvidencePanel({ webSources, cited = [], leaving = false, searching = null }) {
  const { t } = useTranslation('chat');
  const rootRef = useRef(null);
  const carried = webSources ? turnMemory.get(memoryKey(webSources)) : undefined;
  const [chosen, setChosen] = useState(() => carried?.chosen ?? null);
  const [showAll, setShowAll] = useState(false);
  // The turn ended: fold away about a second later, into the footer.
  const [gone, setGone] = useState(() => carried?.gone === true);
  // The latest sources, for the timer: a resend must not restart the fold.
  const sourcesRef = useRef(webSources);
  useEffect(() => { sourcesRef.current = webSources; });
  // The cards' flight into the footer, stopped if the panel goes first.
  const flightRef = useRef(null);
  useEffect(() => () => flightRef.current?.stop(), []);
  useEffect(() => {
    if (!leaving || gone) return undefined;
    let landedTimer = 0;
    const close = () => {
      setGone(true);
      rememberTurn(sourcesRef.current, { gone: true });
    };
    const id = setTimeout(() => {
      flightRef.current = flyCardsToFooter(rootRef.current);
      // With a flight, close once the cards land; else fold now.
      if (flightRef.current) landedTimer = setTimeout(close, flightRef.current.ms);
      else close();
    }, EVIDENCE_FOLD_DELAY_MS);
    return () => {
      clearTimeout(id);
      clearTimeout(landedTimer);
    };
  }, [leaving, gone]);
  const fold = useFold(!gone, { animateOpen: false, durationMs: GENTLE_FOLD_MS });
  const open = chosen ?? true;
  useAnchoredFold(rootRef, open && !gone);

  const sources = webSources?.sources || [];
  if (sources.length === 0) {
    if (!searching) return null;
    return (
      <div className="flex min-w-0 items-center gap-1.5 py-1 text-base text-ink-3" data-testid="evidence-searching" role="status">
        <span aria-hidden="true" className="pulse-dot m-1 inline-block h-1.5 w-1.5 flex-none rounded-full bg-ink-4" />
        <span className="thinking-shimmer min-w-0 truncate">
          {searching.query ? t('evidence.searchingFor', { query: searching.query }) : t('evidence.searching')}
        </span>
      </div>
    );
  }
  if (!fold.mounted) return null;

  const citedSet = new Set(cited);
  const count = sources.length;
  const onOpenChange = (next) => {
    setChosen(next);
    rememberTurn(webSources, { chosen: next });
  };

  return (
    <div
      ref={rootRef}
      className={clsx('fold fold--gentle [overflow-anchor:none]', fold.folded && 'is-folded')}
      data-testid="evidence-panel"
      data-open={open ? '' : undefined}
      data-leaving={gone ? '' : undefined}
    >
      <div className="fold__inner">
        <Collapsible
          variant="inline"
          open={open}
          onOpenChange={onOpenChange}
          tooltip={open ? t('evidence.hide') : t('evidence.show')}
          triggerClassName="py-1"
          title={webSources.route === 'agent' ? t('evidence.foundSoFar') : t('evidence.title', { count })}
        >
          <div
            className={clsx(
              'grid grid-cols-1 gap-2 pb-1 sm:grid-cols-2',
              'max-sm:flex max-sm:snap-x max-sm:snap-mandatory max-sm:overflow-x-auto max-sm:overscroll-x-contain',
            )}
            data-testid="evidence-cards"
          >
            {sources.map((s, i) => (
              <EvidenceCard
                key={s.n}
                source={s}
                index={i}
                cited={citedSet.has(s.n)}
                // Cards fade in as they arrive; a finished turn's are already there.
                animate={!leaving}
                folded={!showAll && i >= EVIDENCE_CARDS_SHOWN}
              />
            ))}
          </div>
          {/* On a wide screen, two cards and then the rest on request, as
              under a step (TurnSources). */}
          {!showAll && count > EVIDENCE_CARDS_SHOWN && (
            <button
              type="button"
              data-testid="evidence-more"
              className="mb-1 rounded-md border border-solid border-line bg-transparent px-1.5 py-0.5 text-xs text-ink-3 hover:text-ink max-sm:hidden"
              onClick={() => setShowAll(true)}
            >
              {t('evidence.more', { count: count - EVIDENCE_CARDS_SHOWN })}
            </button>
          )}
        </Collapsible>
      </div>
    </div>
  );
}

/**
 * The panel for one turn of the chat: on the live turn, and on the finished
 * message for a moment while it folds away. Memoised, and the cited set
 * worked out only when the answer text changes, so finished turns in a long
 * chat skip all of it while another turn streams.
 *
 * @param {{
 *   webSources: WebSources | null | undefined,
 *   searching?: { query: string } | null,
 *   content?: string,
 *   live?: boolean,
 *   justFinished?: boolean,
 * }} props
 */
export const TurnEvidence = memo(function TurnEvidence({ webSources, searching = null, content = '', live = false, justFinished = false }) {
  const cited = useMemo(() => citedSourceNumbers(content, webSources), [content, webSources]);
  if (!live && !justFinished) return null;
  if (!webSources && !searching) return null;
  return <EvidencePanel webSources={webSources} searching={live ? searching : null} cited={cited} leaving={!live} />;
});
