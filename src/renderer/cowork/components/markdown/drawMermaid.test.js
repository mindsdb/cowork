// Drawing is serial because Mermaid's configuration is global; the rest is
// what an <img> needs from its SVG. Mermaid itself needs a browser: the
// doc-canvas browser tests draw for real.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn(), detectType: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { drawMermaid, svgImage } from './drawMermaid';
import { CLASSDEF_TYPES, withColorNames } from './mermaidColors';
import { readChartTheme } from './utils';

const BYTES = readFileSync(resolve(__dirname, '../../__fixtures__/docs-diagram/contract.json'));
// The same digest is pinned in cowork-server's tests/test_docs_diagram.py.
const SHA256 = 'd8ff97b9ea2250e83c2924e575618e244539984279679dfd1b31a29761bbb5f6';
const contract = JSON.parse(BYTES);

const theme = { ...readChartTheme(null), fontBody: 'System' };

beforeEach(() => {
  mermaid.initialize.mockReset();
  // As Mermaid does, it knows no diagram types before `initialize`.
  mermaid.detectType.mockReset().mockImplementation(() => {
    if (!mermaid.initialize.mock.calls.length) throw new Error('No diagram type detected');
    return 'flowchart-v2';
  });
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

  it('lets a chat source restyle itself, but not make Mermaid loop', async () => {
    await drawMermaid('a', { theme });
    const chat = mermaid.initialize.mock.calls[0][0];
    expect(chat).toMatchObject({ securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false } });
    expect(chat.secure).toContain('THEME_COLOR_LIMIT');
    for (const open of ['theme', 'themeVariables', 'fontFamily']) expect(chat.secure).not.toContain(open);
  });

  it('shapes a diagram in chat as in a doc', async () => {
    await drawMermaid('a', { theme });
    const chat = mermaid.initialize.mock.calls[0][0];
    for (const key of ['layout', 'look', 'flowchart', 'state', 'mindmap', 'swimlane', 'themeCSS']) {
      expect(contract.config).toHaveProperty(key);
      expect(chat[key], key).toEqual(contract.config[key]);
    }
  });

  it.each([
    ['pie\n "A" : 1', true],
    ['---\nconfig:\n  theme: forest\n---\npie\n "A" : 1', false],
    ['%%{init: {"themeVariables": {"primaryColor": "#f00"}}}%%\npie\n "A" : 1', false],
    ['%%{init: {"theme": "dark"}}%%\r\npie\r\n "A" : 1', false],
    ['pie\n "Dark theme" : 1', true],
    ['timeline\n 2024 : New theme : Out', true],
    ['---\ntitle: Year\n---\njourney\n Pick a theme: 5: Me', true],
  ])('gives chat our palettes unless the source has its own theme: %j', async (source, ours) => {
    await drawMermaid(source, { theme });
    await drawMermaid(source, { theme, forDoc: true });
    const [chat, doc] = mermaid.initialize.mock.calls.map(([config]) => config.themeVariables);
    expect('pie1' in chat).toBe(ours);
    expect(chat.primaryColor).toBe(theme.surface);
    expect(doc).toHaveProperty('pie1');
  });

  it('adds the colour names for a doc, from the first drawing on, and not for chat', async () => {
    const [fill, ink] = theme.palette.names.green;
    expect(await drawMermaid('A:::green', { theme, forDoc: true }))
      .toBe(`<svg>A:::green\nclassDef green fill:${fill},stroke:${ink},color:${ink}</svg>`);
    expect(await drawMermaid('A:::green', { theme })).toBe('<svg>A:::green</svg>');
  });

  it('draws a source of no known type as it is', async () => {
    mermaid.detectType.mockImplementation(() => { throw new Error('No diagram type detected'); });
    expect(await drawMermaid('A:::green', { theme, forDoc: true })).toBe('<svg>A:::green</svg>');
  });
});

