// Scratchpad viewer. Borrowed visual structure from mdb-ai's playground
// panel: tabs across the top group cells by `_scratchpadTabId` (anton's
// `name`); each cell shows description + timing, then its code, output and
// stderr as collapsible sections. Code starts closed, the results open.
//
// Code is syntax-highlighted via prism (CodeBlock component) and uses
// JetBrains Mono for the editor font. Theme follows body[data-theme].

import { useEffect, useMemo, useRef, useState } from 'react';
import clsx from 'clsx';
import Ico from '../Icons';
import { Badge, Button, Tooltip } from '../ui';
import { Collapsible } from '../ui/Collapsible';
import { Modal, ModalBody, ModalHeader, ModalToolbar } from '../ui/Modal';
import { useBreakpoint } from '../../hooks/useBreakpoint';
import { copyText } from '../../lib/clipboard';
import { CodeBlock } from './CodeBlock';
import i18n, { useTranslation } from '../../../lib/i18n';

function fmtMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return i18n.t('duration.milliseconds', { ns: 'chat', ms: Math.round(ms) });
  if (ms < 60_000) return i18n.t('duration.seconds', { ns: 'chat', seconds: (ms / 1000).toFixed(1) });
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return i18n.t('duration.minutesSeconds', { ns: 'chat', minutes: m, seconds: s });
}

function detectLanguage(data, isToolCall) {
  if (isToolCall) return 'json';
  // Anton runs Python in the scratchpad sandbox by default. If the
  // future allows other languages, infer from data.action or similar.
  return 'python';
}

// Synthetic group key for cells that arrived without a
// _scratchpadTabId — usually the LLM emitted the tool call without a
// `name` field (or the JSON was truncated mid-stream and the field
// was lost). Bucketing all of them under one tab keeps the strip
// from fragmenting into a row of one-cell pads, and the per-cell
// `step x/y` counter reflects the position within this single
// group rather than 1/1 over and over.
const UNNAMED_TAB_KEY = '__unnamed__';

// How much of a section shows before its "Show more" button.
const MAX_LINES = 30;

const PRE_CLASS = 'm-0 overflow-x-auto rounded-md border p-3 font-mono text-[12px] leading-snug';

