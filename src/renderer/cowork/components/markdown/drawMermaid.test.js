// Drawing is serial because Mermaid's configuration is global; the rest is
// what an <img> needs from its SVG. Mermaid itself needs a browser: the
// doc-canvas browser tests draw for real.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }));
vi.mock('mermaid', () => ({ default: mermaid }));

import { drawMermaid, svgImage } from './drawMermaid';
import { readChartTheme } from './utils';

const BYTES = readFileSync(resolve(__dirname, '../../__fixtures__/docs-diagram/contract.json'));
// The same digest is pinned in cowork-server's tests/test_docs_diagram.py.
const SHA256 = 'f5078aa3060b1c55bf36805b14cb28b8e962bc084f8a3537fcc002b94cbdba0c';
const contract = JSON.parse(BYTES);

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

  it('keeps chat as it was', async () => {
    await drawMermaid('a', { theme });
    const chat = mermaid.initialize.mock.calls[0][0];
    expect(chat).toMatchObject({ securityLevel: 'strict', htmlLabels: false, flowchart: { htmlLabels: false } });
    expect(chat).not.toHaveProperty('secure');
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
    const tokens = {
      ink: '--ink', ink2: '--ink-2', ink3: '--ink-3', line: '--line', surface: '--surface', surface2: '--surface-2',
      accent: '--accent', dark: true, fontBody: contract.config.fontFamily,
    };
    await drawMermaid('a', { theme: tokens, forDoc: true });
    expect(mermaid.initialize.mock.calls[0][0]).toEqual({
      ...contract.config,
      themeVariables: { ...contract.theme_variables, darkMode: true, fontFamily: contract.config.fontFamily },
    });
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
