// Drop-in replacement for our old TextBlock in chat turns.
//
// Wires react-markdown + remark-gfm + rehype-sanitize with our own
// component overrides for code (charts!), tables, and basic block tags.
// Scoped Tailwind classes pick up our token colours so it follows the
// active theme automatically.

import {
  Children, cloneElement, createContext, isValidElement, memo, useContext, useEffect, useMemo, useRef,
} from 'react';
import Markdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import rehypeKatex from 'rehype-katex';

import { MarkdownCode } from './MarkdownCode';
import {
  MarkdownTable,
  TableHead,
  TableCell,
  TableRow,
  TableHeader,
  TableBody,
} from './MarkdownTable';
import { FigureMark } from './FigureMark';
import { MarkdownImage } from './MarkdownImage';
import { host } from '../../../platform/host';
import { isArtifactLocalPath, isSafeExternalHref, openMarkdownHref } from './markdownLinks';
import {
  isLibraryHref, isProjectFileHref, LibraryLinkContext, ProjectFileLink, readerComponents, readerPlugins,
} from './markdownReader';
import { useSkillNames } from '../../lib/skillsStore';
import { carryFigure, hasFigureMarks, locateFigure, placeFigures } from '../../lib/figureSources';
import i18n from '../../../lib/i18n';
import { chartBlockToPngBlob } from './utils';
import { downloadBlob } from '../../lib/browserDownload';
import { diagnostic } from '../../../../shared/diagnostics';

// Shared walk for the text-splitting remark plugins below: every `text` node
// is replaced by the nodes `splitText(value, node)` returns (kept as-is when it
// returns null), every other node is walked. `code` / `inlineCode` keep their
// source in `value`, not in text children, so they are never split.
function expandTextNodes(node, splitText) {
  if (!Array.isArray(node.children)) return;
  const next = [];
  for (const child of node.children) {
    const parts = child.type === 'text' ? splitText(child.value, child) : null;
    if (parts) {
      next.push(...parts);
    } else {
      expandTextNodes(child, splitText);
      next.push(child);
    }
  }
  node.children = next;
}

// remark plugin: colour "/skill-name" mentions in the brand accent. Splits
// text nodes on a "/name" token at a word boundary whose name matches a known
// skill (so a path like /usr/bin or "and/or" is never tinted), wrapping the
// match in a <span class="anton-skill-mention"> via mdast data.hName — which
// mdast-util-to-hast turns into a real span and rehype-sanitize keeps (span +
// className are already allowlisted for engram chips). Dependency-free: a
// small recursive walk instead of pulling in unist-util-visit.
function remarkSkillMentions(names) {
  const set = names instanceof Set ? names : new Set(names || []);
  const splitText = (value) => {
    const re = /(^|\s)\/([\w-]+)/g;
    let m;
    let last = 0;
    let out = null;
    while ((m = re.exec(value)) !== null) {
      if (!set.has(m[2])) continue;
      out = out || [];
      const tokenStart = m.index + m[1].length; // index of "/"
      if (tokenStart > last) out.push({ type: 'text', value: value.slice(last, tokenStart) });
      out.push({
        type: 'skillMention',
        data: { hName: 'span', hProperties: { className: ['anton-skill-mention'] } },
        children: [{ type: 'text', value: `/${m[2]}` }],
      });
      last = tokenStart + m[2].length + 1;
    }
    if (out && last < value.length) out.push({ type: 'text', value: value.slice(last) });
    return out;
  };
  return (tree) => { if (set.size > 0) expandTextNodes(tree, splitText); };
}

// remark plugin: keep single newlines as line breaks. CommonMark renders a
// lone "\n" inside a paragraph as a space, which glues the ask_user brief's
// "**Goal**" line to the body under it. Opt-in via `softBreaks`; chat
// answers keep standard soft breaks.
function remarkSoftBreaks() {
  const splitText = (value) => {
    if (!value.includes('\n')) return null;
    const out = [];
    value.split(/\r?\n/).forEach((part, i) => {
      if (i > 0) out.push({ type: 'break' });
      if (part) out.push({ type: 'text', value: part });
    });
    return out;
  };
  return (tree) => expandTextNodes(tree, splitText);
}

/* Nodes whose figures stay plain text: code and math keep their source
   verbatim, and a link or image is already its own control. */
const _FIGURE_SKIPPED_NODES = new Set([
  'code', 'inlineCode', 'math', 'inlineMath',
  'link', 'linkReference', 'image', 'imageReference', 'definition', 'html',
]);

function _figureSkippedRanges(node, out) {
  if (!Array.isArray(node.children)) return out;
  for (const child of node.children) {
    if (_FIGURE_SKIPPED_NODES.has(child.type)) {
      const start = child.position?.start?.offset;
      const end = child.position?.end?.offset;
      if (start != null && end != null) out.push([start, end]);
    } else {
      _figureSkippedRanges(child, out);
    }
  }
  return out;
}

/* remark plugin: mark each figure the server traced (lib/figureSources). The
   figures' offsets index `text`, the answer as written; placeFigures carries
   them onto the markdown source this plugin parses, which the normalizing
   passes in MarkdownContent rewrote, and places none in code, math or a link.
   Each placed figure is then split out of the text node that holds it into an
   <anton-figure data-figure={index}> element, which the `components` map
   renders as a FigureMark. Raw HTML in an answer never becomes an element, so
   only this plugin can produce one. Runs before the other text-splitting
   plugins: the nodes they create carry no source position. */
function remarkFigureSources({ figures, text }) {
  return (tree, file) => {
    const source = String(file.value);
    const marks = placeFigures(source, figures, { original: text, skipped: _figureSkippedRanges(tree, []) });
    if (marks.length === 0) return;
    expandTextNodes(tree, (value, node) => {
      const from = node.position?.start?.offset;
      const to = node.position?.end?.offset;
      if (from == null || to == null) return null;
      const out = [];
      let last = 0;
      for (const m of marks) {
        if (m.start < from || m.end > to) continue;
        const figure = { start: m.start - from, end: m.end - from, text: figures[m.index].text };
        /* The node's value can be shorter than its source (an escape, a
           blockquote marker): carry the figure over, else look near its
           offset, past the marks already made. */
        const at = carryFigure(source.slice(from, to), value, figure)
          ?? locateFigure(value, figure, (start) => start >= last);
        if (!at || at.start < last) continue;
        if (at.start > last) out.push({ type: 'text', value: value.slice(last, at.start) });
        out.push({
          type: 'figureSource',
          data: { hName: 'anton-figure', hProperties: { dataFigure: m.index } },
          children: [{ type: 'text', value: figure.text }],
        });
        last = at.end;
      }
      if (out.length === 0) return null;
      if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
      return out;
    });
  };
}

/**
 * The figures of the answer being rendered and their openers, for the
 * `anton-figure` renderer. Read through context so new figure data (a refetch
 * hands over equal data as new objects) re-renders the marks without
 * rebuilding `components`, which would remount the whole answer.
 *
 * @typedef {{
 *   figures: import('../../lib/figureSources').LinkedFigure[] | null,
 *   onOpenStep: ((stepId: string) => void) | null,
 *   onViewFile: ((source: import('../../lib/figureSources').LinkedFigureSource) => void) | null,
 * }} FigureSourcesContextValue
 */
