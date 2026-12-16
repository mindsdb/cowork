// Drawing is serial because Mermaid's configuration is global; the rest is
// what an <img> needs from its SVG. Mermaid itself needs a browser: the
// doc-canvas browser tests draw for real.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { drawMermaid, svgImage } from './drawMermaid';
import { readChartTheme } from './utils';

const theme = { ...readChartTheme(null), fontBody: 'System' };

beforeEach(() => {
  mermaid.initialize.mockReset();
  mermaid.render.mockReset().mockImplementation(async (id, source) => ({ svg: `<svg>${source}</svg>` }));
});

describe('drawMermaid', () => {
  it('draws one source at a time, each under its own settings', async () => {
    const log = [];
    let finish;
    mermaid.initialize.mockImplementation((c) => log.push(`set ${c.gantt ? 'doc' : 'chat'}`));
    mermaid.render.mockImplementationOnce((id, source) => {
      log.push(`draw ${source}`);
      return new Promise((resolve) => { finish = () => { log.push('done'); resolve({ svg: 'one' }); }; });
    }).mockImplementationOnce(async (id, source) => { log.push(`draw ${source}`); return { svg: 'two' }; });
    const chat = drawMermaid('a', { theme });
    const doc = drawMermaid('b', { theme, forDoc: true });
    await vi.waitFor(() => expect(finish).toBeDefined());
    expect(log).toEqual(['set chat', 'draw a']);
    finish();
    expect(await Promise.all([chat, doc])).toEqual(['one', 'two']);
    expect(log).toEqual(['set chat', 'draw a', 'done', 'set doc', 'draw b']);
  });

  it('goes on after a source that does not parse, and leaves no scratch node', async () => {
    mermaid.render.mockImplementationOnce(async (id) => {
      document.body.append(Object.assign(document.createElement('div'), { id: `d${id}` }));
      throw new Error('Parse error on line 2:\n...');
    });
    const bad = drawMermaid('bad', { theme });
    const good = drawMermaid('good', { theme });
    await expect(bad).rejects.toThrow('Parse error on line 2');
    expect(await good).toBe('<svg>good</svg>');
    expect(document.querySelector('[id^="danton-mermaid"]')).toBeNull();
  });

  it('skips a source nobody waits for any more', async () => {
    const stop = new AbortController();
    const first = drawMermaid('first', { theme });
    const stale = drawMermaid('stale', { theme, signal: stop.signal });
    stop.abort();
    await first;
    await expect(stale).rejects.toThrow();
    expect(mermaid.render).toHaveBeenCalledTimes(1);
  });

  it('keeps chat as it was, and lets no source restyle a doc', async () => {
    await drawMermaid('a', { theme });
    expect(mermaid.initialize.mock.calls[0][0]).toMatchObject({ securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false } });
    expect(mermaid.initialize.mock.calls[0][0]).not.toHaveProperty('secure');
    await drawMermaid('a', { theme, forDoc: true });
    const doc = mermaid.initialize.mock.calls[1][0];
    expect(doc.gantt).toEqual({ useWidth: 648 });
    expect(doc.secure).toEqual([
      'secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges',
      'theme', 'themeVariables', 'themeCSS', 'fontFamily', 'htmlLabels', 'flowchart',
    ]);
    // Both name the font, and Mermaid takes the theme's: one value, so the two agree.
    expect([doc.fontFamily, doc.themeVariables.fontFamily]).toEqual(['System', 'System']);
  });
});

describe('svgImage', () => {
  const read = (src) => decodeURIComponent(src.slice(src.indexOf(',') + 1));

  it('gives the picture the size of its viewBox', () => {
    const picture = svgImage('<svg width="100%" style="max-width: 447.5px;" viewBox="0 0 447.5 160"><text>Hi</text></svg>');
    expect(picture).toMatchObject({ width: 448, height: 160 });
    expect(read(picture.src)).toContain('width="448"');
    expect(read(picture.src)).not.toContain('max-width');
  });

  it('writes well-formed XML from HTML that is not', () => {
    const picture = svgImage('<svg viewBox="0 0 10 10"><foreignObject><p>a<br>b</p></foreignObject></svg>');
    expect(read(picture.src)).toMatch(/<br\s*\/>/);
  });

  it('leaves the size out when there is no viewBox', () => {
    expect(Object.keys(svgImage('<svg><text>Hi</text></svg>'))).toEqual(['src']);
  });
});
