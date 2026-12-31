// The sources a turn rests on, in the order the turn reads (ENG-6076):
//
//   steps   each step that searched the web lists what it found under its
//           row, as small quote cards (two, then "+N"); the folded steps line
//           reads "Worked for 41s · 8 sources"
//   answer
//   footer  one line after the answer: the cited sources' icons and
//           "Sources · 2 cited · 6 more". Opened, it lists the cited sources,
//           numbered, then "Also consulted".
//
// The footer is below the answer, so opening it only grows the page
// downward. Whether it is open is kept on this device, like the panel.

import { createContext, memo, useContext, useMemo, useState } from 'react';
import clsx from 'clsx';
import { Collapsible } from '../ui';
import { IconStack, SourceAnchor, SourceFavicon } from './EvidencePanel';
import { allTurnSources, citedTurnSources, citesWithChips, sourcesForStep } from '../../lib/webSources';
import { useTranslation } from '../../../lib/i18n';

/** @typedef {import('../../lib/webSources').WebSource} WebSource */
/** @typedef {import('../../lib/webSources').WebSources} WebSources */
/** @typedef {import('../../lib/webSources').StepSources} StepSources */

/* The localStorage entry holding whether the Sources footer is open: '1'
   open, '0' closed, nothing before the person's first choice. A storage
   name, not a secret. It keeps the name it had when the evidence panel held
   this choice, so a saved choice carries over. */
export const SOURCES_FOOTER_OPEN_STORAGE_NAME = 'cowork.evidence.open';

/** The saved choice: true (open), false (closed), or null before any. */
export function readSourcesFooterOpen(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(SOURCES_FOOTER_OPEN_STORAGE_NAME);
    return saved === '1' ? true : saved === '0' ? false : null;
  } catch {
    return null;
  }
}

export function writeSourcesFooterOpen(open, storage = globalThis.localStorage) {
  try {
    storage?.setItem(SOURCES_FOOTER_OPEN_STORAGE_NAME, open ? '1' : '0');
  } catch {
    // Storage blocked: the choice lasts this visit.
  }
}

/** How many of a step's cards show before "+N". */
const STEP_CARDS_SHOWN = 2;

/**
 * The turn's sources for its steps list: which step found which, how many
 * there are in all, and whether the turn is live (new cards fade in).
 * @type {import('react').Context<{ stepSources: StepSources | null, total: number, live: boolean }>}
 */
const TurnSourcesContext = createContext({ stepSources: null, total: 0, live: false });

/** @param {{ webSources?: WebSources | null, stepSources?: StepSources | null, live?: boolean, children: import('react').ReactNode }} props */
export function TurnSourcesProvider({ webSources = null, stepSources = null, live = false, children }) {
  const value = useMemo(
    () => ({ stepSources, total: allTurnSources(webSources, stepSources).length, live }),
    [webSources, stepSources, live],
  );
  return <TurnSourcesContext.Provider value={value}>{children}</TurnSourcesContext.Provider>;
}

/** The turn's sources as the steps list reads them. */
export function useTurnSources() {
  return useContext(TurnSourcesContext);
}

/** @param {{ source: WebSource, animate: boolean, index: number }} props */
function StepSourceCard({ source, animate, index }) {
  const { t } = useTranslation('chat');
  return (
    <SourceAnchor
      url={source.url}
      data-testid="step-source-card"
      className={clsx(
        'flex min-w-0 max-w-full flex-col gap-0.5 rounded-md border border-solid border-line px-2 py-1.5 text-left no-underline sm:max-w-[260px]',
        'bg-[color-mix(in_srgb,var(--ink)_2.5%,var(--surface))] hover:border-[var(--line-2)]',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        animate && 'opacity-0 [animation:fadein-up_var(--dur-layout)_var(--ease-out)_var(--stagger)_both]',
      )}
      style={animate ? { '--stagger': `calc(${index * 2} * var(--dur-stagger))` } : undefined}
    >
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-ink-3">
        <SourceFavicon icon={source.icon} size={12} />
        <span className="min-w-0 truncate">{source.site}</span>
      </span>
      {(source.quote || source.title) && (
        <span className="line-clamp-2 text-xs leading-snug text-ink-2">
          {source.quote ? t('evidence.quote', { quote: source.quote }) : source.title}
        </span>
      )}
    </SourceAnchor>
  );
}

/**
 * The sources one step found, under its row in the steps list: on the
 * step's rail, two cards and then a "+N" chip that shows the rest.
 *
 * @param {{ step: object, last?: boolean }} props
 */
