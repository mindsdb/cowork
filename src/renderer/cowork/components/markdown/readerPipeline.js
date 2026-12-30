/* The Markdown rules the Library reader draws a page by, with no React in
   them: the sanitizer's schema, the math delimiters, the comment chips and
   the reader's own rehype plugins. MarkdownContent renders with them, and
   renderedSource.ts reads a page's text with the same ones, so a note made
   on the editor quotes the words the reader draws. A rule that changes the
   reader's words belongs here, never in a component. */

import { defaultSchema } from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';

import { rehypeNeedsYourWord } from './needsYourWord';

// Allow the extra attributes our chart blocks need on <code>, and
// permit the `engram:` URL scheme on links so the engram-comment
// plugin (see `remarkHtmlComments`) can route metadata
// through the `a` component override into a styled chip. The figure
// marks remarkFigureSources creates pass through with their index.
export const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames || []), 'anton-figure', 'anton-cite'],
  attributes: {
    ...defaultSchema.attributes,
    code: [...(defaultSchema.attributes?.code || []), ['className']],
    // Only `className` needs allowlisting here: defaultSchema permits `title`
    // on every element (attributes['*']), so remarkArtifactLocalLinks' Live
    // Artifacts tooltip survives without a span entry, but ['*'] omits
    // className — which the engram chips and this plugin both set.
    span: [...(defaultSchema.attributes?.span || []), ['className']],
    'anton-figure': ['dataFigure'],
    'anton-cite': ['dataCite'],
  },
  protocols: {
    ...(defaultSchema.protocols || {}),
    href: [...(defaultSchema.protocols?.href || []), 'engram', 'library', 'project-file'],
  },
};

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

// Native single-$ inline math, pandoc-guarded (see normalizeMathDelimiters).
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
export const KATEX_OPTIONS = Object.freeze({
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
export function normalizeMathDelimiters(text, { keepLines = false } = {}) {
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
export const FLOW_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

/* remark plugin: replace each HTML comment in prose with its chips (see
   _commentNodes), in a paragraph of their own where the comment was a block.
   Code blocks and code spans carry no children, so a comment inside code is
   never reached. */
export function remarkHtmlComments() {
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
      if (!FLOW_PARENTS.has(node.type)) next.push(...nodes);
      else if (nodes.length > 0) next.push({ type: 'paragraph', children: nodes });
    }
    node.children = next;
  };
  return walk;
}

// The blocks a link to a line can land on, and a highlight can hold.
export const LINE_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'pre', 'blockquote', 'table']);

// rehype-katex draws a <pre> whose <code> has `language-math` as display math.
const _isDisplayMath = (node) => node.tagName === 'pre' && node.children?.some((c) => (
  c.tagName === 'code' && [].concat(c.properties?.className || []).includes('language-math')
));

// Read labels before KaTeX adds parallel HTML and MathML representations.
// An image contributes its alternative text, including in an image-only heading.
// Text only assistive tech reads, such as an item's state, isn't part of a label.
function passageText(node) {
  if (node.type === 'text') return node.value;
  if (node.tagName === 'img') return node.properties?.alt || '';
  if ([].concat(node.properties?.className || []).includes('sr-only')) return '';
  return node.children?.map(passageText).join('') || '';
}

/* rehype plugin: copy each block's first source line into `data-line`.
   It runs after rehype-sanitize, which keeps every node's `position`
   (hast-util-sanitize's `patch`), so the line comes from the parser and a
   page's author can't set one. rehype-katex, which runs next, replaces a
   display formula's <pre> with its own markup, so that <pre> moves into a
   <div> that keeps the line. */
export function rehypeSourceLines() {
  const walk = (node) => {
    const children = node.children || [];
    children.forEach((child, index) => {
      if (child.type !== 'element') return;
      const line = child.position?.start?.line;
      if (line && LINE_TAGS.has(child.tagName)) {
        const label = passageText(child).trim();
        const displayMath = _isDisplayMath(child);
        const target = displayMath
          ? { type: 'element', tagName: 'div', properties: {}, children: [child] }
          : child;
        target.properties.dataLine = line;
        if (/^h[1-6]$/.test(child.tagName)) {
          delete child.properties.id;
          child.properties.dataHeadingLabel = label;
        } else {
          target.data = { ...target.data, passageLabel: label.split(/\r?\n/, 1)[0] };
        }
        if (displayMath) {
          children[index] = target;
          return;
        }
      }
      walk(child);
    });
  };
  return walk;
}

/* Parents a paragraph can't sit in. */
const _NO_PARAGRAPH = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tr']);

/* rehype plugin: draw each of `labels`, a label by the number of its line,
   in bold as a paragraph of its own right before the outermost element that
   starts on that line, once. A paragraph can't sit in a list or a table, so
   there the label goes inside the child that starts on its line. The
   paragraph has no line of its own, so it takes no `data-line`. */
export function rehypeLineLabels({ labels = null } = {}) {
  return (tree) => {
    if (!labels?.size) return;
    const pending = new Map(labels);
    const walk = (node) => {
      const next = [];
      for (const child of node.children || []) {
        const line = child.type === 'element' ? child.position?.start?.line : undefined;
        if (line && pending.has(line) && !_NO_PARAGRAPH.has(node.tagName)) {
          next.push({ type: 'element', tagName: 'p', properties: {}, children: [
            { type: 'element', tagName: 'strong', properties: {}, children: [{ type: 'text', value: pending.get(line) }] },
          ] });
          pending.delete(line);
        }
        if (child.type === 'element') walk(child);
        next.push(child);
      }
      node.children = next;
    };
    walk(tree);
  };
}

/* rehype plugin: mark an image that is its paragraph's only content, so it
   keeps a block's spacing, while an image in a sentence keeps the sentence's
   line height. */
export function rehypeStandaloneImages() {
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.type !== 'element') continue;
      if (child.tagName === 'p') {
        const content = child.children.filter(c => !(c.type === 'text' && !c.value.trim()));
        if (content.length === 1 && content[0].tagName === 'img') content[0].properties.dataStandalone = true;
      }
      walk(child);
    }
  };
  return walk;
}

// Slugging here gives each Markdown document its own namespace and duplicate
// counter. The shared renderer inserts these steps immediately after sanitize.
// The Needs your word section goes first, so each block's passage label reads as drawn.
// `lineLabels` holds the labels rehypeLineLabels draws before blocks.
export function readerPlugins(lineLabels = null, asWritten = false) {
  /* The findings view removes question keys. An approval keeps them. */
  return [...(asWritten ? [] : [rehypeNeedsYourWord]), [rehypeLineLabels, { labels: lineLabels }], rehypeSourceLines, rehypeStandaloneImages,
    [rehypeSlug, { prefix: 'doc-' }]];
}

const _PROJECT_FILE_SCHEME = 'project-file:';

export function isProjectFileHref(href) {
  return typeof href === 'string' && href.startsWith(_PROJECT_FILE_SCHEME);
}

/* `project-file:<name>`, the name percent-encoded, → { name }. The name is a
   file at the root of the page's project, so only a plain file name parses:
   not empty, no `/`, `\` or NUL, and no leading dot (which also refuses `.`
   and `..`). A malformed escape or any other name → null. */
export function parseProjectFileHref(href) {
  if (!isProjectFileHref(href)) return null;
  let name;
  try {
    name = decodeURIComponent(href.slice(_PROJECT_FILE_SCHEME.length));
  } catch {
    return null;
  }
  if (!name || name.startsWith('.') || /[/\\]/.test(name) || name.includes('\0')) return null;
  return { name };
}
