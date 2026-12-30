// Drawing a Mermaid source to an SVG, for chat and for docs.
//
// Mermaid is loaded on first use (it is large) and runs at securityLevel
// 'strict': no click handlers, no HTML in labels, its own DOMPurify pass over
// the SVG. Labels render as SVG text (htmlLabels off) rather than
// <foreignObject>, which also keeps the SVG drawable onto a canvas.

import { mermaidPalette, setsOwnTheme, withColorNames } from './mermaidColors';
import { MERMAID_LIMITS, mermaidThemeVariables, svgDataUrl } from './utils';

// Settings a source can't change, at any depth: Mermaid's own list, and a number
// it loops up to while drawing, which would freeze the window.
const SECURE = ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'THEME_COLOR_LIMIT'];

// Mermaid 12 changed its defaults: these keep a diagram's shape as its author saw it.
const SHAPE = {
  layout: 'dagre',
  look: 'classic',
  flowchart: { htmlLabels: false, minNodeWidth: 0, wrappingWidth: 200 },
  state: { minNodeWidth: 0, wrappingWidth: 200 },
  // These two would take the general `layout` instead of their own.
  mindmap: { layout: 'cose-bilkent' },
  swimlane: { layout: 'swimlane' },
  // The classic look draws a line under a mind map's plain nodes.
  themeCSS: '.mindmap-node line{stroke-width:0}',
};

// A doc's page draws with the same settings (cowork-server,
// cowork/docs/diagram.py): __fixtures__/docs-diagram/contract.json pins both.
const DOC_CONFIG = {
  // The doc column's default width. A gantt chart otherwise takes the window's,
  // and scaled down to the column its text is too small to read. At this width
  // Mermaid's full dates run into each other, so the axis shows month and day.
  gantt: { useWidth: 648, axisFormat: '%m-%d' },
  // What a source could restyle, besides SECURE. `themeVariables` is left open:
  // a doc may set its own colors.
  secure: [...SECURE, 'theme', 'themeCSS', 'fontFamily', 'htmlLabels', 'flowchart'],
};

// Mermaid's configuration is global: one drawing sets it and finishes before
// the next one starts.
let queue = Promise.resolve();
let seq = 0;

/** The source to draw for a doc. Only after `initialize`: before it Mermaid knows no diagram types. */
function named(mermaid, source, theme) {
  let type;
  try { type = mermaid.detectType(source); } catch { return source; }
  return withColorNames(source, type, theme.palette.names);
}

/**
 * The SVG of `source`, as text; rejects when it does not parse. `forDoc` draws
 * it as a doc does. A call whose `signal` is aborted before its turn is skipped.
 */
export function drawMermaid(source, { theme, forDoc = false, signal }) {
  const turn = queue.then(async () => {
    signal?.throwIfAborted();
    const { default: mermaid } = await import('mermaid');
    seq += 1;
    // Mermaid looks its render target up by id: keep it selector-safe.
    const id = `anton-mermaid-${seq}`;
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'base',
        // In chat a source can choose its own theme, and our palettes would win over it.
        themeVariables: {
          ...mermaidThemeVariables(theme),
          ...(forDoc || !setsOwnTheme(source) ? mermaidPalette(theme) : {}),
        },
        fontFamily: theme.fontBody,
        htmlLabels: false,
        ...SHAPE,
        maxTextSize: MERMAID_LIMITS.maxBytes,
        suppressErrorRendering: true,
        secure: SECURE,
        ...(forDoc ? DOC_CONFIG : {}),
      });
      return (await mermaid.render(id, forDoc ? named(mermaid, source, theme) : source)).svg;
    } finally {
      // A failed render can leave its scratch node in <body>.
      document.getElementById(`d${id}`)?.remove();
    }
  });
  queue = turn.catch(() => {});
  return turn;
}

/**
 * An `<img>`'s `{ src, width, height }` for a drawn SVG. An image must be
 * well-formed XML, which Mermaid's text is not always, and has no size of its
 * own without `width` and `height`.
 */
export function svgImage(svg) {
  const el = new DOMParser().parseFromString(svg, 'text/html').querySelector('svg');
  const [, , width, height] = (el.getAttribute('viewBox') || '').split(/[\s,]+/).map(Number);
  const size = width > 0 && height > 0 ? { width: Math.ceil(width), height: Math.ceil(height) } : {};
  for (const [name, value] of Object.entries(size)) el.setAttribute(name, String(value));
  el.style.maxWidth = '';
  return { src: svgDataUrl(el), ...size };
}
