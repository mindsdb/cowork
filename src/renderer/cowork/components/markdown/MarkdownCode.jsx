// react-markdown `code` slot replacement. Adapted from mdb-ai/MarkdownCode.
// Behaviours:
//   - ```chartjs <full Chart.js config> → render the chart inline (parsed
//                                        as JSON and capped, never eval'd)
//   - ```mermaid <diagram source>       → render the diagram inline
//   - ```chart  <intent JSON>          → not supported yet (no compile
//                                        endpoint in our backend),
//                                        shows error placeholder.
//   - everything else                  → plain <code> with our token style

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChartBlock, ChartLoadingState, ChartErrorState } from './ChartStates';
import { MessageChart } from './MessageChart';
import { MessageMermaid } from './MessageMermaid';
import { parseChartConfig, parseChartIntent, validateMermaidSource } from './utils';
import { highlightCode } from './hljs';
import Ico from '../Icons';
import { Alert } from '../ui';
import { patchForm, setForm, getForm } from '../datavault/formStore';
import { parseFormSpec } from '../datavault/parseFormSpec';
import i18n, { useTranslation } from '../../../lib/i18n';

/* A code block's scrolling body. With `overflowCue`, a line wider than the
   block gets a fade on the right edge (gone once scrolled to the end) and a
   line under the code saying the block scrolls: an overlay scrollbar shows
   nothing until the user scrolls, so the tail of a long line can go unseen.
   Measured on mount, when the code changes, on scroll, and on resize. */
