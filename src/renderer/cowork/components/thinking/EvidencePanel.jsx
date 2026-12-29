// The web search a turn's answer rests on, shown as evidence above the
// answer (ENG-6076): short quoted passages from real pages, each a card.
//
// It is the same fold as the thinking block ("Worked for 3m ⌄", the inline
// Collapsible), so it opens and closes the same way:
//
//   while the answer is written  →  Evidence · 5 sources  ⌃     (open)
//                                   cards fade in one after another; a card
//                                   gets a dot and "cited" as soon as the
//                                   answer cites it as [n]
//   the agent took the turn      →  Found so far  ⌃              (open while
//                                   the agent works)
//   about 1 s after the answer   →  ◉◉◉ Evidence · 2 cited of 5  280ms  ⌄
//   is done (or, on an agent        (folded; cards never cited fade and
//   turn, once its final answer     sort last)
//   starts)
//
// Before the sources arrive, a server that searches after routing the turn
// sends a searching step, shown as one line: Searching the web for "…"….
//
// A click opens or closes it, and the last choice is kept on this device: a
// person who leaves it open gets it open next time, and one who closed it
// sees it fold at once when the answer is done. Folding keeps the answer
// where it is on screen.
//
// The live turn and the finished message are two rows, so two panels: what
// the person chose, and whether it has folded, are kept per turn (keyed by
// the turn's sources object, which both rows share), so the swap neither
// reopens a panel they closed nor unfolds one that folded.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import { Collapsible } from '../ui';
import Ico from '../Icons';
import { openMarkdownHref } from '../markdown/markdownLinks';
import { citedSourceNumbers } from '../../lib/webSources';
import { formatExactDuration } from '../../lib/duration';
import { localDate } from '../../lib/formatTime';
import { useTranslation } from '../../../lib/i18n';

/** @typedef {import('../../lib/webSources').WebSources} WebSources */
/** @typedef {import('../../lib/webSources').WebSource} WebSource */

/* '1' open, '0' closed, nothing before the person's first choice. */
export const EVIDENCE_OPEN_KEY = 'cowork.evidence.open';

/** How long after the answer is done the panel folds. */
export const EVIDENCE_FOLD_DELAY_MS = 1000;

/* How long the fold animates, with room to spare: the answer is held in place
   on screen for that long. */
const FOLD_ANCHOR_MS = 600;

/** The saved choice: true (open), false (closed), or null before any. */
export function readEvidenceOpen(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(EVIDENCE_OPEN_KEY);
    return saved === '1' ? true : saved === '0' ? false : null;
  } catch {
    return null;
  }
}

export function writeEvidenceOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(EVIDENCE_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Storage blocked: the choice lasts this visit.
  }
}

/**
 * Where the panel is in its life:
 *   'open'     the answer is being written: the evidence is what to read
 *   'folding'  it is done (or the agent's final answer started): fold soon
 *   'folded'   an earlier turn, or a reload: start folded
 *
 * An agent turn's answer can turn back into narration when a tool starts
 * after it; its phase then goes back to 'open', and so does the panel.
 *
 * @param {{ live: boolean, answering: boolean, justFinished: boolean, route: 'direct' | 'agent' }} turn
 */
export function evidencePhase({ live, answering, justFinished, route }) {
  if (live) return route === 'agent' && answering ? 'folding' : 'open';
  // A turn that just finished on screen folds in front of the reader (one
  // that already folded stays folded: see turnMemory).
  return justFinished ? 'folding' : 'folded';
}

/* Per turn, keyed by its sources object (the same object on the live row
   and the finished message): the person's own open or close, and whether
   the panel has folded by itself. */
const turnMemory = new WeakMap();
function rememberTurn(webSources, patch) {
  if (webSources && typeof webSources === 'object') turnMemory.set(webSources, { ...turnMemory.get(webSources), ...patch });
}

/** The nearest ancestor that scrolls, or null. */
function scrollParent(node) {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el;
  }
  return null;
}

/* While the panel folds, scroll by however much it shrank, so the answer
   under it stays where the reader has it. */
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

/** Up to three icons, tightly overlapping, for the folded line: the cited
 *  sources' first, else the first three. */