describe('what a doc and its page draw alike', () => {
  it('pins the fixture cowork-server pins', () => {
    expect(createHash('sha256').update(BYTES).digest('hex')).toBe(SHA256);
  });

  it('is Mermaid of one version', () => {
    const lock = JSON.parse(readFileSync(resolve(process.cwd(), 'package-lock.json'), 'utf8'));
    // A new version goes into the contract, and with its hash into cowork-server's cowork/docs/diagram.py.
    expect(lock.packages['node_modules/mermaid'].version).toBe(contract.mermaid_version);
  });

  it('is the settings and the colours', async () => {
    // Each colour computes to its token's name, or to the mix it is, so a token read for another one shows.
    const computed = vi.spyOn(window, 'getComputedStyle').mockImplementation((el) => (
      { color: /^var\((--[\w-]+)/.exec(el.style.color)?.[1] ?? el.style.color, getPropertyValue: () => '' }));
    // happy-dom drops a color-mix() from a style: the probe gets a plain object for one.
    const create = document.createElement.bind(document);
    const probe = vi.spyOn(document, 'createElement').mockImplementation((tag) => (
      Object.defineProperty(create(tag), 'style', { value: {} })));
    const tokens = readChartTheme(document.body);
    probe.mockRestore();
    computed.mockRestore();
    await drawMermaid('a', { theme: { ...tokens, dark: true, fontBody: contract.config.fontFamily }, forDoc: true });
    const { xyChart } = contract.theme_variables;
    expect(mermaid.initialize.mock.calls[0][0]).toEqual({
      ...contract.config,
      themeVariables: {
        ...contract.theme_variables,
        xyChart: { ...xyChart, plotColorPalette: xyChart.plotColorPalette.join(', ') },
        darkMode: true,
        fontFamily: contract.config.fontFamily,
      },
    });
    expect(tokens.palette.names.green).toEqual(['--tone-green-bg', '--tone-green-ink']);
  });
});

describe('the colours of a diagram', () => {
  const css = readFileSync(resolve(__dirname, '../../styles/globals.css'), 'utf8');
  /** A token's value in the light block, which comes first, or in the dark one. */
  const token = (name, scheme) => [...css.matchAll(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`, 'g'))]
    .map((m) => m[1].toLowerCase())[scheme === 'light' ? 0 : 1];

  it.each(['light', 'dark'])('are the contract\'s in %s', (scheme) => {
    expect(contract.series[scheme]).toEqual(contract.series[scheme].map((_, i) => token(`--series-${i + 1}`, scheme)));
    for (const [name, pair] of Object.entries(contract.tones[scheme])) {
      expect(pair, name).toEqual([token(`--tone-${name}-bg`, scheme), token(`--tone-${name}-ink`, scheme)]);
    }
  });

  it('fall back to the light ones', () => {
    const lower = (value) => JSON.parse(JSON.stringify(value).toLowerCase());
    expect(lower(theme.palette.full)).toEqual(contract.series.light);
    expect(lower(theme.palette.names)).toEqual(contract.tones.light);
  });

  it('set every xychart colour Mermaid has', () => {
    const source = readFileSync(resolve(process.cwd(), 'node_modules/mermaid/dist/mermaid.js'), 'utf8');
    const keys = /this\.xyChart = \{([^}]*)\}/.exec(source)[1].match(/\w+(?=:)/g);
    expect(keys.length).toBeGreaterThan(10);
    expect(Object.keys(contract.theme_variables.xyChart).sort()).toEqual([...keys].sort());
  });

  it('take names in the diagrams the contract lists', () => {
    expect(CLASSDEF_TYPES).toEqual(contract.classdef_types);
  });

  it.each(contract.name_cases.map((c) => [c.why, c]))('name a class only where the source does not: %s', (_, c) => {
    const source = c.source.padEnd(c.fill_to ?? 0, 'x');
    const lines = Object.entries(contract.tones.light).filter(([name]) => c.added.includes(name))
      .map(([name, [fill, ink]]) => `\nclassDef ${name} fill:${fill},stroke:${ink},color:${ink}`);
    expect(withColorNames(source, c.type, contract.tones.light)).toBe(source + lines.join(''));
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