function CodeBlockPre({ overflowCue, source, children }) {
  const { t } = useTranslation('chat');
  const preRef = useRef(null);
  const [overflow, setOverflow] = useState({ wide: false, atEnd: true });
  useEffect(() => {
    const pre = preRef.current;
    if (!overflowCue || !pre) return undefined;
    const measure = () => {
      const wide = pre.scrollWidth > pre.clientWidth;
      const atEnd = pre.scrollLeft + pre.clientWidth >= pre.scrollWidth - 1;
      setOverflow((prev) => (prev.wide === wide && prev.atEnd === atEnd ? prev : { wide, atEnd }));
    };
    measure();
    pre.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(pre);
    return () => {
      pre.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [overflowCue, source]);

  const pre = <pre ref={preRef} className="anton-code-block-pre">{children}</pre>;
  if (!overflowCue) return pre;
  return (
    <>
      <div className="anton-code-block-scroll">
        {pre}
        {overflow.wide && !overflow.atEnd ? <div className="anton-code-block-fade" aria-hidden="true" /> : null}
      </div>
      {overflow.wide ? (
        <div className="anton-code-block-overflow-note">{t('markdown.scrollSideways')}</div>
      ) : null}
    </>
  );
}

/* The ordinary fenced block — Claude-style card with a language header, a
   Copy button (handled by a delegated listener in MarkdownContent), and a
   syntax-highlighted body. Also what a chart or diagram block shows under
   "Show source". */
function CodeBlockCard({ highlighted, raw, overflowCue = false, dataLine }) {
  const { t } = useTranslation('chat');
  // No-language fences render via the plaintext fallback; suppress the
  // label so the header reads as a bare Copy affordance instead of a
  // noisy "plaintext" tag. The accessible Copy label is generalised
  // for the same reason.
  const isPlaintext = highlighted.language === 'plaintext';
  return (
    <div className="anton-code-block" data-language={highlighted.language} data-line={dataLine}>
      <div className="anton-code-block-header">
        <span className="anton-code-block-lang">{isPlaintext ? '' : highlighted.language}</span>
        <button
          type="button"
          className="anton-code-block-copy"
          data-copy-code=""
          aria-label={isPlaintext ? t('markdown.copyCode') : t('markdown.copyLanguageCode', { language: highlighted.language })}
        >
          <span className="anton-code-block-copy-icon anton-code-block-copy-icon--idle" aria-hidden="true">
            {Ico.copy(12)}
          </span>
          <span className="anton-code-block-copy-icon anton-code-block-copy-icon--done" aria-hidden="true">
            {Ico.check(12)}
          </span>
          {/* aria-live="polite" so screen readers announce the Copy →
              Copied → Copy transition without interrupting whatever
              they were reading. The delegated click listener in
              MarkdownContent mutates this span's textContent, which
              is what the live region picks up. */}
          <span className="anton-code-block-copy-label" aria-live="polite">{t('markdown.copy')}</span>
        </button>
      </div>
      <CodeBlockPre overflowCue={overflowCue} source={raw}>
        <code
          className={`hljs language-${highlighted.language}`}
          data-source={raw}
          dangerouslySetInnerHTML={{ __html: highlighted.html }}
        />
      </CodeBlockPre>
    </div>
  );
}

/* A chart/diagram fence's source as the ordinary code block, highlighted
   only once someone asks to see it. */
function FenceSource({ text, lang }) {
  const raw = text.replace(/\n$/, '');
  const highlighted = useMemo(() => highlightCode(raw, lang), [raw, lang]);
  return <CodeBlockCard highlighted={highlighted} raw={raw} />;
}

export function MarkdownCode(props) {
  const { t } = useTranslation('chat');
  const lang = props?.className?.replace('language-', '') || '';
  const text = String(props?.children ?? '');
  const isBlock = props?.block === true;
  const complete = props?.complete !== false; // assume complete unless told otherwise
  const conversationId = props?.conversationId || null;
  // Capability flags. Assistant turns leave these defaulted to true so
  // existing behavior (forms, charts, parse-error pointers) is
  // unchanged. User turns pass `false` so a typed ```data-vault-form
  // / ```chart / ```chartjs fence falls through to the ordinary code
  // block branch and never triggers a side-effect renderer.
  const enableForms = props?.enableForms !== false;
  const enableCharts = props?.enableCharts !== false;
  // Off by default: an answer's code block scrolls with no cue, while a card
  // asking the user to approve something marks a line it can't show whole.
  const overflowCue = props?.overflowCue === true;
  // Track whether this block was already complete when first mounted.
  // Historical messages mount with complete=true immediately; live
  // streams mount with complete=false and flip to true when the chunk
  // finishes. We skip form-store side-effects for historical replays
  // so navigating back to a chat doesn't re-trigger success modals.
  const wasCompleteOnMount = useRef(complete);
  const isHistorical = wasCompleteOnMount.current;

  // ── ALL HOOKS FIRST ───────────────────────────────────────────────
  // Critical: every useMemo/useEffect must run on every render of
  // this component instance, in the same order. The earlier version
  // had `useMemo(formSpec)` + `useEffect` followed by an early return
  // for `data-vault-form`, which meant `useMemo(chartIntent)` below
  // ran on some renders and not others — that's a rules-of-hooks
  // violation that React surfaces as a max-update-depth crash.
  //
  // We compute every memo up front, then branch on lang for the
  // actual return. Each branch's logic is otherwise unchanged.

  // Both `data-vault-form` (full spec) and `data-vault-form-patch`
  // (partial update) parse the same way — just a JSON object. The
  // difference is in how the form store consumes them: setForm
  // replaces, patchForm merges.
  const isFormLang = enableForms && (lang === 'data-vault-form' || lang === 'data-vault-form-patch');
  const parseAttempt = useMemo(() => {
    if (!isFormLang) return { spec: null, error: null };
    if (!complete) return { spec: null, error: null };
    return parseFormSpec(text);
  }, [isFormLang, text, complete]);
  const formSpec = parseAttempt.spec;
  const parseError = parseAttempt.error;

  const chartIntent = useMemo(() => {
    if (enableCharts && lang === 'chart' && text) return parseChartIntent(text);
    return null;
  }, [enableCharts, lang, text]);

  // ```chartjs / ```mermaid bodies are parsed and capped only once the
  // fence is complete: a half-streamed body is never valid and is shown
  // as the loading state instead.
  const drawable = useMemo(() => {
    if (!enableCharts || !complete) return null;
    if (lang === 'chartjs') return parseChartConfig(text);
    if (lang === 'mermaid') return validateMermaidSource(text);
    return null;
  }, [enableCharts, complete, lang, text]);

  // Highlighted output for ordinary fenced blocks. We skip the special
  // langs (chartjs/chart/data-vault-form*) so we don't pay the hljs
  // cost on blocks that have their own renderer. Computed unconditionally
  // (i.e. always returning `null` for the special branches) keeps the
  // hook count stable across renders, in line with the comment above
  // about rules-of-hooks discipline. When charts/forms are disabled the
  // special langs flow through here so they render as plain highlighted
  // code blocks (and `lang` is preserved as a header label).
  const highlighted = useMemo(() => {
    const isChartLang = lang === 'chart' || lang === 'chartjs' || lang === 'mermaid';
    const isSpecial = isFormLang || (enableCharts && isChartLang);

    if (isSpecial) return null;

    // Inline code has no language and is not inside a <pre>, so it should
    // remain inline. Fenced/indented code without a language is marked by
    // MarkdownContent's pre override as `block: true` and should render as
    // a full plaintext code block.
    if (!lang && !isBlock) return null;

    // Strip a single trailing newline left by remark — keeps Copy output
    // clean and avoids a phantom blank line at the bottom of the block.
    return highlightCode(text.replace(/\n$/, ''), lang || 'plaintext');
  }, [lang, isBlock, isFormLang, enableCharts, text]);

  useEffect(() => {
    if (!isFormLang || !conversationId || !complete) return;
    // Skip form-store side-effects for historical messages. When the
    // user navigates back to a chat, every completed message re-mounts
    // with complete=true from the start. Without this guard, all
    // data-vault-form / data-vault-form-patch blocks replay into the
    // store — causing dismissed success modals to reappear.
    if (isHistorical) return;
    if (formSpec) {
      // Patch dialect merges into the existing form (preserves the
      // user's typed values + only changes the bits Anton specified);
      // the full dialect replaces.
      if (lang === 'data-vault-form-patch') {
        patchForm(conversationId, formSpec);
      } else {
        setForm(conversationId, formSpec);
      }
      return;
    }
    if (parseError) {
      // Push a synthetic "parse error" spec into the form store so
      // the side panel surfaces a retry affordance instead of just
      // a dead inline error. The user clicks "Ask Anton to retry"
      // → DataVaultFormPanel dispatches a recovery message.
      setForm(conversationId, {
        form_id: 'fm_parse_error',
        title: i18n.t('markdown.form.parseErrorTitle', { ns: 'chat' }),
        subtitle: i18n.t('markdown.form.parseErrorSubtitle', { ns: 'chat' }),
        logo: 'database',
        logo_color: 'var(--danger)',
        fields: [],
        form_error: parseError,
        actions: [
          { id: 'retry', label: i18n.t('markdown.form.askRetry', { ns: 'chat' }), kind: 'primary' },
          { id: 'dismiss', label: i18n.t('markdown.form.dismiss', { ns: 'chat' }), kind: 'cancel' },
        ],
        // Carry the raw text so the panel can offer a "show raw" peek.
        _raw: text.length > 1000 ? text.slice(0, 1000) + '\n…' : text,
        _is_error: true,
      });
    }
  }, [isFormLang, lang, complete, formSpec, parseError, conversationId, text, isHistorical]);

  // ── BRANCHES (no more hooks past this point) ──────────────────────

  if (isFormLang) {
    const isPatch = lang === 'data-vault-form-patch';
    // Patches are pure side-channel updates (status_text changes,
    // success/failure flips, field merges). The form panel reflects
    // them live via the formStore subscription in the useEffect
    // above — surfacing them in chat too would just produce a stack
    // of "Form updated…" noise as the probe streams. So patches
    // render NOTHING in chat. Full `data-vault-form` blocks (initial
    // form appearance) still get a one-time pointer card.
    if (isPatch) return null;
    if (!complete) {
      return (
        <div style={{
          margin: '8px 0',
          padding: '10px 12px',
          borderRadius: 8,
          background: 'var(--surface-2)',
          border: '1px dashed var(--line-2)',
          color: 'var(--ink-4)',
          fontFamily: 'var(--font-body)', fontSize: 12.5,
          display: 'inline-flex', alignItems: 'center', gap: 8,
        }}>
          <span style={{ display: 'inline-flex', color: 'var(--accent)' }}>{Ico.database(14)}</span>
          {t('markdown.form.preparing')}
        </div>
      );
    }
    if (!formSpec) {
      return (
        <Alert variant="danger" title={t('markdown.form.specDidNotParse')} className="my-2">
          {parseError && (
            <span style={{ display: 'block', fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--ink-3)', marginTop: 4 }}>
              {parseError}
            </span>
          )}
          <span style={{ display: 'block', fontSize: 11.5, color: 'var(--ink-3)', marginTop: 4 }}>
            {t('markdown.form.useSidePanel')}
          </span>
        </Alert>
      );
    }
    // The card is clickable: clicking re-opens the side panel when it's
    // been closed (mirrors ConnectIntroBubble for the picker path). No-op
    // when a form is already active for this conversation — the panel is
    // showing, and re-publishing the original spec would clobber any
    // in-progress input. Gated at click time via getForm() so we don't
    // need to subscribe to the store from inside the markdown renderer.
    const reopenPanel = () => {
      if (!conversationId || !formSpec) return;
      if (getForm(conversationId)) return; // already open
      setForm(conversationId, formSpec);
    };
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={reopenPanel}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); reopenPanel(); } }}
        title={t('markdown.form.openInSidePanel')}
        style={{
          margin: '8px 0',
          padding: '10px 12px',
          borderRadius: 8,
          background: 'color-mix(in srgb, var(--accent) 8%, var(--surface))',
          border: '1px solid color-mix(in srgb, var(--accent) 30%, transparent)',
          color: 'var(--ink-2)',
          fontFamily: 'var(--font-body)', fontSize: 12.5,
          display: 'inline-flex', alignItems: 'center', gap: 8,
          cursor: 'pointer',
        }}
      >
        <span style={{ display: 'inline-flex', color: 'var(--accent)' }}>{Ico.database(14)}</span>
        <span>
          <strong style={{ color: 'var(--ink)' }}>{formSpec.title || t('markdown.form.form')}</strong>
          {t('markdown.form.fillItOut')}
        </span>
      </div>
    );
  }

  // Intent format — needs a server endpoint to compile JSON into a real
  // Chart.js config. We don't have that yet, so surface a clear message.
  // Gated on `enableCharts`; when disabled (user turns), fall through to
  // the ordinary highlighted code block below.
  if (enableCharts && lang === 'chart') {
    if (!complete) return <ChartLoadingState />;
    if (!chartIntent || chartIntent.error) {
      return <ChartErrorState error={chartIntent?.error || t('markdown.chart.invalidSpec')} />;
    }
    return (
      <ChartErrorState error={t('markdown.chart.intentUnsupported')} />
    );
  }

  // Legacy / direct chartjs format — full Chart.js config in the block.
  // Both draw in the same block frame: actions in the code-block header,
  // the loading state (at the chart's height) while the fence streams, the
  // error state when it doesn't parse or is over a cap, and the fence's
  // source on demand.
  if (enableCharts && (lang === 'chartjs' || lang === 'mermaid')) {
    let body;
    if (!complete || !drawable) body = <ChartLoadingState />;
    else if (drawable.error) body = <ChartErrorState error={drawable.error} />;
    else if (lang === 'chartjs') body = <MessageChart config={drawable.config} />;
    else body = <MessageMermaid source={drawable.source} />;
    return (
      <ChartBlock
        kind={lang}
        label={lang === 'chartjs' ? t('markdown.chart.chartLabel') : t('markdown.chart.diagramLabel')}
        source={<FenceSource text={text} lang={lang === 'chartjs' ? 'json' : 'plaintext'} />}
      >
        {body}
      </ChartBlock>
    );
  }

  // Ordinary fenced block — Claude-style card with a language header,
  // a Copy button (handled by a delegated listener in MarkdownContent),
  // and a syntax-highlighted body. MarkdownContent strips the outer
  // <pre> for fenced children so the <div> wrapper stays valid HTML.
  if ((lang || isBlock) && highlighted) {
    return <CodeBlockCard highlighted={highlighted} raw={text.replace(/\n$/, '')} overflowCue={overflowCue} dataLine={props?.dataLine} />;
  }

  // Inline code (single backticks) — kept visually distinct from fenced
  // blocks: no header, lighter accent-tinted background, in-flow. Styled
  // in globals.css so the tint can use color-mix(...) against the theme
  // tokens (Tailwind alone can't reach the cyberpunk-accent wash we want).
  return (
    <code className="anton-inline-code">{props.children}</code>
  );
}