function IconStack({ sources, cited }) {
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

/** @param {{ source: WebSource, cited: boolean, faded: boolean, index: number, animate: boolean }} props */
function EvidenceCard({ source, cited, faded, index, animate }) {
  const { t } = useTranslation('chat');
  const date = sourceDate(source.publishedDate);
  const body = source.quote || source.title;
  return (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="evidence-card"
      data-cited={cited ? '' : undefined}
      onClick={(e) => {
        e.preventDefault();
        openMarkdownHref(source.url);
      }}
      className={clsx(
        'group/card flex min-w-0 flex-col gap-1 rounded-lg border border-solid px-3 py-2 text-left no-underline',
        'bg-[color-mix(in_srgb,var(--ink)_2.5%,var(--surface))]',
        '[transition:opacity_var(--dur-layout)_ease,border-color_var(--dur-hover)_ease]',
        'hover:border-[var(--line-2)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        'max-sm:w-[80%] max-sm:flex-none max-sm:snap-start',
        cited ? 'border-[color-mix(in_srgb,var(--accent)_35%,var(--line))]' : 'border-line',
        faded && 'opacity-55 hover:opacity-100',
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
    </a>
  );
}

/**
 * @param {{
 *   webSources: WebSources | null | undefined,
 *   cited?: number[],
 *   phase?: 'open' | 'folding' | 'folded',
 *   complete?: boolean,
 * }} props
 */
export function EvidencePanel({ webSources, cited = [], phase = 'open', complete = false, searching = null }) {
  const { t } = useTranslation('chat');
  const rootRef = useRef(null);
  const [remembered] = useState(readEvidenceOpen);
  const carried = webSources ? turnMemory.get(webSources) : undefined;
  const [chosen, setChosen] = useState(() => carried?.chosen ?? null);
  // Folded from the start: an older turn, a turn whose live panel already
  // folded, or a finished answer for someone who last closed the panel.
  const [autoFolded, setAutoFolded] = useState(
    () => phase === 'folded' || carried?.folded === true || (phase === 'folding' && remembered === false),
  );
  // The agent's answer went back to narration: unfold with it.
  const [lastPhase, setLastPhase] = useState(phase);
  if (phase !== lastPhase) {
    setLastPhase(phase);
    if (phase === 'open' && autoFolded) setAutoFolded(false);
  }
  useEffect(() => {
    if (phase !== 'folding' || autoFolded) return undefined;
    const id = setTimeout(() => setAutoFolded(true), EVIDENCE_FOLD_DELAY_MS);
    return () => clearTimeout(id);
  }, [phase, autoFolded]);
  useEffect(() => { rememberTurn(webSources, { folded: autoFolded }); }, [webSources, autoFolded]);
  const folded = autoFolded || phase === 'folded';
  // Someone who left it open last time keeps it open.
  const open = chosen ?? (remembered === true || !folded);
  useAnchoredFold(rootRef, open);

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

  const citedSet = new Set(cited);
  // Once the answer is done, what it cited comes first and the rest fade.
  const ordered = complete
    ? [...sources].sort((a, b) => Number(citedSet.has(b.n)) - Number(citedSet.has(a.n)) || a.n - b.n)
    : sources;
  const count = sources.length;
  const citedCount = sources.filter((s) => citedSet.has(s.n)).length;
  const duration = webSources.searchMs != null ? formatExactDuration(webSources.searchMs) : null;

  const onOpenChange = (next) => {
    setChosen(next);
    rememberTurn(webSources, { chosen: next });
    writeEvidenceOpen(next);
  };

  const title = open
    ? (webSources.route === 'agent' ? t('evidence.foundSoFar') : t('evidence.title', { count }))
    : (
      <span className="inline-flex min-w-0 items-center gap-2">
        <IconStack sources={sources} cited={citedSet} />
        <span className="min-w-0 truncate">
          {citedCount > 0 ? t('evidence.citedOf', { cited: citedCount, count }) : t('evidence.title', { count })}
        </span>
      </span>
    );

  return (
    <div ref={rootRef} className="[overflow-anchor:none]" data-testid="evidence-panel" data-open={open ? '' : undefined}>
      <Collapsible
        variant="inline"
        open={open}
        onOpenChange={onOpenChange}
        tooltip={open ? t('evidence.hide') : t('evidence.show')}
        triggerClassName="py-1"
        title={title}
        meta={!open && duration ? duration : null}
      >
        <div
          className={clsx(
            'grid grid-cols-1 gap-2 pb-1 sm:grid-cols-2',
            'max-sm:flex max-sm:snap-x max-sm:snap-mandatory max-sm:overflow-x-auto max-sm:overscroll-x-contain',
          )}
          data-testid="evidence-cards"
        >
          {ordered.map((s, i) => (
            <EvidenceCard
              key={s.n}
              source={s}
              index={i}
              cited={citedSet.has(s.n)}
              faded={complete && !citedSet.has(s.n) && citedCount > 0}
              // Cards fade in as they arrive; a finished turn's are already there.
              animate={!complete}
            />
          ))}
        </div>
      </Collapsible>
    </div>
  );
}

/**
 * The panel for one turn of the chat. Memoised, and the cited set worked out
 * only when the answer text changes, so finished turns in a long chat skip
 * all of it while another turn streams.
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
  if (!webSources && !searching) return null;
  return (
    <EvidencePanel
      webSources={webSources}
      searching={searching}
      cited={cited}
      phase={evidencePhase({ live, answering: !!content, justFinished, route: webSources?.route || 'direct' })}
      complete={!live}
    />
  );
});
