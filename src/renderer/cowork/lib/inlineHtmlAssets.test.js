import { beforeEach, describe, expect, it, vi } from 'vitest';

const fetchAuthenticatedResponse = vi.hoisted(() => vi.fn());
vi.mock('./authenticatedResource', () => ({ fetchAuthenticatedResponse }));

import {
  clearRevisionRouteCache,
  inlineHtmlAssets,
  inlineHtmlFromApi,
  parseSrcset,
  restoreInlinedRefs,
} from './inlineHtmlAssets';

/* A response as fetchAuthenticatedResponse hands it back: headers in, body unread. */
const response = (blob, headers = {}) => ({
  headers: new Headers(headers),
  blob: vi.fn(async () => blob),
  body: { cancel: vi.fn(async () => {}) },
});

const files = (map) => vi.fn(async (path) => {
  if (!(path in map)) throw Object.assign(new Error('missing'), { status: 404 });
  return response(new Blob([map[path]], { type: path.endsWith('.png') ? 'image/png' : 'text/plain' }));
});

const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

describe('inlineHtmlAssets', () => {
  it('inlines a sibling stylesheet, script and image, resolved against the file', async () => {
    const fetchFile = files({
      'reports/style.css': 'p { color: green }',
      'reports/js/app.js': 'window.ok = 1;',
      'reports/img/logo.png': 'PNG',
    });
    const html = `<!doctype html><html><head><link rel="stylesheet" href="style.css">
      <script src="./js/app.js"></script></head><body><img src="img/logo.png"></body></html>`;

    const doc = parse(await inlineHtmlAssets(html, 'reports/q3.html', fetchFile));

    expect(doc.querySelector('link')).toBeNull();
    expect(doc.querySelector('style').textContent).toBe('p { color: green }');
    expect(doc.querySelector('script').hasAttribute('src')).toBe(false);
    expect(doc.querySelector('script').textContent).toBe('window.ok = 1;');
    expect(doc.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  });

  it('inlines relative url() refs inside the stylesheet, relative to the stylesheet', async () => {
    const fetchFile = files({
      'css/site.css': 'body { background: url("../img/bg.png") }',
      'img/bg.png': 'PNG',
    });

    const doc = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="css/site.css">', 'page.html', fetchFile,
    ));

    expect(doc.querySelector('style').textContent).toMatch(/url\("data:image\/png;base64,[^"]+"\)/);
  });

  it('leaves external, rooted and data refs alone and never fetches them', async () => {
    const fetchFile = files({});
    const html = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/x.css">
      <script src="//cdn.example.com/a.js"></script><img src="/abs.png"><img src="data:image/png;base64,AA==">`;

    const doc = parse(await inlineHtmlAssets(html, 'page.html', fetchFile));

    expect(fetchFile).not.toHaveBeenCalled();
    expect(doc.querySelector('link').getAttribute('href')).toBe('https://cdn.jsdelivr.net/x.css');
    expect(doc.querySelector('script').getAttribute('src')).toBe('//cdn.example.com/a.js');
  });

  it('keeps the page when an asset is missing, losing only that asset', async () => {
    const fetchFile = files({ 'app.js': 'window.ok = 1;' });

    const doc = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="gone.css"><script src="app.js"></script>', 'page.html', fetchFile,
    ));

    expect(doc.querySelector('link').getAttribute('href')).toBe('gone.css');
    expect(doc.querySelector('script').textContent).toBe('window.ok = 1;');
  });

  it('moves deferred scripts after the body, in order, since an inline script ignores defer', async () => {
    const fetchFile = files({ 'a.js': 'a();', 'b.js': 'b();' });
    const html = `<head><script src="a.js" defer></script>
      <script src="https://cdn.jsdelivr.net/lib.js" defer></script><script src="b.js" defer></script></head>
      <body><div id="chart"></div></body>`;

    const doc = parse(await inlineHtmlAssets(html, 'page.html', fetchFile));

    expect(doc.head.querySelector('script')).toBeNull();
    const scripts = [...doc.body.querySelectorAll('script')];
    expect(scripts.map((s) => s.getAttribute('src') || s.textContent))
      .toEqual(['a();', 'https://cdn.jsdelivr.net/lib.js', 'b();']);
    expect(scripts.some((s) => s.hasAttribute('defer'))).toBe(false);
    expect(doc.body.firstElementChild.id).toBe('chart');
  });

  it('rewrites each url() on its own, so one ref never rewrites a longer one containing it', async () => {
    const fetchFile = files({
      'site.css': '.a { background: url(bg.png) } .b { background: url(img/bg.png) }',
      'bg.png': 'ONE',
      'img/bg.png': 'TWO',
    });

    const css = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="site.css">', 'page.html', fetchFile,
    )).querySelector('style').textContent;

    expect(css).not.toContain('img/data:');
    expect(css).toContain(`url(data:image/png;base64,${btoa('ONE')})`);
    expect(css).toContain(`url(data:image/png;base64,${btoa('TWO')})`);
  });

  it('keeps a stylesheet media query, and leaves alternate stylesheets as links', async () => {
    const fetchFile = files({ 'print.css': 'p { color: black }', 'dark.css': 'p { color: white }' });
    const html = `<link rel="stylesheet" media="print" href="print.css">
      <link rel="alternate stylesheet" title="Dark" href="dark.css">`;

    const doc = parse(await inlineHtmlAssets(html, 'page.html', fetchFile));

    expect(doc.querySelector('style').getAttribute('media')).toBe('print');
    expect(doc.querySelector('link').getAttribute('href')).toBe('dark.css');
    expect(fetchFile).not.toHaveBeenCalledWith('dark.css');
  });

  it('resolves refs in a folder whose name holds #, ? or %', async () => {
    const fetchFile = files({ 'Q3 #2/style.css': 'a {}', '50% off?/app.js': 'go();' });

    const css = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="style.css">', 'Q3 #2/report.html', fetchFile,
    ));
    const js = parse(await inlineHtmlAssets('<script src="app.js"></script>', '50% off?/x.html', fetchFile));

    expect(css.querySelector('style').textContent).toBe('a {}');
    expect(js.querySelector('script').textContent).toBe('go();');
  });

  it('reads an asset once however many tags use it', async () => {
    const fetchFile = files({ 'ok.png': 'PNG' });

    const doc = parse(await inlineHtmlAssets(
      '<img src="ok.png"><img src="ok.png"><img src="./ok.png">', 'page.html', fetchFile,
    ));

    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect([...doc.querySelectorAll('img')].every((img) => img.src.startsWith('data:image/png'))).toBe(true);
  });

  /* happy-dom's parser doesn't model the state `<!--` then `<script` puts a real
     browser in, so this pins the escape itself. */
  it('escapes <!-- in inlined script so a later <script cannot swallow the page', async () => {
    const fetchFile = files({ 'lib.js': 'const t = "<!--<script>";' });

    const out = await inlineHtmlAssets('<script src="lib.js"></script>', 'page.html', fetchFile);

    expect(out).toContain('const t = "<\\x21--<script>";');
    expect(out).not.toContain('<!--');
  });

  it('keeps a legacy doctype rather than switching the page to standards mode', async () => {
    const legacy = '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN" "http://www.w3.org/TR/html4/loose.dtd">';

    const out = await inlineHtmlAssets(`${legacy}<html><body>old</body></html>`, 'page.html', files({}));

    expect(out.startsWith(legacy)).toBe(true);
  });

  /* The page's author may not be the viewer, and its scripts can read whatever
     is inlined, so reads stay where the desktop preview mount keeps them. */
  it('never reads above the file folder', async () => {
    const fetchFile = files({ 'secrets.env': 'KEY=1', 'reports/ok.png': 'PNG' });

    const doc = parse(await inlineHtmlAssets(
      '<img src="../secrets.env"><img src="ok.png">', 'reports/page.html', fetchFile,
    ));

    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(fetchFile).toHaveBeenCalledWith('reports/ok.png', expect.any(AbortSignal));
    expect(doc.querySelector('img').getAttribute('src')).toBe('../secrets.env');
  });

  it('never reads into a chat workspace the file does not sit in', async () => {
    const fetchFile = files({
      'conversations/theirs/notes.png': 'PNG',
      'conversations/mine/style.css': 'a {}',
    });

    await inlineHtmlAssets('<img src="conversations/theirs/notes.png">', 'page.html', fetchFile);
    await inlineHtmlAssets('<img src="theirs/notes.png">', 'conversations/door.html', fetchFile);
    const own = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="style.css">', 'conversations/mine/page.html', fetchFile,
    ));

    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(own.querySelector('style').textContent).toBe('a {}');
  });

  /* `%2F..` survives URL resolution and only collapses once the request URL is
     fetched, which could reach another workspace or project. */
  it('refuses a path that still holds a dot segment after decoding', async () => {
    const fetchFile = files({});

    await inlineHtmlAssets(
      '<img src="x%2F..%2F..%2F..%2F..%2F..%2FQ%2Ffiles-raw%2Fsecret.txt"><img src="x%2F.%2Fy.png">',
      'conversations/a/report.html',
      fetchFile,
    );

    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('stops inlining once the total budget is spent, counting each copy', async () => {
    const fetchFile = files({ 'logo.png': 'PNG' });
    const once = (await inlineHtmlAssets('<img src="logo.png">', 'page.html', fetchFile)).match(/data:[^"]+/)[0];

    const doc = parse(await inlineHtmlAssets(
      '<img src="logo.png"><img src="logo.png"><img src="logo.png">', 'page.html', fetchFile,
      { maxInlineChars: once.length * 2 },
    ));

    const srcs = [...doc.querySelectorAll('img')].map((img) => img.getAttribute('src'));
    expect(srcs.filter((src) => src.startsWith('data:'))).toHaveLength(2);
    expect(srcs).toContain('logo.png');
  });

  it('adds the base when the page has only a <base target>', async () => {
    const doc = parse(await inlineHtmlAssets(
      '<html><head><base target="_blank"></head></html>', 'page.html', files({}),
      { baseUrl: 'https://cowork.test/api/v1/projects/acme/files-raw/page.html' },
    ));

    expect(doc.querySelector('base[href]')?.getAttribute('href'))
      .toBe('https://cowork.test/api/v1/projects/acme/files-raw/');
  });

  it('refuses an asset on its Content-Length, without downloading the body', async () => {
    const big = response(new Blob(['x']), { 'Content-Length': String(6 * 1024 * 1024) });
    const fetchFile = vi.fn(async () => big);

    const doc = parse(await inlineHtmlAssets('<img src="dump.png">', 'page.html', fetchFile));

    expect(big.blob).not.toHaveBeenCalled();
    expect(big.body.cancel).toHaveBeenCalled();
    expect(doc.querySelector('img').getAttribute('src')).toBe('dump.png');
  });

  it('stops fetching once the budget is spent', async () => {
    const fetchFile = files({ 'a.js': 'a();', 'b.png': 'PNG' });

    await inlineHtmlAssets('<script src="a.js"></script>', 'page.html', fetchFile, { maxInlineChars: 4 });
    await inlineHtmlAssets('<script src="a.js"></script><img src="b.png">', 'page.html', fetchFile, { maxInlineChars: 0 });

    expect(fetchFile).toHaveBeenCalledTimes(1);
  });

  it('keeps at most six reads in flight, so the budget is seen before most start', async () => {
    let inFlight = 0;
    let peak = 0;
    const fetchFile = vi.fn(async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 1));
      inFlight -= 1;
      return response(new Blob(['PNG'], { type: 'image/png' }));
    });
    const html = Array.from({ length: 20 }, (_, i) => `<img src="${i}.png">`).join('');

    await inlineHtmlAssets(html, 'page.html', fetchFile);

    expect(fetchFile).toHaveBeenCalledTimes(20);
    expect(peak).toBe(6);
  });

  it('starts no reads once its signal is aborted', async () => {
    const fetchFile = files({ 'a.png': 'PNG' });
    const closed = new AbortController();
    closed.abort();

    await inlineHtmlAssets('<img src="a.png">', 'page.html', fetchFile, { signal: closed.signal });

    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('drops srcset once src is inlined, since a browser would prefer it', async () => {
    const doc = parse(await inlineHtmlAssets(
      '<img src="chart.png" srcset="chart@2x.png 2x">', 'page.html', files({ 'chart.png': 'PNG' }),
    ));

    expect(doc.querySelector('img').hasAttribute('srcset')).toBe(false);
  });

  it('reads a file whose name holds a bare % by its literal name, at any depth', async () => {
    const fetchFile = files({ 'growth_100%.png': 'PNG', 'my reports/growth_100%.png': 'PNG' });

    const root = parse(await inlineHtmlAssets('<img src="growth_100%.png">', 'page.html', fetchFile));
    const nested = parse(await inlineHtmlAssets('<img src="growth_100%.png">', 'my reports/page.html', fetchFile));

    expect(root.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png/);
    expect(nested.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png/);
  });

  it('keeps a stylesheet, without its images, when the images do not fit the budget', async () => {
    const fetchFile = files({ 'style.css': 'p { background: url(bg.png) }', 'bg.png': 'PNG'.repeat(100) });

    const doc = parse(await inlineHtmlAssets(
      '<link rel="stylesheet" href="style.css">', 'page.html', fetchFile, { maxInlineChars: 100 },
    ));

    expect(doc.querySelector('style').textContent).toBe('p { background: url(bg.png) }');
  });

  it('inlines scripts before images, so images cannot spend their budget', async () => {
    const fetchFile = files({ 'app.js': 'go();', 'big.png': 'PNG'.repeat(100) });

    const doc = parse(await inlineHtmlAssets(
      '<img src="big.png"><script src="app.js"></script>', 'page.html', fetchFile, { maxInlineChars: 10 },
    ));

    expect(doc.querySelector('script').textContent).toBe('go();');
    expect(doc.querySelector('img').getAttribute('src')).toBe('big.png');
  });

  it('drops a <picture>\'s sources once its <img> is inlined', async () => {
    const doc = parse(await inlineHtmlAssets(
      '<picture><source srcset="hero.webp"><img src="hero.png"></picture>', 'page.html', files({ 'hero.png': 'PNG' }),
    ));

    expect(doc.querySelector('source')).toBeNull();
    expect(doc.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png/);
  });

  it('reads a conversations/ folder freely when chat workspaces do not apply, as in an artifact', async () => {
    const fetchFile = files({ 'conversations/2024/log.png': 'PNG' });

    const doc = parse(await inlineHtmlAssets(
      '<img src="conversations/2024/log.png">', 'index.html', fetchFile, { chatWorkspaces: false },
    ));

    expect(doc.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png/);
  });

  it('skips <noscript> content, which a scripted iframe never shows', async () => {
    const fetchFile = files({ 'big.png': 'PNG' });

    const out = await inlineHtmlAssets('<noscript><img src="big.png"></noscript>', 'page.html', fetchFile);

    expect(fetchFile).not.toHaveBeenCalled();
    expect(out).not.toContain('data:');
  });

  it('adds a base on the file folder and a fragment guard, unless the page has its own base', async () => {
    const fetchFile = files({ 'lib.js': 'const tag = "<base href=x>";' });
    const baseUrl = 'https://cowork.test/api/v1/projects/acme/files-raw/reports/q3.html';

    const ours = parse(await inlineHtmlAssets(
      '<html><head><script src="lib.js"></script></head></html>', 'reports/q3.html', fetchFile, { baseUrl },
    ));
    const theirs = parse(await inlineHtmlAssets(
      '<html><head><base href="https://elsewhere.test/"></head></html>', 'reports/q3.html', fetchFile, { baseUrl },
    ));

    expect(ours.head.firstElementChild.getAttribute('href'))
      .toBe('https://cowork.test/api/v1/projects/acme/files-raw/reports/');
    expect(ours.head.children[1].textContent).toContain("addEventListener('click'");
    expect(theirs.querySelectorAll('base')).toHaveLength(1);
    expect(theirs.querySelector('base').getAttribute('href')).toBe('https://elsewhere.test/');
  });

  it('keeps the case of an escaped closing tag, so a string keeps its value', async () => {
    const out = await inlineHtmlAssets(
      '<script src="app.js"></script>', 'page.html', files({ 'app.js': 'const t = "</SCRIPT>";' }),
    );

    expect(out).toContain('const t = "<\\/SCRIPT>";');
  });

  it('never fetches the page itself for an empty or query-only ref', async () => {
    const fetchFile = files({});

    await inlineHtmlAssets(
      '<script src="  "></script><link rel="stylesheet" href="?v=2"><img src="?x">', 'page.html', fetchFile,
    );

    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('leaves @import url() alone, since the CSP would block a data: stylesheet', async () => {
    const fetchFile = files({ 'site.css': '@import url(theme.css); p { background: url(bg.png) }', 'bg.png': 'PNG' });

    const css = parse(await inlineHtmlAssets('<link rel="stylesheet" href="site.css">', 'page.html', fetchFile))
      .querySelector('style').textContent;

    expect(fetchFile).not.toHaveBeenCalledWith('theme.css');
    expect(css).toContain('@import url(theme.css)');
    expect(css).toContain('url(data:image/png');
  });

  /* The preview's error reports carry line numbers; re-serializing drops the
     whitespace and comments ahead of <head>, so an untouched page goes back as
     it came. */
  it('hands back a page with nothing to inline as it came, only the base spliced in', async () => {
    const html = '<!DOCTYPE html>\n<!-- generated -->\n<html>\n<head>\n<script>boom()</script></head></html>';

    const out = await inlineHtmlAssets(html, 'index.html', files({}), {
      baseUrl: 'https://cowork.test/api/v1/artifacts/drafts/p/a/index.html',
    });

    expect(out.split('<script>boom')[0].split('\n')).toHaveLength(5);
    expect(out).toContain('<!-- generated -->');
    expect(out).toContain('<base href="https://cowork.test/api/v1/artifacts/drafts/p/a/">');
  });

  it('hands each read a signal that aborts with the caller', async () => {
    const closed = new AbortController();
    const fetchFile = vi.fn((path, readSignal) => new Promise((resolve, reject) => {
      readSignal.addEventListener('abort', () => reject(readSignal.reason));
      closed.abort();
    }));

    const doc = parse(await inlineHtmlAssets('<img src="a.png">', 'page.html', fetchFile, { signal: closed.signal }));

    expect(fetchFile.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(doc.querySelector('img').getAttribute('src')).toBe('a.png');
  });

  it('reads through the API route, encoding each path segment', async () => {
    fetchAuthenticatedResponse.mockResolvedValue(response(new Blob(['PNG'], { type: 'image/png' })));
    const root = 'https://cowork.test/api/v1/projects/acme/files-raw/';

    const out = await inlineHtmlFromApi('<img src="img/50% off.png">', { rootUrl: root, filePath: 'Q3 report/page.html' });

    expect(fetchAuthenticatedResponse).toHaveBeenCalledWith(
      `${root}Q3%20report/img/50%25%20off.png`,
      { signal: expect.any(AbortSignal) },
    );
    expect(out).toContain(`<base href="${root}Q3%20report/">`);
  });

  it.each([
    ['nothing inlined', '<p>x</p>'],
    ['something inlined', '<img src="a.png">'],
  ])('bases the page on a given folder, or on nothing: %s', async (_name, html) => {
    fetchAuthenticatedResponse.mockImplementation(async () => response(new Blob(['PNG'], { type: 'image/png' })));
    const options = { rootUrl: 'https://cowork.test/files/', filePath: 'page.html' };
    const folder = 'http://a1.localhost:41000/_t/c/';

    const based = await inlineHtmlFromApi(html, { ...options, baseUrl: folder });
    expect(based).toContain(`<base href="${folder}">`);
    expect(based).not.toContain('<base href="https://cowork.test/files/">');

    const bare = await inlineHtmlFromApi(html, { ...options, baseUrl: '' });
    expect(bare).not.toContain('<base');
    expect(bare).not.toContain('<script');
  });

  /* Clamping would read a different file at the root, which the browser
     would never have loaded for this ref. */
  it('refuses a ref that climbs above the root rather than clamping it onto the root', async () => {
    const fetchFile = files({ 'theme.css': 'p {}' });

    await inlineHtmlAssets('<link rel="stylesheet" href="../theme.css">', 'index.html', fetchFile);

    expect(fetchFile).not.toHaveBeenCalled();
  });

  it('adds the base to an untouched page whose script only mentions a <base href>', async () => {
    const out = await inlineHtmlAssets(
      '<html><head><script>const tag = "<base href=x>";</script></head></html>', 'index.html', files({}),
      { baseUrl: 'https://cowork.test/api/v1/artifacts/drafts/p/a/index.html' },
    );

    expect(out).toContain('<base href="https://cowork.test/api/v1/artifacts/drafts/p/a/">');
  });

  it('still reads, on the timeout alone, where AbortSignal.any is missing', async () => {
    const any = AbortSignal.any;
    AbortSignal.any = undefined;
    try {
      const fetchFile = files({ 'a.png': 'PNG' });

      const doc = parse(await inlineHtmlAssets('<img src="a.png">', 'page.html', fetchFile, {
        signal: new AbortController().signal,
      }));

      expect(fetchFile).toHaveBeenCalledWith('a.png', expect.any(AbortSignal));
      expect(doc.querySelector('img').getAttribute('src')).toMatch(/^data:image\/png/);
    } finally {
      AbortSignal.any = any;
    }
  });

  it('escapes a closing tag inside inlined script so it cannot end the element early', async () => {
    const fetchFile = files({ 'app.js': 'const s = "</script><b>x</b>";' });

    const doc = parse(await inlineHtmlAssets('<script src="app.js"></script>', 'page.html', fetchFile));

    expect(doc.querySelectorAll('script')).toHaveLength(1);
    expect(doc.querySelector('b')).toBeNull();
  });

  it('drops srcset once src is inlined when its other candidates cannot be', async () => {
    const doc = parse(await inlineHtmlAssets(
      '<img src="a.png" srcset="https://cdn.example.com/a@2x.png 2x">', 'page.html', files({ 'a.png': 'PNG' }),
    ));

    expect(doc.querySelector('img').hasAttribute('srcset')).toBe(false);
  });
});

/* ENG-5509: a page whose images, styles, scripts and data are files beside it. */
describe('inlineHtmlAssets: a multi-file page', () => {
  it('inlines url() in the page\'s <style> blocks, relative to the page', async () => {
    const fetchFile = files({ 'site/assets/bg.png': 'BG' });

    const doc = parse(await inlineHtmlAssets(
      '<style>body { background: url("assets/bg.png") } .x { mask: url(#m) }</style>', 'site/index.html', fetchFile,
    ));

    const css = doc.querySelector('style').textContent;
    expect(css).toContain(`url("data:image/png;base64,${btoa('BG')}")`);
    expect(css).toContain('url(#m)');
  });

  it('inlines url() in style attributes', async () => {
    const fetchFile = files({ 'assets/hero.png': 'HERO' });

    const doc = parse(await inlineHtmlAssets(
      '<div style="background-image: url(\'assets/hero.png\'); color: red"></div>', 'index.html', fetchFile,
    ));

    const style = doc.querySelector('div').getAttribute('style');
    expect(style).toContain(`url('data:image/png;base64,${btoa('HERO')}')`);
    expect(style).toContain('color: red');
  });

  it('inlines every srcset candidate, on <img> and a <picture>\'s <source>, and keeps them', async () => {
    const fetchFile = files({
      'assets/a.png': 'A1', 'assets/a@2x.png': 'A2', 'assets/hero.webp': 'W', 'assets/hero.png': 'H',
    });

    const doc = parse(await inlineHtmlAssets(
      `<img src="assets/a.png" srcset="assets/a.png 1x, assets/a@2x.png 2x">
       <picture><source srcset="assets/hero.webp" type="image/webp"><img src="assets/hero.png"></picture>`,
      'index.html', fetchFile,
    ));

    const candidates = parseSrcset(doc.querySelector('img').getAttribute('srcset'));
    expect(candidates.map((c) => c.descriptor)).toEqual(['1x', '2x']);
    expect(candidates.every((c) => c.url.startsWith('data:image/png;base64,'))).toBe(true);
    expect(doc.querySelector('source').getAttribute('srcset')).toMatch(/^data:[^ ]+;base64,/);
    expect(doc.querySelector('picture img').getAttribute('src')).toMatch(/^data:image\/png;base64,/);
  });

  it("inlines a page's data loader script, data/*.js", async () => {
    const fetchFile = files({ 'data/sales.js': 'window.ARTIFACT_DATA = {"rows":[1,2]};\n' });

    const doc = parse(await inlineHtmlAssets('<script src="data/sales.js"></script>', 'index.html', fetchFile));

    expect(doc.querySelector('script').hasAttribute('src')).toBe(false);
    expect(doc.querySelector('script').textContent).toContain('window.ARTIFACT_DATA');
  });

  it('inlines url() inside a linked stylesheet in a subfolder, relative to the stylesheet', async () => {
    const fetchFile = files({
      'styles/deck.css': '.logo { background: url(../assets/logo.png) }',
      'assets/logo.png': 'LOGO',
    });

    const doc = parse(await inlineHtmlAssets('<link rel="stylesheet" href="styles/deck.css">', 'index.html', fetchFile));

    expect(doc.querySelector('style').textContent).toContain(`url(data:image/png;base64,${btoa('LOGO')})`);
  });

  it('does not re-resolve an inlined stylesheet against the page', async () => {
    const fetchFile = files({ 'styles/deck.css': '.a { background: url(missing.png) }', 'missing.png': 'WRONG' });

    const doc = parse(await inlineHtmlAssets('<link rel="stylesheet" href="styles/deck.css">', 'index.html', fetchFile));

    expect(doc.querySelector('style').textContent).toBe('.a { background: url(missing.png) }');
    expect(fetchFile).not.toHaveBeenCalledWith('missing.png', expect.anything());
  });

  it('tags each data: copy in the page markup and maps it to the ref it replaced', async () => {
    const fetchFile = files({ 'assets/logo.png': 'LOGO', 'assets/bg.png': 'BG', 'assets/x2.png': 'X2' });
    const originals = new Map();

    const out = await inlineHtmlAssets(
      '<p>Hi <img src="assets/logo.png" srcset="assets/x2.png 2x"></p><div style="background: url(assets/bg.png)"></div>',
      'index.html', fetchFile, { originals },
    );

    expect([...originals.values()].sort()).toEqual(['assets/bg.png', 'assets/logo.png', 'assets/x2.png']);
    const src = parse(out).querySelector('img').getAttribute('src');
    expect(src).toMatch(new RegExp(`^data:image/png;base64,${btoa('LOGO')}#cowork-inline-[a-z0-9]+-\\d+$`));
    expect(originals.get(src)).toBe('assets/logo.png');
  });

  it('puts no tag on a page inlined only for preview', async () => {
    const out = await inlineHtmlAssets('<img src="a.png">', 'index.html', files({ 'a.png': 'A' }));

    expect(parse(out).querySelector('img').getAttribute('src')).toBe(`data:image/png;base64,${btoa('A')}`);
  });

  // Security (ENG-5509): only the artifact's own files go into the frame.
  it.each([
    ['a ../ escape in <style>', '<style>a { background: url(../secret.png) }</style>'],
    ['a ../ escape in a style attribute', '<div style="background: url(../../secret.png)"></div>'],
    ['a ../ escape in srcset', '<img srcset="../secret.png 2x">'],
    ['a ../ escape in a <source>', '<picture><source srcset="../secret.png"><img></picture>'],
    ['a ../ data script', '<script src="../data/other.js"></script>'],
    ['an encoded escape', '<img srcset="x%2F..%2F..%2Fsecret.png 2x">'],
  ])('refuses %s, leaving it as written', async (_name, html) => {
    const fetchFile = files({ 'secret.png': 'S', '../secret.png': 'S', 'data/other.js': 'x' });

    const out = await inlineHtmlAssets(html, 'artifact/index.html', fetchFile);

    expect(fetchFile).not.toHaveBeenCalled();
    expect(out).not.toContain('data:');
  });

  it.each([
    ['an https URL', 'https://evil.test/x.png'],
    ['a protocol-relative URL', '//evil.test/x.png'],
    ['a rooted path', '/api/v1/projects/p/files-raw/secret.png'],
    ['a file: URL', 'file:///etc/passwd'],
  ])('leaves %s alone in every new place, and never reads it', async (_name, url) => {
    const fetchFile = files({});
    const html = `<style>a { background: url(${url}) }</style><div style="background: url(${url})"></div>
      <img srcset="${url} 2x"><picture><source srcset="${url}"><img></picture><script src="${url}"></script>`;

    const out = await inlineHtmlAssets(html, 'index.html', fetchFile);

    expect(fetchFile).not.toHaveBeenCalled();
    expect(out).toBe(html);
  });

  it('keeps the total cap across the new places, counting each copy', async () => {
    const fetchFile = files({ 'a.png': 'PNG'.repeat(50) });
    const once = (await inlineHtmlAssets('<img src="a.png">', 'p.html', fetchFile)).match(/data:[^"]+/)[0];

    const out = await inlineHtmlAssets(
      `<img src="a.png"><div style="background: url(a.png)"></div><style>b { background: url(a.png) }</style>
       <img srcset="a.png 2x">`,
      'p.html', fetchFile, { maxInlineChars: once.length * 2 + 40 },
    );

    expect(out.split('data:image/png').length - 1).toBeLessThanOrEqual(2);
  });

  it('refuses an asset over the per-file cap in a srcset, on its Content-Length', async () => {
    const big = response(new Blob(['x']), { 'Content-Length': String(6 * 1024 * 1024) });
    const fetchFile = vi.fn(async () => big);

    const doc = parse(await inlineHtmlAssets('<img srcset="huge.png 2x">', 'page.html', fetchFile));

    expect(big.blob).not.toHaveBeenCalled();
    expect(doc.querySelector('img').getAttribute('srcset')).toBe('huge.png 2x');
  });
});

describe('parseSrcset', () => {
  it('splits candidates on commas, keeping a data: URL\'s commas in it', () => {
    expect(parseSrcset('a.png 1x, b.png 2x,c.png 480w')).toEqual([
      { url: 'a.png', descriptor: '1x' },
      { url: 'b.png', descriptor: '2x' },
      { url: 'c.png', descriptor: '480w' },
    ]);
    expect(parseSrcset('data:image/png;base64,AA== 2x, x.png')).toEqual([
      { url: 'data:image/png;base64,AA==', descriptor: '2x' },
      { url: 'x.png', descriptor: '' },
    ]);
    expect(parseSrcset('one.png, two.png')).toEqual([
      { url: 'one.png', descriptor: '' },
      { url: 'two.png', descriptor: '' },
    ]);
    expect(parseSrcset('')).toEqual([]);
  });
});

describe('restoreInlinedRefs', () => {
  it('puts back each ref the inliner replaced, escaped for an attribute', async () => {
    const originals = new Map();
    const out = await inlineHtmlAssets(
      '<p id="p"><img src="assets/a&amp;b.png"><img srcset="b.png 2x"></p>', 'index.html',
      files({ 'assets/a&b.png': 'A', 'b.png': 'B' }), { originals },
    );

    expect(restoreInlinedRefs(parse(out).getElementById('p').innerHTML, originals))
      .toBe('<img src="assets/a&amp;b.png"><img srcset="b.png 2x">');
  });

  it('leaves markup with no known copy as it is', () => {
    expect(restoreInlinedRefs('<img src="data:image/png;base64,ZZ">', new Map([['data:x', 'x.png']])))
      .toBe('<img src="data:image/png;base64,ZZ">');
    expect(restoreInlinedRefs('<p>x</p>', null)).toBe('<p>x</p>');
  });

  it('round-trips a page through the inliner: a text edit saves the relative ref', async () => {
    const originals = new Map();
    const out = await inlineHtmlAssets(
      '<p id="t">Hello <img src="assets/logo.png"></p>', 'index.html', files({ 'assets/logo.png': 'LOGO' }), { originals },
    );
    const edited = parse(out).getElementById('t');
    edited.firstChild.textContent = 'Hello again ';

    expect(restoreInlinedRefs(edited.innerHTML, originals)).toBe('Hello again <img src="assets/logo.png">');
  });
});

describe('inlineHtmlFromApi: a revision', () => {
  const rootUrl = 'https://cowork.test/api/v1/artifacts/workspace/p/a/revisions/r1/files/';
  const fallbackRootUrl = 'https://cowork.test/api/v1/artifacts/drafts/p/a/';

  beforeEach(() => {
    clearRevisionRouteCache();
    fetchAuthenticatedResponse.mockReset();
  });

  it("reads the revision's files, and never fills a file it lacks from today's draft", async () => {
    fetchAuthenticatedResponse.mockImplementation(async (url) => {
      if (url.endsWith('old.png')) throw Object.assign(new Error('nf'), { status: 404 });
      return response(new Blob([url.includes('/revisions/') ? 'THEN' : 'NOW'], { type: 'image/png' }));
    });

    const doc = parse(await inlineHtmlFromApi('<img id="a" src="assets/a.png"><img id="b" src="old.png">', {
      rootUrl, fallbackRootUrl, filePath: 'index.html',
    }));

    expect(doc.getElementById('a').getAttribute('src')).toBe(`data:image/png;base64,${btoa('THEN')}`);
    expect(doc.getElementById('b').getAttribute('src')).toBe('old.png');
    expect(fetchAuthenticatedResponse.mock.calls.map(([url]) => url).some((url) => url.startsWith(fallbackRootUrl)))
      .toBe(false);
  });

  it("reads the draft's files on a server without the revision files route, asking once", async () => {
    fetchAuthenticatedResponse.mockImplementation(async (url) => {
      if (url.includes('/revisions/')) throw Object.assign(new Error('nf'), { status: 404 });
      return response(new Blob(['NOW'], { type: 'image/png' }));
    });

    const doc = parse(await inlineHtmlFromApi('<img src="a.png"><img src="b.png">', {
      rootUrl, fallbackRootUrl, filePath: 'index.html',
    }));

    expect([...doc.querySelectorAll('img')].every((img) => img.src.startsWith('data:image/png'))).toBe(true);
    expect(fetchAuthenticatedResponse.mock.calls.filter(([url]) => url.includes('/revisions/'))).toHaveLength(1);
  });

  it('asks a server whether it serves revision files only once', async () => {
    fetchAuthenticatedResponse.mockImplementation(async () => response(new Blob(['X'], { type: 'image/png' })));

    await inlineHtmlFromApi('<img src="a.png">', { rootUrl, fallbackRootUrl, filePath: 'index.html' });
    await inlineHtmlFromApi('<img src="a.png">', { rootUrl, fallbackRootUrl, filePath: 'index.html' });

    const probes = fetchAuthenticatedResponse.mock.calls.filter(([url]) => url.endsWith('/index.html'));
    expect(probes).toHaveLength(1);
  });

  it('keeps the revision route on a refusal other than a missing route', async () => {
    fetchAuthenticatedResponse.mockRejectedValue(Object.assign(new Error('no'), { status: 403 }));

    await inlineHtmlFromApi('<img src="a.png">', { rootUrl, fallbackRootUrl, filePath: 'index.html' });

    expect(fetchAuthenticatedResponse.mock.calls.every(([url]) => url.startsWith(rootUrl))).toBe(true);
  });
});

/* The independent security review of #1877 (ENG-5509). */
describe('inlineHtmlAssets: review findings', () => {
  it.each([
    ['url(url(url(… with no )', () => 'url('.repeat(20000)],
    ['url("url("… with no closing quote', () => 'url("'.repeat(16000)],
    ["url('url('… with no closing quote", () => "url('".repeat(16000)],
  ])('scans an 80 KB <style> of %s in linear time', async (_name, make) => {
    const css = make();
    const started = performance.now();
    await inlineHtmlAssets(`<style>${css}</style><div style="${css.replace(/"/g, '&quot;')}"></div>`, 'index.html', files({}));
    // Quadratic took ~4.5 s for one block; linear takes a few ms.
    expect(performance.now() - started).toBeLessThan(750);
  });

  it('matches URL() in any case', async () => {
    const doc = parse(await inlineHtmlAssets('<style>a { background: URL(a.png) }</style>', 'index.html', files({ 'a.png': 'A' })));

    expect(doc.querySelector('style').textContent).toContain('url(data:image/png;base64,');
  });

  it('refuses a <style> naming one image over and over before building it past the budget', async () => {
    const fetchFile = files({ 'big.png': 'B'.repeat(64 * 1024) });
    const css = '.a { background: url(big.png) }'.repeat(200);
    const replace = vi.spyOn(String.prototype, 'replace');
    try {
      const out = await inlineHtmlAssets(`<style>${css}</style>`, 'index.html', fetchFile, { maxInlineChars: 1024 * 1024 });

      expect(parse(out).querySelector('style')?.textContent ?? css).not.toContain('data:');
      // The CSS_URL rewrite never ran on it.
      expect(replace.mock.calls.some(([pattern]) => pattern instanceof RegExp && pattern.source.includes('import'))).toBe(false);
    } finally {
      replace.mockRestore();
    }
  });

  it('restores two files with the same bytes to their own names', async () => {
    const originals = new Map();
    const out = await inlineHtmlAssets(
      '<p id="p"><img src="a.png"><img src="b.png"></p>', 'index.html', files({ 'a.png': 'SAME', 'b.png': 'SAME' }), { originals },
    );

    expect(restoreInlinedRefs(parse(out).getElementById('p').innerHTML, originals))
      .toBe('<img src="a.png"><img src="b.png">');
  });

  it('leaves a data: URL the author wrote as it is, even with the same bytes as a file', async () => {
    const originals = new Map();
    const author = `data:image/png;base64,${btoa('SAME')}`;
    const out = await inlineHtmlAssets(
      `<img src="a.png"><p id="p">${author}</p><img id="i" src="${author}">`, 'index.html',
      files({ 'a.png': 'SAME' }), { originals },
    );
    const doc = parse(out);

    expect(restoreInlinedRefs(doc.getElementById('p').outerHTML, originals)).toBe(`<p id="p">${author}</p>`);
    expect(restoreInlinedRefs(doc.getElementById('i').outerHTML, originals)).toBe(`<img id="i" src="${author}">`);
  });

  it('puts a ref inside a <style> block back unescaped, as raw text', async () => {
    const originals = new Map();
    const out = await inlineHtmlAssets(
      '<div id="d"><style>.x { background: url(a&b.png) }</style><i style="background: url(a&amp;b.png)"></i></div>',
      'index.html', files({ 'a&b.png': 'X' }), { originals },
    );

    expect(restoreInlinedRefs(parse(out).getElementById('d').innerHTML, originals))
      .toBe('<style>.x { background: url(a&b.png) }</style><i style="background: url(a&amp;b.png)"></i>');
  });

  const tricks = [
    '../x.png',
    '..%2Fx.png',
    'a%2F..%2F..%2Fx.png',
    '%2e%2e/x.png',
    '..\\x.png',
    'a\\..\\..\\x.png',
    '\\\\evil.test/x.png',
    '\\x.png',
    'sub/../../x.png',
  ];
  const places = {
    srcset: (ref) => `<img srcset="${ref} 2x">`,
    'a <source>': (ref) => `<picture><source srcset="${ref}"><img></picture>`,
    'a style attribute': (ref) => `<div style="background: url('${ref}')"></div>`,
    'a <style> block': (ref) => `<style>a { background: url("${ref}") }</style>`,
  };
  it.each(Object.keys(places).flatMap((place) => tricks.map((ref) => [place, ref])))(
    'refuses, in %s, the path trick %s',
    async (place, ref) => {
      const fetchFile = files({ 'x.png': 'X', 'dir/x.png': 'X' });

      const out = await inlineHtmlAssets(places[place](ref), 'dir/index.html', fetchFile);

      for (const [path] of fetchFile.mock.calls) {
        expect(path.startsWith('dir/')).toBe(true);
        expect(path.split('/')).not.toContain('..');
      }
      expect(out).not.toContain('data:');
    },
  );
});