export function ScratchpadModal({ open, onClose, steps = [], focusStepId = null }) {
  const { t } = useTranslation('chat');
  const { isMobile } = useBreakpoint();

  // Group cells by their canonical tab id (anton's `name` field).
  // Trim + validate so the empty string and whitespace-only strings
  // don't silently land in a "" group. Unnamed cells flow into a
  // single UNNAMED_TAB_KEY bucket so we never split one logical
  // pad across multiple tabs.
  const tabs = useMemo(() => {
    const byTab = new Map();
    for (const s of steps) {
      // Include scratchpad cells and generic tool-call cells.
      // Skip reasoning-only steps — they have no inspectable payload.
      if (!s._isScratchpad && !s._isToolCall) continue;
      const raw = s._scratchpadTabId;
      const tabId = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
      const key = tabId || UNNAMED_TAB_KEY;
      if (!byTab.has(key)) {
        // Tool-call tabs are keyed by tool_use_id (an opaque id, not a
        // human name) — show the step's own label (e.g. "test_tool")
        // instead. Scratchpad tabs are keyed by the pad's own name,
        // which IS meant to be shown as-is.
        const displayName = !tabId
          ? t('scratchpad.untitled')
          : (s._isToolCall ? (s.label || tabId) : tabId);
        byTab.set(key, { id: key, name: displayName, cells: [] });
      }
      byTab.get(key).cells.push(s);
    }
    return [...byTab.values()];
  }, [steps, t]);

  const focusTabId = useMemo(() => {
    if (!focusStepId) return tabs[0]?.id;
    const focused = steps.find((s) => s.id === focusStepId);
    if (!focused) return tabs[0]?.id;
    const raw = focused._scratchpadTabId;
    const trimmed = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    const key = trimmed || UNNAMED_TAB_KEY;
    return tabs.find((t) => t.id === key)?.id || tabs[0]?.id;
  }, [focusStepId, steps, tabs]);

  const [activeTabId, setActiveTabId] = useState(focusTabId);
  const [shownFocusTabId, setShownFocusTabId] = useState(focusTabId);
  if (shownFocusTabId !== focusTabId) {
    setShownFocusTabId(focusTabId);
    if (focusTabId) setActiveTabId(focusTabId);
  }

  const activeTab = tabs.find((t) => t.id === activeTabId) || tabs[0];
  // The modal now also opens for pure tool-call activity (no
  // scratchpad cells at all) — "Scratchpad" as a fixed title would be
  // wrong there, so title off whether the active pad is a tool call.
  const activeIsToolCallOnly = !!activeTab && activeTab.cells.every((c) => c._isToolCall);
  const modalTitle = activeIsToolCallOnly ? (activeTab.name || t('scratchpad.toolCall')) : t('scratchpad.title');

  // Esc + backdrop dismissal are handled by <Modal>.

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      width="min(1040px, 94vw)"
      height="82vh"
      // Full window only on a phone. A desktop window narrowed to tablet width
      // still draws the macOS window buttons over its top-left corner, where
      // a full-window header would sit under them.
      fullBleed={isMobile}
      labelledBy="scratchpad-title"
    >
        {/* Per-cell `step x/y` already says the count, so the title
            doesn't repeat it. */}
        <ModalHeader
          id="scratchpad-title"
          leading={<span className="inline-flex self-center text-ink-3">{Ico.code(16)}</span>}
          title={modalTitle}
          onClose={onClose}
        />

        {/* Tab strip — only when more than one pad. Inline styles via
            CSS variables (instead of Tailwind utility classes) so the
            tab chrome inherits the same dark / light theming the rest
            of the modals use; the previous Tailwind `bg-accent/15`
            etc. didn't have dark-mode partners and rendered as too-
            saturated stripes against the navy surface. */}
        {tabs.length > 1 && (
          <ModalToolbar flush style={{ padding: '0 8px', gap: 2, overflowX: 'auto' }}>
            {tabs.map((t) => {
              const active = t.id === activeTabId;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTabId(t.id)}
                  className="relative inline-flex items-center gap-2 shrink-0 py-[10px] px-3 bg-transparent border-0 cursor-pointer font-[family-name:var(--font-display)] text-sm font-medium tracking-[0] [transition:color_var(--dur-hover)_ease]"
                  // Colour is active-state driven; the hover tint only applies to
                  // inactive tabs, so it stays a conditional JS handler rather
                  // than a CSS :hover (which can't see `active`).
                  style={{ color: active ? 'var(--ink)' : 'var(--ink-3)' }}
                  onMouseOver={(e) => {
                    if (!active) e.currentTarget.style.color = 'var(--ink-2)';
                  }}
                  onMouseOut={(e) => {
                    if (!active) e.currentTarget.style.color = 'var(--ink-3)';
                  }}
                >
                  <span className="overflow-hidden text-ellipsis whitespace-nowrap max-w-[180px]" title={t.name}>{t.name}</span>
                  <Badge
                    variant={active ? 'accent' : 'muted'}
                    size="xs"
                    className="min-w-[18px] justify-center tabular-nums"
                  >{t.cells.length}</Badge>
                  {active && (
                    <span aria-hidden className="absolute left-2 right-2 bottom-[-1px] h-[2px] rounded-[1px] bg-accent" />
                  )}
                </button>
              );
            })}
          </ModalToolbar>
        )}

        {/* Cells — vertical stack inside the active pad */}
        <ModalBody padding="0" style={{ WebkitAppRegion: 'no-drag' }}>
          {activeTab?.cells.map((cell, i) => (
            <CellView
              key={cell.id}
              cell={cell}
              index={i + 1}
              total={activeTab.cells.length}
              focused={cell.id === focusStepId}
            />
          ))}
          {(!activeTab || activeTab.cells.length === 0) && (
            <p className="p-8 text-body text-ink-4">{t('scratchpad.noSteps')}</p>
          )}
        </ModalBody>
    </Modal>
  );
}