const FigureSourcesContext = createContext(
  /** @type {FigureSourcesContextValue} */ ({ figures: null, onOpenStep: null, onViewFile: null }),
);

function FigureSourceMark({ index, children }) {
  const { figures, onOpenStep, onViewFile } = useContext(FigureSourcesContext);
  const figure = figures?.[index];
  if (!figure) return children;
  return <FigureMark figure={figure} onOpenStep={onOpenStep} onViewFile={onViewFile}>{children}</FigureMark>;
}


// Rewrite a link targeting a local file path (or fabricated sandbox:/file: URL)
// into an inert <span> — link text kept, tooltip pointing at the Live Artifacts
// panel, never a dead <a> (ENG-1636). Runs pre-sanitize on purpose: sanitize
// strips a disallowed-scheme href (C:\…, sandbox:, file:) before the `a`
// override could see it, so only here are Windows/POSIX/file/sandbox caught
// uniformly. The <span>'s leftover href isn't allowlisted → sanitize drops it.
function remarkArtifactLocalLinks({ web = false } = {}) {
  const neutralize = (node) => {
    node.data = {
      ...(node.data || {}),
      hName: 'span',
      hProperties: {
        ...((node.data && node.data.hProperties) || {}),
        className: ['artifact-local-link'],
        title: i18n.t('markdown.artifactLocalLinkTitle', { ns: 'chat' }),
      },
    };
  };
  // Images (`image` / `imageReference`) are DELIBERATELY not neutralised: an
  // <img src="/mnt/..."> renders a broken-image icon, not a live link that
  // claims to deliver a file, and the artifact card next to the message shows
  // the real image. Neutralising would replace one broken visual with another
  // while losing the alt text's place in the sentence (decision on #956
  // re-review; a test pins non-interference).
  // Two passes because reference-style Markdown splits a link across two
  // nodes: `[download][t]` is a `linkReference` whose URL lives on a separate
  // `definition` node (`[t]: /mnt/…`), so a single walk that only inspects
  // `link.url` never sees the destination — the exact ENG-2421 failure
  // reproduced through valid Markdown (review finding on #956). Definitions
  // are collected first (they can appear after their references), then both
  // node kinds are tested against the same predicate.
  const collectDefinitions = (node, defs) => {
    if (!node || !Array.isArray(node.children)) return;
    for (const child of node.children) {
      if (child.type === 'definition' && child.identifier) {
        // First definition wins — CommonMark resolves duplicate reference
        // definitions from the FIRST occurrence, and remark renders the
        // anchor from that one. A last-wins Map.set made this guard judge a
        // different URL than the one the anchor actually carries, in both
        // directions (review finding on #956, round 2).
        if (!defs.has(child.identifier)) defs.set(child.identifier, child.url || '');
      } else if (child.type !== 'code' && child.type !== 'inlineCode') {
        collectDefinitions(child, defs);
      }
    }
  };
  const walk = (node, defs, web) => {
    if (!node || !Array.isArray(node.children)) return;
    for (const child of node.children) {
      const url = child.type === 'link'
        ? child.url
        : child.type === 'linkReference'
          ? defs.get(child.identifier)
          : undefined;
      if (url !== undefined && isArtifactLocalPath(url, { web })) {
        neutralize(child);
      } else if (child.type !== 'code' && child.type !== 'inlineCode') {
        walk(child, defs, web);
      }
    }
  };
  return (tree) => {
    const defs = new Map();
    collectDefinitions(tree, defs);
    walk(tree, defs, web);
  };
}

// Allow the extra attributes our chart blocks need on <code>, and
// permit the `engram:` URL scheme on links so the engram-comment
// plugin (see `remarkHtmlComments`) can route metadata
// through the `a` component override into a styled chip. The figure
// marks remarkFigureSources creates pass through with their index.
const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames || []), 'anton-figure'],
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code || []), ['className']],
    // Only `className` needs allowlisting here: defaultSchema permits `title`
    // on every element (attributes['*']), so remarkArtifactLocalLinks' Live
    // Artifacts tooltip survives without a span entry, but ['*'] omits
    // className — which the engram chips and this plugin both set.
    span: [...(defaultSchema.attributes?.span || []), ['className']],
    'anton-figure': ['dataFigure'],
  },
  protocols: {
    ...(defaultSchema.protocols || {}),
    href: [...(defaultSchema.protocols?.href || []), 'engram', 'library', 'project-file'],
  },
};

// User messages are typed or pasted into the composer, where the
// supported way to make a code block is a ``` fence (see the composer's
// fence handling). Text copied from an already-indented context —
// nested lists, quoted replies, an editor selection — arrives with a
// uniform leading indent, which CommonMark then promotes to an
// *indented* code block. The result is that pasted prose renders as a
// monospace, non-wrapping card instead of formatted markdown.
//
// Strip the indentation common to every non-blank line (textwrap.dedent
// semantics): the spurious copied-in indent is removed while relative
// nesting — genuine sub-bullets, indented fence bodies — is preserved.
// It's a no-op unless *all* non-blank lines share a leading indent, so
// mixed content is left untouched.
function _dedentUserText(text) {
  if (!text || typeof text !== 'string') return text;
  const lines = text.split('\n');
  let min = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    const indent = line.length - line.replace(/^[ \t]+/, '').length;
    if (indent < min) min = indent;
    if (min === 0) return text;
  }
  if (!Number.isFinite(min) || min === 0) return text;
  return lines.map((line) => (line.trim() ? line.slice(min) : line)).join('\n');
}

function _mergeInlineCodeLines(text) {
  if (!text || typeof text !== 'string') return text;
  // Trailing-whitespace tolerant: a line that's just `code` followed by
  // any combination of spaces/tabs/CR (Windows line endings) still
  // counts as an "inline only" line. Without the \s*$ the regex
  // silently misses any message that crossed a CRLF transport.
  const INLINE_ONLY = /^`([^`\n\r]+)`\s*$/;
  // Split on either LF or CRLF so lines don't carry a trailing \r that
  // breaks the $ anchor on the regex above.
  const lines = text.split(/\r?\n/);
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const m = INLINE_ONLY.exec(lines[i]);
    if (!m) {
      out.push(lines[i]);
      i += 1;
      continue;
    }
    // Found a candidate line — scan forward for more.
    const run = [m[1]];
    let j = i + 1;
    while (j < lines.length) {
      const mj = INLINE_ONLY.exec(lines[j]);
      if (!mj) break;
      run.push(mj[1]);
      j += 1;
    }
    // Two consecutive inline-code lines is a plausible user pattern; require
    // at least three before auto-promoting to a fenced block.
    if (run.length >= 3) {
      out.push('```');
      out.push(...run);
      out.push('```');
      i = j;
    } else {
      // One or two inline-code lines — leave them as inline.
      out.push(lines[i]);
      i += 1;
    }
  }
  return out.join('\n');
}