export function StepSourceCards({ step, last = false }) {
  const { t } = useTranslation('chat');
  const { stepSources, live } = useTurnSources();
  const [expanded, setExpanded] = useState(false);
  const sources = useMemo(() => sourcesForStep(stepSources, step), [stepSources, step]);
  if (sources.length === 0) return null;
  const shown = expanded ? sources : sources.slice(0, STEP_CARDS_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <div className="flex gap-1.5" data-testid="step-sources">
      <div className="flex w-4 flex-none flex-col items-center">
        <div className={clsx('w-px flex-1', last ? 'bg-transparent' : 'bg-line-2')} />
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-start gap-1.5 px-1 pb-1.5">
        {shown.map((src, i) => <StepSourceCard key={src.n} source={src} index={i} animate={live} />)}
        {hidden > 0 && (
          <button
            type="button"
            className="self-center rounded-md border border-solid border-line bg-transparent px-1.5 py-0.5 text-xs text-ink-3 hover:text-ink"
            onClick={() => setExpanded(true)}
          >
            {t('sources.stepMore', { count: hidden })}
          </button>
        )}
      </div>
    </div>
  );
}

/** One cited source in the opened footer: its number, icon, site, title and a line of its quote. */
function CitedRow({ source, number }) {
  return (
    <li>
      <SourceAnchor
        url={source.url}
        data-testid="footer-cited"
        data-source-n={source.n}
        className="flex min-w-0 gap-2 rounded-md px-1 py-1 text-left no-underline hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <span className="w-5 flex-none text-right text-xs tabular-nums leading-relaxed text-ink-4">{number}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5 text-sm">
            <SourceFavicon icon={source.icon} />
            <span className="flex-none text-ink-3">{source.site}</span>
            {source.title && <span className="min-w-0 truncate text-ink">{source.title}</span>}
          </span>
          {source.quote && <span className="truncate text-xs text-ink-3">{source.quote}</span>}
        </span>
      </SourceAnchor>
    </li>
  );
}

/** One source the answer didn't cite: icon, site and title on one line. */
function ConsultedRow({ source }) {
  return (
    <li>
      <SourceAnchor
        url={source.url}
        data-testid="footer-consulted"
        data-source-n={source.n}
        className="flex min-w-0 items-center gap-1.5 rounded-md px-1 py-0.5 text-left text-sm no-underline hover:bg-surface-2/60 focus-visible:outline-2 focus-visible:outline-accent"
      >
        <SourceFavicon icon={source.icon} />
        <span className="flex-none text-ink-3">{source.site}</span>
        {source.title && <span className="min-w-0 truncate text-ink-2">{source.title}</span>}
      </SourceAnchor>
    </li>
  );
}

/**
 * The footer after a finished answer that rests on web sources. Memoised:
 * a long chat's finished turns skip it while another turn streams.
 *
 * @param {{ webSources?: WebSources | null, stepSources?: StepSources | null, content?: string }} props
 */
export const SourcesFooter = memo(function SourcesFooter({ webSources = null, stepSources = null, content = '' }) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(() => readSourcesFooterOpen() === true);
  const sources = useMemo(() => allTurnSources(webSources, stepSources), [webSources, stepSources]);
  const cited = useMemo(() => citedTurnSources(content, webSources, stepSources), [content, webSources, stepSources]);
  if (sources.length === 0) return null;
  // A direct answer's list keeps each source's n, the number on its [n]
  // chips. An agent's answer has no chips: its list counts 1, 2, … in the
  // order the sources were first cited.
  const chips = citesWithChips(webSources, stepSources);
  const byN = new Map(sources.map((src) => [src.n, src]));
  const citedSources = chips
    ? sources.filter((src) => cited.has(src.n))
    : [...cited].map((n) => byN.get(n)).filter(Boolean);
  const consulted = sources.filter((src) => !cited.has(src.n));
  const summary = citedSources.length === 0
    ? t('sources.summaryNone', { count: sources.length })
    : consulted.length === 0
      ? t('sources.summaryCited', { cited: citedSources.length })
      : t('sources.summary', { cited: citedSources.length, more: consulted.length });

  const onOpenChange = (next) => {
    setOpen(next);
    writeSourcesFooterOpen(next);
  };

  return (
    <div data-testid="sources-footer" data-open={open ? '' : undefined}>
      <Collapsible
        variant="inline"
        open={open}
        onOpenChange={onOpenChange}
        tooltip={open ? t('sources.hide') : t('sources.show')}
        triggerClassName="py-1"
        title={(
          <span className="inline-flex min-w-0 items-center gap-2">
            <IconStack sources={sources} cited={cited} />
            <span className="min-w-0 truncate">{summary}</span>
          </span>
        )}
      >
        <div className="flex flex-col gap-2 pb-1">
          {citedSources.length > 0 && (
            <ol className="m-0 list-none p-0">
              {citedSources.map((src, i) => <CitedRow key={src.n} source={src} number={chips ? src.n : i + 1} />)}
            </ol>
          )}
          {consulted.length > 0 && (
            <div>
              {/* Lined up with the cited rows' text, past their numbers. */}
              {citedSources.length > 0 && <div className="section-label pb-0.5 pl-8 pr-1">{t('sources.alsoConsulted')}</div>}
              <ul className={clsx('m-0 list-none p-0', citedSources.length > 0 && 'pl-8')}>
                {consulted.map((src) => <ConsultedRow key={src.n} source={src} />)}
              </ul>
            </div>
          )}
        </div>
      </Collapsible>
    </div>
  );
});
