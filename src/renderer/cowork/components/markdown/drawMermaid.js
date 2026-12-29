// Drawing a Mermaid source to an SVG, for chat and for docs.
//
// Mermaid is loaded on first use (it is large) and runs at securityLevel
// 'strict': no click handlers, no HTML in labels, its own DOMPurify pass over
// the SVG. Labels render as SVG text (htmlLabels off) rather than
// <foreignObject>, which also keeps the SVG drawable onto a canvas.

import { MERMAID_LIMITS, mermaidThemeVariables, svgDataUrl } from './utils';

// A doc's page draws with the same settings (cowork-server,
// cowork/docs/diagram.py): __fixtures__/docs-diagram/contract.json pins both.
const DOC_CONFIG = {
  // The doc column's default width. A gantt chart otherwise takes the window's,
  // and scaled down to the column its text is too small to read. At this width
  // Mermaid's full dates run into each other, so the axis shows month and day.
  gantt: { useWidth: 648, axisFormat: '%m-%d' },
  // Mermaid's own list, then what an `init` in the source could restyle.
  secure: [
    'secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges',
    'theme', 'themeVariables', 'themeCSS', 'fontFamily', 'htmlLabels', 'flowchart',
  ],
};

// Mermaid's configuration is global: one drawing sets it and finishes before
// the next one starts.
let queue = Promise.resolve();
let seq = 0;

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
        themeVariables: mermaidThemeVariables(theme),
        fontFamily: theme.fontBody,
        htmlLabels: false,
        flowchart: { htmlLabels: false },
        maxTextSize: MERMAID_LIMITS.maxBytes,
        suppressErrorRendering: true,
        ...(forDoc ? DOC_CONFIG : {}),
      });
      return (await mermaid.render(id, source)).svg;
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