// Make sure ```data-vault-form fences always start on their own line.
// LLMs frequently glue the opening fence to the end of a sentence
// ("…fill in the form.```data-vault-form\n…"), which collapses the
// block into inline code and skips our renderer entirely. We hunt
// for the pattern wherever it appears and inject the missing
// newlines around it so the markdown parser treats it as a real
// fenced code block.
// cowork-server reads a glued opening the same way (stream_formatter.py
// _GLUED_FORM_FENCE) before it adds a form; change both together.
function _normalizeFormFences(text) {
  if (!text || typeof text !== 'string') return text;
  // Catches both `data-vault-form` (full spec) and
  // `data-vault-form-patch` (partial update) — the regex's lang
  // pattern is broad enough to cover any future `data-vault-form*`
  // variant we add without further changes.
  return text.replace(
    /([^\n])?(```data-vault-form[a-z-]*\b[^\n]*\n[\s\S]*?\n[ \t]*```)([^\n])?/g,
    (_match, before, block, after) => {
      const prefix = before ? `${before}\n\n` : '';
      const suffix = after ? `\n\n${after}` : '';
      return `${prefix}${block}${suffix}`;
    },
  );
}

// Regions we must never rewrite: fenced code blocks (``` or ~~~) and inline
// code spans. A message that *documents* LaTeX ("write `$x$` for inline
// math") has to show its delimiters verbatim, not render them. We stash these
// behind placeholders (see below) rather than splitting on them, so the
// conversion still sees each line's real context. This misses a few CommonMark
// corners on purpose — 4+ backtick fences, multi-backtick spans, an
// unterminated fence mid-stream — since covering them fully would mean
// re-implementing the parser; the realistic cases are handled.
const _MD_CODE_REGION = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/g;

const _isBlankRun = (s) => /^\s*$/.test(s);

// Native single-$ inline math, pandoc-guarded (see _normalizeMathDelimiters).
// Lookarounds keep `$$` display pairs and currency dollars untouched.
const _SINGLE_DOLLAR_MATH = /(?<!\$)\$(?!\$)(?![\d\s])([^$\n]*?\S)\$(?!\$)(?!\d)/g;

// Math comes from model/user-authored chat text, so keep KaTeX's unsafe HTML
// extensions disabled and bound the amount of layout/macro work one formula
// can request. These match KaTeX's secure defaults where one exists, but are
// explicit here so a dependency default change cannot silently widen the
// renderer's trust boundary.
//
// errorColor: broken/half-streamed TeX renders in this colour instead of
// KaTeX's harsh #cc0000 default, so a partial formula mid-stream doesn't read
// as alarming. It MUST be set here, not in CSS — KaTeX writes the error span's
// colour as an inline `style` attribute (and the span isn't nested under
// `.katex`), so an external stylesheet rule can neither match it nor outrank
// the inline style. rehype-katex threads this through to both its KaTeX call
// and its own fallback span, so one option covers every error path. Plain
// `var(--danger)` with no comma fallback: `--danger` is defined in every theme
// scope so the fallback is dead weight, and the comma form `var(x, y)` is
// rejected by happy-dom's CSS parser (breaking the test that guards this).
const _KATEX_OPTIONS = Object.freeze({
  trust: false,
  maxSize: 50,
  maxExpand: 1000,
  errorColor: 'var(--danger)',
});

// Our models emit math in a few delimiter styles — `\( … \)` and `$ … $`
// inline, `\[ … \]` and `$$ … $$` display. remark-math only parses the `$`
// family, and CommonMark eats the backslash in `\(` / `\[` before we ever
// reach an AST, so these have to be rewritten in the raw text (see ENG-989).
// Everything becomes the double-dollar form remark-math parses:
//
//   inline   \(x\)              →  $$x$$
//   display  \[x\]  (own line)  →  \n\n$$\nx\n$$\n\n   (block → display math)
//   display  \[x\]  (in a line) →  $$x$$   (inline → stays in its blockquote /
//                                           list item instead of breaking out)
//   inline   $x$                →  $$x$$   (currency-guarded)
//
// `\(…\)` / `\[…\]` are unambiguous, so they always convert. A single `$…$`
// is not (currency!), so remark-math's own single-`$` parsing stays disabled
// and we detect it here with pandoc's rule: the opening `$` isn't followed by
// a digit or space, the closing `$` isn't followed by a digit, and neither
// `$` belongs to a `$$` pair. So "$s=\sigma+it$" renders while "a $1 million
// prize", "from $5 to $10", and "$5;($x$ …)" keep their literal dollars.
// Leading-digit inline like "$2\pi$" stays literal on purpose — write
// "\(2\pi\)" for that, which is unambiguous.
//
// `keepLines` (the Library reader) moves no text to another line, so every
// block's source line stays the file's: `\[`, `\]`, `\(` and `\)` each become
// `$$` in place, bodies keep their own line breaks, and a one-line `\[x\]`
// renders inline instead of as a centered block. A pair the swap would break
// stays as written (see _swapInPlace).
export function _normalizeMathDelimiters(text, { keepLines = false } = {}) {
  if (!text || typeof text !== 'string') return text;
  // Fast path: nothing to do without a `\(`, `\[`, or a `$`.
  if (
    text.indexOf('\\(') === -1 &&
    text.indexOf('\\[') === -1 &&
    text.indexOf('$') === -1
  ) {
    return text;
  }
  // Stash code regions behind NUL-delimited placeholders so the conversion
  // runs against the *whole* string — preserving each line's real context
  // (blockquote `>` / list-item prefixes) that a naive split would fragment
  // (e.g. "> `x` \[y\]") — while never rewriting code. Placeholders carry no
  // math delimiter and no newline, so they pass through untouched; the code
  // is restored verbatim afterwards. NUL can't occur in chat text and never
  // escapes this function.
  const code = [];
  const stashed = text.replace(_MD_CODE_REGION, (m) => {
    const token = `\u0000${code.length}\u0000`;
    code.push(m);
    return token;
  });
  const converted = _convertMathDelimiters(stashed, keepLines);
  // eslint-disable-next-line no-control-regex -- NUL delimits the code-span placeholders stashed above
  return converted.replace(/\u0000(\d+)\u0000/g, (_m, i) => code[Number(i)]);
}

// Before a delimiter that starts its line inside a list item or a quote.
const _LINE_LEAD = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)])[ \t]*)*$/;
// A quote's continuation line before its text.
const _QUOTE_LEAD = /^[ \t]*(?:>[ \t]*)*$/;

/* `keepLines`: swap a pair's delimiters for `$$` in place, or leave the pair
   as written when the swap would break the page. A `$$` that starts a line
   opens a display block, which closes only on a line holding nothing but
   `$$`, so a misplaced one swallows the rest of the page. A pair that spans
   lines is swapped when both delimiters stand alone on their lines, or when
   neither starts one. A `\[ … \]` on one line is swapped only when it fills
   its line: in the middle of a sentence it is an escaped bracket far more
   often than a formula. */
function _swapInPlace(match, body, offset, whole, display) {
  const before = whole.slice(whole.lastIndexOf('\n', offset - 1) + 1, offset);
  const after = whole.slice(offset + match.length).split('\n', 1)[0];
  if (!body.includes('\n')) {
    return !display || (_LINE_LEAD.test(before) && _isBlankRun(after)) ? `$$${body}$$` : match;
  }
  const first = body.slice(0, body.indexOf('\n'));
  const last = body.slice(body.lastIndexOf('\n') + 1);
  const ownLines = _LINE_LEAD.test(before) && _isBlankRun(first) && _QUOTE_LEAD.test(last) && _isBlankRun(after);
  const inLine = !display && !_LINE_LEAD.test(before) && !_QUOTE_LEAD.test(last);
  return ownLines || inLine ? `$$${body}$$` : match;
}