function CellView({ cell, index, total, focused = false }) {
  const { t } = useTranslation('chat');
  const containerRef = useRef(null);
  const data = cell.data || {};

  // When the modal opens with this cell as the click target,
  // scroll it into view inside the cells column and briefly
  // highlight its left border so the user knows which cell their
  // click landed on. Only fires when `focused` flips true; the
  // highlight auto-clears after ~1.6s.
  const [highlight, setHighlight] = useState(false);
  useEffect(() => {
    if (!focused) return undefined;
    const node = containerRef.current;
    if (!node) return undefined;
    const id = requestAnimationFrame(() => {
      try { node.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      catch { node.scrollIntoView(); }
    });
    setHighlight(true);
    const timer = setTimeout(() => setHighlight(false), 1600);
    return () => { cancelAnimationFrame(id); clearTimeout(timer); };
  }, [focused]);
  const isToolCall = !!cell._isToolCall;
  // The cell's input event (.end) and result event (.result) BOTH
  // carry the source code. Server clips long tool events at 64 KB —
  // for the rare cell that exceeds that, one of the two fields may
  // still hold a parseable copy. Try data.code first (canonical),
  // then result.code (sent with stdout/stderr), then result.input.code.
  // For tool-call cells (anton generic tools), show
  // args as JSON — excluding `one_line_description`, which lives in
  // the same `data` bag but is our own live-progress bookkeeping field
  // (patched in by thought.tool_call.progress), not a real argument.
  // Without excluding it, a tool call with zero real arguments would
  // still show a non-empty "Args" toggle whose JSON is just this
  // internal field, which reads as a fabricated argument.
  const code = isToolCall
    ? (() => {
        const { one_line_description: _omit, ...args } = data;
        return Object.keys(args).length > 0 ? JSON.stringify(args, null, 2) : '';
      })()
    : (data.code || cell.result?.code || cell.result?.input?.code || '');
  const stdout = cell.output || cell.result?.stdout || '';
  const stderr = cell.stderr || cell.result?.stderr || '';
  const reasoningMs =
    cell.executionStartedAt && cell.reasoningStartedAt
      ? cell.executionStartedAt - cell.reasoningStartedAt
      : null;
  // Execution duration: prefer the server-measured value (anton
  // tracks `time.monotonic()` around the runtime call and forwards
  // it as `eta_seconds` on the scratchpad_done progress event). Fall
  // back to the diff between event arrivals — useful only when
  // historical events lacked the duration field, since live arrival
  // diffs are subject to stream / queue jitter.
  const executionMs = (typeof cell.executionDurationMs === 'number'
    && Number.isFinite(cell.executionDurationMs))
    ? cell.executionDurationMs
    : (cell.executionCompletedAt && cell.executionStartedAt
        ? cell.executionCompletedAt - cell.executionStartedAt
        : null);
  const language = detectLanguage(data, isToolCall);
  const packages = !isToolCall && Array.isArray(data.packages) ? data.packages.join(', ') : '';
  let output = stdout;
  let outputIsJson = false;
  if (isToolCall && stdout) {
    try {
      output = JSON.stringify(JSON.parse(stdout), null, 2);
      outputIsJson = true;
    } catch { /* not JSON — render as plain text */ }
  }

  return (
    <div
      ref={containerRef}
      className={clsx(
        'scratchpad-cell',
        'border-b border-line py-5 last:border-b-0',
        // The app root turns text selection off; code and logs must be copyable.
        'select-text',
        // Inset the card 4px so the highlight bar can sit at the
        // exact left edge of the cell when focused. Padding stays
        // consistent in both states.
        'pl-6 pr-6',
        // Subtle accent left-border that fades out — visible cue for
        // "this is the cell you clicked." Transparent border preserves
        // layout so non-focused cells don't shift.
        'border-l-2',
        highlight ? 'border-l-accent bg-surface-2' : 'border-l-transparent',
        'transition-colors duration-[calc(var(--dur-layout)*3.5)]',
      )}
    >
      {/* Two-column grid: step-badge | content. The description, timing
          and sections share the right column's left edge. On mobile it
          collapses to one column (globals.css) so code and output fill
          the width. */}
      <div className="scratchpad-cell-grid grid items-start grid-cols-[auto_1fr] gap-x-3">
        <span className="text-xs tabular-nums text-ink-4 pt-[2px]">
          {t('scratchpad.stepOf', { index, total })}
        </span>

        <div className="min-w-0 flex flex-col gap-1">
          <span className="truncate font-display text-base font-semibold text-ink">
            {data.one_line_description || cell.label || t('scratchpad.untitled')}
          </span>

          {/* Always render reason + exec, even when timing data is
              missing — a "—" placeholder reads as "no data" without
              the meta strip going missing entirely. */}
          {!isToolCall && (
            <div className="flex items-center gap-3 text-xs tabular-nums text-ink-4">
              <span>{t('scratchpad.reason')} <span className="text-ink-3">{fmtMs(reasoningMs) ?? '—'}</span></span>
              <span>{t('scratchpad.exec')} <span className="text-ink-3">{fmtMs(executionMs) ?? '—'}</span></span>
            </div>
          )}
          {isToolCall && executionMs != null && (
            <div className="flex items-center gap-3 text-xs tabular-nums text-ink-4">
              <span>{t('scratchpad.duration')} <span className="text-ink-3">{fmtMs(executionMs) ?? '—'}</span></span>
            </div>
          )}

          {code && (
            <Section
              title={isToolCall ? t('scratchpad.arguments') : t('scratchpad.code')}
              meta={packages && (
                <span className="pointer-events-auto inline-block max-w-[40vw] truncate align-bottom md:max-w-[420px]" title={packages}>
                  {t('scratchpad.packages')} <span className="text-ink-3">{packages}</span>
                </span>
              )}
              copyLabel={isToolCall ? t('scratchpad.copyArguments') : t('scratchpad.copyCode')}
              text={code}
            >
              {(shown) => <HighlightedBlock code={shown} language={language} />}
            </Section>
          )}

          {output && (
            <Section title={t('scratchpad.output')} copyLabel={t('scratchpad.copyOutput')} text={output} defaultOpen>
              {(shown) => (outputIsJson
                ? <HighlightedBlock code={shown} language="json" />
                : <pre className={clsx(PRE_CLASS, 'border-line bg-surface-2 text-ink')}>{shown}</pre>)}
            </Section>
          )}

          {stderr && (
            <Section title={t('scratchpad.stderr')} copyLabel={t('scratchpad.copyStderr')} text={stderr} defaultOpen>
              {(shown) => <pre className={clsx(PRE_CLASS, 'border-red-200 bg-red-50 text-red-700')}>{shown}</pre>}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}

function HighlightedBlock({ code, language }) {
  return (
    <div className="overflow-hidden rounded-md border border-line">
      <CodeBlock code={code} language={language} maxHeight="none" />
    </div>
  );
}

function CopyButton({ label, text }) {
  const { t } = useTranslation('chat');
  const [status, setStatus] = useState('idle');
  useEffect(() => {
    if (status === 'idle') return undefined;
    const timer = setTimeout(() => setStatus('idle'), 1600);
    return () => clearTimeout(timer);
  }, [status]);
  const copied = status === 'copied';
  return (
    <span className="inline-flex items-center gap-1">
      <Tooltip content={copied ? t('scratchpad.copied') : label}>
        <Button
          icon
          size="xxs"
          variant="subtle"
          aria-label={label}
          onClick={async () => setStatus(await copyText(text) ? 'copied' : 'failed')}
        >
          {copied ? Ico.check(12) : Ico.copy(12)}
        </Button>
      </Tooltip>
      <span role="status" className={status === 'failed' ? 'text-danger' : 'sr-only'}>
        {copied && t('scratchpad.copied')}
        {status === 'failed' && t('scratchpad.copyFailed')}
      </span>
    </span>
  );
}

// A collapsible section that first shows MAX_LINES lines of `text`. The text
// is cut, not clipped with a max-height: none of these blocks wrap lines, so
// the cut is exact in every font and nothing hidden can be scrolled to. The
// copy button always takes the whole text, closed or cut.
function Section({ title, meta, copyLabel, text, defaultOpen = false, children }) {
  const { t } = useTranslation('chat');
  const [expanded, setExpanded] = useState(false);
  const full = String(text).trimEnd();
  const lines = full.split('\n');
  const capped = lines.length > MAX_LINES;
  const shown = capped && !expanded ? lines.slice(0, MAX_LINES).join('\n') : full;
  const toggle = (e) => {
    const button = e.currentTarget;
    setExpanded(!expanded);
    // Cutting a long text back leaves the scroll position far below this
    // section, so bring the button back into view.
    if (expanded) requestAnimationFrame(() => button.scrollIntoView?.({ block: 'nearest' }));
  };
  return (
    <Collapsible
      variant="compact"
      className="mt-2"
      triggerClassName="px-0"
      title={title}
      aside={<CopyButton label={copyLabel} text={full} />}
      meta={meta || null}
      defaultOpen={defaultOpen}
    >
      {children(shown)}
      {capped && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={toggle}
          className="mt-2 block scroll-mt-40 cursor-pointer border-0 bg-transparent p-0 font-body text-sm font-medium text-ink-3 hover:text-ink"
        >
          {expanded ? t('scratchpad.showLess') : t('scratchpad.showMore')}
        </button>
      )}
    </Collapsible>
  );
}