function _convertMathDelimiters(text, keepLines = false) {
  if (keepLines) {
    return text
      .replace(/\\\[([\s\S]+?)\\\]/g, (m, body, offset, whole) => _swapInPlace(m, body, offset, whole, true))
      .replace(/\\\(([\s\S]+?)\\\)/g, (m, body, offset, whole) => _swapInPlace(m, body, offset, whole, false))
      .replace(_SINGLE_DOLLAR_MATH, (_m, body) => `$$${body.trim()}$$`);
  }
  return text
    // Display \[ … \]. Only inject a block ($$ on its own lines) when the
    // delimiters already sit on their own line; otherwise the blank lines
    // would pull the math out of an enclosing blockquote / list item, so keep
    // it inline (it renders in place, just not centered).
    .replace(/\\\[([\s\S]+?)\\\]/g, (m, body, offset, whole) => {
      const lineStart = whole.lastIndexOf('\n', offset - 1) + 1;
      const before = whole.slice(lineStart, offset);
      const after = whole.slice(offset + m.length).split('\n', 1)[0];
      const standalone = _isBlankRun(before) && _isBlankRun(after);
      return standalone ? `\n\n$$\n${body.trim()}\n$$\n\n` : `$$${body.trim()}$$`;
    })
    // Inline \( … \) → $$…$$ (single line → inline math).
    .replace(/\\\(([\s\S]+?)\\\)/g, (_m, body) => `$$${body.trim()}$$`)
    // Native single-$ inline math, pandoc-guarded (see the block comment).
    // Lookarounds keep `$$` display pairs and currency dollars untouched.
    .replace(_SINGLE_DOLLAR_MATH, (_m, body) => `$$${body.trim()}$$`);
}

// Engram metadata in lessons.md / rules.md / profile.md is encoded
// as inline HTML comments at the end of each bullet, e.g.
//   `- CoinGecko rate-limits at 50 req/min <!-- topic:api ts:2026-02-27 -->`.
// react-markdown drops HTML by default, so the comment normally
// disappears entirely, taking the engram's provenance with it. We
// transform each comment into a sequence of links with a special
// `engram:` URL scheme — those survive sanitization, and the `a`
// component override below picks the scheme up and renders each pair
// as a small chip.
//
// The scanner below is intentionally narrow: it only rewrites comment
// bodies that look like one or more `key:value` pairs (e.g. `topic:foo`,
// `ts:2026-02-27`, `source:consolidation`). Plain authorship comments
// like `<!-- TODO -->` or `<!-- not sure -->` are stripped. It runs on the
// parsed tree (remarkHtmlComments), where code blocks and code spans hold
// their text as a value, so a comment inside code stays exactly as written.
const _ENGRAM_BODY_RE = /^\s*([a-z][a-z0-9_-]*:[^\s<>]+(?:\s+[a-z][a-z0-9_-]*:[^\s<>]+)*)\s*$/i;

function _engramCommentChips(body) {
  const match = _ENGRAM_BODY_RE.exec(body);
  if (!match) return [];

  const pairs = match[1].trim().split(/\s+/);
  return pairs
    .map((pair) => {
      const idx = pair.indexOf(':');
      if (idx <= 0) return null;
      const key = pair.slice(0, idx);
      const val = pair.slice(idx + 1);
      // The link text is what the user sees; the href carries the
      // engram scheme so the renderer can distinguish it from real
      // links. Encode the value so spaces / special chars don't
      // break the URL portion.
      return {
        type: 'link',
        url: `engram:${encodeURIComponent(val)}?k=${encodeURIComponent(key)}`,
        children: [{ type: 'text', value: `${key}: ${val}` }],
      };
    })
    .filter(Boolean);
}

/* The nodes that stand in for one `html` node that opens with a comment:
   chips for a `key:value` comment, nothing for any other comment, and the
   text the node holds outside its comments (a comment that starts a line is
   an HTML block, which runs to the end of the line the comment closes on).
   An unclosed comment drops the rest of the node. */
function _commentNodes(value) {
  const out = [];
  let cursor = 0;

  while (cursor < value.length) {
    const start = value.indexOf('<!--', cursor);
    const text = value.slice(cursor, start === -1 ? value.length : start);
    if (text.trim()) out.push({ type: 'text', value: text });
    if (start === -1) break;

    const end = value.indexOf('-->', start + 4);
    if (end === -1) break;

    for (const chip of _engramCommentChips(value.slice(start + 4, end))) {
      // Leading space keeps the chip from glomming onto the preceding word.
      out.push({ type: 'text', value: ' ' }, chip);
    }
    cursor = end + 3;
  }

  return out;
}

// Parents whose children are blocks, where a comment on its own line sits.
const _FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

/* remark plugin: replace each HTML comment in prose with its chips (see
   _commentNodes), in a paragraph of their own where the comment was a block.
   Code blocks and code spans carry no children, so a comment inside code is
   never reached. */
function remarkHtmlComments() {
  const walk = (node) => {
    if (!Array.isArray(node.children)) return;
    const next = [];
    for (const child of node.children) {
      if (child.type !== 'html' || !/^\s*<!--/.test(child.value)) {
        walk(child);
        next.push(child);
        continue;
      }
      const nodes = _commentNodes(child.value);
      if (!_FLOW_PARENTS.has(node.type)) next.push(...nodes);
      else if (nodes.length > 0) next.push({ type: 'paragraph', children: nodes });
    }
    node.children = next;
  };
  return walk;
}

/* The text a node was written as, from the parsed source, else `fallback`
   for a node with no place in it. */
function _sourceOf(node, source, fallback) {
  const start = node.position?.start?.offset;
  const end = node.position?.end?.offset;
  return start != null && end != null ? source.slice(start, end) : fallback;
}

/* remark plugin (`asWritten`): show the words the page would hide as text,
   for text the user approves word for word. Without it, the page hides
   words that a reader of the source sees:
   - Raw HTML, a comment included, which the sanitizer drops, so a
     `<token>`, a `<!-- note -->` or a `<details>` block vanishes. An HTML
     node in a line becomes its text, and one that is a block of its own
     becomes a paragraph of its text.
   - A link reference definition, which draws nothing. A paragraph of its
     text follows it, and it stays in the tree, so a link that names it
     still resolves.
   - A footnote, whose definition draws nothing unless a reference names it.
     Both the reference and the definition show as written, including
     any links in the definition.
   - An image, whose alt text shows only until the image loads. It becomes
     its text.
   - A link's destination and title, which may show only on hover.
   - A code fence's information string, which highlighting can discard.
   - A table cell past the header's columns, which the table drops. The
     table takes as many columns as its widest row.
   MarkdownContent also leaves math off with it. Runs before
   remarkHtmlComments, which then finds no comment. */
function remarkAsWritten() {
  return (tree, file) => {
    const source = String(file.value ?? '');
    const text = (value, node) => ({ type: 'text', value, position: node.position });
    const walk = (node) => {
      if (!Array.isArray(node.children)) return;
      if (node.type === 'table') {
        const columns = Math.max(0, ...node.children.map((row) => row.children?.length ?? 0));
        node.align = Array.from({ length: columns }, (_, index) => node.align?.[index] ?? null);
      }
      const next = [];
      for (const child of node.children) {
        if (child.type === 'text') {
          /* CommonMark consumes the backslashes in \( and \[ even with math
             off. Keep the source of text with those delimiters. */
          const written = _sourceOf(child, source, child.value);
          next.push(/\\[()[\]]/.test(written) ? text(written, child) : child);
        } else if (child.type === 'html') {
          const shown = text(child.value, child);
          next.push(_FLOW_PARENTS.has(node.type) ? { type: 'paragraph', children: [shown], position: child.position } : shown);
        } else if (child.type === 'definition') {
          const written = `[${child.label ?? child.identifier}]: ${child.url}${child.title ? ` "${child.title}"` : ''}`;
          next.push(child, { type: 'paragraph', children: [text(_sourceOf(child, source, written), child)], position: child.position });
        } else if (child.type === 'footnoteReference') {
          next.push(text(_sourceOf(child, source, `[^${child.label ?? child.identifier}]`), child));
        } else if (child.type === 'footnoteDefinition') {
          const written = _sourceOf(child, source, null);
          if (written === null) {
            walk(child);
            next.push(...child.children);
          } else {
            next.push({ type: 'paragraph', children: [text(written, child)], position: child.position });
          }
        } else if (child.type === 'code' && child.lang) {
          /* Keep the original info string visible, even for an unknown
             language. Copy still copies only the code itself. */
          const info = [child.lang, child.meta].filter(Boolean).join(' ');
          next.push({ type: 'paragraph', children: [text(info, child)] }, { ...child, lang: null, meta: null });
        } else if (child.type === 'image' || child.type === 'imageReference') {
          const written = child.type === 'image' ? `![${child.alt ?? ''}](${child.url})` : `![${child.alt ?? ''}][${child.label ?? child.identifier}]`;
          next.push(text(_sourceOf(child, source, written), child));
        } else {
          walk(child);
          next.push(child);
          if (child.type === 'link') {
            const label = child.children.length === 1 ? child.children[0].value : null;
            if (child.url && child.url !== label) next.push(text(` (${child.url})`, child));
            if (child.title) next.push(text(` "${child.title}"`, child));
          }
        }
      }
      node.children = next;
    };
    walk(tree);
  };
}

/* remark plugin (`headingShift`): move every heading `shift` levels down, to
   h6 at most, for text drawn under a view's own headings. */
function remarkShiftHeadings(shift) {
  const walk = (node) => {
    if (node.type === 'heading') node.depth = Math.min(6, node.depth + shift);
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  return (tree) => walk(tree);
}

/* react-markdown empties a link to any scheme but http(s), irc(s), mailto and
 * xmpp before the `a` override sees it, so the `engram:` links
 * remarkHtmlComments writes would arrive empty and show as plain text.
 * Keep them, and the reader's `library:` and `project-file:` links, on links,
 * and leave every other URL to react-markdown's check. Outside the reader the
 * `a` override shows a `library:` link as inert text (isSafeExternalHref
 * refuses the scheme), and draws a `project-file:` link with ProjectFileLink. */
function _markdownUrlTransform(url, key) {
  const kept = url.startsWith('engram:') || isLibraryHref(url) || isProjectFileHref(url);
  return key === 'href' && kept ? url : defaultUrlTransform(url);
}

// Size-scoped class strings, picked by the `size` prop. `dense` halves the
// rhythm and shaves a step off every body-text role; used by memory previews
// where the reading column is narrower and we want more lessons on screen.
const _SIZES = {
  default: {
    root: 'markdown-content space-y-3 break-words text-body text-ink-2',
    p: 'font-body text-body text-ink-2 my-0 first:mt-0 last:mb-0',
    h1: 's-h2 text-ink mt-6 mb-3',
    h2: 's-h3 text-ink mt-5 mb-2',
    h3: 'font-display text-md font-semibold text-ink mt-4 mb-1.5',
    ul: 'list-disc pl-5 my-3 text-body text-ink-2 space-y-1',
    ol: 'list-decimal pl-5 my-3 text-body text-ink-2 space-y-1',
    blockquote: 'border-l-2 border-line pl-3 italic text-ink-3 my-3',
    li: 'text-ink-2 marker:text-ink-4',
    strong: 'font-semibold text-ink',
    em: 'italic text-ink-2',
    hr: 'my-5 border-t border-line opacity-25',
  },
  // `dense` is the memory-preview density. Trimmed one notch off
  // chat defaults (and a comfortable line-height) for an elegant
  // reading column without sacrificing readability.
  dense: {
    root: 'markdown-content space-y-2 break-words text-[12.5px] leading-[1.65] text-ink-2',
    p: 'font-body text-[12.5px] leading-[1.65] text-ink-2 my-0 first:mt-0 last:mb-0',
    h1: 's-h3 text-ink mt-3.5 mb-1.5',
    h2: 'font-display text-[14px] font-semibold text-ink mt-3 mb-1.5',
    h3: 'font-display text-[12px] font-semibold text-ink-3 mt-2.5 mb-1',
    ul: 'list-disc pl-5 my-1.5 text-[12.5px] leading-[1.65] text-ink-2 space-y-1',
    ol: 'list-decimal pl-5 my-1.5 text-[12.5px] leading-[1.65] text-ink-2 space-y-1',
    blockquote: 'border-l-2 border-line pl-3 italic text-ink-3 my-2 text-[12.5px]',
    li: 'text-ink-2 marker:text-ink-4',
    strong: 'font-semibold text-ink',
    em: 'italic text-ink-2',
    hr: 'my-5 border-t border-line opacity-25',
  },
  // `steps` is Anton's note between steps in the steps list (ENG-4195): the
  // step rows' 12.5px and line height, and no colour of its own, so a note
  // takes the row's muted ink (ink-3, ink while in progress). Headings are
  // bold body text and lists keep the rows' rhythm, so a note never dwarfs
  // the steps around it. Code blocks and inline code are toned down by the
  // `markdown-steps` root class in globals.css; tables are compact and
  // scroll sideways; images are not rendered.
  steps: {
    root: 'markdown-content markdown-steps space-y-1 break-words text-[12.5px] leading-[1.5]',
    p: 'my-0',
    h1: 'text-[12.5px] font-semibold my-0',
    h2: 'text-[12.5px] font-semibold my-0',
    h3: 'text-[12.5px] font-semibold my-0',
    ul: 'list-disc pl-4 my-0',
    ol: 'list-decimal pl-5 my-0',
    blockquote: 'border-l-2 border-line pl-2 italic my-0',
    li: 'marker:text-ink-4',
    strong: 'font-semibold',
    em: 'italic',
    hr: 'my-1.5 border-t border-line opacity-25',
    table: {
      wrap: 'my-0 overflow-x-auto',
      table: 'border-collapse text-[12px] leading-[1.4]',
      th: 'border-0 border-b border-solid border-line pl-0 pr-3 py-0.5 text-left font-semibold whitespace-nowrap',
      td: 'border-0 border-solid border-line pl-0 pr-3 py-0.5 align-top',
    },
    images: false,
  },
};

// Content shown verbatim (no markdown parsing, line breaks kept) with the
// same classes as a rendered paragraph, for callers that must not
// reinterpret plain text.
export function MarkdownPlainText({ children }) {
  return (
    <div className={_SIZES.default.root}>
      <p className={`${_SIZES.default.p} whitespace-pre-wrap`}>{children}</p>
    </div>
  );
}

// Insert host controls after sanitization, using only source lines assigned by the reader.
// A changed paragraph or list item keeps its original rendered links, marks and line address.
function rehypeReaderAnnotations(annotations) {
  return tree => {
    const blocks = [];
    function collect(parent) {
      for (const node of parent.children || []) {
        const line = node.properties?.dataLine;
        if (line) blocks.push({ line, node, parent });
        collect(node);
      }
    }
    collect(tree);
    let block = 0;
    for (const [index, annotation] of annotations.entries()) {
      while (block + 1 < blocks.length && blocks[block + 1].line <= annotation.from) block++;
      const target = blocks[block];
      const slot = { type: 'element', tagName: 'cowork-reader-annotation', properties: {}, data: { index }, children: [] };
      if (!target) { tree.children.push(slot); continue; }
      const { node, parent, line } = target;
      const exact = annotation.from === line && annotation.to === node.position?.end?.line;
      const position = parent.children.indexOf(node);
      if (exact && node.tagName === 'li') {
        slot.children = node.children;
        node.children = [slot];
      } else if (exact && node.tagName === 'p') {
        slot.children = [node];
        parent.children.splice(position, 1, slot);
      } else if (node.tagName === 'li') {
        node.children.push(slot);
      } else {
        parent.children.splice(position + (line <= annotation.from ? 1 : 0), 0, slot);
      }
    }
  };
}

// Memoized because react-markdown re-runs its whole parse pipeline on every
// render: without it, each streamed event re-parses every message already in
// the transcript. Props are primitives apart from the figure props, which
// callers keep referentially stable for a settled message, so the shallow
// compare is exact.
export const MarkdownContent = memo(function MarkdownContent({
  text,
  id,
  complete = true,
  conversationId = null,
  dense = false,
  /* The type scale: 'default' (chat), 'dense' (memory previews; what `dense`
     picks) or 'steps' (a note in the steps list, see _SIZES.steps). */
  size = dense ? 'dense' : 'default',
  // Variant + capability flags — assistant turns default to the full
  // feature set (forms, charts, engram chips). User turns pass
  // `variant="user"` with forms/charts off so a user typing
  // ```data-vault-form or ```chart in their composer doesn't
  // accidentally pop the form panel / a chart in the chat column.
  variant = 'assistant',
  enableForms = true,
  enableCharts = true,
  // High-frequency coding-agent streams already arrive in visible chunks.
  // They can opt out of per-word DOM wrappers and animations so transcript
  // rendering never competes with typing in the composer.
  animateStreamingWords = true,
  // Gate the "consecutive inline-code lines → fenced block" rewrite to
  // assistant output only. Authored content (user turns, memory files,
  // artifact previews) defaults to off so author-intentional inline
  // code runs are preserved verbatim.
  isAssistant = false,
  // Render single newlines as line breaks (remarkSoftBreaks). Off by
  // default; the ask_user card turns it on for agent-authored prompts.
  softBreaks = false,
  /* Mark a code block whose line runs past its right edge (MarkdownCode's
     overflowCue). The ask_user card turns it on: a person approving a
     request has to see every line whole. */
  codeOverflowCue = false,
  // Neutralise loopback links on web (see remarkArtifactLocalLinks below).
  // Follows `isAssistant` by default; agent-authored text that must not get
  // the assistant-only inline-code rewrite (the ask_user prompt) sets it
  // on its own.
  neutralizeLoopback = isAssistant,
  /* Show the words the page would hide as text (remarkAsWritten), and draw
     no math, so dollar signs and a formula's words show as text. A Factory
     ask turns it on for text the user approves word for word. */
  asWritten = false,
  /* Levels to move every heading down (remarkShiftHeadings), for text drawn
     under the view's own headings. */
  headingShift = 0,
  /* Where each figure in a finished answer came from, each source joined to
     its step (linkFigureSteps in lib/figureSources). Null, an empty list, or
     figures that all come from the question render the text exactly as
     without it. */
  figureSources = null,
  /* Opens a figure source's step in the scratchpad, by step id; without it a
     source's popover offers no "Open step". */
  onOpenFigureStep = null,
  /* Opens the file a figure source read in the file viewer, called with the
     source (a project file by `path`, a conversation attachment by
     `attachment_id`); without it the popover offers no "View file". */
  onViewFigureFile = null,
  /* Loads an image the document names from the document's own folder, for a
     host that serves that folder (the artifact viewer's useDraftImageLoader).
     Called with the image's `src`; returns a promise of its Blob, or null
     when that `src` may not load. Without it images render as written, which
     is what chat keeps (see remarkArtifactLocalLinks). */
  loadImage = null,
  /* The Library reader (markdownReader): the page's text parsed as written,
     so every block's `data-line` is its line in the file; charts and forms
     off; images through LibraryImage, which loads them from the page's
     folder under a LibraryImageContext and shows their alt text without one;
     `library:` links handed to `onLibraryLink`, or inert without it. Off
     everywhere else. */
  reader = false,
  readerPageId,
  onLibraryLink = null,
  /* With `reader`, a label for the block that starts on a line, by the
     line's number: the reader draws it in bold as a paragraph of its own
     right before that block (rehypeLineLabels). */
  lineLabels = null,
  annotations,
}) {
  const rootRef = useRef(null);
  /* Read at click time, so a parent passing fresh callbacks every render
     hands the marks the same openers. */
  const openFigureStepRef = useRef(onOpenFigureStep);
  const viewFigureFileRef = useRef(onViewFigureFile);
  useEffect(() => {
    openFigureStepRef.current = onOpenFigureStep;
    viewFigureFileRef.current = onViewFigureFile;
  });
  const canOpenFigureStep = !!onOpenFigureStep;
  const canViewFigureFile = !!onViewFigureFile;
  const markFigures = hasFigureMarks(figureSources);
  const formsOn = enableForms && !reader;
  const chartsOn = enableCharts && !reader;
  const figureContext = useMemo(() => /** @type {FigureSourcesContextValue} */ ({
    figures: markFigures ? figureSources : null,
    onOpenStep: canOpenFigureStep ? (stepId) => openFigureStepRef.current?.(stepId) : null,
    onViewFile: canViewFigureFile ? (source) => viewFigureFileRef.current?.(source) : null,
  }), [markFigures, figureSources, canOpenFigureStep, canViewFigureFile]);
  // Only run the form-fence normalization pass when forms are enabled.
  // User messages bypass it so a typed ```data-vault-form block stays
  // a normal fenced code block instead of getting auto-tidied for the
  // form renderer. The inline-code-run merge is similarly gated by
  // `isAssistant` so only LLM output gets that fix-up.
  const normalized = useMemo(
    () => {
      /* Approval text keeps its original lines and delimiters, including
         consecutive inline code spans that chat would merge into a fence. */
      if (asWritten) return text;
      if (reader) return _normalizeMathDelimiters(text, { keepLines: true });
      // User turns are pasted/typed: strip a uniform copied-in indent so
      // CommonMark doesn't promote pasted prose to an indented code block.
      const source = variant === 'user' ? _dedentUserText(text) : text;
      const merged = isAssistant ? _mergeInlineCodeLines(source) : source;
      const formNormalized = formsOn ? _normalizeFormFences(merged) : merged;
      // Applied to every variant so a formula pasted into the composer
      // renders too — not just assistant output.
      return _normalizeMathDelimiters(formNormalized);
    },
    [text, formsOn, isAssistant, variant, reader, asWritten],
  );
  const sz = _SIZES[size] || _SIZES.default;

  // Skill names from the shared store → colour "/mention" tokens. useSkillNames
  // returns a stable Set rebuilt once per reload in the store, so all instances
  // share one Set instead of each allocating their own inside useMemo.
  const skillNames = useSkillNames();
  const remarkPlugins = useMemo(
    // singleDollarTextMath:false — remark-math never parses a lone `$`, so
    // plain-prose currency ("$5 and $10") is safe. _normalizeMathDelimiters
    // does the delimiter work instead: it rewrites \(…\), \[…\], and genuine
    // (pandoc-guarded) $…$ inline math into the `$$…$$` form parsed here.
    () => [
      remarkGfm,
      ...(asWritten ? [] : [[remarkMath, { singleDollarTextMath: false }]]),
      ...(markFigures ? [[remarkFigureSources, { figures: figureSources, text }]] : []),
      ...(asWritten ? [remarkAsWritten] : []),
      ...(headingShift > 0 ? [[remarkShiftHeadings, headingShift]] : []),
      remarkHtmlComments,
      [remarkSkillMentions, skillNames],
      // Loopback neutralisation is scoped to AGENT output on web —
      // a user typing http://localhost:3000 in their own turn, or a Markdown
      // document/artifact preview referencing one, is describing a service on
      // their own machine and must stay live (review finding on #956, round
      // 3). The path shapes (file:, sandbox:, C:\, /mnt/, .anton/artifacts)
      // stay neutralised for every consumer: only the `web` option gates the
      // loopback branch inside isArtifactLocalPath.
      [remarkArtifactLocalLinks, { web: host.isWeb && neutralizeLoopback }],
      // Last, so every transform above sees the unchanged tree.
      ...(softBreaks ? [remarkSoftBreaks] : []),
    ],
    [skillNames, neutralizeLoopback, softBreaks, markFigures, figureSources, text, asWritten, headingShift],
  );

  // Delegated click listener — every anton-code-block ships a [data-copy-code]
  // button rendered by MarkdownCode, and every chart/diagram block (ChartBlock)
  // its [data-chart-action] buttons. A single listener at this root survives
  // streaming re-renders (blocks come and go as chunks arrive) without
  // attaching/detaching per-block handlers.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const flashDone = (btn, doneText, idleText) => {
      const label = btn.querySelector('.anton-code-block-copy-label');
      btn.classList.add('is-copied');
      if (label) label.textContent = doneText;
      clearTimeout(btn._copyTimer);
      btn._copyTimer = setTimeout(() => {
        if (label) label.textContent = idleText;
        btn.classList.remove('is-copied');
      }, 1200);
    };
    const onChartAction = (btn) => {
      const action = btn.getAttribute('data-chart-action');
      const block = btn.closest('[data-chart-block]');
      const idleText = btn.getAttribute('aria-label') || '';
      chartBlockToPngBlob(block).then((blob) => {
        if (!blob) return;
        if (action === 'download-png') {
          const name = block.getAttribute('data-chart-block') === 'mermaid' ? 'diagram.png' : 'chart.png';
          if (downloadBlob(blob, name)) flashDone(btn, idleText, idleText);
          return;
        }
        const clip = navigator.clipboard;
        if (!clip || typeof clip.write !== 'function' || typeof ClipboardItem === 'undefined') return;
        clip.write([new ClipboardItem({ 'image/png': blob })])
          .then(() => flashDone(btn, i18n.t('markdown.copied', { ns: 'chat' }), idleText), () => {});
      }).catch((e) => {
        diagnostic('renderer.cowork.components.markdown.MarkdownContent', 'ERROR', 'chart_export_error', '[MarkdownContent] chart export failed', e);
      });
    };
    const onClick = (event) => {
      const chartBtn = event.target?.closest?.('[data-chart-action]');
      if (chartBtn && root.contains(chartBtn)) {
        onChartAction(chartBtn);
        return;
      }
      const btn = event.target?.closest?.('[data-copy-code]');
      if (!btn || !root.contains(btn)) return;
      const block = btn.closest('.anton-code-block');
      const codeEl = block?.querySelector('pre > code');
      if (!codeEl) return;
      // `data-source` carries the raw source captured at render time —
      // safer than reading the highlighted DOM's textContent.
      const source = codeEl.getAttribute('data-source') ?? codeEl.textContent ?? '';
      const finish = () => flashDone(
        btn,
        i18n.t('markdown.copied', { ns: 'chat' }),
        i18n.t('markdown.copy', { ns: 'chat' }),
      );
      // navigator.clipboard requires a secure context + clipboard-write
      // permission; Electron renderers can run in contexts where it's
      // unavailable OR rejects silently, which is why the original
      // `.catch(() => {})` made copies look broken. Fall back to a
      // hidden-textarea + execCommand('copy') path which works anywhere
      // the document has focus.
      const fallbackCopy = (text) => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch {}
        document.body.removeChild(ta);
        return ok;
      };
      const clip = navigator.clipboard;
      if (clip && typeof clip.writeText === 'function') {
        clip.writeText(source).then(finish, () => {
          if (fallbackCopy(source)) finish();
        });
      } else if (fallbackCopy(source)) {
        finish();
      }
    };
    root.addEventListener('click', onClick);
    return () => root.removeEventListener('click', onClick);
  }, []);

  const streaming = !complete && animateStreamingWords;

  const components = useMemo(() => {
    // During streaming, wrap text children in individual <span> elements
    // so each new word fades in via CSS animation. Defined inside useMemo
    // so the component overrides stay referentially stable across renders —
    // if the function reference changed every render, react-markdown would
    // unmount/remount every element, re-triggering all animations.
    // React's reconciliation preserves existing spans (by index key) and
    // only creates new DOM nodes for newly appended words.
    const _animate = animateStreamingWords && !complete ? (children) => {
      let wordKey = 0;
      return Children.map(children, (child) => {
        if (typeof child !== 'string') return child;
        const words = child.match(/\s*\S+\s*/g);
        if (!words) return child;
        return words.map((word) => (
          <span key={wordKey++} className="stream-word">{word}</span>
        ));
      });
    } : null;

    return {
    code: (props) => (
      <MarkdownCode
        id={id}
        complete={complete}
        conversationId={conversationId}
        variant={variant}
        enableForms={formsOn}
        enableCharts={chartsOn}
        overflowCue={codeOverflowCue}
        {...props}
      />
    ),
    ...(sz.table ? {
      table: ({ node, ...rest }) => (
        <div className={sz.table.wrap}><table className={sz.table.table} {...rest} /></div>
      ),
      th: ({ node, ...rest }) => <th className={sz.table.th} {...rest} />,
      td: ({ node, ...rest }) => <td className={sz.table.td} {...rest} />,
    } : {
      table: (props) => <MarkdownTable {...props} />,
      th: TableHead,
      td: TableCell,
    }),
    thead: TableHeader,
    tbody: TableBody,
    tr: TableRow,
    // Inline body styling — keep paragraphs compact and consistent
    // with the rest of the chat column. During streaming, words are
    // individually wrapped so each new word fades in.
    p: ({ children, node, ...rest }) => (
      <p className={sz.p} {...rest}>{_animate ? _animate(children) : children}</p>
    ),
    h1: ({ children, node, ...rest }) => (
      <h1 className={sz.h1} {...rest}>{_animate ? _animate(children) : children}</h1>
    ),
    h2: ({ children, node, ...rest }) => (
      <h2 className={sz.h2} {...rest}>{_animate ? _animate(children) : children}</h2>
    ),
    h3: ({ children, node, ...rest }) => (
      <h3 className={sz.h3} {...rest}>{_animate ? _animate(children) : children}</h3>
    ),
    ul: (props) => <ul className={sz.ul} {...props} />,
    ol: (props) => <ol className={sz.ol} {...props} />,
    li: ({ children, node, ...rest }) => (
      <li className={sz.li} {...rest}>{_animate ? _animate(children) : children}</li>
    ),
    a: (props) => {
      const href = props.href || '';
      // Engram metadata chip — see remarkHtmlComments above. We
      // intercept the synthetic `engram:` href and render a small
      // pill instead of a link. Keying off the URL scheme keeps real
      // links untouched.
      if (href.startsWith('engram:')) {
        return (
          <span
            className="inline-flex items-baseline gap-1 align-middle ml-1 mr-0.5 rounded-md border border-line bg-surface-2 px-1.5 py-[1px] text-xs text-ink-3 leading-[1.4] no-underline"
            // Strip the children's <a> wrapper styling — react-markdown
            // hands us the linkified text as plain text children, so
            // we render straight into the chip.
          >
            {props.children}
          </span>
        );
      }
      // A file in the page's project: a card under the renderer a Library
      // view provides, inert text everywhere else. Never an <a>.
      if (isProjectFileHref(href)) return <ProjectFileLink href={href}>{props.children}</ProjectFileLink>;
      // Unsafe / unsupported schemes (file:, data:, javascript:, etc.)
      // render as plain text so a stray malicious link can't navigate
      // the renderer to a privileged location. We add `title` so users
      // who hover get a hint about why the link is inert instead of
      // wondering why nothing happens — WCAG 3.3.1 (Error
      // Identification) in spirit.
      if (!isSafeExternalHref(href)) {
        return (
          <span title={i18n.t('markdown.linkBlocked', { ns: 'chat' })}>
            {props.children}
          </span>
        );
      }
      // Safe external link — keep it focusable and announce-able by
      // screen readers, but intercept the click and route through the
      // host bridge so Electron opens it via the OS shell instead of
      // navigating the renderer.
      //
      // WCAG notes:
      //   - 2.4.7 Focus Visible: `focus-visible:` adds a visible
      //     ring + underline when reached via keyboard.
      //   - 2.4.4 Link Purpose / 4.1.2 Name, Role, Value: the
      //     visually-hidden span announces "(opens in new window)" so
      //     SR users know the link navigates externally.
      //   - 2.1.1 Keyboard: native <a> handles Enter (browsers fire
      //     click on Enter for focused anchors).
      return (
        <a
          className="text-accent underline-offset-2 hover:underline focus-visible:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            e.preventDefault();
            openMarkdownHref(href);
          }}
        >
          {props.children}
          <span className="sr-only">{i18n.t('markdown.opensInNewWindow', { ns: 'chat' })}</span>
        </a>
      );
    },
    'anton-figure': ({ node, children, ...rest }) => (
      <FigureSourceMark index={Number(rest['data-figure'])}>{children}</FigureSourceMark>
    ),
    ...(loadImage ? {
      img: ({ src, alt, title }) => (
        <MarkdownImage src={src} alt={alt} title={title} loadImage={loadImage} />
      ),
    } : {}),
    ...(sz.images === false ? { img: () => null } : {}),
    blockquote: (props) => <blockquote className={sz.blockquote} {...props} />,
    strong: (props) => <strong className={sz.strong} {...props} />,
    em: (props) => <em className={sz.em} {...props} />,
    hr: () => <hr className={sz.hr} />,
    pre: (props) => {
      // Fenced code blocks with a language are handled by MarkdownCode,
      // which renders its own anton-code-block wrapper. We drop the outer
      // <pre> in that case so block-level markup is not nested inside <pre>.
      //
      // Fenced code blocks without a language still arrive as <pre><code>
      // but the code child has no language-* class. Mark that child as a
      // block so MarkdownCode renders the full code-block card instead of
      // falling through to inline-code styling.
      const child = Array.isArray(props.children) ? props.children[0] : props.children;
      const childClass = child?.props?.className || '';

      const line = props['data-line'];

      if (typeof childClass === 'string' && childClass.startsWith('language-')) {
        return line === undefined ? props.children : cloneElement(child, { dataLine: line });
      }

      if (isValidElement(child)) {
        return cloneElement(child, { block: true, dataLine: line });
      }

      return <pre className="my-2 overflow-x-auto" {...props} />;
    },
  };
  }, [id, complete, conversationId, sz, variant, formsOn, chartsOn, codeOverflowCue, animateStreamingWords, loadImage]);
  const shownComponents = useMemo(() => {
    if (!reader) return components;
    const passages = readerComponents(components, readerPageId);
    if (!annotations?.length) return passages;
    return { ...passages, 'cowork-reader-annotation': ({ node, children }) =>
      annotations[node.data.index].render(node.children.length ? children : null) };
  }, [reader, components, readerPageId, annotations]);

  return (
    <div ref={rootRef} className={`${sz.root}${streaming ? ' is-streaming' : ''}`}>
      <FigureSourcesContext.Provider value={figureContext}>
      <LibraryLinkContext.Provider value={onLibraryLink}>
      <Markdown
        remarkPlugins={remarkPlugins}
        // rehypeKatex runs AFTER rehypeSanitize: sanitize keeps the
        // `<code class="language-math">` wrappers (code+className is already
        // allowlisted), then KaTeX replaces them with its rendered markup.
        // That generated markup is trusted (built from a text-only TeX
        // source) so it deliberately isn't re-sanitized.
        rehypePlugins={[
          [rehypeSanitize, sanitizeSchema],
          ...(reader ? readerPlugins(lineLabels, asWritten) : []),
          ...(reader && annotations?.length ? [[rehypeReaderAnnotations, annotations]] : []),
          ...(asWritten ? [] : [[rehypeKatex, _KATEX_OPTIONS]]),
        ]}
        components={shownComponents}
        urlTransform={_markdownUrlTransform}
      >
        {normalized || ''}
      </Markdown>
      </LibraryLinkContext.Provider>
      </FigureSourcesContext.Provider>
    </div>
  );
});
